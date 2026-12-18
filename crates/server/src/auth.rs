use std::{
    collections::HashMap,
    net::SocketAddr,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use argon2::{
    Argon2,
    password_hash::{PasswordHasher, PasswordVerifier, phc::PasswordHash},
};
use axum::{
    extract::{ConnectInfo, FromRequestParts},
    http::request::Parts,
};
use jsonwebtoken::{DecodingKey, EncodingKey, Header, Validation, decode, encode};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::{AppState, error::ApiError};

#[derive(Serialize, Deserialize)]
struct Claims {
    sub: String,
    exp: usize,
    #[serde(default)]
    version: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    sid: Option<String>,
}

/// Hash password on the blocking pool so Argon2 CPU work never stalls async workers.
pub async fn hash_password(pw: String) -> Result<String, ApiError> {
    tokio::task::spawn_blocking(move || {
        Argon2::default()
            .hash_password(pw.as_bytes())
            .map(|h| h.to_string())
            .map_err(|e| ApiError::Internal(e.to_string()))
    })
    .await
    .map_err(|e| ApiError::Internal(e.to_string()))?
}

/// Verify password on the blocking pool so Argon2 CPU work never stalls async workers.
pub async fn verify_password(pw: String, hash: String) -> bool {
    tokio::task::spawn_blocking(move || {
        PasswordHash::new(&hash)
            .map(|h| Argon2::default().verify_password(pw.as_bytes(), &h).is_ok())
            .unwrap_or(false)
    })
    .await
    .unwrap_or(false)
}

pub async fn create_session(
    db: &sqlx::SqlitePool,
    user_id: &str,
    user_agent: Option<&str>,
) -> Result<String, ApiError> {
    let sid = crate::new_id();
    let ts = crate::now();
    let ua = user_agent
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(200).collect::<String>());
    sqlx::query(
        "INSERT INTO user_sessions (id, user_id, user_agent, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?)",
    )
    .bind(&sid)
    .bind(user_id)
    .bind(ua)
    .bind(ts)
    .bind(ts)
    .execute(db)
    .await?;
    Ok(sid)
}

#[allow(dead_code)]
pub fn issue_token(secret: &str, user_id: &str, version: i64) -> Result<String, ApiError> {
    issue_token_with_session(secret, user_id, version, None)
}

pub fn issue_token_with_session(
    secret: &str,
    user_id: &str,
    version: i64,
    sid: Option<&str>,
) -> Result<String, ApiError> {
    let exp = (crate::now() + 60 * 60 * 24 * 30) as usize;
    let key = EncodingKey::from_secret(secret.as_bytes())
        .map_err(|e| ApiError::Internal(e.to_string()))?;
    encode(
        &Header::default(),
        &Claims {
            sub: user_id.to_string(),
            exp,
            version,
            sid: sid.map(str::to_string),
        },
        &key,
    )
    .map_err(|e| ApiError::Internal(e.to_string()))
}

pub fn verify_token(secret: &str, token: &str) -> Option<(String, i64, Option<String>)> {
    let key = DecodingKey::from_secret(secret.as_bytes()).ok()?;
    decode::<Claims>(token, &key, &Validation::default())
        .ok()
        .map(|d| (d.claims.sub, d.claims.version, d.claims.sid))
}

/// SHA-256 hex digest for Bot tokens (`Authorization: Bot tbot_...`) and Webhook execution tokens.
pub fn hash_bot_token(raw: &str) -> String {
    sha256_hex(raw)
}

pub(crate) fn sha256_hex(raw: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(raw.as_bytes());
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(64);
    for b in digest {
        use std::fmt::Write as _;
        let _ = write!(&mut hex, "{b:02x}");
    }
    hex
}

pub async fn verify_bot_token(db: &sqlx::SqlitePool, raw_token: &str) -> Option<String> {
    let trimmed = raw_token.trim();
    if !trimmed.starts_with("tbot_") || trimmed.len() > 200 {
        return None;
    }
    let token_hash = hash_bot_token(trimmed);
    sqlx::query_scalar::<_, String>("SELECT id FROM users WHERE is_bot = 1 AND bot_token_hash = ?")
        .bind(&token_hash)
        .fetch_optional(db)
        .await
        .ok()
        .flatten()
}

/// Resolves either a human JWT (`Bearer <jwt>` or raw `<jwt>`) or a Bot token (`Bot tbot_...` or raw `tbot_...`).
pub async fn resolve_auth_credential(
    db: &sqlx::SqlitePool,
    jwt_secret: &str,
    raw: &str,
) -> Option<String> {
    resolve_auth_credential_with_session(db, jwt_secret, raw)
        .await
        .map(|(uid, _)| uid)
}

/// Resolves credentials and returns `(user_id, session_id)` so WebSockets can be bound to a session.
pub async fn resolve_auth_credential_with_session(
    db: &sqlx::SqlitePool,
    jwt_secret: &str,
    raw: &str,
) -> Option<(String, Option<String>)> {
    let t = raw.trim();
    if let Some(rest) = t.strip_prefix("Bot ").or_else(|| t.strip_prefix("bot ")) {
        return verify_bot_token(db, rest.trim()).await.map(|id| (id, None));
    }
    if t.starts_with("tbot_") {
        return verify_bot_token(db, t).await.map(|id| (id, None));
    }
    let jwt = t
        .strip_prefix("Bearer ")
        .or_else(|| t.strip_prefix("bearer "))
        .unwrap_or(t);
    let (id, version, sid) = verify_token(jwt_secret, jwt.trim())?;
    let user_id: String = sqlx::query_scalar(
        "SELECT id FROM users WHERE id = ? AND is_bot = 0 AND session_version = ?",
    )
    .bind(id)
    .bind(version)
    .fetch_optional(db)
    .await
    .ok()
    .flatten()?;
    if let Some(ref session_id) = sid {
        let active: Option<String> = sqlx::query_scalar(
            "SELECT id FROM user_sessions WHERE id = ? AND user_id = ? AND revoked_at IS NULL",
        )
        .bind(session_id)
        .bind(&user_id)
        .fetch_optional(db)
        .await
        .ok()
        .flatten();
        active?;
    }
    Some((user_id, sid))
}

const MAX_RATE_LIMIT_BUCKETS: usize = 16_384;

type RateLimitBuckets = HashMap<String, (Instant, u32)>;

/// Per-key fixed-window rate limiter for authentication endpoints.
#[derive(Clone)]
pub struct AuthRateLimiter {
    window: Duration,
    max_requests: u32,
    buckets: Arc<Mutex<(Instant, RateLimitBuckets)>>,
}

impl Default for AuthRateLimiter {
    fn default() -> Self {
        Self::new(Duration::from_secs(60), 20)
    }
}

impl AuthRateLimiter {
    pub fn new(window: Duration, max_requests: u32) -> Self {
        Self {
            window,
            max_requests,
            buckets: Arc::new(Mutex::new((Instant::now(), HashMap::new()))),
        }
    }

    pub fn check(&self, key: &str) -> Result<(), ApiError> {
        let now = Instant::now();
        let mut guard = self.buckets.lock().unwrap_or_else(|e| e.into_inner());
        let (last_prune, map) = &mut *guard;
        if map.len() > 1024
            && (now.duration_since(*last_prune) >= Duration::from_secs(5)
                || map.len() >= MAX_RATE_LIMIT_BUCKETS)
        {
            map.retain(|_, (start, _)| now.duration_since(*start) < self.window);
            *last_prune = now;
        }
        if !map.contains_key(key) && map.len() >= MAX_RATE_LIMIT_BUCKETS {
            return Err(ApiError::TooManyRequests(
                "too many authentication attempts, try again shortly",
            ));
        }
        let entry = map.entry(key.to_string()).or_insert((now, 0));
        if now.duration_since(entry.0) >= self.window {
            *entry = (now, 0);
        }
        if entry.1 >= self.max_requests {
            return Err(ApiError::TooManyRequests(
                "too many authentication attempts, try again shortly",
            ));
        }
        entry.1 += 1;
        Ok(())
    }
}

/// Client IP identifier for rate limiting.
/// Uses peer socket IP directly unless the immediate peer is a configured trusted reverse proxy,
/// in which case it selects the rightmost untrusted IP from `X-Forwarded-For`.
pub struct ClientIp(pub String);

impl FromRequestParts<AppState> for ClientIp {
    type Rejection = std::convert::Infallible;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        if let Some(ConnectInfo(addr)) = parts.extensions.get::<ConnectInfo<SocketAddr>>() {
            let peer_ip = addr.ip();
            let trusted = &state.config.trusted_proxies;
            if trusted.contains(&peer_ip)
                && let Some(xff) = parts
                    .headers
                    .get("x-forwarded-for")
                    .and_then(|v| v.to_str().ok())
            {
                for raw in xff.rsplit(',') {
                    let candidate = raw.trim();
                    if let Ok(ip) = candidate.parse::<std::net::IpAddr>()
                        && !trusted.contains(&ip)
                    {
                        return Ok(ClientIp(ip.to_string()));
                    }
                }
            }
            return Ok(ClientIp(peer_ip.to_string()));
        }
        Ok(ClientIp("local".to_string()))
    }
}

/// Authenticated user or bot extracted from `Authorization: Bearer <jwt>` or `Authorization: Bot <token>`.
pub struct AuthUser(pub String);

impl FromRequestParts<AppState> for AuthUser {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> Result<Self, ApiError> {
        if let Some(actor) = parts.extensions.get::<crate::hub_admin::Delegation>() {
            return Ok(AuthUser(actor.guild_owner.clone()));
        }
        let header = parts
            .headers
            .get("authorization")
            .and_then(|v| v.to_str().ok())
            .map(str::trim)
            .ok_or(ApiError::Unauthorized)?;
        if !header.starts_with("Bearer ")
            && !header.starts_with("bearer ")
            && !header.starts_with("Bot ")
            && !header.starts_with("bot ")
        {
            return Err(ApiError::Unauthorized);
        }
        resolve_auth_credential(&state.db, &state.config.jwt_secret, header)
            .await
            .map(AuthUser)
            .ok_or(ApiError::Unauthorized)
    }
}

/// Authenticated human session extracted from `Authorization: Bearer <jwt>`.
pub struct AuthSession {
    pub user_id: String,
    pub session_id: Option<String>,
}

impl FromRequestParts<AppState> for AuthSession {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> Result<Self, ApiError> {
        let header = parts
            .headers
            .get("authorization")
            .and_then(|v| v.to_str().ok())
            .map(str::trim)
            .ok_or(ApiError::Unauthorized)?;
        let jwt = header
            .strip_prefix("Bearer ")
            .or_else(|| header.strip_prefix("bearer "))
            .ok_or(ApiError::Unauthorized)?
            .trim();
        let (id, version, sid) =
            verify_token(&state.config.jwt_secret, jwt).ok_or(ApiError::Unauthorized)?;
        let user_id: String = sqlx::query_scalar(
            "SELECT id FROM users WHERE id = ? AND is_bot = 0 AND session_version = ?",
        )
        .bind(&id)
        .bind(version)
        .fetch_optional(&state.db)
        .await?
        .ok_or(ApiError::Unauthorized)?;
        if let Some(ref session_id) = sid {
            let active: Option<String> = sqlx::query_scalar(
                "SELECT id FROM user_sessions WHERE id = ? AND user_id = ? AND revoked_at IS NULL",
            )
            .bind(session_id)
            .bind(&user_id)
            .fetch_optional(&state.db)
            .await?;
            if active.is_none() {
                return Err(ApiError::Unauthorized);
            }
        }
        Ok(AuthSession {
            user_id,
            session_id: sid,
        })
    }
}
