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

use crate::{AppState, error::ApiError};

#[derive(Serialize, Deserialize)]
struct Claims {
    sub: String,
    exp: usize,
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

pub fn issue_token(secret: &str, user_id: &str) -> Result<String, ApiError> {
    let exp = (crate::now() + 60 * 60 * 24 * 30) as usize;
    let key = EncodingKey::from_secret(secret.as_bytes()).map_err(|e| ApiError::Internal(e.to_string()))?;
    encode(&Header::default(), &Claims { sub: user_id.to_string(), exp }, &key)
        .map_err(|e| ApiError::Internal(e.to_string()))
}

pub fn verify_token(secret: &str, token: &str) -> Option<String> {
    let key = DecodingKey::from_secret(secret.as_bytes()).ok()?;
    decode::<Claims>(token, &key, &Validation::default()).ok().map(|d| d.claims.sub)
}

/// Per-key fixed-window rate limiter for authentication endpoints.
#[derive(Clone)]
pub struct AuthRateLimiter {
    window: Duration,
    max_requests: u32,
    buckets: Arc<Mutex<HashMap<String, (Instant, u32)>>>,
}

impl Default for AuthRateLimiter {
    fn default() -> Self {
        Self::new(Duration::from_secs(60), 20)
    }
}

impl AuthRateLimiter {
    pub fn new(window: Duration, max_requests: u32) -> Self {
        Self { window, max_requests, buckets: Arc::new(Mutex::new(HashMap::new())) }
    }

    pub fn check(&self, key: &str) -> Result<(), ApiError> {
        let now = Instant::now();
        let mut map = self.buckets.lock().unwrap_or_else(|e| e.into_inner());
        if map.len() > 1024 {
            map.retain(|_, (start, _)| now.duration_since(*start) < self.window);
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

/// Best-effort client identifier for rate limiting (`X-Forwarded-For`, then peer socket IP).
pub struct ClientIp(pub String);

impl FromRequestParts<AppState> for ClientIp {
    type Rejection = std::convert::Infallible;

    async fn from_request_parts(parts: &mut Parts, _state: &AppState) -> Result<Self, Self::Rejection> {
        if let Some(ip) = parts
            .headers
            .get("x-forwarded-for")
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.split(',').next())
            .map(str::trim)
            .filter(|v| !v.is_empty())
        {
            return Ok(ClientIp(ip.to_string()));
        }
        if let Some(ConnectInfo(addr)) = parts.extensions.get::<ConnectInfo<SocketAddr>>() {
            return Ok(ClientIp(addr.ip().to_string()));
        }
        Ok(ClientIp("local".to_string()))
    }
}

/// Authenticated user extracted from `Authorization: Bearer <jwt>`.
pub struct AuthUser(pub String);

impl FromRequestParts<AppState> for AuthUser {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> Result<Self, ApiError> {
        let header = parts
            .headers
            .get("authorization")
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.strip_prefix("Bearer "))
            .ok_or(ApiError::Unauthorized)?;
        verify_token(&state.config.jwt_secret, header).map(AuthUser).ok_or(ApiError::Unauthorized)
    }
}
