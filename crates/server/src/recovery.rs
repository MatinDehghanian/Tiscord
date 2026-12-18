use axum::{Json, extract::State};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::{
    AppState,
    auth::{AuthUser, ClientIp, hash_password, sha256_hex, verify_password},
    error::{ApiError, ApiResult},
    now,
};

#[derive(Deserialize)]
pub struct Generate {
    current_password: String,
}

pub async fn generate(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Json(body): Json<Generate>,
) -> ApiResult<Json<Value>> {
    s.auth_limiter.check(&format!("recovery:{me}"))?;
    let hash: String =
        sqlx::query_scalar("SELECT password_hash FROM users WHERE id = ? AND is_bot = 0")
            .bind(&me)
            .fetch_optional(&s.db)
            .await?
            .ok_or(ApiError::Unauthorized)?;
    if body.current_password.len() > 128
        || !verify_password(body.current_password, hash.clone()).await
    {
        return Err(ApiError::Forbidden("current password is incorrect"));
    }
    let code = crate::new_id();
    let expires = now() + 365 * 86400;
    let result = sqlx::query(
        "UPDATE users SET recovery_digest = ?, recovery_expires_at = ? WHERE id = ? AND password_hash = ?",
    )
    .bind(sha256_hex(&code))
    .bind(expires)
    .bind(&me)
    .bind(hash)
    .execute(&s.db)
    .await?;
    if result.rows_affected() != 1 {
        return Err(ApiError::Unauthorized);
    }
    Ok(Json(json!({ "code": code, "expires_at": expires })))
}

#[derive(Deserialize)]
pub struct Reset {
    username: String,
    code: String,
    new_password: String,
}

pub async fn reset(
    State(s): State<AppState>,
    ClientIp(ip): ClientIp,
    Json(body): Json<Reset>,
) -> ApiResult<Json<Value>> {
    s.auth_limiter.check(&ip)?;
    if !(8..=128).contains(&body.new_password.len()) {
        return Err(ApiError::BadRequest("password must be 8-128 characters"));
    }
    let invalid = || ApiError::BadRequest("invalid or expired recovery code");
    if body.code.len() != 36 || body.username.len() > 32 {
        return Err(invalid());
    }
    let digest = sha256_hex(&body.code);
    let id: String = sqlx::query_scalar(
        "SELECT id FROM users WHERE username = ? AND is_bot = 0 AND recovery_digest = ? AND recovery_expires_at > ?",
    )
    .bind(body.username)
    .bind(&digest)
    .bind(now())
    .fetch_optional(&s.db)
    .await?
    .ok_or_else(invalid)?;
    let hash = hash_password(body.new_password).await?;
    // Consume the code atomically so concurrent retries cannot both succeed.
    let result = sqlx::query(
        "UPDATE users SET password_hash = ?, recovery_digest = NULL, recovery_expires_at = NULL,
         session_version = session_version + 1 WHERE id = ? AND recovery_digest = ? AND recovery_expires_at > ?",
    )
    .bind(hash)
    .bind(&id)
    .bind(digest)
    .bind(now())
    .execute(&s.db)
    .await?;
    if result.rows_affected() != 1 {
        return Err(invalid());
    }
    s.hub.disconnect_user(&id).await;
    s.admin_sessions.revoke_user(&id);
    let _ = sqlx::query(
        "UPDATE user_sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL",
    )
    .bind(now())
    .bind(&id)
    .execute(&s.db)
    .await;
    let _ = sqlx::query("DELETE FROM admin_codes WHERE owner_id = ?")
        .bind(&id)
        .execute(&s.db)
        .await;
    Ok(Json(json!({ "ok": true })))
}
