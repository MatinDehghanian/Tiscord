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

pub fn issue_token(secret: &str, user_id: &str, version: i64) -> Result<String, ApiError> {
    let exp = (crate::now() + 60 * 60 * 24 * 30) as usize;
    let key = EncodingKey::from_secret(secret.as_bytes()).map_err(|e| ApiError::Internal(e.to_string()))?;
    encode(&Header::default(), &Claims { sub: user_id.to_string(), exp, version }, &key)
        .map_err(|e| ApiError::Internal(e.to_string()))
}

pub fn verify_token(secret: &str, token: &str) -> Option<(String, i64)> {
    let key = DecodingKey::from_secret(secret.as_bytes()).ok()?;
    decode::<Claims>(token, &key, &Validation::default()).ok().map(|d| (d.claims.sub, d.claims.version))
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
    let t = raw.trim();
    if let Some(rest) = t.strip_prefix("Bot ").or_else(|| t.strip_prefix("bot ")) {
        return verify_bot_token(db, rest.trim()).await;
    }
    if t.starts_with("tbot_") {
        return verify_bot_token(db, t).await;
    }
    let jwt = t.strip_prefix("Bearer ").or_else(|| t.strip_prefix("bearer ")).unwrap_or(t);
    let (id, version) = verify_token(jwt_secret, jwt.trim())?;
    sqlx::query_scalar("SELECT id FROM users WHERE id = ? AND is_bot = 0 AND session_version = ?")
        .bind(id).bind(version).fetch_optional(db).await.ok().flatten()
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
        Self { window, max_requests, buckets: Arc::new(Mutex::new((Instant::now(), HashMap::new()))) }
    }

    pub fn check(&self, key: &str) -> Result<(), ApiError> {
        let now = Instant::now();
        let mut guard = self.buckets.lock().unwrap_or_else(|e| e.into_inner());
        let (last_prune, map) = &mut *guard;
        if map.len() > 1024 && (now.duration_since(*last_prune) >= Duration::from_secs(5) || map.len() >= MAX_RATE_LIMIT_BUCKETS) {
            map.retain(|_, (start, _)| now.duration_since(*start) < self.window);
            *last_prune = now;
        }
        if !map.contains_key(key) && map.len() >= MAX_RATE_LIMIT_BUCKETS {
            return Err(ApiError::TooManyRequests("too many authentication attempts, try again shortly"));
        }
        let entry = map.entry(key.to_string()).or_insert((now, 0));
        if now.duration_since(entry.0) >= self.window {
            *entry = (now, 0);
        }
        if entry.1 >= self.max_requests {
            return Err(ApiError::TooManyRequests("too many authentication attempts, try again shortly"));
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

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> Result<Self, Self::Rejection> {
        if let Some(ConnectInfo(addr)) = parts.extensions.get::<ConnectInfo<SocketAddr>>() {
            let peer_ip = addr.ip();
            let trusted = &state.config.trusted_proxies;
            if trusted.contains(&peer_ip)
                && let Some(xff) = parts.headers.get("x-forwarded-for").and_then(|v| v.to_str().ok())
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
