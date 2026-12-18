//! Sovereign Node metadata, discovery (`GET /api/node/info`), and admin configuration (`PATCH /api/admin/node`).
use axum::{Json, extract::State};
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;

use crate::{
    AppState,
    admin::Owner,
    config::Config,
    error::{ApiError, ApiResult},
    new_id, now,
};

pub const NODE_CAPABILITIES: &[&str] = &[
    "multi-node-v1",
    "key-auth-v1",
    "pq-e2ee-v1",
    "voice-sframe-256",
    "ws-msgpack-v1",
    "text-in-voice-v1",
    "voice-ingress-v1",
    "media-registry-v1",
    "room-policy-v1",
    "channel-members-v1",
    "group-dms-v1",
    "saved-messages-v1",
    "webhooks-v1",
    "bots-v1",
    "masquerade-v1",
    "permissions-52bit",
];

#[derive(Serialize, Clone, Debug)]
pub struct NodeInfo {
    pub node_id: String,
    pub community_id: String,
    pub name: String,
    pub region: String,
    pub country_code: String,
    pub version: String,
    pub registration_mode: String,
    pub fallback_urls: Vec<String>,
    pub capabilities: Vec<String>,
}

#[derive(sqlx::FromRow)]
struct NodeSettingsRow {
    fallback_urls: String,
    community_id: String,
    node_id: String,
    node_name: String,
    node_region: String,
    node_country: String,
    registration_mode: String,
}

fn sanitize_country(raw: &str) -> String {
    let cleaned: String = raw
        .trim()
        .chars()
        .filter(|c| c.is_ascii_alphabetic())
        .take(2)
        .collect();
    cleaned.to_ascii_uppercase()
}

/// Ensure this server instance has a persistent `node_id` and apply explicit env overrides on boot.
pub async fn init_node_info(pool: &SqlitePool, config: &Config) -> Result<(), sqlx::Error> {
    sqlx::query("UPDATE app_settings SET community_id=? WHERE id=1 AND community_id IS NULL")
        .bind(new_id())
        .execute(pool)
        .await?;
    let row: Option<(String, String, String, String)> = sqlx::query_as(
        "SELECT node_id, node_name, node_region, node_country FROM app_settings WHERE id = 1",
    )
    .fetch_optional(pool)
    .await?;

    let (mut node_id, mut node_name, mut node_region, mut node_country) =
        row.unwrap_or_else(|| {
            (
                String::new(),
                "Tiscord Node".into(),
                String::new(),
                String::new(),
            )
        });

    let mut changed = false;
    if node_id.trim().is_empty() {
        node_id = new_id();
        changed = true;
    }
    if let Some(ref env_name) = config.node_name {
        let t = env_name.trim();
        if !t.is_empty() && t != node_name {
            node_name = t.chars().take(64).collect();
            changed = true;
        }
    }
    if let Some(ref env_region) = config.node_region {
        let t = env_region.trim();
        if t != node_region {
            node_region = t.chars().take(64).collect();
            changed = true;
        }
    }
    if let Some(ref env_country) = config.node_country {
        let cc = sanitize_country(env_country);
        if cc != node_country {
            node_country = cc;
            changed = true;
        }
    }

    if changed {
        sqlx::query(
            "UPDATE app_settings
             SET node_id = ?, node_name = ?, node_region = ?, node_country = ?, updated_at = ?
             WHERE id = 1",
        )
        .bind(&node_id)
        .bind(&node_name)
        .bind(&node_region)
        .bind(&node_country)
        .bind(now())
        .execute(pool)
        .await?;
    }
    Ok(())
}

pub async fn load_node_info(s: &AppState) -> ApiResult<NodeInfo> {
    read_node_info(s, &s.db).await
}

async fn read_node_info(
    s: &AppState,
    executor: impl sqlx::Executor<'_, Database = sqlx::Sqlite>,
) -> ApiResult<NodeInfo> {
    let row: NodeSettingsRow = sqlx::query_as(
        "SELECT fallback_urls, community_id, node_id, node_name, node_region, node_country, registration_mode
         FROM app_settings WHERE id = 1",
    )
    .fetch_one(executor)
    .await?;

    let mut capabilities: Vec<_> = NODE_CAPABILITIES.iter().map(|c| (*c).to_string()).collect();
    if s.authority.is_some() {
        capabilities.push("peer-enrollment-v1".into());
        capabilities.push("hybrid-discovery-v1".into());
    }
    Ok(NodeInfo {
        fallback_urls: serde_json::from_str(&row.fallback_urls).unwrap_or_default(),
        community_id: row.community_id,
        node_id: row.node_id,
        name: if row.node_name.trim().is_empty() {
            "Tiscord Node".to_string()
        } else {
            row.node_name
        },
        region: row.node_region,
        country_code: row.node_country,
        version: env!("CARGO_PKG_VERSION").to_string(),
        registration_mode: row.registration_mode,
        capabilities,
    })
}

/// Public discovery + latency probe endpoint (no auth required).
pub async fn get_node_info(State(s): State<AppState>) -> ApiResult<Json<NodeInfo>> {
    Ok(Json(load_node_info(&s).await?))
}

#[derive(Deserialize)]
pub struct UpdateNodeInfoBody {
    pub fallback_urls: Option<Vec<String>>,
    pub name: Option<String>,
    pub region: Option<String>,
    pub country_code: Option<String>,
}

/// Installation owner can update this node's display label, region, and ISO-2 country code.
pub async fn update_node_info(
    State(s): State<AppState>,
    owner: Owner,
    Json(b): Json<UpdateNodeInfoBody>,
) -> ApiResult<Json<NodeInfo>> {
    if (b.name.is_some() && s.config.node_name.is_some())
        || (b.region.is_some() && s.config.node_region.is_some())
        || (b.country_code.is_some() && s.config.node_country.is_some())
    {
        return Err(ApiError::Conflict("field managed by server environment"));
    }
    let mut tx = s.db.begin_with("BEGIN IMMEDIATE").await?;
    let current = read_node_info(&s, &mut *tx).await?;
    let before = serde_json::json!({"fallback_urls":current.fallback_urls,"name":current.name,"region":current.region,"country_code":current.country_code});
    let mut urls = Vec::new();
    for raw in b.fallback_urls.unwrap_or(current.fallback_urls) {
        let invalid = ApiError::BadRequest("expected up to 8 distinct HTTPS origins");
        let Ok(url) = url::Url::parse(raw.trim()) else {
            return Err(invalid);
        };
        let origin = url.origin().ascii_serialization();
        if url.scheme() != "https"
            || raw.trim().trim_end_matches('/') != origin
            || urls.len() >= 8
            || urls.contains(&origin)
            || origin.len() > 300
        {
            return Err(invalid);
        }
        urls.push(origin);
    }
    let name = match b.name {
        Some(ref n) => {
            let t = n.trim();
            if t.is_empty() || t.chars().count() > 64 {
                return Err(ApiError::BadRequest("node name must be 1-64 characters"));
            }
            t.to_string()
        }
        None => current.name,
    };
    let region = match b.region {
        Some(ref r) => {
            let t = r.trim();
            if t.chars().count() > 64 {
                return Err(ApiError::BadRequest("region must be at most 64 characters"));
            }
            t.to_string()
        }
        None => current.region,
    };
    let country_code = match b.country_code {
        Some(ref c)
            if c.trim().is_empty()
                || (c.trim().len() == 2 && c.trim().bytes().all(|v| v.is_ascii_alphabetic())) =>
        {
            sanitize_country(c)
        }
        Some(_) => return Err(ApiError::BadRequest("expected a two-letter country code")),
        None => current.country_code,
    };

    sqlx::query(
        "UPDATE app_settings SET node_name = ?, node_region = ?, node_country = ?, fallback_urls = ?, updated_at = ? WHERE id = 1",
    )
    .bind(&name)
    .bind(&region)
    .bind(&country_code)
    .bind(serde_json::json!(urls).to_string())
    .bind(now())
    .execute(&mut *tx)
    .await?;
    crate::admin::record(&mut tx, &owner, "node.identity", &current.node_id, serde_json::json!({
        "before": before, "after":{"fallback_urls":urls,"name":name,"region":region,"country_code":country_code}
    })).await?;
    let saved = read_node_info(&s, &mut *tx).await?;
    tx.commit().await?;
    Ok(Json(saved))
}
