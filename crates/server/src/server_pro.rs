//! Server Icon & Banner, User Banner, AutoMod, Custom Server Stickers, and Server Templates.
use std::{collections::HashMap, path::PathBuf};

use axum::{
    Json,
    extract::{Multipart, Path, State},
    http::{HeaderMap, HeaderValue, header},
    response::IntoResponse,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::{
    AppState,
    auth::AuthUser,
    error::{ApiError, ApiResult},
    new_id, now,
    roles::{
        PERM_ADMINISTRATOR, PERM_MANAGE_EXPRESSIONS, PERM_MANAGE_MESSAGES, PERM_MANAGE_SERVER,
        broadcast_guild_event, effective_permissions, has_perm, log_audit, require_perm,
    },
};

pub const MAX_ICON_BYTES: usize = 2 * 1024 * 1024; // 2 MiB
pub const MAX_BANNER_BYTES: usize = 4 * 1024 * 1024; // 4 MiB
pub const MAX_STICKER_BYTES: usize = 1024 * 1024; // 1 MiB

pub fn detect_image_mime(bytes: &[u8]) -> Option<&'static str> {
    if bytes.len() >= 8 && bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
        Some("image/png")
    } else if bytes.len() >= 3 && bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        Some("image/jpeg")
    } else if bytes.len() >= 6 && (bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a")) {
        Some("image/gif")
    } else if bytes.len() >= 12 && bytes.starts_with(b"RIFF") && &bytes[8..12] == b"WEBP" {
        Some("image/webp")
    } else {
        None
    }
}

pub(crate) async fn read_multipart_image(
    mut mp: Multipart,
    max_bytes: usize,
) -> ApiResult<(Vec<u8>, &'static str)> {
    while let Some(field) = mp
        .next_field()
        .await
        .map_err(|_| ApiError::BadRequest("invalid multipart body"))?
    {
        if field.name() == Some("file") {
            let data = field
                .bytes()
                .await
                .map_err(|_| ApiError::BadRequest("image too large or unreadable"))?;
            if data.is_empty() {
                return Err(ApiError::BadRequest("empty image"));
            }
            if data.len() > max_bytes {
                return Err(ApiError::BadRequest("image exceeds size limit"));
            }
            let mime = detect_image_mime(&data).ok_or(ApiError::BadRequest(
                "image must be PNG, JPEG, GIF, or WebP",
            ))?;
            return Ok((data.to_vec(), mime));
        }
    }
    Err(ApiError::BadRequest("missing file field"))
}

fn valid_asset_id(id: &str) -> bool {
    uuid::Uuid::parse_str(id).is_ok()
}

fn asset_path(s: &AppState, folder: &str, id: &str) -> ApiResult<PathBuf> {
    if !valid_asset_id(id)
        || id.contains('/')
        || id.contains('\\')
        || id.contains("..")
        || id.contains('\0')
    {
        return Err(ApiError::NotFound);
    }
    Ok(PathBuf::from(&s.config.upload_dir).join(folder).join(id))
}

async fn serve_image_file(s: &AppState, folder: &str, id: &str) -> ApiResult<(HeaderMap, Vec<u8>)> {
    let path = asset_path(s, folder, id)?;
    let bytes = tokio::fs::read(path)
        .await
        .map_err(|_| ApiError::NotFound)?;
    let mime = detect_image_mime(&bytes).ok_or(ApiError::NotFound)?;
    let mut headers = HeaderMap::new();
    headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(mime));
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("public, max-age=604800"),
    );
    Ok((headers, bytes))
}

// ---------- 1. Server Icon & 2. Server Banner ----------

pub async fn upload_guild_icon(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path(guild): Path<String>,
    mp: Multipart,
) -> ApiResult<Json<crate::api::Guild>> {
    require_perm(
        &s,
        &guild,
        &me,
        PERM_MANAGE_SERVER,
        "missing Manage Server permission",
    )
    .await?;
    let (bytes, _) = read_multipart_image(mp, MAX_ICON_BYTES).await?;
    let path = asset_path(&s, "guild_icons", &guild)?;
    if let Some(parent) = path.parent() {
        tokio::fs::create_dir_all(parent)
            .await
            .map_err(|e| ApiError::Internal(e.to_string()))?;
    }
    tokio::fs::write(&path, &bytes)
        .await
        .map_err(|e| ApiError::Internal(e.to_string()))?;
    let ts = now();
    sqlx::query("UPDATE guilds SET icon_updated_at = ? WHERE id = ?")
        .bind(ts)
        .bind(&guild)
        .execute(&s.db)
        .await?;
    let g = crate::api::fetch_guild(&s, &guild).await?;
    log_audit(&s, &guild, &me, "guild.icon_updated", Some(&guild), &g.name).await;
    broadcast_guild_event(&s, &guild, "guild.updated", &g.clone().for_broadcast()).await;
    Ok(Json(g))
}

pub async fn delete_guild_icon(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path(guild): Path<String>,
) -> ApiResult<Json<crate::api::Guild>> {
    require_perm(
        &s,
        &guild,
        &me,
        PERM_MANAGE_SERVER,
        "missing Manage Server permission",
    )
    .await?;
    if let Ok(path) = asset_path(&s, "guild_icons", &guild) {
        let _ = tokio::fs::remove_file(path).await;
    }
    sqlx::query("UPDATE guilds SET icon_updated_at = NULL WHERE id = ?")
        .bind(&guild)
        .execute(&s.db)
        .await?;
    let g = crate::api::fetch_guild(&s, &guild).await?;
    log_audit(&s, &guild, &me, "guild.icon_removed", Some(&guild), &g.name).await;
    broadcast_guild_event(&s, &guild, "guild.updated", &g.clone().for_broadcast()).await;
    Ok(Json(g))
}

pub async fn get_guild_icon(
    State(s): State<AppState>,
    Path(guild): Path<String>,
) -> ApiResult<impl IntoResponse> {
    if !valid_asset_id(&guild) {
        return Err(ApiError::NotFound);
    }
    let exists: Option<(i64,)> =
        sqlx::query_as("SELECT 1 FROM guilds WHERE id = ? AND icon_updated_at IS NOT NULL")
            .bind(&guild)
            .fetch_optional(&s.db)
            .await?;
    if exists.is_none() {
        return Err(ApiError::NotFound);
    }
    serve_image_file(&s, "guild_icons", &guild).await
}

pub async fn upload_guild_banner(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path(guild): Path<String>,
    mp: Multipart,
) -> ApiResult<Json<crate::api::Guild>> {
    require_perm(
        &s,
        &guild,
        &me,
        PERM_MANAGE_SERVER,
        "missing Manage Server permission",
    )
    .await?;
    let (bytes, _) = read_multipart_image(mp, MAX_BANNER_BYTES).await?;
    let path = asset_path(&s, "guild_banners", &guild)?;
    if let Some(parent) = path.parent() {
        tokio::fs::create_dir_all(parent)
            .await
            .map_err(|e| ApiError::Internal(e.to_string()))?;
    }
    tokio::fs::write(&path, &bytes)
        .await
        .map_err(|e| ApiError::Internal(e.to_string()))?;
    let ts = now();
    sqlx::query("UPDATE guilds SET banner_updated_at = ? WHERE id = ?")
        .bind(ts)
        .bind(&guild)
        .execute(&s.db)
        .await?;
    let g = crate::api::fetch_guild(&s, &guild).await?;
    log_audit(
        &s,
        &guild,
        &me,
        "guild.banner_updated",
        Some(&guild),
        &g.name,
    )
    .await;
    broadcast_guild_event(&s, &guild, "guild.updated", &g.clone().for_broadcast()).await;
    Ok(Json(g))
}

pub async fn delete_guild_banner(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path(guild): Path<String>,
) -> ApiResult<Json<crate::api::Guild>> {
    require_perm(
        &s,
        &guild,
        &me,
        PERM_MANAGE_SERVER,
        "missing Manage Server permission",
    )
    .await?;
    if let Ok(path) = asset_path(&s, "guild_banners", &guild) {
        let _ = tokio::fs::remove_file(path).await;
    }
    sqlx::query("UPDATE guilds SET banner_updated_at = NULL WHERE id = ?")
        .bind(&guild)
        .execute(&s.db)
        .await?;
    let g = crate::api::fetch_guild(&s, &guild).await?;
    log_audit(
        &s,
        &guild,
        &me,
        "guild.banner_removed",
        Some(&guild),
        &g.name,
    )
    .await;
    broadcast_guild_event(&s, &guild, "guild.updated", &g.clone().for_broadcast()).await;
    Ok(Json(g))
}

pub async fn get_guild_banner(
    State(s): State<AppState>,
    Path(guild): Path<String>,
) -> ApiResult<impl IntoResponse> {
    if !valid_asset_id(&guild) {
        return Err(ApiError::NotFound);
    }
    let exists: Option<(i64,)> =
        sqlx::query_as("SELECT 1 FROM guilds WHERE id = ? AND banner_updated_at IS NOT NULL")
            .bind(&guild)
            .fetch_optional(&s.db)
            .await?;
    if exists.is_none() {
        return Err(ApiError::NotFound);
    }
    serve_image_file(&s, "guild_banners", &guild).await
}

// ---------- 3. User Profile Banner ----------

pub async fn upload_user_banner(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    mp: Multipart,
) -> ApiResult<Json<Value>> {
    let (bytes, _) = read_multipart_image(mp, MAX_BANNER_BYTES).await?;
    let path = asset_path(&s, "user_banners", &me)?;
    if let Some(parent) = path.parent() {
        tokio::fs::create_dir_all(parent)
            .await
            .map_err(|e| ApiError::Internal(e.to_string()))?;
    }
    tokio::fs::write(&path, &bytes)
        .await
        .map_err(|e| ApiError::Internal(e.to_string()))?;
    let ts = now();
    sqlx::query("UPDATE users SET banner_updated_at = ? WHERE id = ?")
        .bind(ts)
        .bind(&me)
        .execute(&s.db)
        .await?;
    crate::rich::broadcast_user_profile(&s, &me).await;
    Ok(Json(json!({ "banner_updated_at": ts })))
}

pub async fn delete_user_banner(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
) -> ApiResult<Json<Value>> {
    if let Ok(path) = asset_path(&s, "user_banners", &me) {
        let _ = tokio::fs::remove_file(path).await;
    }
    sqlx::query("UPDATE users SET banner_updated_at = NULL WHERE id = ?")
        .bind(&me)
        .execute(&s.db)
        .await?;
    crate::rich::broadcast_user_profile(&s, &me).await;
    Ok(Json(json!({ "banner_updated_at": null })))
}

pub async fn get_user_banner(
    State(s): State<AppState>,
    Path(uid): Path<String>,
) -> ApiResult<impl IntoResponse> {
    if !valid_asset_id(&uid) {
        return Err(ApiError::NotFound);
    }
    let exists: Option<(i64,)> =
        sqlx::query_as("SELECT 1 FROM users WHERE id = ? AND banner_updated_at IS NOT NULL")
            .bind(&uid)
            .fetch_optional(&s.db)
            .await?;
    if exists.is_none() {
        return Err(ApiError::NotFound);
    }
    serve_image_file(&s, "user_banners", &uid).await
}

// ---------- 14. AutoMod ----------

#[derive(Serialize, Deserialize, Clone)]
pub struct AutoModConfig {
    pub enabled: bool,
    pub blocked_words: Vec<String>,
    pub block_links: bool,
    pub max_mentions: i64,
    /// 'block' | 'timeout'
    pub action: String,
    pub timeout_secs: i64,
}

impl Default for AutoModConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            blocked_words: Vec::new(),
            block_links: false,
            max_mentions: 0,
            action: "block".to_string(),
            timeout_secs: 300,
        }
    }
}

#[derive(sqlx::FromRow)]
struct AutoModRow {
    enabled: i64,
    blocked_words: String,
    block_links: i64,
    max_mentions: i64,
    action: String,
    timeout_secs: i64,
}

fn parse_words(raw: &str) -> Vec<String> {
    raw.split([',', '\n'])
        .map(str::trim)
        .filter(|w| !w.is_empty())
        .map(|w| w.to_lowercase())
        .collect()
}

pub async fn load_automod(s: &AppState, guild_id: &str) -> ApiResult<AutoModConfig> {
    let row: Option<AutoModRow> = sqlx::query_as(
        "SELECT enabled, blocked_words, block_links, max_mentions, action, timeout_secs
         FROM guild_automod WHERE guild_id = ?",
    )
    .bind(guild_id)
    .fetch_optional(&s.db)
    .await?;
    Ok(match row {
        Some(r) => AutoModConfig {
            enabled: r.enabled != 0,
            blocked_words: parse_words(&r.blocked_words),
            block_links: r.block_links != 0,
            max_mentions: r.max_mentions,
            action: r.action,
            timeout_secs: r.timeout_secs,
        },
        None => AutoModConfig::default(),
    })
}

pub async fn get_automod(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path(guild): Path<String>,
) -> ApiResult<Json<AutoModConfig>> {
    require_perm(
        &s,
        &guild,
        &me,
        PERM_MANAGE_SERVER,
        "missing Manage Server permission",
    )
    .await?;
    Ok(Json(load_automod(&s, &guild).await?))
}

pub async fn update_automod(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path(guild): Path<String>,
    Json(b): Json<AutoModConfig>,
) -> ApiResult<Json<AutoModConfig>> {
    require_perm(
        &s,
        &guild,
        &me,
        PERM_MANAGE_SERVER,
        "missing Manage Server permission",
    )
    .await?;
    let words: Vec<String> = b
        .blocked_words
        .into_iter()
        .flat_map(|w| parse_words(&w))
        .take(200)
        .collect();
    let joined = words.join("\n");
    let action = if b.action == "timeout" {
        "timeout"
    } else {
        "block"
    };
    let max_mentions = b.max_mentions.clamp(0, 50);
    let timeout_secs = b.timeout_secs.clamp(30, 7 * 24 * 3600);

    sqlx::query(
        "INSERT INTO guild_automod (guild_id, enabled, blocked_words, block_links, max_mentions, action, timeout_secs, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
         ON CONFLICT(guild_id) DO UPDATE SET
           enabled = ?2, blocked_words = ?3, block_links = ?4, max_mentions = ?5,
           action = ?6, timeout_secs = ?7, updated_at = ?8",
    )
    .bind(&guild)
    .bind(b.enabled as i64)
    .bind(&joined)
    .bind(b.block_links as i64)
    .bind(max_mentions)
    .bind(action)
    .bind(timeout_secs)
    .bind(now())
    .execute(&s.db)
    .await?;

    let out = AutoModConfig {
        enabled: b.enabled,
        blocked_words: words,
        block_links: b.block_links,
        max_mentions,
        action: action.to_string(),
        timeout_secs,
    };
    log_audit(
        &s,
        &guild,
        &me,
        "automod.updated",
        None,
        &format!(
            "enabled={}, words={}, block_links={}, action={}",
            out.enabled,
            out.blocked_words.len(),
            out.block_links,
            out.action
        ),
    )
    .await;
    Ok(Json(out))
}

/// Checks message text against the guild's AutoMod policy. Moderators (`MANAGE_MESSAGES` / `ADMINISTRATOR`) bypass.
pub async fn check_automod(
    s: &AppState,
    guild_id: &str,
    user_id: &str,
    content: &str,
) -> ApiResult<()> {
    if content.is_empty() {
        return Ok(());
    }
    let perms = effective_permissions(s, guild_id, user_id)
        .await?
        .unwrap_or(0);
    if has_perm(perms, PERM_ADMINISTRATOR) || has_perm(perms, PERM_MANAGE_MESSAGES) {
        return Ok(());
    }
    let cfg = load_automod(s, guild_id).await?;
    if !cfg.enabled {
        return Ok(());
    }

    let low = content.to_lowercase();
    let mut violation: Option<String> = None;

    for w in &cfg.blocked_words {
        if !w.is_empty() && low.contains(w) {
            violation = Some(format!("blocked word: \"{w}\""));
            break;
        }
    }

    if violation.is_none()
        && cfg.block_links
        && (low.contains("http://")
            || low.contains("https://")
            || low.contains("www.")
            || low.split_whitespace().any(|tok| {
                let t = tok.trim_matches(|c: char| !c.is_alphanumeric() && c != '.' && c != '-');
                matches!(
                    t.rsplit_once('.').map(|(_, tld)| tld),
                    Some("com" | "net" | "org" | "io" | "ir" | "gg" | "me" | "tv" | "co" | "xyz")
                )
            }))
    {
        violation = Some("links are blocked by AutoMod".to_string());
    }

    if violation.is_none() && cfg.max_mentions > 0 {
        let parsed = crate::parser::parse_mentions(content);
        let count = (parsed.usernames.len()
            + parsed.user_ids.len()
            + parsed.role_ids.len()
            + usize::from(parsed.everyone)
            + usize::from(parsed.here)) as i64;
        if count > cfg.max_mentions {
            violation = Some(format!(
                "too many mentions ({count} > {})",
                cfg.max_mentions
            ));
        }
    }

    let Some(reason) = violation else {
        return Ok(());
    };

    if cfg.action == "timeout" {
        let until = now() + cfg.timeout_secs;
        let _ = sqlx::query(
            "UPDATE guild_members SET timed_out_until = ? WHERE guild_id = ? AND user_id = ?",
        )
        .bind(until)
        .bind(guild_id)
        .bind(user_id)
        .execute(&s.db)
        .await;
        if let Some(vs) = s.hub.voice_get(user_id).await
            && vs.guild_id == guild_id
        {
            if let Some(left) = s.hub.voice_leave(user_id, None).await {
                crate::api::broadcast_voice_state(s, guild_id, &left, false).await;
            }
            crate::media::evict(s, &vs.channel_id, user_id).await;
            s.hub
                .send(user_id, "voice.kicked", json!({ "guild_id": guild_id }))
                .await;
        }
        crate::roles::broadcast_roster_viewers(
            s,
            guild_id,
            Some(user_id),
            "guild.member_timeout",
            &json!({ "guild_id": guild_id, "user_id": user_id, "timed_out_until": until }),
        )
        .await;
        log_audit(
            s,
            guild_id,
            user_id,
            "automod.timeout",
            Some(user_id),
            &reason,
        )
        .await;
        return Err(ApiError::Forbidden(
            "message blocked by AutoMod and you were temporarily timed out",
        ));
    }

    log_audit(
        s,
        guild_id,
        user_id,
        "automod.blocked",
        Some(user_id),
        &reason,
    )
    .await;
    Err(ApiError::Forbidden("message blocked by server AutoMod"))
}

// ---------- 17. Custom Server Stickers ----------

#[derive(Serialize, sqlx::FromRow)]
pub struct GuildStickerOut {
    pub id: String,
    pub guild_id: String,
    pub name: String,
    pub description: String,
    pub mime: String,
    pub created_at: i64,
}

pub async fn list_stickers(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path(guild): Path<String>,
) -> ApiResult<Json<Vec<GuildStickerOut>>> {
    if effective_permissions(&s, &guild, &me).await?.is_none() {
        return Err(ApiError::Forbidden("not a member"));
    }
    let rows: Vec<GuildStickerOut> = sqlx::query_as(
        "SELECT id, guild_id, name, description, mime, created_at
         FROM guild_stickers WHERE guild_id = ? ORDER BY created_at ASC",
    )
    .bind(&guild)
    .fetch_all(&s.db)
    .await?;
    Ok(Json(rows))
}

pub async fn upload_sticker(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path(guild): Path<String>,
    mut mp: Multipart,
) -> ApiResult<Json<GuildStickerOut>> {
    let perms = effective_permissions(&s, &guild, &me)
        .await?
        .ok_or(ApiError::Forbidden("not a member"))?;
    if !has_perm(perms, PERM_MANAGE_SERVER) && !has_perm(perms, PERM_MANAGE_EXPRESSIONS) {
        return Err(ApiError::Forbidden(
            "missing Manage Expressions or Manage Server permission",
        ));
    }
    let mut name = String::new();
    let mut description = String::new();
    let mut data: Option<Vec<u8>> = None;

    while let Some(field) = mp
        .next_field()
        .await
        .map_err(|_| ApiError::BadRequest("invalid multipart"))?
    {
        match field.name() {
            Some("name") => name = field.text().await.unwrap_or_default(),
            Some("description") => description = field.text().await.unwrap_or_default(),
            Some("file") => {
                let bytes = field
                    .bytes()
                    .await
                    .map_err(|_| ApiError::BadRequest("invalid file"))?;
                if bytes.is_empty() || bytes.len() > MAX_STICKER_BYTES {
                    return Err(ApiError::BadRequest("sticker image must be under 1 MiB"));
                }
                data = Some(bytes.to_vec());
            }
            _ => {}
        }
    }
    let clean_name = name.trim();
    if clean_name.is_empty() || clean_name.len() > 32 {
        return Err(ApiError::BadRequest("sticker name must be 1-32 characters"));
    }
    let clean_desc = description.trim().chars().take(120).collect::<String>();
    let bytes = data.ok_or(ApiError::BadRequest("missing sticker image"))?;
    let mime = detect_image_mime(&bytes).ok_or(ApiError::BadRequest(
        "sticker must be PNG, JPEG, GIF, or WebP",
    ))?;

    let (count,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM guild_stickers WHERE guild_id = ?")
        .bind(&guild)
        .fetch_one(&s.db)
        .await?;
    if count >= 60 {
        return Err(ApiError::BadRequest("server sticker limit (60) reached"));
    }

    let id = new_id();
    let ts = now();
    let path = asset_path(&s, "stickers", &id)?;
    if let Some(parent) = path.parent() {
        tokio::fs::create_dir_all(parent)
            .await
            .map_err(|e| ApiError::Internal(e.to_string()))?;
    }
    tokio::fs::write(&path, &bytes)
        .await
        .map_err(|e| ApiError::Internal(e.to_string()))?;

    sqlx::query(
        "INSERT INTO guild_stickers (id, guild_id, name, description, mime, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&id)
    .bind(&guild)
    .bind(clean_name)
    .bind(&clean_desc)
    .bind(mime)
    .bind(&me)
    .bind(ts)
    .execute(&s.db)
    .await?;

    let out = GuildStickerOut {
        id: id.clone(),
        guild_id: guild.clone(),
        name: clean_name.to_string(),
        description: clean_desc,
        mime: mime.to_string(),
        created_at: ts,
    };
    log_audit(&s, &guild, &me, "sticker.created", Some(&id), clean_name).await;
    broadcast_guild_event(
        &s,
        &guild,
        "guild.stickers_updated",
        &json!({ "guild_id": guild }),
    )
    .await;
    Ok(Json(out))
}

pub async fn delete_sticker(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path((guild, sid)): Path<(String, String)>,
) -> ApiResult<Json<Value>> {
    let perms = effective_permissions(&s, &guild, &me)
        .await?
        .ok_or(ApiError::Forbidden("not a member"))?;
    if !has_perm(perms, PERM_MANAGE_SERVER) && !has_perm(perms, PERM_MANAGE_EXPRESSIONS) {
        return Err(ApiError::Forbidden(
            "missing Manage Expressions or Manage Server permission",
        ));
    }
    let row: Option<(String,)> =
        sqlx::query_as("SELECT name FROM guild_stickers WHERE id = ? AND guild_id = ?")
            .bind(&sid)
            .bind(&guild)
            .fetch_optional(&s.db)
            .await?;
    let (name,) = row.ok_or(ApiError::NotFound)?;
    sqlx::query("DELETE FROM guild_stickers WHERE id = ?")
        .bind(&sid)
        .execute(&s.db)
        .await?;
    if let Ok(path) = asset_path(&s, "stickers", &sid) {
        let _ = tokio::fs::remove_file(path).await;
    }
    log_audit(&s, &guild, &me, "sticker.deleted", Some(&sid), &name).await;
    broadcast_guild_event(
        &s,
        &guild,
        "guild.stickers_updated",
        &json!({ "guild_id": guild }),
    )
    .await;
    Ok(Json(json!({ "deleted": true })))
}

pub async fn get_sticker(
    State(s): State<AppState>,
    Path(sid): Path<String>,
) -> ApiResult<impl IntoResponse> {
    let row: Option<(String,)> = sqlx::query_as("SELECT mime FROM guild_stickers WHERE id = ?")
        .bind(&sid)
        .fetch_optional(&s.db)
        .await?;
    let (mime,) = row.ok_or(ApiError::NotFound)?;
    let path = asset_path(&s, "stickers", &sid)?;
    let bytes = tokio::fs::read(path)
        .await
        .map_err(|_| ApiError::NotFound)?;
    let mut headers = HeaderMap::new();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_str(&mime).unwrap_or(HeaderValue::from_static("image/png")),
    );
    headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("public, max-age=604800"),
    );
    Ok((headers, bytes))
}

// ---------- 19. Server Templates ----------

#[derive(Serialize, Deserialize, Clone)]
struct TemplateCategory {
    key: String,
    name: String,
    position: i64,
}

#[derive(Serialize, Deserialize, Clone)]
struct TemplateChannel {
    name: String,
    kind: String,
    category_key: Option<String>,
    position: i64,
    user_limit: i64,
    bitrate: i64,
    slowmode_secs: i64,
}

#[derive(Serialize, Deserialize, Clone)]
struct TemplateRole {
    name: String,
    color: String,
    permissions: i64,
    position: i64,
    is_default: bool,
    hoist: bool,
    icon: String,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct TemplateSnapshot {
    categories: Vec<TemplateCategory>,
    channels: Vec<TemplateChannel>,
    roles: Vec<TemplateRole>,
}

#[derive(Serialize)]
pub struct TemplateOut {
    pub code: String,
    pub source_guild_id: String,
    pub name: String,
    pub description: String,
    pub uses: i64,
    pub created_at: i64,
    pub summary: Value,
}

#[derive(sqlx::FromRow)]
struct TemplateRow {
    code: String,
    source_guild_id: String,
    name: String,
    description: String,
    snapshot_json: String,
    uses: i64,
    created_at: i64,
}

impl TemplateRow {
    fn into_out(self) -> TemplateOut {
        let snap: TemplateSnapshot =
            serde_json::from_str(&self.snapshot_json).unwrap_or(TemplateSnapshot {
                categories: Vec::new(),
                channels: Vec::new(),
                roles: Vec::new(),
            });
        TemplateOut {
            code: self.code,
            source_guild_id: self.source_guild_id,
            name: self.name,
            description: self.description,
            uses: self.uses,
            created_at: self.created_at,
            summary: json!({
                "categories": snap.categories.len(),
                "channels": snap.channels.len(),
                "roles": snap.roles.len(),
                "channel_names": snap.channels.iter().map(|c| format!("{}{}", if c.kind == "text" { "#" } else { "🔊 " }, c.name)).take(12).collect::<Vec<_>>(),
            }),
        }
    }
}

#[derive(sqlx::FromRow)]
struct SnapChanRow {
    name: String,
    kind: String,
    category_id: Option<String>,
    position: i64,
    user_limit: i64,
    bitrate: i64,
    slowmode_secs: i64,
}

#[derive(sqlx::FromRow)]
struct SnapRoleRow {
    name: String,
    color: String,
    permissions: i64,
    position: i64,
    is_default: i64,
    hoist: i64,
    icon: String,
}

pub(crate) async fn capture_guild_snapshot(
    s: &AppState,
    guild_id: &str,
) -> ApiResult<TemplateSnapshot> {
    let cats: Vec<(String, String, i64)> = sqlx::query_as(
        "SELECT id, name, position FROM channel_categories WHERE guild_id = ? ORDER BY position ASC, created_at ASC",
    )
    .bind(guild_id)
    .fetch_all(&s.db)
    .await?;

    let chans: Vec<SnapChanRow> = sqlx::query_as(
        "SELECT name, kind, category_id, position, user_limit, bitrate, slowmode_secs
         FROM channels WHERE guild_id = ? ORDER BY position ASC, created_at ASC",
    )
    .bind(guild_id)
    .fetch_all(&s.db)
    .await?;

    let roles: Vec<SnapRoleRow> = sqlx::query_as(
        "SELECT name, color, permissions, position, is_default, hoist, icon
         FROM guild_roles WHERE guild_id = ? ORDER BY position DESC, created_at ASC",
    )
    .bind(guild_id)
    .fetch_all(&s.db)
    .await?;

    Ok(TemplateSnapshot {
        categories: cats
            .into_iter()
            .map(|(id, name, position)| TemplateCategory {
                key: id,
                name,
                position,
            })
            .collect(),
        channels: chans
            .into_iter()
            .map(|c| TemplateChannel {
                name: c.name,
                kind: c.kind,
                category_key: c.category_id,
                position: c.position,
                user_limit: c.user_limit,
                bitrate: c.bitrate,
                slowmode_secs: c.slowmode_secs,
            })
            .collect(),
        roles: roles
            .into_iter()
            .map(|r| TemplateRole {
                name: r.name,
                color: r.color,
                permissions: r.permissions,
                position: r.position,
                is_default: r.is_default != 0,
                hoist: r.hoist != 0,
                icon: r.icon,
            })
            .collect(),
    })
}

pub async fn list_templates(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path(guild): Path<String>,
) -> ApiResult<Json<Vec<TemplateOut>>> {
    require_perm(
        &s,
        &guild,
        &me,
        PERM_MANAGE_SERVER,
        "missing Manage Server permission",
    )
    .await?;
    let rows: Vec<TemplateRow> = sqlx::query_as(
        "SELECT code, source_guild_id, name, description, snapshot_json, uses, created_at
         FROM guild_templates WHERE source_guild_id = ? ORDER BY created_at DESC",
    )
    .bind(&guild)
    .fetch_all(&s.db)
    .await?;
    Ok(Json(rows.into_iter().map(TemplateRow::into_out).collect()))
}

#[derive(Deserialize)]
pub struct CreateTemplateBody {
    name: String,
    #[serde(default)]
    description: String,
}

pub async fn create_template(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path(guild): Path<String>,
    Json(b): Json<CreateTemplateBody>,
) -> ApiResult<Json<TemplateOut>> {
    require_perm(
        &s,
        &guild,
        &me,
        PERM_MANAGE_SERVER,
        "missing Manage Server permission",
    )
    .await?;
    let name = b.name.trim();
    if name.is_empty() || name.len() > 64 {
        return Err(ApiError::BadRequest(
            "template name must be 1-64 characters",
        ));
    }
    let desc: String = b.description.trim().chars().take(200).collect();
    let snap = capture_guild_snapshot(&s, &guild).await?;
    let snap_json = serde_json::to_string(&snap).map_err(|e| ApiError::Internal(e.to_string()))?;
    let code: String = format!(
        "tpl_{}",
        new_id()
            .chars()
            .filter(|c| *c != '-')
            .take(10)
            .collect::<String>()
    );
    let ts = now();

    sqlx::query(
        "INSERT INTO guild_templates (code, source_guild_id, name, description, snapshot_json, created_by, uses, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 0, ?)",
    )
    .bind(&code)
    .bind(&guild)
    .bind(name)
    .bind(&desc)
    .bind(&snap_json)
    .bind(&me)
    .bind(ts)
    .execute(&s.db)
    .await?;

    log_audit(
        &s,
        &guild,
        &me,
        "template.created",
        None,
        &format!("{name} ({code})"),
    )
    .await;
    Ok(Json(
        TemplateRow {
            code,
            source_guild_id: guild,
            name: name.to_string(),
            description: desc,
            snapshot_json: snap_json,
            uses: 0,
            created_at: ts,
        }
        .into_out(),
    ))
}

pub async fn delete_template(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path((guild, code)): Path<(String, String)>,
) -> ApiResult<Json<Value>> {
    require_perm(
        &s,
        &guild,
        &me,
        PERM_MANAGE_SERVER,
        "missing Manage Server permission",
    )
    .await?;
    let r = sqlx::query("DELETE FROM guild_templates WHERE source_guild_id = ? AND code = ?")
        .bind(&guild)
        .bind(&code)
        .execute(&s.db)
        .await?;
    if r.rows_affected() == 0 {
        return Err(ApiError::NotFound);
    }
    log_audit(&s, &guild, &me, "template.deleted", None, &code).await;
    Ok(Json(json!({ "deleted": true })))
}

pub async fn get_template(
    State(s): State<AppState>,
    AuthUser(_me): AuthUser,
    Path(code): Path<String>,
) -> ApiResult<Json<TemplateOut>> {
    let row: TemplateRow = sqlx::query_as(
        "SELECT code, source_guild_id, name, description, snapshot_json, uses, created_at
         FROM guild_templates WHERE code = ?",
    )
    .bind(code.trim())
    .fetch_optional(&s.db)
    .await?
    .ok_or(ApiError::NotFound)?;
    Ok(Json(row.into_out()))
}

#[derive(Deserialize)]
pub struct ApplyTemplateBody {
    name: String,
}

pub async fn apply_template(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path(code): Path<String>,
    Json(b): Json<ApplyTemplateBody>,
) -> ApiResult<Json<crate::api::Guild>> {
    s.action_limiter.check_create(&me)?;
    crate::governance::require_can_create_server(&s, &me).await?;
    let inst = crate::governance::load_instance_settings(&s).await?;
    let name = b.name.trim();
    if name.is_empty() || name.len() > 64 {
        return Err(ApiError::BadRequest("server name must be 1-64 characters"));
    }
    let row: TemplateRow = sqlx::query_as(
        "SELECT code, source_guild_id, name, description, snapshot_json, uses, created_at
         FROM guild_templates WHERE code = ?",
    )
    .bind(code.trim())
    .fetch_optional(&s.db)
    .await?
    .ok_or(ApiError::NotFound)?;
    let snap: TemplateSnapshot =
        serde_json::from_str(&row.snapshot_json).map_err(|e| ApiError::Internal(e.to_string()))?;

    let gid = new_id();
    let invite: String = new_id().chars().filter(|c| *c != '-').take(8).collect();
    let ts = now();
    let mut tx = s.db.begin_with("BEGIN IMMEDIATE").await?;
    crate::governance::require_can_create_server_conn(&mut tx, &me).await?;

    sqlx::query(
        "INSERT INTO guilds (id, name, owner_id, invite_code, created_at) VALUES (?, ?, ?, ?, ?)",
    )
    .bind(&gid)
    .bind(name)
    .bind(&me)
    .bind(&invite)
    .bind(ts)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "INSERT INTO guild_members (guild_id, user_id, role, joined_at) VALUES (?, ?, 'owner', ?)",
    )
    .bind(&gid)
    .bind(&me)
    .bind(ts)
    .execute(&mut *tx)
    .await?;

    // Clone categories (capped by instance policy)
    let mut cat_map: HashMap<String, String> = HashMap::new();
    for cat in snap
        .categories
        .iter()
        .take(inst.max_categories_per_guild as usize)
    {
        let new_cid = new_id();
        sqlx::query(
            "INSERT INTO channel_categories (id, guild_id, name, position, created_at) VALUES (?, ?, ?, ?, ?)",
        )
        .bind(&new_cid)
        .bind(&gid)
        .bind(&cat.name)
        .bind(cat.position)
        .bind(ts)
        .execute(&mut *tx)
        .await?;
        cat_map.insert(cat.key.clone(), new_cid);
    }

    // Clone channels (capped by instance policy; fallback to default general/Lobby if snapshot had none)
    if snap.channels.is_empty() {
        for (n, k) in [("general", "text"), ("Lobby", "voice")] {
            sqlx::query("INSERT INTO channels (id, guild_id, name, kind, created_at) VALUES (?, ?, ?, ?, ?)")
                .bind(new_id())
                .bind(&gid)
                .bind(n)
                .bind(k)
                .bind(ts)
                .execute(&mut *tx)
                .await?;
        }
    } else {
        for ch in snap
            .channels
            .iter()
            .take(inst.max_channels_per_guild as usize)
        {
            let mapped_cat = ch
                .category_key
                .as_ref()
                .and_then(|k| cat_map.get(k))
                .cloned();
            sqlx::query(
                "INSERT INTO channels (id, guild_id, name, kind, category_id, position, user_limit, bitrate, slowmode_secs, created_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            )
            .bind(new_id())
            .bind(&gid)
            .bind(&ch.name)
            .bind(&ch.kind)
            .bind(&mapped_cat)
            .bind(ch.position)
            .bind(ch.user_limit)
            .bind(ch.bitrate)
            .bind(ch.slowmode_secs)
            .bind(ts)
            .execute(&mut *tx)
            .await?;
        }
    }

    // Clone roles (capped by instance policy; ensure @everyone exists; never copy Primary server quotas)
    let has_default = snap.roles.iter().any(|r| r.is_default);
    if !has_default {
        crate::roles::seed_guild_roles_conn(&mut *tx, &gid).await?;
    } else {
        for r in snap.roles.iter().take(inst.max_roles_per_guild as usize) {
            sqlx::query(
                "INSERT INTO guild_roles (id, guild_id, name, color, permissions, position, is_default, hoist, icon, created_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            )
            .bind(new_id())
            .bind(&gid)
            .bind(&r.name)
            .bind(&r.color)
            .bind(r.permissions)
            .bind(r.position)
            .bind(r.is_default as i64)
            .bind(r.hoist as i64)
            .bind(&r.icon)
            .bind(ts)
            .execute(&mut *tx)
            .await?;
        }
    }

    sqlx::query("UPDATE guild_templates SET uses = uses + 1 WHERE code = ?")
        .bind(&row.code)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;

    crate::governance::maybe_claim_primary_guild(&s, &gid, &me).await;
    let g = crate::api::fetch_guild(&s, &gid).await?;
    Ok(Json(g))
}
