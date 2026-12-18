//! Outbound-only host agents. The API can select a staged revision but never a
//! command, repository, image URL, path, environment variable or shell fragment.
use crate::{
    AppState,
    admin::{self, Owner, PanelUser},
    auth::{sha256_hex, verify_password},
    error::{ApiError, ApiResult},
    media, new_id, now,
};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::HeaderMap,
    routing::{get, post},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/admin/hosts", get(list).post(enroll))
        .route("/api/admin/hosts/{id}/remove", post(remove))
        .route("/api/admin/jobs", post(queue))
        .route("/api/admin/jobs/{id}/close", post(close))
        .route("/api/agent/{id}", post(poll))
}

#[derive(Deserialize)]
struct Confirmation {
    password: String,
}
pub async fn confirm(s: &AppState, id: &str, secret: String) -> ApiResult<()> {
    s.auth_limiter.check(&format!("confirm:{id}"))?;
    if secret.is_empty() || secret.len() > 128 {
        return Err(ApiError::Forbidden(
            "confirm with owner password or fresh console code",
        ));
    }
    let code=sqlx::query("DELETE FROM admin_codes WHERE owner_id=? AND digest=? AND expires>? AND version=(SELECT session_version FROM users WHERE id=?)")
        .bind(id).bind(sha256_hex(secret.trim())).bind(now()).bind(id).execute(&s.db).await?;
    if code.rows_affected() == 1 {
        return Ok(());
    }
    let hash = sqlx::query_scalar("SELECT password_hash FROM users WHERE id=?")
        .bind(id)
        .fetch_one(&s.db)
        .await?;
    if !verify_password(secret, hash).await {
        return Err(ApiError::Forbidden("invalid confirmation"));
    }
    Ok(())
}

#[derive(Serialize, sqlx::FromRow)]
struct Host {
    id: String,
    name: String,
    backend: Option<String>,
    role: String,
    seen: i64,
    revision: String,
    approved: String,
    expires: i64,
    telemetry: String,
    telemetry_at: i64,
}
#[derive(Serialize, sqlx::FromRow)]
struct Job {
    id: String,
    host: String,
    source_role: String,
    target_role: String,
    source_rev: String,
    target_rev: String,
    component: String,
    status: String,
    created: i64,
    changed: i64,
    closed: Option<i64>,
}

async fn list(State(s): State<AppState>, _: PanelUser) -> ApiResult<Json<Value>> {
    let hosts: Vec<Host> = sqlx::query_as(
        "SELECT id,name,backend,role,seen,revision,approved,expires,telemetry,telemetry_at
         FROM managed_hosts ORDER BY name",
    )
    .fetch_all(&s.db)
    .await?;
    let host_values: Vec<Value> = hosts
        .into_iter()
        .map(|h| {
            let parsed: Value = serde_json::from_str(&h.telemetry).unwrap_or_else(|_| json!({}));
            json!({
                "id": h.id, "name": h.name, "backend": h.backend, "role": h.role,
                "seen": h.seen, "revision": h.revision, "approved": h.approved,
                "expires": h.expires, "telemetry": parsed, "telemetry_at": h.telemetry_at,
            })
        })
        .collect();
    let jobs: Vec<Job> =
        sqlx::query_as("SELECT * FROM host_jobs ORDER BY closed IS NULL DESC, rowid DESC LIMIT 30")
            .fetch_all(&s.db)
            .await?;
    Ok(Json(json!({"hosts":host_values,"jobs":jobs,"now":now()})))
}

#[derive(Deserialize)]
struct Enroll {
    name: String,
    role: String,
    backend: Option<String>,
    password: String,
}
async fn enroll(
    State(s): State<AppState>,
    owner: Owner,
    Json(b): Json<Enroll>,
) -> ApiResult<Json<Value>> {
    let backend = match b.role.as_str() {
        "standalone" | "primary" => Some(media::DEFAULT),
        "replica" => None,
        "hybrid" | "edge" => {
            let id = b
                .backend
                .as_deref()
                .map(str::trim)
                .filter(|v| !v.is_empty() && *v != media::DEFAULT)
                .ok_or(ApiError::BadRequest("select a regional backend"))?;
            s.config.media.backend(id)?;
            Some(id)
        }
        _ => return Err(ApiError::BadRequest("unknown role")),
    };
    let name = b.name.trim();
    if name.is_empty() || name.len() > 96 {
        return Err(ApiError::BadRequest("invalid host name"));
    }
    confirm(&s, &owner.id, b.password).await?;
    let id = new_id();
    let code = new_id();
    let mut tx = s.db.begin_with("BEGIN IMMEDIATE").await?;
    if sqlx::query("INSERT OR IGNORE INTO managed_hosts(id,name,role,backend,credential,expires) VALUES (?,?,?,?,?,?)")
        .bind(&id).bind(name).bind(&b.role).bind(backend).bind(sha256_hex(&code)).bind(now()+600).execute(&mut *tx).await?.rows_affected()!=1 {
        return Err(ApiError::Conflict("backend already linked"))
    }
    admin::record(
        &mut tx,
        &owner,
        "host.enroll",
        &id,
        json!({"name":name,"role":b.role,"backend":backend}),
    )
    .await?;
    tx.commit().await?;
    Ok(Json(json!({"id":id,"code":code})))
}

async fn remove(
    State(s): State<AppState>,
    owner: Owner,
    Path(id): Path<String>,
    Json(b): Json<Confirmation>,
) -> ApiResult<Json<Value>> {
    confirm(&s, &owner.id, b.password).await?;
    let mut tx = s.db.begin_with("BEGIN IMMEDIATE").await?;
    if sqlx::query("DELETE FROM managed_hosts WHERE id=? AND NOT EXISTS(SELECT 1 FROM host_jobs WHERE host=? AND closed IS NULL)")
        .bind(&id).bind(&id).execute(&mut *tx).await?.rows_affected()!=1 {return Err(ApiError::Conflict("unknown host or maintenance in progress"))}
    admin::record(&mut tx, &owner, "host.remove", &id, json!({})).await?;
    tx.commit().await?;
    Ok(Json(json!({"ok":true})))
}

fn supported(from: &str, to: &str, part: &str) -> bool {
    match (from, to, part) {
        ("standalone", "primary", "all") => true,
        (a, b, _) if a != b => false,
        ("standalone", "standalone", "web" | "server" | "both" | "all")
        | ("edge" | "hybrid", _, "all") => true,
        // Writer upgrades are gated on independent backup/restore validation.
        ("primary", "primary", "web") => true,
        _ => false,
    }
}
fn commit(value: &str) -> bool {
    value.len() == 40 && value.bytes().all(|v| v.is_ascii_hexdigit())
}
#[derive(Deserialize)]
struct Schedule {
    id: String,
    host: String,
    source_role: String,
    target_role: String,
    source_rev: String,
    target_rev: String,
    component: String,
    password: String,
    reason: String,
}
async fn queue(
    State(s): State<AppState>,
    actor: PanelUser,
    Json(b): Json<Schedule>,
) -> ApiResult<Json<Value>> {
    if b.source_role != b.target_role {
        if actor.role != admin::Role::Owner {
            return Err(ApiError::Forbidden(
                "installation owner required for node role transitions",
            ));
        }
    } else if !actor.can_operate_host(&b.host) {
        return Err(ApiError::Forbidden("operator access to this host required"));
    }
    if uuid::Uuid::parse_str(&b.id).is_err()
        || !supported(&b.source_role, &b.target_role, &b.component)
        || !commit(&b.target_rev)
        || b.reason.trim().is_empty()
        || b.reason.len() > 250
    {
        return Err(ApiError::BadRequest(
            "unsupported transition, release or reason",
        ));
    }
    confirm(&s, &actor.id, b.password).await?;
    let mut tx = s.db.begin_with("BEGIN IMMEDIATE").await?;
    if let Some(old) = sqlx::query_as::<_, Job>("SELECT * FROM host_jobs WHERE id=?")
        .bind(&b.id)
        .fetch_optional(&mut *tx)
        .await?
    {
        if old.host != b.host
            || old.component != b.component
            || old.target_rev != b.target_rev
            || old.target_role != b.target_role
        {
            return Err(ApiError::Conflict("job ID already used"));
        }
        return Ok(Json(json!(old)));
    }
    let h: Host = sqlx::query_as("SELECT * FROM managed_hosts WHERE id=?")
        .bind(&b.host)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or(ApiError::NotFound)?;
    if h.seen < now() - 90
        || h.role != b.source_role
        || h.revision != b.source_rev
        || h.approved != b.target_rev
    {
        return Err(ApiError::Conflict(
            "offline host, role drift or unapproved revision",
        ));
    }
    s.config.media.backend(
        h.backend
            .as_deref()
            .ok_or(ApiError::BadRequest("missing backend"))?,
    )?;
    let job=sqlx::query_as::<_,Job>("INSERT OR IGNORE INTO host_jobs(id,host,actor,source_role,target_role,source_rev,target_rev,component,reason,status,created,changed)
        VALUES (?,?,?,?,?,?,?,?,?,'draining',?,?) RETURNING *")
        .bind(&b.id).bind(&b.host).bind(&actor.id).bind(b.source_role).bind(b.target_role).bind(b.source_rev).bind(b.target_rev).bind(b.component).bind(&b.reason).bind(now()).bind(now())
        .fetch_optional(&mut *tx).await?.ok_or(ApiError::Conflict("review the previous job first"))?;
    admin::record(
        &mut tx,
        &actor,
        "host.schedule",
        &b.host,
        json!({"job":job,"reason":b.reason}),
    )
    .await?;
    tx.commit().await?;
    Ok(Json(json!(job)))
}

#[derive(Deserialize)]
struct Review {
    password: String,
    status: String,
    reason: String,
}
async fn close(
    State(s): State<AppState>,
    actor: PanelUser,
    Path(id): Path<String>,
    Json(b): Json<Review>,
) -> ApiResult<Json<Value>> {
    if b.reason.trim().is_empty() || b.reason.len() > 250 {
        return Err(ApiError::BadRequest("enter a review note"));
    }
    let job_host: Option<(String, String)> =
        sqlx::query_as("SELECT host, status FROM host_jobs WHERE id=? AND closed IS NULL")
            .bind(&id)
            .fetch_optional(&s.db)
            .await?;
    let Some((host_id, pre_status)) = job_host else {
        return Err(ApiError::NotFound);
    };
    if pre_status == "running" {
        if actor.role != admin::Role::Owner {
            return Err(ApiError::Forbidden(
                "installation owner required to revoke an interrupted host",
            ));
        }
    } else if !actor.can_operate_host(&host_id) {
        return Err(ApiError::Forbidden("operator access to this host required"));
    }
    confirm(&s, &actor.id, b.password).await?;
    let mut tx = s.db.begin_with("BEGIN IMMEDIATE").await?;
    let job: Job = sqlx::query_as("SELECT * FROM host_jobs WHERE id=? AND closed IS NULL")
        .bind(&id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or(ApiError::NotFound)?;
    if job.status != b.status || (job.status == "running" && now() - job.changed < 7200) {
        return Err(ApiError::Conflict("job changed or is still running"));
    }
    if job.status == "running" {
        if actor.role != admin::Role::Owner {
            return Err(ApiError::Forbidden(
                "installation owner required to revoke an interrupted host",
            ));
        }
        // An interrupted agent must be stopped locally before this recovery action.
        sqlx::query("DELETE FROM managed_hosts WHERE id=?")
            .bind(&job.host)
            .execute(&mut *tx)
            .await?;
    }
    sqlx::query("UPDATE host_jobs SET closed=?,status=CASE status WHEN 'draining' THEN 'cancelled' WHEN 'running' THEN 'interrupted' ELSE status END WHERE id=?")
        .bind(now()).bind(&id).execute(&mut *tx).await?;
    admin::record(
        &mut tx,
        &actor,
        "host.release",
        &job.host,
        json!({"id":id,"status":job.status,"reason":b.reason}),
    )
    .await?;
    tx.commit().await?;
    Ok(Json(json!({"ok":true})))
}

#[derive(Deserialize, Serialize, Clone, Default)]
pub struct ServiceState {
    pub name: String,
    pub state: String,
}

#[derive(Deserialize, Serialize, Clone, Default)]
pub struct HybridTelemetry {
    pub mode: String,
    pub control: String,
    pub queued: i64,
    pub failed: i64,
    pub bytes: i64,
    pub failures: i64,
}

#[derive(Deserialize, Serialize, Clone, Default)]
pub struct ReplicaTelemetry {
    pub mode: String,
    pub epoch: i64,
    pub db_age_secs: Option<i64>,
    pub files_checked_at: Option<i64>,
}

#[derive(Deserialize, Serialize, Clone, Default)]
pub struct Telemetry {
    #[serde(default)]
    pub disk_free_bytes: u64,
    #[serde(default)]
    pub disk_total_bytes: u64,
    #[serde(default)]
    pub mem_avail_bytes: u64,
    #[serde(default)]
    pub mem_total_bytes: u64,
    #[serde(default)]
    pub load_1m: f64,
    #[serde(default)]
    pub services: Vec<ServiceState>,
    #[serde(default)]
    pub traffic_bytes: Option<u64>,
    #[serde(default)]
    pub hybrid: Option<HybridTelemetry>,
    #[serde(default)]
    pub replica: Option<ReplicaTelemetry>,
}

fn sanitize_telemetry(mut t: Telemetry) -> Telemetry {
    if !t.load_1m.is_finite() || t.load_1m < 0.0 {
        t.load_1m = 0.0;
    }
    t.services.truncate(16);
    for svc in &mut t.services {
        svc.name = svc.name.chars().take(32).collect();
        svc.state = svc.state.chars().take(32).collect();
    }
    if let Some(h) = &mut t.hybrid {
        h.mode = h.mode.chars().take(32).collect();
        h.control = h.control.chars().take(32).collect();
    }
    if let Some(r) = &mut t.replica {
        r.mode = r.mode.chars().take(32).collect();
    }
    t
}

pub fn current_month_utc(unix_secs: i64) -> String {
    let days = unix_secs.div_euclid(86_400) + 719_468;
    let era = days.div_euclid(146_097);
    let doe = (days - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if m <= 2 { y + 1 } else { y };
    format!("{year:04}-{m:02}")
}

#[derive(Deserialize)]
struct Heartbeat {
    role: String,
    revision: String,
    approved: String,
    key: Option<String>,
    report: Option<Report>,
    #[serde(default)]
    telemetry: Option<Telemetry>,
}
#[derive(Deserialize)]
struct Report {
    id: String,
    status: String,
}

async fn poll(
    State(s): State<AppState>,
    crate::auth::ClientIp(ip): crate::auth::ClientIp,
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(b): Json<Heartbeat>,
) -> ApiResult<Json<Value>> {
    let secret = headers
        .get("authorization")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .ok_or(ApiError::Unauthorized)?;
    if !commit(&b.revision) || (!b.approved.is_empty() && !commit(&b.approved)) {
        return Err(ApiError::BadRequest("invalid revision"));
    }
    let digest = sha256_hex(secret);
    // Reject unknown/unauthenticated agent probes on a read query before taking the SQLite writer lock.
    let known: Option<(String,)> =
        sqlx::query_as("SELECT id FROM managed_hosts WHERE id=? AND credential=?")
            .bind(&id)
            .bind(&digest)
            .fetch_optional(&s.db)
            .await?;
    if known.is_none() {
        s.auth_limiter.check(&format!("agent:{ip}"))?;
        return Err(ApiError::Unauthorized);
    }
    let mut tx = s.db.begin_with("BEGIN IMMEDIATE").await?;
    let host: Host = sqlx::query_as("SELECT * FROM managed_hosts WHERE id=? AND credential=?")
        .bind(&id)
        .bind(&digest)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or(ApiError::Unauthorized)?;
    if host.expires != 0 {
        let key = b
            .key
            .filter(|k| k.len() == 64 && k.bytes().all(|v| v.is_ascii_hexdigit()))
            .ok_or(ApiError::Unauthorized)?;
        if host.expires <= now() || b.role != host.role {
            return Err(ApiError::Forbidden("expired enrollment or wrong role"));
        }
        sqlx::query("UPDATE managed_hosts SET credential=?,expires=0 WHERE id=?")
            .bind(sha256_hex(&key))
            .bind(&id)
            .execute(&mut *tx)
            .await?;
    }
    let mut job =
        sqlx::query_as::<_, Job>("SELECT * FROM host_jobs WHERE host=? AND closed IS NULL")
            .bind(&id)
            .fetch_optional(&mut *tx)
            .await?;
    let mut dispatch = None;
    if let Some(j) = job.as_mut()
        && j.status == "running"
        && let Some(r) = &b.report
        && r.id == j.id
    {
        let status = match r.status.as_str() {
            "verified" if j.target_role == b.role && j.target_rev == b.revision => "verified",
            "disk" | "backup" | "health" | "preflight" | "install" | "interrupted" => {
                r.status.as_str()
            }
            _ => "failed",
        };
        sqlx::query("UPDATE host_jobs SET status=?,changed=? WHERE id=?")
            .bind(status)
            .bind(now())
            .bind(&j.id)
            .execute(&mut *tx)
            .await?;
        if status == "verified" {
            sqlx::query("UPDATE managed_hosts SET role=? WHERE id=?")
                .bind(&b.role)
                .bind(&id)
                .execute(&mut *tx)
                .await?;
        }
    } else if b.role != host.role {
        // Allow heartbeat/telemetry reporting during operator review of an open role-transition job
        // whose target_role matches the host's updated role (e.g., failed post-install health check).
        let transition_drift = job
            .as_ref()
            .is_some_and(|j| j.status != "draining" && j.target_role == b.role);
        if !transition_drift {
            return Err(ApiError::Conflict("unexpected role"));
        }
    }
    let ts = now();
    if let Some(raw_tel) = b.telemetry {
        let tel = sanitize_telemetry(raw_tel);
        let traffic = tel.traffic_bytes;
        let json_tel = serde_json::to_string(&tel).unwrap_or_else(|_| "{}".into());
        sqlx::query(
            "UPDATE managed_hosts SET revision=?,approved=?,seen=?,telemetry=?,telemetry_at=? WHERE id=?",
        )
        .bind(&b.revision)
        .bind(&b.approved)
        .bind(ts)
        .bind(json_tel)
        .bind(ts)
        .bind(&id)
        .execute(&mut *tx)
        .await?;
        if let Some(sample) = traffic
            && let Some(backend) = host.backend.as_deref()
            && backend != media::DEFAULT
        {
            let sample_i64 = sample.min(i64::MAX as u64) as i64;
            let month = current_month_utc(ts);
            let existing: Option<(String, i64, i64)> = sqlx::query_as(
                "SELECT period_month, accumulated_bytes, last_counter_bytes FROM regional_budgets WHERE backend=?",
            )
            .bind(backend)
            .fetch_optional(&mut *tx)
            .await?;
            match existing {
                None => {
                    sqlx::query(
                        "INSERT INTO regional_budgets(backend, period_month, accumulated_bytes, last_counter_bytes, updated_at)
                         VALUES (?,?,0,?,?)",
                    )
                    .bind(backend)
                    .bind(&month)
                    .bind(sample_i64)
                    .bind(ts)
                    .execute(&mut *tx)
                    .await?;
                }
                Some((period, acc, last)) => {
                    let next_acc = if period != month || (acc == 0 && last == 0) {
                        0
                    } else if sample_i64 >= last {
                        acc.saturating_add(sample_i64 - last)
                    } else {
                        // Host or container restarted; counter reset to zero.
                        acc.saturating_add(sample_i64)
                    };
                    sqlx::query(
                        "UPDATE regional_budgets SET period_month=?, accumulated_bytes=?, last_counter_bytes=?, updated_at=?
                         WHERE backend=?",
                    )
                    .bind(&month)
                    .bind(next_acc)
                    .bind(sample_i64)
                    .bind(ts)
                    .bind(backend)
                    .execute(&mut *tx)
                    .await?;
                }
            }
        }
    } else {
        sqlx::query("UPDATE managed_hosts SET revision=?,approved=?,seen=? WHERE id=?")
            .bind(&b.revision)
            .bind(&b.approved)
            .bind(ts)
            .bind(&id)
            .execute(&mut *tx)
            .await?;
    }
    if b.report.is_none()
        && let Some(j) = job
        && j.status == "draining"
        && j.source_role == b.role
        && j.source_rev == b.revision
        && j.target_rev == b.approved
        && now() - j.created < 3600
    {
        let count: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM voice_room_backends WHERE backend_id=?")
                .bind(&host.backend)
                .fetch_one(&mut *tx)
                .await?;
        if count == 0 || j.component == "web" {
            sqlx::query("UPDATE host_jobs SET status='running',changed=? WHERE id=?")
                .bind(now())
                .bind(&j.id)
                .execute(&mut *tx)
                .await?;
            let mut dispatched = j;
            dispatched.status = "running".into();
            dispatch = Some(dispatched);
        }
    }
    tx.commit().await?;
    Ok(Json(json!({"job":dispatch})))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        router,
        tests::{admin_login, call, register, test_state},
    };
    use axum::http::StatusCode;

    #[test]
    fn only_installer_supported_transitions() {
        for from in ["standalone", "primary", "replica", "edge", "hybrid"] {
            for to in ["standalone", "primary", "replica", "edge", "hybrid"] {
                if from != to {
                    assert_eq!(
                        supported(from, to, "all"),
                        from == "standalone" && to == "primary"
                    );
                }
                assert!(!supported(from, to, "exec"));
            }
        }
        assert!(!supported("replica", "replica", "all"));
        assert!(!supported("primary", "primary", "server"));
        assert!(!supported("edge", "edge", "web"));
        assert!(supported("edge", "edge", "all"));
    }

    #[tokio::test]
    async fn staged_operation_drains_dispatches_once_and_holds_for_review() {
        let s = test_state().await;
        let app = router(s.clone());
        let (chat, _) = register(&app, "agent_owner").await;
        let panel = admin_login(&app, "agent_owner").await;
        let (_, g) = call(
            &app,
            "POST",
            "/api/guilds",
            Some(&chat),
            json!({"name":"Hub"}),
        )
        .await;
        let cid: String =
            sqlx::query_scalar("SELECT id FROM channels WHERE guild_id=? AND kind='voice' LIMIT 1")
                .bind(g["id"].as_str())
                .fetch_one(&s.db)
                .await
                .unwrap();
        let info = json!({"name":"Machine","role":"standalone","password":"password123"});
        let hosts = "/api/admin/hosts";
        assert_eq!(
            call(&app, "POST", hosts, Some(&chat), info.clone()).await.0,
            StatusCode::UNAUTHORIZED
        );
        let (st, created) = call(&app, "POST", hosts, Some(&panel), info).await;
        assert_eq!(st, StatusCode::OK, "{created}");
        let id = created["id"].as_str().unwrap();
        let agent = format!("/api/agent/{id}");
        let key = "d".repeat(64);
        let revision = "a".repeat(40);
        let approved = "b".repeat(40);
        let mut beat =
            json!({"key":key,"role":"standalone","revision":revision,"approved":approved});
        let code = created["code"].as_str();
        assert_eq!(
            call(&app, "POST", &agent, code, beat.clone()).await.0,
            StatusCode::OK
        );
        assert_eq!(
            call(&app, "POST", &agent, code, beat.clone()).await.0,
            StatusCode::UNAUTHORIZED
        );
        let jobs = "/api/admin/jobs";
        let jid = new_id();
        let mut request = json!({"id":jid,"host":id,"source_role":"standalone","target_role":"primary","source_rev":revision,
            "target_rev":approved,"component":"web","reason":"upgrade","password":"password123"});
        assert_eq!(
            call(&app, "POST", jobs, Some(&panel), request.clone())
                .await
                .0,
            StatusCode::BAD_REQUEST
        );
        request["component"] = json!("all");
        s.config
            .media
            .assign(&s.db, &cid, true, None)
            .await
            .unwrap();
        for _ in 0..2 {
            let (st, job) = call(&app, "POST", jobs, Some(&panel), request.clone()).await;
            assert_eq!(st, StatusCode::OK, "{job}");
            assert_eq!(job["status"], "draining");
        }
        assert!(s.config.media.assign(&s.db, &cid, true, None).await.is_ok());
        assert_eq!(
            call(&app, "POST", &agent, Some(&key), beat.clone()).await.1,
            json!({"job":null})
        );
        sqlx::query("DELETE FROM voice_room_backends")
            .execute(&s.db)
            .await
            .unwrap();
        assert!(
            s.config
                .media
                .assign(&s.db, &cid, true, None)
                .await
                .is_err()
        );
        assert_eq!(
            call(&app, "POST", &agent, Some(&key), beat.clone()).await.1["job"]["id"],
            jid
        );
        assert_eq!(
            call(&app, "POST", &agent, Some(&key), beat.clone()).await.1,
            json!({"job":null})
        );
        beat["report"] = json!({"id":jid,"status":"verified"});
        beat["role"] = json!("primary");
        beat["revision"] = json!(approved);
        assert_eq!(
            call(&app, "POST", &agent, Some(&key), beat).await.0,
            StatusCode::OK
        );
        let (_, res) = call(&app, "GET", hosts, Some(&panel), Value::Null).await;
        assert_eq!(res["hosts"][0]["role"], "primary");
        assert_eq!(res["jobs"][0]["status"], "verified");
        assert!(!res.to_string().contains(&key));
        assert!(
            s.config
                .media
                .assign(&s.db, &cid, true, None)
                .await
                .is_err()
        );
        assert_eq!(
            call(
                &app,
                "POST",
                &format!("{jobs}/{jid}/close"),
                Some(&panel),
                json!({"status":"verified","password":"password123","reason":"checked audio"})
            )
            .await
            .0,
            StatusCode::OK
        );
        assert!(s.config.media.assign(&s.db, &cid, true, None).await.is_ok());
    }
}
