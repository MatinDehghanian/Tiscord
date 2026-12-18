//! A06: Passkey / key-credential registration, login, challenge replay/expiry defense, and revocation.
//! Account recovery path: `/api/me/recovery-code` + `/api/auth/reset-password` and E2EE Recovery Vault.

use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
};

use axum::{
    Json,
    extract::{Path, State},
    http::HeaderMap,
};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::{
    AppState,
    auth::{AuthUser, ClientIp, create_session, issue_token_with_session},
    error::{ApiError, ApiResult},
    new_id, now,
};

const CHALLENGE_TTL_SECS: i64 = 120;
const MAX_PENDING_CHALLENGES: usize = 4096;

#[derive(Clone)]
struct PendingChallenge {
    user_id: Option<String>,
    purpose: &'static str, // "register" | "login"
    expires_at: i64,
}

#[derive(Clone, Default)]
pub struct PasskeyChallengeStore {
    inner: Arc<Mutex<HashMap<String, PendingChallenge>>>,
}

impl PasskeyChallengeStore {
    fn issue(
        &self,
        user_id: Option<String>,
        purpose: &'static str,
        expires_at: i64,
    ) -> ApiResult<String> {
        let challenge = new_id();
        let mut map = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let ts = now();
        map.retain(|_, v| v.expires_at > ts);
        if map.len() >= MAX_PENDING_CHALLENGES {
            return Err(ApiError::TooManyRequests(
                "too many pending passkey challenges, try again shortly",
            ));
        }
        map.insert(
            challenge.clone(),
            PendingChallenge {
                user_id,
                purpose,
                expires_at,
            },
        );
        Ok(challenge)
    }

    fn consume(
        &self,
        challenge: &str,
        expected_purpose: &'static str,
        expected_user: Option<&str>,
    ) -> ApiResult<()> {
        let mut map = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let entry = map.remove(challenge).ok_or(ApiError::Unauthorized)?;
        if entry.purpose != expected_purpose || entry.expires_at <= now() {
            return Err(ApiError::Unauthorized);
        }
        if let Some(u) = expected_user
            && entry.user_id.as_deref() != Some(u)
        {
            return Err(ApiError::Unauthorized);
        }
        Ok(())
    }

    #[cfg(test)]
    pub fn expire_for_test(&self, challenge: &str) {
        let mut map = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(entry) = map.get_mut(challenge) {
            entry.expires_at = now() - 10;
        }
    }
}

pub fn passkey_challenge_payload(purpose: &str, challenge: &str, credential_id: &str) -> String {
    format!("tiscord-webauthn-v1\n{purpose}\n{challenge}\n{credential_id}")
}

pub async fn register_options(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
) -> ApiResult<Json<Value>> {
    crate::bots::ensure_human_caller(&s, &me).await?;
    s.auth_limiter.check(&format!("pk:reg:{me}"))?;
    let expires_at = now() + CHALLENGE_TTL_SECS;
    let challenge = s
        .passkey_challenges
        .issue(Some(me), "register", expires_at)?;
    Ok(Json(json!({
        "challenge": challenge,
        "expires_at": expires_at,
        "rp": { "name": "Tiscord" },
        "recovery_doc": "Use /api/me/recovery-code or E2EE Recovery Vault if all passkeys are lost."
    })))
}

#[derive(Deserialize)]
pub struct RegisterVerifyIn {
    pub challenge: String,
    pub credential_id: String,
    pub public_key_b64: String,
    pub signature_b64: String,
    #[serde(default)]
    pub label: Option<String>,
}

pub async fn register_verify(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Json(body): Json<RegisterVerifyIn>,
) -> ApiResult<Json<Value>> {
    crate::bots::ensure_human_caller(&s, &me).await?;
    s.auth_limiter.check(&format!("pk:regv:{me}"))?;
    s.passkey_challenges
        .consume(&body.challenge, "register", Some(&me))?;
    let cid = body.credential_id.trim();
    if cid.is_empty() || cid.len() > 256 {
        return Err(ApiError::BadRequest("invalid credential_id"));
    }
    let msg = passkey_challenge_payload("register", &body.challenge, cid);
    tiscord_crypto::ed25519_verify(&body.public_key_b64, msg.as_bytes(), &body.signature_b64)
        .map_err(|_| ApiError::Unauthorized)?;
    let label = body
        .label
        .as_deref()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .unwrap_or("Passkey")
        .chars()
        .take(64)
        .collect::<String>();
    let ts = now();
    let res = sqlx::query(
        "INSERT INTO user_passkeys (credential_id, user_id, label, public_key_b64, sign_count, created_at)
         VALUES (?, ?, ?, ?, 0, ?)",
    )
    .bind(cid)
    .bind(&me)
    .bind(&label)
    .bind(&body.public_key_b64)
    .bind(ts)
    .execute(&s.db)
    .await;
    match res {
        Ok(_) => {}
        Err(sqlx::Error::Database(e)) if e.is_unique_violation() => {
            return Err(ApiError::Conflict("credential already registered"));
        }
        Err(e) => return Err(e.into()),
    }
    Ok(Json(json!({
        "credential_id": cid,
        "label": label,
        "created_at": ts,
    })))
}

pub async fn login_options(
    State(s): State<AppState>,
    ClientIp(ip): ClientIp,
) -> ApiResult<Json<Value>> {
    s.auth_limiter.check(&format!("pk:opt:{ip}"))?;
    let expires_at = now() + CHALLENGE_TTL_SECS;
    let challenge = s.passkey_challenges.issue(None, "login", expires_at)?;
    Ok(Json(json!({
        "challenge": challenge,
        "expires_at": expires_at,
    })))
}

#[derive(Deserialize)]
pub struct LoginVerifyIn {
    pub challenge: String,
    pub credential_id: String,
    pub signature_b64: String,
    #[serde(default)]
    pub totp_code: Option<String>,
    #[serde(default)]
    pub recovery_code: Option<String>,
}

pub async fn login_verify(
    State(s): State<AppState>,
    ClientIp(ip): ClientIp,
    headers: HeaderMap,
    Json(body): Json<LoginVerifyIn>,
) -> ApiResult<Json<Value>> {
    s.auth_limiter.check(&format!("pk:login:{ip}"))?;
    s.passkey_challenges
        .consume(&body.challenge, "login", None)?;
    let cid = body.credential_id.trim();
    let row: Option<(String, String, Option<i64>)> = sqlx::query_as(
        "SELECT user_id, public_key_b64, revoked_at FROM user_passkeys WHERE credential_id = ?",
    )
    .bind(cid)
    .fetch_optional(&s.db)
    .await?;
    let (user_id, pk_b64, revoked_at) = row.ok_or(ApiError::Unauthorized)?;
    if revoked_at.is_some() {
        return Err(ApiError::Unauthorized);
    }
    let msg = passkey_challenge_payload("login", &body.challenge, cid);
    tiscord_crypto::ed25519_verify(&pk_b64, msg.as_bytes(), &body.signature_b64)
        .map_err(|_| ApiError::Unauthorized)?;

    // Require active TOTP/recovery code if user has 2FA enabled (no WebAuthn hardware UV here).
    crate::user_totp::verify_for_user(
        &s,
        &user_id,
        body.totp_code.as_deref(),
        body.recovery_code.as_deref(),
    )
    .await?;

    let ts = now();
    sqlx::query(
        "UPDATE user_passkeys SET sign_count = sign_count + 1, last_used_at = ? WHERE credential_id = ?",
    )
    .bind(ts)
    .bind(cid)
    .execute(&s.db)
    .await?;

    let (username, session_version): (String, i64) =
        sqlx::query_as("SELECT username, session_version FROM users WHERE id = ? AND is_bot = 0")
            .bind(&user_id)
            .fetch_optional(&s.db)
            .await?
            .ok_or(ApiError::Unauthorized)?;
    let ua = headers.get("user-agent").and_then(|v| v.to_str().ok());
    let sid = create_session(&s.db, &user_id, ua).await?;
    let token =
        issue_token_with_session(&s.config.jwt_secret, &user_id, session_version, Some(&sid))?;
    Ok(Json(json!({
        "token": token,
        "user": { "id": user_id, "username": username },
    })))
}

pub async fn list_passkeys(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
) -> ApiResult<Json<Value>> {
    crate::bots::ensure_human_caller(&s, &me).await?;
    let rows: Vec<(String, String, i64, i64, Option<i64>)> = sqlx::query_as(
        "SELECT credential_id, label, sign_count, created_at, last_used_at
         FROM user_passkeys WHERE user_id = ? AND revoked_at IS NULL ORDER BY created_at DESC",
    )
    .bind(&me)
    .fetch_all(&s.db)
    .await?;
    Ok(Json(json!(
        rows.into_iter()
            .map(|(cid, label, sc, ca, lu)| json!({
                "credential_id": cid, "label": label, "sign_count": sc, "created_at": ca, "last_used_at": lu
            }))
            .collect::<Vec<_>>()
    )))
}

pub async fn revoke_passkey(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path(cid): Path<String>,
) -> ApiResult<Json<Value>> {
    crate::bots::ensure_human_caller(&s, &me).await?;
    let cid = cid.trim();
    let res = sqlx::query(
        "UPDATE user_passkeys SET revoked_at = ? WHERE credential_id = ? AND user_id = ? AND revoked_at IS NULL",
    )
    .bind(now())
    .bind(cid)
    .bind(&me)
    .execute(&s.db)
    .await?;
    if res.rows_affected() == 0 {
        return Err(ApiError::NotFound);
    }
    Ok(Json(json!({ "revoked": true, "credential_id": cid })))
}
