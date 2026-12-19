//! Instance governance, Primary Hub Server role-based server-creation quotas,
//! anti-raid verification levels, ownership transfer, and per-user anti-spam rate limiting.
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use axum::{
    Json,
    extract::{Path, State},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::SqlitePool;

use crate::{
    AppState,
    auth::{AuthUser, verify_password},
    error::{ApiError, ApiResult},
    now,
    roles::{
        PERM_ADMINISTRATOR, PERM_MANAGE_MESSAGES, broadcast_guild_event, effective_permissions,
        has_perm, log_audit,
    },
};

// ---------- Per-user anti-spam action rate limiter ----------

#[derive(Clone, Default)]
pub struct ActionRateLimiter {
    buckets: Arc<Mutex<HashMap<String, (Instant, u32)>>>,
}

impl ActionRateLimiter {
    pub fn check(
        &self,
        scope: &str,
        user_id: &str,
        window: Duration,
        max_requests: u32,
        msg: &'static str,
    ) -> Result<(), ApiError> {
        let now = Instant::now();
        let key = format!("{scope}:{user_id}");
        let mut map = self.buckets.lock().unwrap_or_else(|e| e.into_inner());
        if map.len() > 2048 {
            map.retain(|_, (start, _)| now.duration_since(*start) < Duration::from_secs(120));
        }
        let entry = map.entry(key).or_insert((now, 0));
        if now.duration_since(entry.0) >= window {
            *entry = (now, 0);
        }
        if entry.1 >= max_requests {
            return Err(ApiError::TooManyRequests(msg));
        }
        entry.1 += 1;
        Ok(())
    }

    pub fn check_message(&self, user_id: &str) -> Result<(), ApiError> {
        self.check(
            "msg",
            user_id,
            Duration::from_secs(10),
            18,
            "you are sending messages too fast; slow down",
        )
    }

    pub fn check_upload(&self, user_id: &str) -> Result<(), ApiError> {
        self.check(
            "up",
            user_id,
            Duration::from_secs(60),
            15,
            "too many uploads in a short time; try again soon",
        )
    }

    pub fn check_create(&self, user_id: &str) -> Result<(), ApiError> {
        self.check(
            "create",
            user_id,
            Duration::from_secs(60),
            25,
            "too many creation requests; please wait a moment",
        )
    }
}

// ---------- Instance Settings & Server Creation Quota ----------

#[derive(Serialize, Clone)]
pub struct InstanceSettings {
    pub primary_guild_id: Option<String>,
    pub primary_guild_name: Option<String>,
    pub instance_owner_id: Option<String>,
    /// "open" | "closed"
    pub registration_mode: String,
    pub auto_join_primary: bool,
    pub max_channels_per_guild: i64,
    pub max_categories_per_guild: i64,
    pub max_roles_per_guild: i64,
    pub max_members_per_guild: i64,
    pub max_upload_mb: i64,
}

#[derive(sqlx::FromRow)]
struct SettingsRow {
    primary_guild_id: Option<String>,
    primary_guild_name: Option<String>,
    instance_owner_id: Option<String>,
    registration_mode: String,
    auto_join_primary: i64,
    max_channels_per_guild: i64,
    max_categories_per_guild: i64,
    max_roles_per_guild: i64,
    max_members_per_guild: i64,
    max_upload_mb: i64,
}

#[derive(Serialize, Clone)]
pub struct UserServerQuota {
    pub is_instance_admin: bool,
    pub primary_guild_id: Option<String>,
    pub primary_guild_name: Option<String>,
    /// -1 = unlimited, 0 = not allowed, >0 = max servers owned.
    pub max_owned_servers: i64,
    pub owned_servers_count: i64,
    pub can_create_servers: bool,
}

/// Ensure the singleton `app_settings` row has a valid Primary Hub Server and Instance Owner
/// when guilds/users already exist (e.g., upgrading an existing Tiscord database).
///
/// Operators can also override/bootstrap either via environment variables:
/// - `TISCORD_INSTANCE_OWNER` (username or user id)
/// - `TISCORD_PRIMARY_GUILD` (guild id or exact guild name)
pub async fn init_instance_settings(pool: &SqlitePool) -> Result<(), sqlx::Error> {
    sqlx::query("INSERT OR IGNORE INTO app_settings (id) VALUES (1)")
        .execute(pool)
        .await?;

    if let Ok(owner_hint) = std::env::var("TISCORD_INSTANCE_OWNER") {
        let hint = owner_hint.trim();
        if !hint.is_empty() {
            let found: Option<(String,)> = sqlx::query_as(
                "SELECT id FROM users WHERE is_bot = 0 AND (id = ? OR lower(username) = lower(?)) LIMIT 1",
            )
            .bind(hint)
            .bind(hint)
            .fetch_optional(pool)
            .await?;
            if let Some((uid,)) = found {
                sqlx::query("UPDATE app_settings SET instance_owner_id = ? WHERE id = 1")
                    .bind(&uid)
                    .execute(pool)
                    .await?;
            }
        }
    }

    if let Ok(guild_hint) = std::env::var("TISCORD_PRIMARY_GUILD") {
        let hint = guild_hint.trim();
        if !hint.is_empty() {
            let found: Option<(String, String)> = sqlx::query_as(
                "SELECT id, owner_id FROM guilds WHERE id = ? OR lower(name) = lower(?) ORDER BY created_at ASC LIMIT 1",
            )
            .bind(hint)
            .bind(hint)
            .fetch_optional(pool)
            .await?;
            if let Some((gid, owner_id)) = found {
                sqlx::query(
                    "UPDATE app_settings SET primary_guild_id = ?, instance_owner_id = COALESCE(instance_owner_id, ?) WHERE id = 1",
                )
                .bind(&gid)
                .bind(&owner_id)
                .execute(pool)
                .await?;
            }
        }
    }

    let (primary_gid, inst_owner): (Option<String>, Option<String>) =
        sqlx::query_as("SELECT primary_guild_id, instance_owner_id FROM app_settings WHERE id = 1")
            .fetch_one(pool)
            .await?;

    if primary_gid.is_none() {
        let first_guild: Option<(String, String)> = sqlx::query_as(
            "SELECT id, owner_id FROM guilds ORDER BY created_at ASC, rowid ASC LIMIT 1",
        )
        .fetch_optional(pool)
        .await?;
        if let Some((gid, owner_id)) = first_guild {
            let final_owner = inst_owner.clone().unwrap_or(owner_id);
            sqlx::query(
                "UPDATE app_settings SET primary_guild_id = ?, instance_owner_id = ? WHERE id = 1",
            )
            .bind(&gid)
            .bind(&final_owner)
            .execute(pool)
            .await?;
            return Ok(());
        }
    }

    if inst_owner.is_none() {
        let first_user: Option<(String,)> = sqlx::query_as(
            "SELECT id FROM users WHERE is_bot = 0 ORDER BY created_at ASC, rowid ASC LIMIT 1",
        )
        .fetch_optional(pool)
        .await?;
        if let Some((uid,)) = first_user {
            sqlx::query("UPDATE app_settings SET instance_owner_id = ? WHERE id = 1")
                .bind(&uid)
                .execute(pool)
                .await?;
        }
    }
    Ok(())
}

pub async fn load_instance_settings(s: &AppState) -> ApiResult<InstanceSettings> {
    read_settings(&s.db).await
}

async fn read_settings(
    executor: impl sqlx::Executor<'_, Database = sqlx::Sqlite>,
) -> ApiResult<InstanceSettings> {
    let row: SettingsRow = sqlx::query_as(
        "SELECT a.primary_guild_id, g.name AS primary_guild_name, a.instance_owner_id,
                a.registration_mode, a.auto_join_primary, a.max_channels_per_guild,
                a.max_categories_per_guild, a.max_roles_per_guild, a.max_members_per_guild,
                a.max_upload_mb
         FROM app_settings a
         LEFT JOIN guilds g ON g.id = a.primary_guild_id
         WHERE a.id = 1",
    )
    .fetch_one(executor)
    .await?;
    Ok(InstanceSettings {
        primary_guild_id: row.primary_guild_id,
        primary_guild_name: row.primary_guild_name,
        instance_owner_id: row.instance_owner_id,
        registration_mode: row.registration_mode,
        auto_join_primary: row.auto_join_primary != 0,
        max_channels_per_guild: row.max_channels_per_guild,
        max_categories_per_guild: row.max_categories_per_guild,
        max_roles_per_guild: row.max_roles_per_guild,
        max_members_per_guild: row.max_members_per_guild,
        max_upload_mb: row.max_upload_mb,
    })
}

/// Returns true if `user_id` is the Instance Owner or Owner/Administrator of the Primary Hub Server.
pub async fn is_instance_admin(s: &AppState, user_id: &str) -> ApiResult<bool> {
    let cfg = load_instance_settings(s).await?;
    if cfg.instance_owner_id.as_deref() == Some(user_id) {
        return Ok(true);
    }
    if let Some(ref pgid) = cfg.primary_guild_id
        && let Some(perms) = effective_permissions(s, pgid, user_id).await?
        && has_perm(perms, PERM_ADMINISTRATOR)
    {
        return Ok(true);
    }
    Ok(false)
}

/// Computes how many servers `user_id` is permitted to own based on their roles inside the Primary Hub Server.
pub async fn compute_user_quota(s: &AppState, user_id: &str) -> ApiResult<UserServerQuota> {
    let cfg = load_instance_settings(s).await?;
    let owned: i64 = sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM guilds WHERE owner_id = ?")
        .bind(user_id)
        .fetch_one(&s.db)
        .await?;

    let admin = is_instance_admin(s, user_id).await?;
    if admin {
        return Ok(UserServerQuota {
            is_instance_admin: true,
            primary_guild_id: cfg.primary_guild_id,
            primary_guild_name: cfg.primary_guild_name,
            max_owned_servers: -1,
            owned_servers_count: owned,
            can_create_servers: true,
        });
    }

    let Some(ref pgid) = cfg.primary_guild_id else {
        // Fresh instance with no Primary Server yet: allow first guild creation if no guilds exist.
        let total_guilds: i64 = sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM guilds")
            .fetch_one(&s.db)
            .await?;
        let quota = if total_guilds == 0 { -1 } else { 0 };
        return Ok(UserServerQuota {
            is_instance_admin: false,
            primary_guild_id: None,
            primary_guild_name: None,
            max_owned_servers: quota,
            owned_servers_count: owned,
            can_create_servers: quota == -1,
        });
    };

    // Must be a member of the Primary Hub Server to inherit role-based creation quotas.
    let member: Option<(String,)> =
        sqlx::query_as("SELECT role FROM guild_members WHERE guild_id = ? AND user_id = ?")
            .bind(pgid)
            .bind(user_id)
            .fetch_optional(&s.db)
            .await?;
    let Some((legacy_role,)) = member else {
        return Ok(UserServerQuota {
            is_instance_admin: false,
            primary_guild_id: cfg.primary_guild_id,
            primary_guild_name: cfg.primary_guild_name,
            max_owned_servers: 0,
            owned_servers_count: owned,
            can_create_servers: false,
        });
    };
    if legacy_role == "owner" || legacy_role == "admin" {
        return Ok(UserServerQuota {
            is_instance_admin: true,
            primary_guild_id: cfg.primary_guild_id,
            primary_guild_name: cfg.primary_guild_name,
            max_owned_servers: -1,
            owned_servers_count: owned,
            can_create_servers: true,
        });
    }

    let quotas: Vec<(i64,)> = sqlx::query_as(
        "SELECT max_owned_servers FROM guild_roles WHERE guild_id = ?1 AND is_default = 1
         UNION ALL
         SELECT r.max_owned_servers FROM member_roles mr
         JOIN guild_roles r ON r.id = mr.role_id
         WHERE mr.guild_id = ?1 AND mr.user_id = ?2",
    )
    .bind(pgid)
    .bind(user_id)
    .fetch_all(&s.db)
    .await?;

    let mut effective_max = 0i64;
    for (q,) in quotas {
        if q < 0 {
            effective_max = -1;
            break;
        }
        if q > effective_max {
            effective_max = q;
        }
    }

    let can_create = effective_max < 0 || owned < effective_max;
    Ok(UserServerQuota {
        is_instance_admin: false,
        primary_guild_id: cfg.primary_guild_id,
        primary_guild_name: cfg.primary_guild_name,
        max_owned_servers: effective_max,
        owned_servers_count: owned,
        can_create_servers: can_create,
    })
}

pub async fn require_can_create_server(s: &AppState, user_id: &str) -> ApiResult<()> {
    let q = compute_user_quota(s, user_id).await?;
    if q.can_create_servers {
        return Ok(());
    }
    if q.max_owned_servers == 0 {
        return Err(ApiError::Forbidden(
            "your role in the main server does not allow creating new servers",
        ));
    }
    Err(ApiError::Forbidden(
        "you have reached the maximum number of servers allowed by your role in the main server",
    ))
}

/// Atomic quota re-check executed inside a `BEGIN IMMEDIATE` transaction to prevent concurrent TOCTOU races.
pub async fn require_can_create_server_conn(
    conn: &mut sqlx::SqliteConnection,
    user_id: &str,
) -> ApiResult<()> {
    let cfg = read_settings(&mut *conn).await?;
    if cfg.instance_owner_id.as_deref() == Some(user_id) {
        return Ok(());
    }
    let owned: i64 = sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM guilds WHERE owner_id = ?")
        .bind(user_id)
        .fetch_one(&mut *conn)
        .await?;
    let Some(ref pgid) = cfg.primary_guild_id else {
        let total: i64 = sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM guilds")
            .fetch_one(&mut *conn)
            .await?;
        return if total == 0 {
            Ok(())
        } else {
            Err(ApiError::Forbidden(
                "you have reached the maximum number of servers allowed by your role in the main server",
            ))
        };
    };
    let member: Option<(String,)> =
        sqlx::query_as("SELECT role FROM guild_members WHERE guild_id = ? AND user_id = ?")
            .bind(pgid)
            .bind(user_id)
            .fetch_optional(&mut *conn)
            .await?;
    let Some((legacy_role,)) = member else {
        return Err(ApiError::Forbidden(
            "your role in the main server does not allow creating new servers",
        ));
    };
    if legacy_role == "owner" || legacy_role == "admin" {
        return Ok(());
    }
    let roles: Vec<(i64, i64)> = sqlx::query_as(
        "SELECT max_owned_servers, permissions FROM guild_roles WHERE guild_id = ?1 AND is_default = 1
         UNION ALL
         SELECT r.max_owned_servers, r.permissions FROM member_roles mr
         JOIN guild_roles r ON r.id = mr.role_id
         WHERE mr.guild_id = ?1 AND mr.user_id = ?2",
    )
    .bind(pgid)
    .bind(user_id)
    .fetch_all(&mut *conn)
    .await?;
    let mut effective_max = 0i64;
    for (q, p) in roles {
        if (p & crate::roles::PERM_ADMINISTRATOR) != 0 || q < 0 {
            return Ok(());
        }
        if q > effective_max {
            effective_max = q;
        }
    }
    if owned < effective_max {
        return Ok(());
    }
    if effective_max == 0 {
        Err(ApiError::Forbidden(
            "your role in the main server does not allow creating new servers",
        ))
    } else {
        Err(ApiError::Forbidden(
            "you have reached the maximum number of servers allowed by your role in the main server",
        ))
    }
}

/// Called right after creating a guild: if no Primary Hub Server is set yet, claim this one!
pub async fn maybe_claim_primary_guild(s: &AppState, guild_id: &str, owner_id: &str) {
    let _ = sqlx::query(
        "UPDATE app_settings
         SET primary_guild_id = COALESCE(primary_guild_id, ?1),
             instance_owner_id = COALESCE(instance_owner_id, ?2),
             updated_at = ?3
         WHERE id = 1 AND primary_guild_id IS NULL",
    )
    .bind(guild_id)
    .bind(owner_id)
    .bind(now())
    .execute(&s.db)
    .await;
}

/// Called on user registration: claim instance_owner if first user, seed the default
/// `Squad` Primary Hub Server on fresh deployments, and auto-join subsequent users to it.
pub async fn on_user_registered(s: &AppState, user_id: &str, username: &str) {
    let _ = sqlx::query(
        "UPDATE app_settings SET instance_owner_id = ?1 WHERE id = 1 AND instance_owner_id IS NULL",
    )
    .bind(user_id)
    .execute(&s.db)
    .await;

    if s.config.seed_default_guild {
        match crate::seed::seed_default_squad(s, user_id).await {
            Ok(Some(_)) => return,
            Ok(None) => {}
            Err(e) => tracing::warn!("failed to seed default Squad server: {e:?}"),
        }
    }

    let Ok(cfg) = load_instance_settings(s).await else {
        return;
    };
    if cfg.auto_join_primary
        && let Some(pgid) = cfg.primary_guild_id
    {
        let res = sqlx::query(
            "INSERT OR IGNORE INTO guild_members (guild_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)",
        )
        .bind(&pgid)
        .bind(user_id)
        .bind(now())
        .execute(&s.db)
        .await;
        if res.is_ok_and(|r| r.rows_affected() > 0) {
            broadcast_guild_event(
                s,
                &pgid,
                "guild.member_joined",
                &json!({ "guild_id": pgid, "user_id": user_id, "username": username }),
            )
            .await;
        }
    }
}

/// Enforces per-server anti-raid verification level before chatting (moderators bypass).
pub async fn check_verification_level(
    s: &AppState,
    guild_id: &str,
    user_id: &str,
    perms: i64,
) -> ApiResult<()> {
    if has_perm(perms, PERM_MANAGE_MESSAGES) {
        return Ok(());
    }
    let level: i64 =
        sqlx::query_scalar::<_, i64>("SELECT verification_level FROM guilds WHERE id = ?")
            .bind(guild_id)
            .fetch_optional(&s.db)
            .await?
            .unwrap_or(0);
    if level <= 0 {
        return Ok(());
    }
    let now_ts = now();
    if level >= 1 {
        let created_at: i64 =
            sqlx::query_scalar::<_, i64>("SELECT created_at FROM users WHERE id = ?")
                .bind(user_id)
                .fetch_one(&s.db)
                .await?;
        if now_ts - created_at < 300 {
            return Err(ApiError::Forbidden(
                "this server requires accounts to be at least 5 minutes old before chatting",
            ));
        }
    }
    if level >= 2 {
        let joined_at: Option<i64> = sqlx::query_scalar::<_, i64>(
            "SELECT joined_at FROM guild_members WHERE guild_id = ? AND user_id = ?",
        )
        .bind(guild_id)
        .bind(user_id)
        .fetch_optional(&s.db)
        .await?;
        if let Some(j) = joined_at
            && now_ts - j < 600
        {
            return Err(ApiError::Forbidden(
                "this server requires being a member for at least 10 minutes before chatting",
            ));
        }
    }
    Ok(())
}

// ---------- REST Handlers ----------

pub async fn get_instance_policy(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
) -> ApiResult<Json<Value>> {
    let settings = load_instance_settings(&s).await?;
    let quota = compute_user_quota(&s, &me).await?;
    Ok(Json(json!({
        "settings": {"max_upload_mb": settings.max_upload_mb},
        "quota": quota,
    })))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct UpdateInstancePolicyBody {
    primary_guild_id: Option<String>,
    registration_mode: Option<String>,
    auto_join_primary: Option<bool>,
    max_channels_per_guild: Option<i64>,
    max_categories_per_guild: Option<i64>,
    max_roles_per_guild: Option<i64>,
    max_members_per_guild: Option<i64>,
    max_upload_mb: Option<i64>,
}

pub async fn update_instance_policy(
    State(s): State<AppState>,
    actor: crate::admin::PanelUser,
    Json(b): Json<UpdateInstancePolicyBody>,
) -> ApiResult<Json<Value>> {
    if !actor.role.can_manage_policy() {
        return Err(ApiError::Forbidden("policy admin or owner role required"));
    }
    let _guard = s.hub_guard.write().await;
    let mut tx = s.db.begin_with("BEGIN IMMEDIATE").await?;
    let existing = read_settings(&mut *tx).await?;

    if b.primary_guild_id.is_some() && crate::admin::hub_locked() {
        return Err(ApiError::Conflict(
            "primary hub is managed by TISCORD_PRIMARY_GUILD",
        ));
    }
    if b.primary_guild_id.is_some()
        && b.primary_guild_id != existing.primary_guild_id
        && actor.role != crate::admin::Role::Owner
    {
        return Err(ApiError::Forbidden(
            "installation owner role required to change primary hub",
        ));
    }
    let primary_guild_id = b
        .primary_guild_id
        .or_else(|| existing.primary_guild_id.clone());
    if let Some(id) = &primary_guild_id
        && sqlx::query("SELECT id FROM guilds WHERE id=?")
            .bind(id)
            .fetch_optional(&mut *tx)
            .await?
            .is_none()
    {
        return Err(ApiError::BadRequest(
            "selected primary server does not exist",
        ));
    }

    let registration_mode = match b.registration_mode {
        Some(ref mode) => {
            let m = mode.trim().to_ascii_lowercase();
            if !matches!(m.as_str(), "open" | "closed") {
                return Err(ApiError::BadRequest(
                    "registration_mode must be 'open' or 'closed'",
                ));
            }
            m
        }
        None => existing.registration_mode.clone(),
    };

    let auto_join_primary = b.auto_join_primary.unwrap_or(existing.auto_join_primary);
    let max_channels = b
        .max_channels_per_guild
        .unwrap_or(existing.max_channels_per_guild);
    let max_categories = b
        .max_categories_per_guild
        .unwrap_or(existing.max_categories_per_guild);
    let max_roles = b
        .max_roles_per_guild
        .unwrap_or(existing.max_roles_per_guild);
    let max_members = b
        .max_members_per_guild
        .unwrap_or(existing.max_members_per_guild);
    let max_upload_mb = b.max_upload_mb.unwrap_or(existing.max_upload_mb);
    if !(5..=200).contains(&max_channels)
        || !(2..=50).contains(&max_categories)
        || !(5..=100).contains(&max_roles)
        || !(10..=10_000).contains(&max_members)
        || !(1..=50).contains(&max_upload_mb)
    {
        return Err(ApiError::BadRequest("policy limit out of range"));
    }

    sqlx::query(
        "UPDATE app_settings
         SET primary_guild_id = ?, registration_mode = ?, auto_join_primary = ?,
             max_channels_per_guild = ?, max_categories_per_guild = ?, max_roles_per_guild = ?,
             max_members_per_guild = ?, max_upload_mb = ?, updated_at = ?
         WHERE id = 1",
    )
    .bind(&primary_guild_id)
    .bind(&registration_mode)
    .bind(auto_join_primary as i64)
    .bind(max_channels)
    .bind(max_categories)
    .bind(max_roles)
    .bind(max_members)
    .bind(max_upload_mb)
    .bind(now())
    .execute(&mut *tx)
    .await?;
    crate::admin::record(
        &mut tx,
        &actor,
        "instance.policy",
        "instance",
        json!({
            "before": existing,
            "after": {"primary_guild_id":primary_guild_id,"registration_mode":registration_mode,
                "auto_join_primary":auto_join_primary,"max_channels_per_guild":max_channels,
                "max_categories_per_guild":max_categories,"max_roles_per_guild":max_roles,
                "max_members_per_guild":max_members,"max_upload_mb":max_upload_mb}
        }),
    )
    .await?;
    tx.commit().await?;
    if existing.primary_guild_id != primary_guild_id {
        for id in [existing.primary_guild_id, primary_guild_id]
            .into_iter()
            .flatten()
        {
            if let Ok(g) = crate::api::fetch_guild(&s, &id).await {
                let mut public = g.for_chat();
                public.invite_code.clear();
                broadcast_guild_event(&s, &id, "guild.updated", &public).await;
            }
        }
    }
    Ok(Json(json!({"ok":true})))
}

#[derive(Deserialize)]
pub struct TransferOwnershipBody {
    target_user_id: String,
    password: String,
}

pub async fn transfer_ownership(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path(guild_id): Path<String>,
    delegation: Option<axum::Extension<crate::hub_admin::Delegation>>,
    Json(b): Json<TransferOwnershipBody>,
) -> ApiResult<Json<crate::api::Guild>> {
    let owner: Option<(String,)> = sqlx::query_as("SELECT owner_id FROM guilds WHERE id = ?")
        .bind(&guild_id)
        .fetch_optional(&s.db)
        .await?;
    let (owner_id,) = owner.ok_or(ApiError::NotFound)?;
    if owner_id != me {
        return Err(ApiError::Forbidden(
            "only the server owner can transfer ownership",
        ));
    }
    if b.target_user_id == me {
        return Err(ApiError::BadRequest("you already own this server"));
    }

    let operator = if let Some(actor) = delegation {
        crate::operations::confirm(&s, &actor.operator, b.password).await?;
        actor.0.operator
    } else {
        s.auth_limiter.check(&format!("transfer:{me}"))?;
        let hash = sqlx::query_scalar("SELECT password_hash FROM users WHERE id = ?")
            .bind(&me)
            .fetch_one(&s.db)
            .await?;
        if b.password.len() > 128 || !verify_password(b.password, hash).await {
            return Err(ApiError::Forbidden("incorrect password"));
        }
        me.clone()
    };

    // A guild transfer never grants an installation or panel credential.
    let mut tx = s.db.begin_with("BEGIN IMMEDIATE").await?;
    let current_owner: Option<(String,)> =
        sqlx::query_as("SELECT owner_id FROM guilds WHERE id = ?")
            .bind(&guild_id)
            .fetch_optional(&mut *tx)
            .await?;
    if current_owner.as_ref().map(|(o,)| o.as_str()) != Some(me.as_str()) {
        return Err(ApiError::Forbidden(
            "only the server owner can transfer ownership",
        ));
    }
    let target_mem: Option<(i64,)> =
        sqlx::query_as("SELECT 1 FROM guild_members JOIN users ON users.id=user_id WHERE guild_id = ? AND user_id = ? AND is_bot=0")
            .bind(&guild_id)
            .bind(&b.target_user_id)
            .fetch_optional(&mut *tx)
            .await?;
    if target_mem.is_none() {
        return Err(ApiError::BadRequest(
            "new owner must be a member of this server",
        ));
    }
    sqlx::query("UPDATE guilds SET owner_id = ? WHERE id = ?")
        .bind(&b.target_user_id)
        .bind(&guild_id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("UPDATE guild_members SET role = 'admin' WHERE guild_id = ? AND user_id = ?")
        .bind(&guild_id)
        .bind(&me)
        .execute(&mut *tx)
        .await?;
    let updated =
        sqlx::query("UPDATE guild_members SET role = 'owner' WHERE guild_id = ? AND user_id = ?")
            .bind(&guild_id)
            .bind(&b.target_user_id)
            .execute(&mut *tx)
            .await?;
    if updated.rows_affected() != 1 {
        return Err(ApiError::BadRequest(
            "new owner must be a member of this server",
        ));
    }
    tx.commit().await?;

    let g = crate::api::fetch_guild(&s, &guild_id).await?;
    log_audit(
        &s,
        &guild_id,
        &operator,
        "guild.ownership_transferred",
        Some(&b.target_user_id),
        &g.name,
    )
    .await;
    broadcast_guild_event(&s, &guild_id, "guild.updated", &g.clone().for_broadcast()).await;
    broadcast_guild_event(
        &s,
        &guild_id,
        "guild.roles_updated",
        &json!({ "guild_id": guild_id }),
    )
    .await;
    Ok(Json(g))
}
