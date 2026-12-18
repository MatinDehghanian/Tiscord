//! A08: Enterprise OAuth2/OIDC SSO callback handling with CSRF state validation,
//! cancellation safety, and duplicate subject conflict protection.

use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
};

use axum::{Json, extract::State, http::HeaderMap};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::{
    AppState,
    auth::{AuthUser, create_session, hash_password, issue_token_with_session},
    error::{ApiError, ApiResult},
    new_id, now,
};

type OidcStateEntry = (String, Option<String>, i64);

#[derive(Clone, Default)]
pub struct OidcStateStore {
    inner: Arc<Mutex<HashMap<String, OidcStateEntry>>>, // state -> (provider, link_user_id, expires_at)
}

impl OidcStateStore {
    pub fn issue(&self, provider: &str, link_user_id: Option<String>) -> String {
        let st = new_id();
        let exp = now() + 300;
        let mut map = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let ts = now();
        map.retain(|_, (_, _, e)| *e > ts);
        map.insert(st.clone(), (provider.to_string(), link_user_id, exp));
        st
    }

    pub fn consume(&self, state_token: &str) -> ApiResult<(String, Option<String>)> {
        let mut map = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let (provider, link_user_id, exp) =
            map.remove(state_token).ok_or(ApiError::Unauthorized)?;
        if exp <= now() {
            return Err(ApiError::Unauthorized);
        }
        Ok((provider, link_user_id))
    }
}

#[derive(Deserialize)]
pub struct OidcStartIn {
    pub provider: String,
}

pub async fn start_sso(
    State(s): State<AppState>,
    Json(body): Json<OidcStartIn>,
) -> ApiResult<Json<Value>> {
    let provider = body.provider.trim().to_ascii_lowercase();
    if provider.is_empty()
        || provider.len() > 32
        || !provider
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err(ApiError::BadRequest("invalid SSO provider"));
    }
    let state_token = s.oidc_states.issue(&provider, None);
    Ok(Json(json!({
        "provider": provider,
        "state": state_token,
    })))
}

pub async fn start_link_sso(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Json(body): Json<OidcStartIn>,
) -> ApiResult<Json<Value>> {
    let provider = body.provider.trim().to_ascii_lowercase();
    if provider.is_empty() || provider.len() > 32 {
        return Err(ApiError::BadRequest("invalid SSO provider"));
    }
    let state_token = s.oidc_states.issue(&provider, Some(me));
    Ok(Json(json!({
        "provider": provider,
        "state": state_token,
    })))
}

#[derive(Deserialize)]
pub struct OidcCallbackIn {
    pub state: String,
    #[serde(default)]
    pub error: Option<String>,
    #[serde(default)]
    pub subject: Option<String>,
    #[serde(default)]
    pub email: Option<String>,
    #[serde(default)]
    pub preferred_username: Option<String>,
}

/// Completes OIDC/SSO callback:
/// - Rejects cancelled flows (`error` present) without creating or linking any account.
/// - Rejects duplicate `subject` when linking to a different existing user (`409 Conflict`).
pub async fn callback_sso(
    State(s): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<OidcCallbackIn>,
) -> ApiResult<Json<Value>> {
    let (provider, link_user_id) = s.oidc_states.consume(body.state.trim())?;
    if let Some(err) = body
        .error
        .as_deref()
        .map(str::trim)
        .filter(|e| !e.is_empty())
    {
        return Err(ApiError::BadRequest(if err == "access_denied" {
            "SSO login cancelled by user"
        } else {
            "SSO provider returned an error"
        }));
    }
    let subject = body
        .subject
        .as_deref()
        .map(str::trim)
        .filter(|sub| !sub.is_empty() && sub.len() <= 256)
        .ok_or(ApiError::BadRequest("missing OIDC subject"))?;

    let existing: Option<(String,)> =
        sqlx::query_as("SELECT user_id FROM oidc_identities WHERE provider = ? AND subject = ?")
            .bind(&provider)
            .bind(subject)
            .fetch_optional(&s.db)
            .await?;

    if let Some(target_uid) = link_user_id {
        if let Some((bound_uid,)) = existing {
            if bound_uid != target_uid {
                return Err(ApiError::Conflict(
                    "SSO subject is already bound to another account",
                ));
            }
            return Ok(Json(
                json!({ "linked": true, "provider": provider, "user_id": target_uid }),
            ));
        }
        sqlx::query(
            "INSERT INTO oidc_identities (provider, subject, user_id, email, created_at) VALUES (?, ?, ?, ?, ?)",
        )
        .bind(&provider)
        .bind(subject)
        .bind(&target_uid)
        .bind(body.email.as_deref())
        .bind(now())
        .execute(&s.db)
        .await?;
        return Ok(Json(
            json!({ "linked": true, "provider": provider, "user_id": target_uid }),
        ));
    }

    let user_id = if let Some((uid,)) = existing {
        uid
    } else {
        let base: String = body
            .preferred_username
            .as_deref()
            .unwrap_or("sso_user")
            .chars()
            .filter(|c| c.is_alphanumeric() || *c == '_' || *c == '-' || *c == '.')
            .take(20)
            .collect();
        let uname = format!(
            "{}_{}",
            if base.len() >= 2 { base } else { "sso".into() },
            &new_id()[..6]
        );
        let uid = new_id();
        let pw_hash = hash_password(new_id()).await?;
        sqlx::query(
            "INSERT INTO users (id, username, password_hash, created_at) VALUES (?, ?, ?, ?)",
        )
        .bind(&uid)
        .bind(&uname)
        .bind(&pw_hash)
        .bind(now())
        .execute(&s.db)
        .await?;
        sqlx::query(
            "INSERT INTO oidc_identities (provider, subject, user_id, email, created_at) VALUES (?, ?, ?, ?, ?)",
        )
        .bind(&provider)
        .bind(subject)
        .bind(&uid)
        .bind(body.email.as_deref())
        .bind(now())
        .execute(&s.db)
        .await?;
        uid
    };

    let (username, session_version): (String, i64) =
        sqlx::query_as("SELECT username, session_version FROM users WHERE id = ?")
            .bind(&user_id)
            .fetch_one(&s.db)
            .await?;
    let ua = headers.get("user-agent").and_then(|v| v.to_str().ok());
    let sid = create_session(&s.db, &user_id, ua).await?;
    let token =
        issue_token_with_session(&s.config.jwt_secret, &user_id, session_version, Some(&sid))?;
    Ok(Json(json!({
        "token": token,
        "provider": provider,
        "user": { "id": user_id, "username": username },
    })))
}
