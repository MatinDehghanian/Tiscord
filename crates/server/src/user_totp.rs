//! RFC 6238 TOTP two-factor authentication for regular user accounts.
//! - Reuses shared `crate::totp` primitives (RFC 4226/6238 SHA-1 + Base32 + `otpauth_uri`)
//! - AES-256-GCM at-rest secret wrapping with dedicated key separation from `admin_totp`
//! - Single-use time-step enforcement (`last_used_step`) prevents code replay
//! - Single-use 80-bit CSPRNG recovery codes with per-user salted SHA-256 + atomic CAS consumption

use axum::{Json, extract::State};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::{
    AppState,
    auth::{AuthUser, sha256_hex, verify_password},
    error::{ApiError, ApiResult},
    now,
};

pub fn base32_encode(data: &[u8]) -> String {
    crate::totp::base32_encode(data)
}

pub fn base32_decode(input: &str) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    let mut buffer: u32 = 0;
    let mut bits: u8 = 0;
    for ch in input.trim().bytes() {
        if ch == b'=' || ch == b' ' || ch == b'-' {
            continue;
        }
        let val = match ch.to_ascii_uppercase() {
            b'A'..=b'Z' => ch.to_ascii_uppercase() - b'A',
            b'2'..=b'7' => ch - b'2' + 26,
            _ => return None,
        };
        buffer = (buffer << 5) | (val as u32);
        bits += 5;
        if bits >= 8 {
            bits -= 8;
            out.push(((buffer >> bits) & 0xff) as u8);
        }
    }
    if out.is_empty() { None } else { Some(out) }
}

#[cfg(test)]
pub fn totp_at_step(secret: &[u8], step: i64) -> String {
    format!("{:06}", crate::totp::hotp(secret, step.max(0) as u64))
}

/// Checks `code` against steps `[now_step - 1, now_step, now_step + 1]`, rejecting any step
/// `<= last_used_step` to prevent replay of a previously consumed TOTP code.
pub fn verify_totp_code(
    secret_b32: &str,
    code: &str,
    unix_secs: i64,
    last_used_step: Option<i64>,
) -> Option<i64> {
    let secret = base32_decode(secret_b32)?;
    crate::totp::verify_code(&secret, code, unix_secs, last_used_step.unwrap_or(0))
}

fn ct_eq_str(a: &str, b: &str) -> bool {
    let (ab, bb) = (a.as_bytes(), b.as_bytes());
    if ab.len() != bb.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in ab.iter().zip(bb.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn hash_recovery_code(user_id: &str, normalized_code: &str) -> String {
    sha256_hex(&format!("tiscord-rc-v1:{user_id}:{normalized_code}"))
}

fn user_totp_wrap_key(s: &AppState) -> ApiResult<[u8; 32]> {
    let master = s.config.totp_key.as_deref().unwrap_or(&s.config.jwt_secret);
    tiscord_crypto::hkdf_sha256_32(
        master.as_bytes(),
        b"tiscord-user-totp-salt-v1",
        b"tiscord-user-totp-aes256gcm-v1",
    )
    .map_err(|_| ApiError::Internal("failed to derive user totp wrap key".into()))
}

fn seal_user_secret(s: &AppState, user_id: &str, secret_b32: &str) -> ApiResult<String> {
    let key = user_totp_wrap_key(s)?;
    let nonce =
        tiscord_crypto::random_bytes::<12>().map_err(|e| ApiError::Internal(e.to_string()))?;
    let ct =
        tiscord_crypto::aes256gcm_encrypt(&key, &nonce, user_id.as_bytes(), secret_b32.as_bytes())
            .map_err(|_| ApiError::Internal("failed to encrypt user totp secret".into()))?;
    Ok(format!(
        "enc:{}.{}",
        tiscord_crypto::b64u_encode(&nonce),
        tiscord_crypto::b64u_encode(&ct)
    ))
}

fn open_user_secret(s: &AppState, user_id: &str, stored: &str) -> ApiResult<String> {
    let rest = stored
        .strip_prefix("enc:")
        .ok_or_else(|| ApiError::Internal("unencrypted or corrupt user totp secret".into()))?;
    let (nonce_b64, ct_b64) = rest
        .split_once('.')
        .ok_or_else(|| ApiError::Internal("corrupt encrypted user totp secret".into()))?;
    let key = user_totp_wrap_key(s)?;
    let nonce_vec = tiscord_crypto::b64u_decode(nonce_b64)
        .map_err(|_| ApiError::Internal("invalid user totp nonce".into()))?;
    let nonce: [u8; 12] = nonce_vec
        .try_into()
        .map_err(|_| ApiError::Internal("invalid user totp nonce length".into()))?;
    let ct = tiscord_crypto::b64u_decode(ct_b64)
        .map_err(|_| ApiError::Internal("invalid user totp ciphertext".into()))?;
    let pt = tiscord_crypto::aes256gcm_decrypt(&key, &nonce, user_id.as_bytes(), &ct)
        .map_err(|_| ApiError::Internal("failed to decrypt user totp secret".into()))?;
    String::from_utf8(pt)
        .map_err(|_| ApiError::Internal("invalid utf-8 in decrypted user totp secret".into()))
}

fn generate_recovery_codes(user_id: &str) -> ApiResult<(Vec<String>, Vec<String>)> {
    let mut plain = Vec::with_capacity(8);
    let mut hashes = Vec::with_capacity(8);
    for _ in 0..8 {
        // 80 bits of CSPRNG entropy -> 16 Base32 characters formatted as XXXX-XXXX-XXXX-XXXX.
        let raw =
            tiscord_crypto::random_bytes::<10>().map_err(|e| ApiError::Internal(e.to_string()))?;
        let b32 = base32_encode(&raw);
        let code = format!(
            "{}-{}-{}-{}",
            &b32[0..4],
            &b32[4..8],
            &b32[8..12],
            &b32[12..16]
        );
        hashes.push(hash_recovery_code(user_id, &code));
        plain.push(code);
    }
    Ok((plain, hashes))
}

pub async fn status(State(s): State<AppState>, AuthUser(me): AuthUser) -> ApiResult<Json<Value>> {
    crate::bots::ensure_human_caller(&s, &me).await?;
    let row: Option<(i64, String, Option<i64>)> = sqlx::query_as(
        "SELECT enabled, recovery_hashes_json, enabled_at FROM user_totp WHERE user_id = ?",
    )
    .bind(&me)
    .fetch_optional(&s.db)
    .await?;
    let (enabled, remaining_recovery_codes, enabled_at) = match row {
        Some((en, hashes_json, en_at)) => {
            let count = serde_json::from_str::<Vec<String>>(&hashes_json)
                .map(|v| v.len())
                .unwrap_or(0);
            (en != 0, count, en_at)
        }
        None => (false, 0, None),
    };
    Ok(Json(json!({
        "enabled": enabled,
        "remaining_recovery_codes": remaining_recovery_codes,
        "enabled_at": enabled_at,
    })))
}

pub async fn setup(State(s): State<AppState>, AuthUser(me): AuthUser) -> ApiResult<Json<Value>> {
    crate::bots::ensure_human_caller(&s, &me).await?;
    s.auth_limiter.check(&format!("totp:setup:{me}"))?;
    let already_enabled: Option<i64> =
        sqlx::query_scalar("SELECT enabled FROM user_totp WHERE user_id = ?")
            .bind(&me)
            .fetch_optional(&s.db)
            .await?;
    if already_enabled == Some(1) {
        return Err(ApiError::Conflict(
            "2FA is already enabled; disable it before starting a new setup",
        ));
    }
    let username: String = sqlx::query_scalar("SELECT username FROM users WHERE id = ?")
        .bind(&me)
        .fetch_optional(&s.db)
        .await?
        .ok_or(ApiError::Unauthorized)?;
    let bytes =
        tiscord_crypto::random_bytes::<20>().map_err(|e| ApiError::Internal(e.to_string()))?;
    let secret_b32 = base32_encode(&bytes);
    let sealed_secret = seal_user_secret(&s, &me, &secret_b32)?;
    let ts = now();
    let res = sqlx::query(
        "INSERT INTO user_totp (user_id, secret_b32, enabled, last_used_step, recovery_hashes_json, created_at, enabled_at)
         VALUES (?, ?, 0, NULL, '[]', ?, NULL)
         ON CONFLICT(user_id) DO UPDATE SET
           secret_b32 = excluded.secret_b32,
           enabled = 0,
           last_used_step = NULL,
           recovery_hashes_json = '[]',
           created_at = excluded.created_at,
           enabled_at = NULL
         WHERE user_totp.enabled = 0",
    )
    .bind(&me)
    .bind(&sealed_secret)
    .bind(ts)
    .execute(&s.db)
    .await?;
    if res.rows_affected() == 0 {
        return Err(ApiError::Conflict(
            "2FA is already enabled; disable it before starting a new setup",
        ));
    }
    let otpauth_uri = crate::totp::otpauth_uri("Tiscord", &username, &secret_b32);
    Ok(Json(json!({
        "secret": secret_b32,
        "otpauth_uri": otpauth_uri,
    })))
}

#[derive(Deserialize)]
pub struct VerifyTotpIn {
    pub code: String,
}

pub async fn enable(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Json(body): Json<VerifyTotpIn>,
) -> ApiResult<Json<Value>> {
    crate::bots::ensure_human_caller(&s, &me).await?;
    s.auth_limiter.check(&format!("totp:enable:{me}"))?;
    let row: Option<(String, i64, Option<i64>)> = sqlx::query_as(
        "SELECT secret_b32, enabled, last_used_step FROM user_totp WHERE user_id = ?",
    )
    .bind(&me)
    .fetch_optional(&s.db)
    .await?;
    let (stored_secret, enabled, last_used) =
        row.ok_or(ApiError::BadRequest("start 2FA setup first"))?;
    if enabled != 0 {
        return Err(ApiError::Conflict("2FA is already enabled"));
    }
    let secret_b32 = open_user_secret(&s, &me, &stored_secret)?;
    let ts = now();
    let step = verify_totp_code(&secret_b32, &body.code, ts, last_used)
        .ok_or(ApiError::BadRequest("invalid or already-used TOTP code"))?;
    let (plain_codes, hashes) = generate_recovery_codes(&me)?;
    let hashes_json = serde_json::to_string(&hashes).unwrap_or_else(|_| "[]".into());
    let res = sqlx::query(
        "UPDATE user_totp SET enabled = 1, last_used_step = ?, recovery_hashes_json = ?, enabled_at = ?
         WHERE user_id = ? AND enabled = 0",
    )
    .bind(step)
    .bind(&hashes_json)
    .bind(ts)
    .bind(&me)
    .execute(&s.db)
    .await?;
    if res.rows_affected() == 0 {
        return Err(ApiError::Conflict("2FA is already enabled"));
    }
    Ok(Json(json!({
        "enabled": true,
        "recovery_codes": plain_codes,
    })))
}

#[derive(Deserialize)]
pub struct DisableTotpIn {
    pub current_password: String,
    #[serde(default)]
    pub code: Option<String>,
    #[serde(default)]
    pub recovery_code: Option<String>,
}

pub async fn disable(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Json(body): Json<DisableTotpIn>,
) -> ApiResult<Json<Value>> {
    crate::bots::ensure_human_caller(&s, &me).await?;
    s.auth_limiter.check(&format!("totp:disable:{me}"))?;
    let pw_hash: String = sqlx::query_scalar("SELECT password_hash FROM users WHERE id = ?")
        .bind(&me)
        .fetch_optional(&s.db)
        .await?
        .ok_or(ApiError::Unauthorized)?;
    if body.current_password.len() > 128 || !verify_password(body.current_password, pw_hash).await {
        return Err(ApiError::Unauthorized);
    }
    verify_for_user(&s, &me, body.code.as_deref(), body.recovery_code.as_deref()).await?;
    sqlx::query("DELETE FROM user_totp WHERE user_id = ?")
        .bind(&me)
        .execute(&s.db)
        .await?;
    Ok(Json(json!({ "enabled": false })))
}

/// Checks if a user has 2FA enabled and validates either a fresh TOTP code or a single-use recovery code.
/// Consumes the matched time-step or recovery code atomically to prevent replay.
pub async fn verify_for_user(
    s: &AppState,
    user_id: &str,
    totp_code: Option<&str>,
    recovery_code: Option<&str>,
) -> ApiResult<()> {
    let row: Option<(String, i64, Option<i64>, String)> = sqlx::query_as(
        "SELECT secret_b32, enabled, last_used_step, recovery_hashes_json FROM user_totp WHERE user_id = ?",
    )
    .bind(user_id)
    .fetch_optional(&s.db)
    .await?;
    let Some((stored_secret, enabled, last_used, hashes_json)) = row else {
        return Ok(());
    };
    if enabled == 0 {
        return Ok(());
    }
    s.auth_limiter.check(&format!("totp:verify:{user_id}"))?;
    let secret_b32 = open_user_secret(s, user_id, &stored_secret)?;
    if let Some(code) = totp_code.map(str::trim).filter(|c| !c.is_empty()) {
        let step =
            verify_totp_code(&secret_b32, code, now(), last_used).ok_or(ApiError::Unauthorized)?;
        let res = sqlx::query(
            "UPDATE user_totp SET last_used_step = ? WHERE user_id = ? AND (last_used_step IS NULL OR last_used_step < ?)",
        )
        .bind(step)
        .bind(user_id)
        .bind(step)
        .execute(&s.db)
        .await?;
        if res.rows_affected() == 0 {
            return Err(ApiError::Unauthorized);
        }
        return Ok(());
    }
    if let Some(rc) = recovery_code.map(str::trim).filter(|c| !c.is_empty()) {
        let norm = rc.to_ascii_uppercase();
        let salted = hash_recovery_code(user_id, &norm);
        let legacy = sha256_hex(&norm);
        let mut hashes: Vec<String> = serde_json::from_str(&hashes_json).unwrap_or_default();
        let mut matched_pos: Option<usize> = None;
        for (idx, h) in hashes.iter().enumerate() {
            if (ct_eq_str(h, &salted) || ct_eq_str(h, &legacy)) && matched_pos.is_none() {
                matched_pos = Some(idx);
            }
        }
        if let Some(pos) = matched_pos {
            hashes.remove(pos);
            let next_json = serde_json::to_string(&hashes).unwrap_or_else(|_| "[]".into());
            // Optimistic CAS prevents concurrent recovery-code double consumption.
            let res = sqlx::query(
                "UPDATE user_totp SET recovery_hashes_json = ? WHERE user_id = ? AND recovery_hashes_json = ?",
            )
            .bind(&next_json)
            .bind(user_id)
            .bind(&hashes_json)
            .execute(&s.db)
            .await?;
            if res.rows_affected() != 1 {
                return Err(ApiError::Unauthorized);
            }
            return Ok(());
        }
        return Err(ApiError::Unauthorized);
    }
    Err(ApiError::Forbidden(
        "two-factor authentication code required",
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rfc6238_totp_and_replay_protection() {
        // RFC 6238 SHA-1 test secret "12345678901234567890"
        let b32 = base32_encode(b"12345678901234567890");
        let code = totp_at_step(b"12345678901234567890", 59 / 30);
        assert_eq!(code.len(), 6);
        // Valid at t=59
        let step = verify_totp_code(&b32, &code, 59, None).expect("code must verify");
        assert_eq!(step, 1);
        // Replaying the same step must be rejected
        assert!(verify_totp_code(&b32, &code, 59, Some(step)).is_none());
        // Invalid or polluted code must be rejected
        assert!(verify_totp_code(&b32, "000000", 59, None).is_none());
        assert!(verify_totp_code(&b32, &format!("abc{code}xyz"), 59, None).is_none());
    }
}
