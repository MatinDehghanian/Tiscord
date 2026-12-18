//! A08: Enterprise OAuth2/OIDC SSO with configured IdP allowlist, CSRF state + PKCE (S256) +
//! nonce validation, server-side authorization-code exchange, cryptographic ID token verification,
//! cancellation safety, and duplicate-subject conflict protection.
//!
//! Configured via `TISCORD_OIDC_PROVIDERS` (JSON array of `OidcProviderConfig`).
//! Fails closed (`403 Forbidden`) when no provider is configured — never trusts client-supplied
//! plaintext `subject` claims.

use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::Duration,
};

use axum::{Json, extract::State, http::HeaderMap};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use jsonwebtoken::{Algorithm, DecodingKey, Validation, decode, decode_header, jwk::JwkSet};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use crate::{
    AppState,
    auth::{AuthUser, ClientIp, create_session, hash_password, issue_token_with_session},
    error::{ApiError, ApiResult},
    new_id, now,
};

const MAX_PENDING_STATES: usize = 4096;
const STATE_TTL_SECS: i64 = 300;

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct OidcProviderConfig {
    pub id: String,
    pub issuer: String,
    pub authorization_endpoint: String,
    pub token_endpoint: String,
    #[serde(default)]
    pub jwks_uri: Option<String>,
    /// Optional HS256 shared secret (primarily for controlled tests or symmetric enterprise IdPs).
    #[serde(default)]
    pub hs256_secret: Option<String>,
    pub client_id: String,
    pub client_secret: String,
    pub redirect_uri: String,
}

#[derive(Clone)]
struct PendingOidcState {
    provider: String,
    link_user_id: Option<String>,
    code_verifier: String,
    nonce: String,
    expires_at: i64,
}

#[derive(Clone)]
pub struct OidcStateStore {
    states: Arc<Mutex<HashMap<String, PendingOidcState>>>,
    providers: Arc<Mutex<HashMap<String, OidcProviderConfig>>>,
    http: reqwest::Client,
}

impl Default for OidcStateStore {
    fn default() -> Self {
        let mut providers = HashMap::new();
        if let Ok(raw) = std::env::var("TISCORD_OIDC_PROVIDERS")
            && !raw.trim().is_empty()
        {
            match serde_json::from_str::<Vec<OidcProviderConfig>>(&raw) {
                Ok(list) => {
                    for mut p in list {
                        p.id = p.id.trim().to_ascii_lowercase();
                        if !p.id.is_empty()
                            && !p.issuer.trim().is_empty()
                            && !p.token_endpoint.trim().is_empty()
                            && !p.client_id.trim().is_empty()
                            && (p.jwks_uri.is_some() || p.hs256_secret.is_some())
                        {
                            providers.insert(p.id.clone(), p);
                        }
                    }
                }
                Err(e) => {
                    tracing::error!("invalid TISCORD_OIDC_PROVIDERS JSON: {e}");
                }
            }
        }
        let http = reqwest::Client::builder()
            .use_preconfigured_tls(crate::config::outbound_tls_config())
            .timeout(Duration::from_secs(8))
            .build()
            .expect("oidc reqwest client");
        Self {
            states: Arc::new(Mutex::new(HashMap::new())),
            providers: Arc::new(Mutex::new(providers)),
            http,
        }
    }
}

impl OidcStateStore {
    #[cfg(test)]
    pub fn register_provider(&self, mut cfg: OidcProviderConfig) {
        cfg.id = cfg.id.trim().to_ascii_lowercase();
        let mut map = self.providers.lock().unwrap_or_else(|e| e.into_inner());
        map.insert(cfg.id.clone(), cfg);
    }

    fn get_provider(&self, id: &str) -> Option<OidcProviderConfig> {
        let map = self.providers.lock().unwrap_or_else(|e| e.into_inner());
        map.get(id).cloned()
    }

    fn issue(
        &self,
        provider: &str,
        link_user_id: Option<String>,
    ) -> Result<(String, String, String), ApiError> {
        let st = new_id();
        let nonce = new_id();
        let verifier_bytes =
            tiscord_crypto::random_bytes::<32>().map_err(|e| ApiError::Internal(e.to_string()))?;
        let code_verifier = URL_SAFE_NO_PAD.encode(verifier_bytes);
        let challenge_digest = Sha256::digest(code_verifier.as_bytes());
        let code_challenge = URL_SAFE_NO_PAD.encode(challenge_digest);

        let ts = now();
        let exp = ts + STATE_TTL_SECS;
        let mut map = self.states.lock().unwrap_or_else(|e| e.into_inner());
        map.retain(|_, entry| entry.expires_at > ts);
        if map.len() >= MAX_PENDING_STATES {
            return Err(ApiError::TooManyRequests(
                "too many pending SSO requests, try again shortly",
            ));
        }
        map.insert(
            st.clone(),
            PendingOidcState {
                provider: provider.to_string(),
                link_user_id,
                code_verifier,
                nonce: nonce.clone(),
                expires_at: exp,
            },
        );
        Ok((st, nonce, code_challenge))
    }

    fn consume(&self, state_token: &str) -> ApiResult<PendingOidcState> {
        let mut map = self.states.lock().unwrap_or_else(|e| e.into_inner());
        let entry = map.remove(state_token).ok_or(ApiError::Unauthorized)?;
        if entry.expires_at <= now() {
            return Err(ApiError::Unauthorized);
        }
        Ok(entry)
    }
}

fn validate_provider_id(raw: &str) -> Result<String, ApiError> {
    let provider = raw.trim().to_ascii_lowercase();
    if provider.is_empty()
        || provider.len() > 32
        || !provider
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err(ApiError::BadRequest("invalid SSO provider"));
    }
    Ok(provider)
}

fn build_authorization_url(
    cfg: &OidcProviderConfig,
    state: &str,
    nonce: &str,
    code_challenge: &str,
) -> Result<String, ApiError> {
    let mut url = url::Url::parse(&cfg.authorization_endpoint)
        .map_err(|_| ApiError::Internal("invalid OIDC authorization_endpoint".into()))?;
    url.query_pairs_mut()
        .append_pair("response_type", "code")
        .append_pair("client_id", &cfg.client_id)
        .append_pair("redirect_uri", &cfg.redirect_uri)
        .append_pair("scope", "openid profile email")
        .append_pair("state", state)
        .append_pair("nonce", nonce)
        .append_pair("code_challenge", code_challenge)
        .append_pair("code_challenge_method", "S256");
    Ok(url.to_string())
}

#[derive(Deserialize)]
pub struct OidcStartIn {
    pub provider: String,
}

pub async fn start_sso(
    State(s): State<AppState>,
    ClientIp(ip): ClientIp,
    Json(body): Json<OidcStartIn>,
) -> ApiResult<Json<Value>> {
    s.auth_limiter.check(&format!("sso:{ip}"))?;
    let provider = validate_provider_id(&body.provider)?;
    let cfg = s
        .oidc_states
        .get_provider(&provider)
        .ok_or(ApiError::Forbidden("SSO provider is not configured"))?;
    let (state_token, nonce, code_challenge) = s.oidc_states.issue(&provider, None)?;
    let authorization_url = build_authorization_url(&cfg, &state_token, &nonce, &code_challenge)?;
    Ok(Json(json!({
        "provider": provider,
        "state": state_token,
        "authorization_url": authorization_url,
    })))
}

pub async fn start_link_sso(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Json(body): Json<OidcStartIn>,
) -> ApiResult<Json<Value>> {
    crate::bots::ensure_human_caller(&s, &me).await?;
    s.auth_limiter.check(&format!("sso:link:{me}"))?;
    let provider = validate_provider_id(&body.provider)?;
    let cfg = s
        .oidc_states
        .get_provider(&provider)
        .ok_or(ApiError::Forbidden("SSO provider is not configured"))?;
    let (state_token, nonce, code_challenge) = s.oidc_states.issue(&provider, Some(me))?;
    let authorization_url = build_authorization_url(&cfg, &state_token, &nonce, &code_challenge)?;
    Ok(Json(json!({
        "provider": provider,
        "state": state_token,
        "authorization_url": authorization_url,
    })))
}

#[derive(Deserialize)]
pub struct OidcCallbackIn {
    pub state: String,
    #[serde(default)]
    pub error: Option<String>,
    #[serde(default)]
    pub code: Option<String>,
    #[serde(default)]
    pub totp_code: Option<String>,
    #[serde(default)]
    pub recovery_code: Option<String>,
}

#[derive(Deserialize)]
struct TokenExchangeResponse {
    id_token: String,
}

#[derive(Deserialize)]
struct IdTokenClaims {
    sub: String,
    #[serde(default)]
    nonce: Option<String>,
    #[serde(default)]
    email: Option<String>,
    #[serde(default)]
    preferred_username: Option<String>,
}

async fn verify_id_token(
    http: &reqwest::Client,
    cfg: &OidcProviderConfig,
    id_token: &str,
    expected_nonce: &str,
) -> ApiResult<IdTokenClaims> {
    let header = decode_header(id_token).map_err(|_| ApiError::Unauthorized)?;
    let (key, alg) = if let Some(ref jwks_uri) = cfg.jwks_uri {
        let jwks_text = http
            .get(jwks_uri)
            .send()
            .await
            .map_err(|_| ApiError::Unauthorized)?
            .text()
            .await
            .map_err(|_| ApiError::Unauthorized)?;
        let jwks: JwkSet = serde_json::from_str(&jwks_text).map_err(|_| ApiError::Unauthorized)?;
        let jwk = match header.kid.as_deref() {
            Some(kid) => jwks.find(kid),
            None => jwks.keys.first(),
        }
        .ok_or(ApiError::Unauthorized)?;
        let key = DecodingKey::from_jwk(jwk).map_err(|_| ApiError::Unauthorized)?;
        let alg = match header.alg {
            Algorithm::RS256 | Algorithm::ES256 | Algorithm::EdDSA => header.alg,
            _ => return Err(ApiError::Unauthorized),
        };
        (key, alg)
    } else if let Some(ref secret) = cfg.hs256_secret {
        if header.alg != Algorithm::HS256 {
            return Err(ApiError::Unauthorized);
        }
        let key =
            DecodingKey::from_secret(secret.as_bytes()).map_err(|_| ApiError::Unauthorized)?;
        (key, Algorithm::HS256)
    } else {
        return Err(ApiError::Forbidden("SSO provider is not configured"));
    };

    let mut validation = Validation::new(alg);
    validation.set_issuer(std::slice::from_ref(&cfg.issuer));
    validation.set_audience(std::slice::from_ref(&cfg.client_id));
    validation.validate_exp = true;

    let token_data =
        decode::<IdTokenClaims>(id_token, &key, &validation).map_err(|_| ApiError::Unauthorized)?;
    if token_data.claims.nonce.as_deref() != Some(expected_nonce) {
        return Err(ApiError::Unauthorized);
    }
    let sub = token_data.claims.sub.trim();
    if sub.is_empty() || sub.len() > 256 {
        return Err(ApiError::Unauthorized);
    }
    Ok(token_data.claims)
}

/// Completes OIDC/SSO callback:
/// - Rejects cancelled flows (`error` present) without creating or linking any account.
/// - Exchanges the authorization `code` server-side with PKCE `code_verifier` at the configured IdP.
/// - Verifies the IdP's cryptographic ID token signature, `iss`, `aud`, `exp`, and `nonce`.
/// - Rejects duplicate `subject` when linking to a different existing user (`409 Conflict`).
pub async fn callback_sso(
    State(s): State<AppState>,
    ClientIp(ip): ClientIp,
    headers: HeaderMap,
    Json(body): Json<OidcCallbackIn>,
) -> ApiResult<Json<Value>> {
    s.auth_limiter.check(&format!("sso:cb:{ip}"))?;
    let pending = s.oidc_states.consume(body.state.trim())?;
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
    let code = body
        .code
        .as_deref()
        .map(str::trim)
        .filter(|c| !c.is_empty() && c.len() <= 2048)
        .ok_or(ApiError::BadRequest("missing OIDC authorization code"))?;

    let cfg = s
        .oidc_states
        .get_provider(&pending.provider)
        .ok_or(ApiError::Forbidden("SSO provider is not configured"))?;

    let form_body = url::form_urlencoded::Serializer::new(String::new())
        .append_pair("grant_type", "authorization_code")
        .append_pair("code", code)
        .append_pair("redirect_uri", &cfg.redirect_uri)
        .append_pair("client_id", &cfg.client_id)
        .append_pair("client_secret", &cfg.client_secret)
        .append_pair("code_verifier", &pending.code_verifier)
        .finish();

    let token_resp = s
        .oidc_states
        .http
        .post(&cfg.token_endpoint)
        .header("content-type", "application/x-www-form-urlencoded")
        .body(form_body)
        .send()
        .await
        .map_err(|_| ApiError::Unauthorized)?;
    if !token_resp.status().is_success() {
        return Err(ApiError::Unauthorized);
    }
    let resp_text = token_resp
        .text()
        .await
        .map_err(|_| ApiError::Unauthorized)?;
    let token_payload: TokenExchangeResponse =
        serde_json::from_str(&resp_text).map_err(|_| ApiError::Unauthorized)?;

    let claims = verify_id_token(
        &s.oidc_states.http,
        &cfg,
        &token_payload.id_token,
        &pending.nonce,
    )
    .await?;
    let subject = claims.sub.trim();

    let existing: Option<(String,)> =
        sqlx::query_as("SELECT user_id FROM oidc_identities WHERE provider = ? AND subject = ?")
            .bind(&pending.provider)
            .bind(subject)
            .fetch_optional(&s.db)
            .await?;

    if let Some(target_uid) = pending.link_user_id {
        if let Some((bound_uid,)) = existing {
            if bound_uid != target_uid {
                return Err(ApiError::Conflict(
                    "SSO subject is already bound to another account",
                ));
            }
            return Ok(Json(json!({
                "linked": true,
                "provider": pending.provider,
                "user_id": target_uid,
            })));
        }
        sqlx::query(
            "INSERT INTO oidc_identities (provider, subject, user_id, email, created_at) VALUES (?, ?, ?, ?, ?)",
        )
        .bind(&pending.provider)
        .bind(subject)
        .bind(&target_uid)
        .bind(claims.email.as_deref())
        .bind(now())
        .execute(&s.db)
        .await?;
        return Ok(Json(json!({
            "linked": true,
            "provider": pending.provider,
            "user_id": target_uid,
        })));
    }

    let user_id = if let Some((uid,)) = existing {
        crate::user_totp::verify_for_user(
            &s,
            &uid,
            body.totp_code.as_deref(),
            body.recovery_code.as_deref(),
        )
        .await?;
        uid
    } else {
        let inst = crate::governance::load_instance_settings(&s).await?;
        if inst.registration_mode == "closed" {
            return Err(ApiError::Forbidden(
                "new registrations are currently closed by the administrator",
            ));
        }
        let base: String = claims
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
        let rand_pw = tiscord_crypto::b64u_encode(
            &tiscord_crypto::random_bytes::<32>().map_err(|e| ApiError::Internal(e.to_string()))?,
        );
        let pw_hash = hash_password(rand_pw).await?;
        let mut tx = s.db.begin().await?;
        sqlx::query(
            "INSERT INTO users (id, username, password_hash, created_at) VALUES (?, ?, ?, ?)",
        )
        .bind(&uid)
        .bind(&uname)
        .bind(&pw_hash)
        .bind(now())
        .execute(&mut *tx)
        .await?;
        sqlx::query(
            "INSERT INTO oidc_identities (provider, subject, user_id, email, created_at) VALUES (?, ?, ?, ?, ?)",
        )
        .bind(&pending.provider)
        .bind(subject)
        .bind(&uid)
        .bind(claims.email.as_deref())
        .bind(now())
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        crate::governance::on_user_registered(&s, &uid, &uname).await;
        uid
    };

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
        "provider": pending.provider,
        "user": { "id": user_id, "username": username },
    })))
}
