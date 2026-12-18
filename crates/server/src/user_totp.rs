//! RFC 6238 TOTP two-factor authentication for regular user accounts.
//! - Zero external crates (pure-Rust RFC 3174 SHA-1 + HMAC-SHA1 + RFC 4648 Base32)
//! - Single-use time-step enforcement (`last_used_step`) prevents code replay
//! - Single-use SHA-256 hashed recovery codes

use axum::{Json, extract::State};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::{
    AppState,
    auth::{AuthUser, sha256_hex, verify_password},
    error::{ApiError, ApiResult},
    now,
};

const B32_ALPHABET: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

pub fn base32_encode(data: &[u8]) -> String {
    let mut out = String::new();
    let mut buffer: u32 = 0;
    let mut bits: u8 = 0;
    for &b in data {
        buffer = (buffer << 8) | (b as u32);
        bits += 8;
        while bits >= 5 {
            bits -= 5;
            let idx = ((buffer >> bits) & 0x1f) as usize;
            out.push(B32_ALPHABET[idx] as char);
        }
    }
    if bits > 0 {
        let idx = ((buffer << (5 - bits)) & 0x1f) as usize;
        out.push(B32_ALPHABET[idx] as char);
    }
    out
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
    Some(out)
}

fn sha1(data: &[u8]) -> [u8; 20] {
    let mut h0: u32 = 0x6745_2301;
    let mut h1: u32 = 0xEFCD_AB89;
    let mut h2: u32 = 0x98BA_DCFE;
    let mut h3: u32 = 0x1032_5476;
    let mut h4: u32 = 0xC3D2_E1F0;

    let bit_len = (data.len() as u64) * 8;
    let mut msg = data.to_vec();
    msg.push(0x80);
    while (msg.len() % 64) != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&bit_len.to_be_bytes());

    for chunk in msg.as_chunks::<64>().0 {
        let mut w = [0u32; 80];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                chunk[i * 4],
                chunk[i * 4 + 1],
                chunk[i * 4 + 2],
                chunk[i * 4 + 3],
            ]);
        }
        for i in 16..80 {
            w[i] = (w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16]).rotate_left(1);
        }
        let (mut a, mut b, mut c, mut d, mut e) = (h0, h1, h2, h3, h4);
        for (i, &wi) in w.iter().enumerate() {
            let (f, k) = match i {
                0..=19 => ((b & c) | ((!b) & d), 0x5A82_7999u32),
                20..=39 => (b ^ c ^ d, 0x6ED9_EBA1u32),
                40..=59 => ((b & c) | (b & d) | (c & d), 0x8F1B_BCDC),
                _ => (b ^ c ^ d, 0xCA62_C1D6),
            };
            let temp = a
                .rotate_left(5)
                .wrapping_add(f)
                .wrapping_add(e)
                .wrapping_add(k)
                .wrapping_add(wi);
            e = d;
            d = c;
            c = b.rotate_left(30);
            b = a;
            a = temp;
        }
        h0 = h0.wrapping_add(a);
        h1 = h1.wrapping_add(b);
        h2 = h2.wrapping_add(c);
        h3 = h3.wrapping_add(d);
        h4 = h4.wrapping_add(e);
    }

    let mut digest = [0u8; 20];
    for (i, h) in [h0, h1, h2, h3, h4].iter().enumerate() {
        digest[i * 4..(i + 1) * 4].copy_from_slice(&h.to_be_bytes());
    }
    digest
}

fn hmac_sha1(key: &[u8], msg: &[u8]) -> [u8; 20] {
    let mut k = [0u8; 64];
    if key.len() > 64 {
        let hashed = sha1(key);
        k[..20].copy_from_slice(&hashed);
    } else {
        k[..key.len()].copy_from_slice(key);
    }
    let mut ipad = [0x36u8; 64];
    let mut opad = [0x5cu8; 64];
    for i in 0..64 {
        ipad[i] ^= k[i];
        opad[i] ^= k[i];
    }
    let mut inner = Vec::with_capacity(64 + msg.len());
    inner.extend_from_slice(&ipad);
    inner.extend_from_slice(msg);
    let inner_hash = sha1(&inner);
    let mut outer = Vec::with_capacity(84);
    outer.extend_from_slice(&opad);
    outer.extend_from_slice(&inner_hash);
    sha1(&outer)
}

pub fn totp_at_step(secret: &[u8], step: i64) -> String {
    let counter = (step as u64).to_be_bytes();
    let hash = hmac_sha1(secret, &counter);
    let offset = (hash[19] & 0x0f) as usize;
    let bin = (((hash[offset] & 0x7f) as u32) << 24)
        | ((hash[offset + 1] as u32) << 16)
        | ((hash[offset + 2] as u32) << 8)
        | (hash[offset + 3] as u32);
    format!("{:06}", bin % 1_000_000)
}

/// Checks `code` against steps `[now_step - 1, now_step, now_step + 1]`, rejecting any step
/// `<= last_used_step` to prevent replay of a previously consumed TOTP code.
pub fn verify_totp_code(
    secret_b32: &str,
    code: &str,
    unix_secs: i64,
    last_used_step: Option<i64>,
) -> Option<i64> {
    let clean: String = code.chars().filter(|c| c.is_ascii_digit()).collect();
    if clean.len() != 6 {
        return None;
    }
    let secret = base32_decode(secret_b32)?;
    let now_step = unix_secs / 30;
    let mut matched = None;
    for delta in [-1i64, 0, 1] {
        let step = now_step + delta;
        if last_used_step.is_some_and(|prev| step <= prev) {
            continue;
        }
        let expected = totp_at_step(&secret, step);
        let mut diff = 0u8;
        for (a, b) in expected.as_bytes().iter().zip(clean.as_bytes().iter()) {
            diff |= a ^ b;
        }
        if diff == 0 {
            matched = Some(step);
        }
    }
    matched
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
    let Some(rest) = stored.strip_prefix("enc:") else {
        // Backward compatibility with legacy plaintext base32 rows.
        return Ok(stored.to_string());
    };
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

fn generate_recovery_codes() -> (Vec<String>, Vec<String>) {
    let mut plain = Vec::with_capacity(8);
    let mut hashes = Vec::with_capacity(8);
    for _ in 0..8 {
        let raw = uuid::Uuid::new_v4().simple().to_string();
        let code = format!(
            "{}-{}",
            raw[..5].to_ascii_uppercase(),
            raw[5..10].to_ascii_uppercase()
        );
        hashes.push(sha256_hex(&code));
        plain.push(code);
    }
    (plain, hashes)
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
    sqlx::query(
        "INSERT INTO user_totp (user_id, secret_b32, enabled, last_used_step, recovery_hashes_json, created_at, enabled_at)
         VALUES (?, ?, 0, NULL, '[]', ?, NULL)
         ON CONFLICT(user_id) DO UPDATE SET
           secret_b32 = excluded.secret_b32,
           enabled = 0,
           last_used_step = NULL,
           recovery_hashes_json = '[]',
           created_at = excluded.created_at,
           enabled_at = NULL",
    )
    .bind(&me)
    .bind(&sealed_secret)
    .bind(ts)
    .execute(&s.db)
    .await?;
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
    let row: Option<(String, Option<i64>)> =
        sqlx::query_as("SELECT secret_b32, last_used_step FROM user_totp WHERE user_id = ?")
            .bind(&me)
            .fetch_optional(&s.db)
            .await?;
    let (stored_secret, last_used) = row.ok_or(ApiError::BadRequest("start 2FA setup first"))?;
    let secret_b32 = open_user_secret(&s, &me, &stored_secret)?;
    let ts = now();
    let step = verify_totp_code(&secret_b32, &body.code, ts, last_used)
        .ok_or(ApiError::BadRequest("invalid or already-used TOTP code"))?;
    let (plain_codes, hashes) = generate_recovery_codes();
    let hashes_json = serde_json::to_string(&hashes).unwrap_or_else(|_| "[]".into());
    sqlx::query(
        "UPDATE user_totp SET enabled = 1, last_used_step = ?, recovery_hashes_json = ?, enabled_at = ? WHERE user_id = ?",
    )
    .bind(step)
    .bind(&hashes_json)
    .bind(ts)
    .bind(&me)
    .execute(&s.db)
    .await?;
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
    let pw_hash: String = sqlx::query_scalar("SELECT password_hash FROM users WHERE id = ?")
        .bind(&me)
        .fetch_optional(&s.db)
        .await?
        .ok_or(ApiError::Unauthorized)?;
    if !verify_password(body.current_password, pw_hash).await {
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
        let digest = sha256_hex(&norm);
        let mut hashes: Vec<String> = serde_json::from_str(&hashes_json).unwrap_or_default();
        if let Some(pos) = hashes.iter().position(|h| h == &digest) {
            hashes.remove(pos);
            let next_json = serde_json::to_string(&hashes).unwrap_or_else(|_| "[]".into());
            sqlx::query("UPDATE user_totp SET recovery_hashes_json = ? WHERE user_id = ?")
                .bind(&next_json)
                .bind(user_id)
                .execute(&s.db)
                .await?;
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
        // Invalid code must be rejected
        assert!(verify_totp_code(&b32, "000000", 59, None).is_none());
    }
}
