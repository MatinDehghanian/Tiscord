//! Primary-side trust for media peers. Administrative operations are local only.
use crate::{
    AppState,
    error::{ApiError, ApiResult},
    media, now,
};
use axum::{Json, extract::State};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::SqlitePool;
use std::{fs, io::Write, path::Path, sync::Arc};
use tiscord_crypto::{
    IdentityKeypair, b64u_decode, b64u_encode, ed25519_sign, ed25519_verify_strict,
    generate_identity_keypair, identity_from_seed, random_bytes, sha256,
};

type ResultBox<T> = Result<T, Box<dyn std::error::Error>>;
const SCOPE: &str = "guild_voice";
const VERSION: u16 = 1;

pub async fn authority(db: &SqlitePool, path: &Path) -> ResultBox<Arc<IdentityKeypair>> {
    let mut tx = db.begin_with("BEGIN IMMEDIATE").await?;
    let pin: Option<String> =
        sqlx::query_scalar("SELECT peer_authority FROM app_settings WHERE id=1")
            .fetch_one(&mut *tx)
            .await?;
    if pin.is_none() && !path.try_exists()? {
        let key = generate_identity_keypair()?;
        let mut options = fs::OpenOptions::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options.write(true).create_new(true).open(path)?;
        file.write_all(key.secret_b64.as_bytes())?;
        file.sync_all()?;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if fs::metadata(path)?.permissions().mode() & 0o077 != 0 {
            return Err("peer authority key must be owner-only".into());
        }
    }
    let seed = b64u_decode(fs::read_to_string(path)?.trim())?;
    let key = identity_from_seed(&seed.try_into().map_err(|_| "invalid authority key")?)?;
    if pin.is_some_and(|p| p != key.public_b64) {
        return Err("peer authority key differs from the stored pin".into());
    }
    sqlx::query("UPDATE app_settings SET peer_authority=? WHERE id=1")
        .bind(&key.public_b64)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Arc::new(key))
}

fn digest(value: &str) -> String {
    b64u_encode(&sha256(value.as_bytes()))
}

pub async fn command(
    db: &SqlitePool,
    registry: &media::Registry,
    args: &[String],
) -> ResultBox<Value> {
    let mut tx = db.begin_with("BEGIN IMMEDIATE").await?;
    let (community, primary, pin): (String, String, Option<String>) =
        sqlx::query_as("SELECT community_id,node_id,peer_authority FROM app_settings WHERE id=1")
            .fetch_one(&mut *tx)
            .await?;
    let result = match args {
        [op, backend, node, key] if op == "invite" => {
            let authority = pin.ok_or("enable TISCORD_PEER_KEY_FILE and restart first")?;
            let endpoint = &registry
                .backend(backend)
                .map_err(|_| "unknown backend")?
                .public_url;
            if backend == media::DEFAULT
                || uuid::Uuid::parse_str(node)?.to_string() != *node
                || node == &primary
                || key.trim() != key
                || key == &authority
                || b64u_decode(key)?.len() != 32
            {
                return Err("invalid peer identity or backend".into());
            }
            let busy: bool = sqlx::query_scalar(
                "SELECT EXISTS(SELECT 1 FROM media_peers WHERE
                (backend=?1 AND revoked IS NULL) OR (node=?2 AND backend<>?1))
                OR EXISTS(SELECT 1 FROM peer_keys WHERE public_key=?3)",
            )
            .bind(backend)
            .bind(node)
            .bind(key)
            .fetch_one(&mut *tx)
            .await?;
            if busy {
                return Err("active binding or previously used key".into());
            }
            let token = b64u_encode(&random_bytes::<32>()?);
            let expires = now() + 600;
            sqlx::query("DELETE FROM peer_invites WHERE expires<=? OR backend=?")
                .bind(now())
                .bind(backend)
                .execute(&mut *tx)
                .await?;
            sqlx::query("INSERT INTO peer_invites(backend,node,public_key,endpoint,digest,expires) VALUES (?,?,?,?,?,?)")
                .bind(backend).bind(node).bind(key).bind(endpoint).bind(digest(&token)).bind(expires).execute(&mut *tx).await?;
            json!({"community":community,"primary":primary,"authority":authority,"node":node,
                "backend":backend,"key":key,"endpoint":endpoint,"expires":expires,"token":token})
        }
        [op, backend, channel, voice, user, public] if op == "hybrid-grant" => {
            registry.backend(backend).map_err(|_| "unknown backend")?;
            crate::hybrid::grant(&mut tx,backend,channel,voice,user,public).await?
        }
        [op, device] if op == "hybrid-revoke" => {
            let removed=sqlx::query("DELETE FROM hybrid_devices WHERE id=?")
                .bind(device).execute(&mut *tx).await?;
            json!({"removed":removed.rows_affected()})
        }
        [op, backend] if op == "hybrid-disable" => {
            let removed=sqlx::query("DELETE FROM hybrid_rooms WHERE backend=?")
                .bind(backend).execute(&mut *tx).await?;
            json!({"removed":removed.rows_affected()})
        }
        [op, backend, channel] if op == "sync-grant" => {
            registry.backend(backend).map_err(|_| "unknown backend")?;
            crate::channel_sync::grant(&mut tx,backend,channel).await?
        }
        [op, backend] if op == "sync-revoke" => {
            let removed=sqlx::query("DELETE FROM sync_streams WHERE backend=?")
                .bind(backend).execute(&mut *tx).await?;
            json!({"removed":removed.rows_affected()})
        }
        [op, backend] if op == "revoke" => {
            let pending = sqlx::query("DELETE FROM peer_invites WHERE backend=?")
                .bind(backend)
                .execute(&mut *tx)
                .await?;
            let active =
                sqlx::query("UPDATE media_peers SET revoked=? WHERE backend=? AND revoked IS NULL")
                    .bind(now())
                    .bind(backend)
                    .execute(&mut *tx)
                    .await?;
            let released = sqlx::query("DELETE FROM voice_room_backends WHERE backend_id=?")
                .bind(backend)
                .execute(&mut *tx)
                .await?;
            json!({"backend":backend,"cancelled":pending.rows_affected(),"revoked":active.rows_affected(),"released_rooms":released.rows_affected()})
        }
        [op] if op == "list" => {
            type PeerRow = (String, String, String, i64, i64, Option<i64>);
            let rows: Vec<PeerRow> = sqlx::query_as(
                "SELECT backend,node,public_key,protocol,updated,revoked FROM media_peers ORDER BY backend"
            ).fetch_all(&mut *tx).await?;
            let peers=rows.into_iter().map(|(backend,node,key,protocol,updated,revoked)|
                json!({"backend":backend,"node":node,"key":key,"protocol":protocol,"updated":updated,"revoked":revoked}))
                .collect::<Vec<_>>();
            let streams:Vec<(String,String,String,i64,bool)>=sqlx::query_as(
                "SELECT backend,channel,stream,seq,closed FROM sync_streams ORDER BY backend"
            ).fetch_all(&mut *tx).await?;
            let streams=streams.into_iter().map(|(backend,channel,stream,seq,closed)|
                json!({"backend":backend,"channel":channel,"stream":stream,"seq":seq,"closed":closed}))
                .collect::<Vec<_>>();
            let devices:Vec<(String,String,String)>=sqlx::query_as(
                "SELECT backend,id,user_id FROM hybrid_devices ORDER BY backend"
            ).fetch_all(&mut *tx).await?;
            json!({"community":community,"primary":primary,"authority":pin,"peers":peers,"streams":streams,"hybrid":devices})
        }
        _ => return Err("peer invite BACKEND NODE PUBLIC_KEY | list | revoke BACKEND | sync-grant BACKEND CHANNEL | sync-revoke BACKEND | hybrid-grant BACKEND CHANNEL VOICE|- USER PUBLIC_KEY | hybrid-revoke DEVICE | hybrid-disable BACKEND".into()),
    };
    tx.commit().await?;
    Ok(result)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Envelope {
    payload: String,
    signature: String,
    proof: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    op: String,
    community: String,
    primary: String,
    backend: String,
    endpoint: String,
    node: String,
    key: String,
    versions: Vec<u16>,
    capabilities: Vec<String>,
    issued: i64,
    nonce: String,
    token: Option<String>,
    next: Option<String>,
    stream: Option<String>,
    pull: Option<crate::channel_sync::Pull>,
    hybrid: Option<crate::hybrid::Request>,
}

pub async fn exchange(
    State(s): State<AppState>,
    crate::auth::ClientIp(ip): crate::auth::ClientIp,
    Json(body): Json<Envelope>,
) -> ApiResult<Json<Value>> {
    let authority = s.authority.as_ref().ok_or(ApiError::NotFound)?;
    if body.payload.trim() != body.payload {
        s.auth_limiter.check(&format!("peer:{ip}"))?;
        return Err(ApiError::Unauthorized);
    }
    let raw = b64u_decode(&body.payload).map_err(|_| ApiError::Unauthorized)?;
    let r: Request = serde_json::from_slice(&raw).map_err(|_| ApiError::Unauthorized)?;
    let timestamp = now();
    if r.issued.abs_diff(timestamp) > 60 || r.nonce.len() != 32 || r.key == authority.public_b64 {
        s.auth_limiter.check(&format!("peer:{ip}"))?;
        return Err(ApiError::Unauthorized);
    }
    // A public sender can generate arbitrary keys. Filter unknown keys before
    // doing signature work or competing for SQLite's single writer slot.
    let known: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM peer_invites WHERE public_key=?1 AND backend=?2 AND expires>?3)
        OR EXISTS(SELECT 1 FROM media_peers WHERE public_key=?1 AND backend=?2 AND revoked IS NULL)")
        .bind(&r.key).bind(&r.backend).bind(timestamp).fetch_one(&s.db).await?;
    if !known {
        s.auth_limiter.check(&format!("peer:{ip}"))?;
        return Err(ApiError::Unauthorized);
    }
    s.action_limiter.check(
        "peer-exchange",
        &r.backend,
        std::time::Duration::from_secs(10),
        120,
        "too many peer exchange requests",
    )?;
    let message = format!("tiscord-peer-request-v1\n{}", body.payload);
    if ed25519_verify_strict(&r.key, message.as_bytes(), &body.signature).is_err() {
        s.auth_limiter.check(&format!("peer:{ip}"))?;
        return Err(ApiError::Unauthorized);
    }
    if !r.versions.contains(&VERSION) {
        return Err(ApiError::Conflict("unsupported peer protocol"));
    }
    let syncing = r.op == "sync";
    let hybrid = r.op == "hybrid";
    let scope = if hybrid {
        "hybrid_v1"
    } else if syncing {
        crate::channel_sync::SCOPE
    } else {
        SCOPE
    };
    if hybrid != r.hybrid.is_some()
        || syncing != r.pull.is_some()
        || syncing != r.stream.is_some()
        || r.capabilities != [scope]
        || r.backend == media::DEFAULT
        || s.config.media.backend(&r.backend)?.public_url != r.endpoint
    {
        return Err(ApiError::Forbidden("unsupported peer scope"));
    }
    let key = match r.op.as_str() {
        "rotate" if r.token.is_none() => {
            let next = r.next.as_ref().ok_or(ApiError::Unauthorized)?;
            if next == &authority.public_b64 {
                return Err(ApiError::Unauthorized);
            }
            ed25519_verify_strict(
                next,
                format!("tiscord-peer-rotation-v1\n{}", body.payload).as_bytes(),
                body.proof.as_deref().ok_or(ApiError::Unauthorized)?,
            )
            .map_err(|_| ApiError::Unauthorized)?;
            next
        }
        "hybrid" | "sync" | "check" | "enroll"
            if r.next.is_none()
                && body.proof.is_none()
                && (r.op == "enroll") == r.token.is_some() =>
        {
            &r.key
        }
        _ => return Err(ApiError::Forbidden("unsupported peer operation")),
    };
    let mut tx = s.db.begin_with("BEGIN IMMEDIATE").await?;
    let matches: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM app_settings WHERE id=1 AND community_id=? AND node_id=? AND peer_authority=?)")
        .bind(&r.community).bind(&r.primary).bind(&authority.public_b64).fetch_one(&mut *tx).await?;
    if !matches {
        return Err(ApiError::Unauthorized);
    }
    if let Some(token) = r.token {
        let used = sqlx::query("DELETE FROM peer_invites WHERE backend=? AND node=? AND public_key=? AND endpoint=? AND digest=? AND expires>?")
            .bind(&r.backend).bind(&r.node).bind(&r.key).bind(&r.endpoint).bind(digest(&token)).bind(now()).execute(&mut *tx).await?;
        if used.rows_affected() != 1 {
            return Err(ApiError::Unauthorized);
        }
        let inserted = sqlx::query("INSERT INTO media_peers(backend,node,public_key,endpoint,protocol,updated) VALUES(?,?,?,?,?,?)
            ON CONFLICT(backend) DO UPDATE SET node=excluded.node,public_key=excluded.public_key,endpoint=excluded.endpoint,
            protocol=excluded.protocol,updated=excluded.updated,revoked=NULL WHERE media_peers.revoked IS NOT NULL")
            .bind(&r.backend).bind(&r.node).bind(key).bind(&r.endpoint).bind(i64::from(VERSION)).bind(timestamp).execute(&mut *tx).await?;
        if inserted.rows_affected() != 1 {
            return Err(ApiError::Conflict("peer already active"));
        }
    } else {
        let active = sqlx::query("UPDATE media_peers SET public_key=?,updated=? WHERE backend=? AND node=? AND public_key=? AND endpoint=? AND protocol=? AND revoked IS NULL")
            .bind(key).bind(timestamp).bind(&r.backend).bind(&r.node).bind(&r.key).bind(&r.endpoint).bind(i64::from(VERSION)).execute(&mut *tx).await?;
        if active.rows_affected() != 1 {
            return Err(ApiError::Unauthorized);
        }
    }
    if matches!(r.op.as_str(), "enroll" | "rotate") {
        let added = sqlx::query("INSERT OR IGNORE INTO peer_keys(public_key) VALUES(?)")
            .bind(key)
            .execute(&mut *tx)
            .await?;
        if added.rows_affected() != 1 {
            return Err(ApiError::Conflict("peer key already used"));
        }
    }
    let tx_now = now();
    if r.issued.abs_diff(tx_now) > 60 {
        return Err(ApiError::Unauthorized);
    }
    sqlx::query("DELETE FROM peer_requests WHERE expires<?")
        .bind(tx_now)
        .execute(&mut *tx)
        .await?;
    let request = digest(&body.payload);
    let fresh = sqlx::query("INSERT OR IGNORE INTO peer_requests(digest,expires) VALUES(?,?)")
        .bind(&request)
        .bind(r.issued + 120)
        .execute(&mut *tx)
        .await?;
    if fresh.rows_affected() != 1 {
        return Err(ApiError::Conflict("duplicate peer request"));
    }
    tx.commit().await?;
    let mut receipt = json!({"community":r.community,"primary":r.primary,"node":r.node,
        "backend":r.backend,"endpoint":r.endpoint,"key":key,"request":request,"protocol":VERSION,
        "capabilities":[scope],"issued":timestamp,"expires":timestamp+60});
    if let (Some(stream), Some(pull)) = (r.stream, r.pull) {
        receipt["page"] =
            crate::channel_sync::read(&s, &r.backend, &r.node, key, &stream, pull).await?;
        receipt["stream"] = json!(stream);
    }
    if let Some(hybrid) = r.hybrid {
        receipt["hybrid"] = crate::hybrid::handle(&s, &r.backend, key, hybrid).await?;
    }
    let payload = b64u_encode(receipt.to_string().as_bytes());
    let signature = ed25519_sign(
        &authority.secret_b64,
        format!("tiscord-peer-response-v1\n{payload}").as_bytes(),
    )
    .map_err(|_| ApiError::Internal("peer signing failed".into()))?;
    Ok(Json(json!({"payload":payload,"signature":signature})))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        new_id, router,
        tests::{call, test_state},
    };
    use axum::http::StatusCode;

    fn signed(request: &Value, secret: &str) -> Value {
        let payload = b64u_encode(request.to_string().as_bytes());
        let signature = ed25519_sign(
            secret,
            format!("tiscord-peer-request-v1\n{payload}").as_bytes(),
        )
        .unwrap();
        json!({"payload":payload,"signature":signature})
    }

    #[tokio::test]
    async fn scoped_enrollment_and_key_lifecycle() {
        let mut s = test_state().await;
        let dir = std::env::temp_dir().join(new_id());
        fs::create_dir(&dir).unwrap();
        let authority_path = dir.join("authority");
        let primary = authority(&s.db, &authority_path).await.unwrap();
        assert_eq!(
            authority(&s.db, &authority_path).await.unwrap().public_b64,
            primary.public_b64
        );
        s.authority = Some(primary.clone());
        let endpoint = "wss://edge.example.org";
        fs::write(
            dir.join("edge.env"),
            format!(
                "LIVEKIT_API_KEY=testedge\nLIVEKIT_API_SECRET={}\n",
                new_id()
            ),
        )
        .unwrap();
        let registry = dir.join("registry.json");
        fs::write(
            &registry,
            json!([{"id":"test","region":"test","public_url":endpoint,
            "control_url":"https://control.example.org","credential_ref":"edge","status":"active",
            "capabilities":["guild_voice"],"max_rooms":2}])
            .to_string(),
        )
        .unwrap();
        s.config.media.load(&registry).unwrap();
        let app = router(s.clone());
        let edge = generate_identity_keypair().unwrap();
        let next = generate_identity_keypair().unwrap();
        let node = new_id();
        let args = [
            "invite".into(),
            "test".into(),
            node.clone(),
            edge.public_b64.clone(),
        ];
        let invite = command(&s.db, &s.config.media, &args).await.unwrap();
        assert_ne!(invite["community"], invite["primary"]);
        let mut req = json!({"op":"enroll","node":node,"primary":invite["primary"],"community":invite["community"],
            "key":edge.public_b64,"endpoint":endpoint,"backend":"test","token":invite["token"],
            "nonce":"a".repeat(32),"issued":now(),"versions":[2,1],"capabilities":["guild_voice"]});
        let send = |body| call(&app, "POST", "/api/peers/exchange", None, body);
        let sign = |r: &Value| signed(r, &edge.secret_b64);
        assert_eq!(
            send(signed(&req, &next.secret_b64)).await.0,
            StatusCode::UNAUTHORIZED
        );
        for (field, bad, status) in [
            ("issued", json!(now() - 120), StatusCode::UNAUTHORIZED),
            ("community", json!(new_id()), StatusCode::UNAUTHORIZED),
            ("token", json!(new_id()), StatusCode::UNAUTHORIZED),
            ("versions", json!([2]), StatusCode::CONFLICT),
            ("capabilities", json!(["sync"]), StatusCode::FORBIDDEN),
        ] {
            let mut altered = req.clone();
            altered[field] = bad;
            assert_eq!(send(sign(&altered)).await.0, status);
        }
        sqlx::query("UPDATE peer_invites SET expires=0")
            .execute(&s.db)
            .await
            .unwrap();
        assert_eq!(send(sign(&req)).await.0, StatusCode::UNAUTHORIZED);
        req["token"] = command(&s.db, &s.config.media, &args).await.unwrap()["token"].clone();
        let (a, b) = tokio::join!(send(sign(&req)), send(sign(&req)));
        let (ok, duplicate) = if a.0 == StatusCode::OK {
            (a, b)
        } else {
            (b, a)
        };
        assert_eq!(ok.0, StatusCode::OK);
        assert_eq!(duplicate.0, StatusCode::UNAUTHORIZED);
        let payload = ok.1["payload"].as_str().unwrap();
        ed25519_verify_strict(
            &primary.public_b64,
            format!("tiscord-peer-response-v1\n{payload}").as_bytes(),
            ok.1["signature"].as_str().unwrap(),
        )
        .unwrap();
        let receipt: Value = serde_json::from_slice(&b64u_decode(payload).unwrap()).unwrap();
        assert_eq!(receipt["protocol"], 1);
        req.as_object_mut().unwrap().remove("token");
        req["op"] = json!("check");
        assert_eq!(send(sign(&req)).await.0, StatusCode::OK);
        assert_eq!(send(sign(&req)).await.0, StatusCode::CONFLICT);
        let mut rotate = req.clone();
        rotate["op"] = json!("rotate");
        rotate["next"] = json!(next.public_b64);
        let mut body = sign(&rotate);
        assert_eq!(send(body.clone()).await.0, StatusCode::UNAUTHORIZED);
        let proof = format!(
            "tiscord-peer-rotation-v1\n{}",
            body["payload"].as_str().unwrap()
        );
        body["proof"] = json!(ed25519_sign(&next.secret_b64, proof.as_bytes()).unwrap());
        assert_eq!(send(body).await.0, StatusCode::OK);
        req["nonce"] = json!("b".repeat(32));
        assert_eq!(send(sign(&req)).await.0, StatusCode::UNAUTHORIZED);
        req["key"] = json!(next.public_b64);
        assert_eq!(send(signed(&req, &next.secret_b64)).await.0, StatusCode::OK);
        command(&s.db, &s.config.media, &["revoke".into(), "test".into()])
            .await
            .unwrap();
        assert_eq!(
            send(signed(&req, &next.secret_b64)).await.0,
            StatusCode::UNAUTHORIZED
        );
        assert!(command(&s.db, &s.config.media, &args).await.is_err());
        fs::write(&authority_path, &next.secret_b64).unwrap();
        assert!(authority(&s.db, &authority_path).await.is_err());
        fs::remove_dir_all(dir).unwrap();
    }
}
