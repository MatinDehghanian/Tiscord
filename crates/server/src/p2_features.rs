//! P2 features: Polls (C03), Permission-Checked Bookmarks (C04), Message Edit History (C06), and DM Privacy (B06).

use axum::{
    Json,
    extract::{Path, State},
};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::{
    AppState,
    auth::AuthUser,
    error::{ApiError, ApiResult},
    new_id, now,
    roles::{PERM_SEND_MESSAGES, PERM_VIEW_CHANNEL, require_channel_perm},
};

// ---------- C03: Polls ----------

#[derive(Deserialize)]
pub struct CreatePollIn {
    pub question: String,
    pub options: Vec<String>,
}

pub async fn create_poll(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path(channel_id): Path<String>,
    Json(body): Json<CreatePollIn>,
) -> ApiResult<Json<Value>> {
    let guild_id: String = sqlx::query_scalar("SELECT guild_id FROM channels WHERE id = ?")
        .bind(&channel_id)
        .fetch_optional(&s.db)
        .await?
        .ok_or(ApiError::NotFound)?;
    require_channel_perm(
        &s,
        &guild_id,
        &channel_id,
        &me,
        PERM_SEND_MESSAGES,
        "cannot send messages here",
    )
    .await?;

    let question = body.question.trim();
    let options: Vec<String> = body
        .options
        .into_iter()
        .map(|o| o.trim().to_string())
        .filter(|o| !o.is_empty())
        .collect();
    if question.is_empty() || question.chars().count() > 240 {
        return Err(ApiError::BadRequest(
            "poll question must be 1-240 characters",
        ));
    }
    if options.len() < 2 || options.len() > 10 {
        return Err(ApiError::BadRequest(
            "poll must have between 2 and 10 options",
        ));
    }
    let id = new_id();
    let ts = now();
    let opts_json =
        serde_json::to_string(&options).map_err(|e| ApiError::Internal(e.to_string()))?;
    sqlx::query(
        "INSERT INTO polls (id, channel_id, creator_id, question, options_json, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    )
    .bind(&id)
    .bind(&channel_id)
    .bind(&me)
    .bind(question)
    .bind(&opts_json)
    .bind(ts)
    .execute(&s.db)
    .await?;

    Ok(Json(json!({
        "id": id,
        "channel_id": channel_id,
        "creator_id": me,
        "question": question,
        "options": options,
        "counts": vec![0; options.len()],
        "closed_at": Value::Null,
        "created_at": ts,
    })))
}

#[derive(Deserialize)]
pub struct VotePollIn {
    pub option_idx: usize,
}

pub async fn vote_poll(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path(poll_id): Path<String>,
    Json(body): Json<VotePollIn>,
) -> ApiResult<Json<Value>> {
    let row: Option<(String, String, Option<i64>)> =
        sqlx::query_as("SELECT channel_id, options_json, closed_at FROM polls WHERE id = ?")
            .bind(&poll_id)
            .fetch_optional(&s.db)
            .await?;
    let (channel_id, opts_json, closed_at) = row.ok_or(ApiError::NotFound)?;
    let guild_id: String = sqlx::query_scalar("SELECT guild_id FROM channels WHERE id = ?")
        .bind(&channel_id)
        .fetch_optional(&s.db)
        .await?
        .ok_or(ApiError::NotFound)?;
    require_channel_perm(
        &s,
        &guild_id,
        &channel_id,
        &me,
        PERM_VIEW_CHANNEL,
        "cannot view this channel",
    )
    .await?;

    if closed_at.is_some() {
        return Err(ApiError::Conflict("poll is already closed"));
    }
    let options: Vec<String> = serde_json::from_str(&opts_json).unwrap_or_default();
    if body.option_idx >= options.len() {
        return Err(ApiError::BadRequest("invalid poll option index"));
    }

    sqlx::query(
        "INSERT INTO poll_votes (poll_id, user_id, option_idx, created_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(poll_id, user_id) DO UPDATE SET option_idx = excluded.option_idx, created_at = excluded.created_at",
    )
    .bind(&poll_id)
    .bind(&me)
    .bind(body.option_idx as i64)
    .bind(now())
    .execute(&s.db)
    .await?;

    poll_results(&s, &poll_id, &options, None).await
}

pub async fn close_poll(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path(poll_id): Path<String>,
) -> ApiResult<Json<Value>> {
    let row: Option<(String, String, Option<i64>)> =
        sqlx::query_as("SELECT creator_id, options_json, closed_at FROM polls WHERE id = ?")
            .bind(&poll_id)
            .fetch_optional(&s.db)
            .await?;
    let (creator_id, opts_json, closed_at) = row.ok_or(ApiError::NotFound)?;
    if creator_id != me {
        return Err(ApiError::Forbidden(
            "only the poll creator can close this poll",
        ));
    }
    let ts = closed_at.unwrap_or_else(now);
    sqlx::query("UPDATE polls SET closed_at = ? WHERE id = ? AND closed_at IS NULL")
        .bind(ts)
        .bind(&poll_id)
        .execute(&s.db)
        .await?;
    let options: Vec<String> = serde_json::from_str(&opts_json).unwrap_or_default();
    poll_results(&s, &poll_id, &options, Some(ts)).await
}

async fn poll_results(
    s: &AppState,
    poll_id: &str,
    options: &[String],
    closed_at: Option<i64>,
) -> ApiResult<Json<Value>> {
    let votes: Vec<(i64,)> = sqlx::query_as("SELECT option_idx FROM poll_votes WHERE poll_id = ?")
        .bind(poll_id)
        .fetch_all(&s.db)
        .await?;
    let mut counts = vec![0usize; options.len()];
    for (idx,) in votes {
        if let Some(slot) = counts.get_mut(idx as usize) {
            *slot += 1;
        }
    }
    Ok(Json(json!({
        "id": poll_id,
        "options": options,
        "counts": counts,
        "closed_at": closed_at,
    })))
}

// ---------- C04: Bookmarks (permission-enforced on read!) ----------

pub async fn add_bookmark(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path(message_id): Path<String>,
) -> ApiResult<Json<Value>> {
    let row: Option<(String, String)> = sqlx::query_as(
        "SELECT m.channel_id, c.guild_id FROM messages m JOIN channels c ON c.id = m.channel_id WHERE m.id = ?",
    )
    .bind(&message_id)
    .fetch_optional(&s.db)
    .await?;
    let (channel_id, guild_id) = row.ok_or(ApiError::NotFound)?;
    require_channel_perm(
        &s,
        &guild_id,
        &channel_id,
        &me,
        PERM_VIEW_CHANNEL,
        "cannot view this channel",
    )
    .await?;
    sqlx::query(
        "INSERT OR IGNORE INTO user_bookmarks (user_id, message_id, channel_id, created_at) VALUES (?, ?, ?, ?)",
    )
    .bind(&me)
    .bind(&message_id)
    .bind(&channel_id)
    .bind(now())
    .execute(&s.db)
    .await?;
    Ok(Json(
        json!({ "bookmarked": true, "message_id": message_id }),
    ))
}

pub async fn remove_bookmark(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path(message_id): Path<String>,
) -> ApiResult<Json<Value>> {
    sqlx::query("DELETE FROM user_bookmarks WHERE user_id = ? AND message_id = ?")
        .bind(&me)
        .bind(&message_id)
        .execute(&s.db)
        .await?;
    Ok(Json(
        json!({ "bookmarked": false, "message_id": message_id }),
    ))
}

/// Lists bookmarks, re-checking current channel view permission for every bookmarked message so
/// revoked access NEVER leaks original message content through bookmarks.
pub async fn list_bookmarks(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
) -> ApiResult<Json<Value>> {
    let rows: Vec<(String, String, String, String, i64, i64)> = sqlx::query_as(
        "SELECT b.message_id, b.channel_id, c.guild_id, m.content, m.created_at, b.created_at
         FROM user_bookmarks b
         JOIN messages m ON m.id = b.message_id
         JOIN channels c ON c.id = b.channel_id
         WHERE b.user_id = ?
         ORDER BY b.created_at DESC",
    )
    .bind(&me)
    .fetch_all(&s.db)
    .await?;

    let mut out = Vec::new();
    for (mid, cid, gid, content, msg_ts, bm_ts) in rows {
        let perms = crate::roles::effective_channel_permissions(&s, &gid, &cid, &me)
            .await
            .ok()
            .flatten()
            .unwrap_or(0);
        if !crate::roles::has_perm(perms, PERM_VIEW_CHANNEL) {
            continue;
        }
        out.push(json!({
            "message_id": mid,
            "channel_id": cid,
            "guild_id": gid,
            "content": content,
            "message_created_at": msg_ts,
            "bookmarked_at": bm_ts,
        }));
    }
    Ok(Json(json!(out)))
}

// ---------- C06: Message Edit History ----------

pub async fn record_edit_version(
    db: &sqlx::SqlitePool,
    message_id: &str,
    previous_content: &str,
    edited_at: i64,
) {
    let _ = sqlx::query(
        "INSERT INTO message_edit_history (id, message_id, previous_content, edited_at) VALUES (?, ?, ?, ?)",
    )
    .bind(new_id())
    .bind(message_id)
    .bind(previous_content)
    .bind(edited_at)
    .execute(db)
    .await;
}

pub async fn list_edit_history(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path(message_id): Path<String>,
) -> ApiResult<Json<Value>> {
    let row: Option<(String, String)> = sqlx::query_as(
        "SELECT m.channel_id, c.guild_id FROM messages m JOIN channels c ON c.id = m.channel_id WHERE m.id = ?",
    )
    .bind(&message_id)
    .fetch_optional(&s.db)
    .await?;
    let (channel_id, guild_id) = row.ok_or(ApiError::NotFound)?;
    require_channel_perm(
        &s,
        &guild_id,
        &channel_id,
        &me,
        PERM_VIEW_CHANNEL,
        "cannot view this channel",
    )
    .await?;

    let rows: Vec<(String, String, i64)> = sqlx::query_as(
        "SELECT id, previous_content, edited_at FROM message_edit_history WHERE message_id = ? ORDER BY edited_at ASC, rowid ASC",
    )
    .bind(&message_id)
    .fetch_all(&s.db)
    .await?;
    Ok(Json(json!(
        rows.into_iter()
            .map(|(id, content, edited_at)| json!({ "id": id, "content": content, "edited_at": edited_at }))
            .collect::<Vec<_>>()
    )))
}

// ---------- B06: DM Privacy Settings ----------

#[derive(Deserialize)]
pub struct PrivacyIn {
    pub allow_guild_non_friend_dms: bool,
}

pub async fn get_privacy(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
) -> ApiResult<Json<Value>> {
    let allow: i64 = sqlx::query_scalar(
        "SELECT allow_guild_non_friend_dms FROM user_privacy_settings WHERE user_id = ?",
    )
    .bind(&me)
    .fetch_optional(&s.db)
    .await?
    .unwrap_or(1);
    Ok(Json(json!({ "allow_guild_non_friend_dms": allow != 0 })))
}

pub async fn update_privacy(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Json(body): Json<PrivacyIn>,
) -> ApiResult<Json<Value>> {
    sqlx::query(
        "INSERT INTO user_privacy_settings (user_id, allow_guild_non_friend_dms, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET allow_guild_non_friend_dms = excluded.allow_guild_non_friend_dms, updated_at = excluded.updated_at",
    )
    .bind(&me)
    .bind(if body.allow_guild_non_friend_dms { 1i64 } else { 0i64 })
    .bind(now())
    .execute(&s.db)
    .await?;
    Ok(Json(
        json!({ "allow_guild_non_friend_dms": body.allow_guild_non_friend_dms }),
    ))
}

pub async fn recipient_allows_non_friend_dm(db: &sqlx::SqlitePool, recipient_id: &str) -> bool {
    sqlx::query_scalar::<_, i64>(
        "SELECT allow_guild_non_friend_dms FROM user_privacy_settings WHERE user_id = ?",
    )
    .bind(recipient_id)
    .fetch_optional(db)
    .await
    .ok()
    .flatten()
    .unwrap_or(1)
        != 0
}

// ---------- C02: Server-Wide Filtered Search (from:, in:, has:file|image|link, before:, after:) ----------

#[derive(Deserialize)]
pub struct GuildSearchQuery {
    pub q: String,
    #[serde(default)]
    pub limit: Option<usize>,
}

pub async fn search_guild_messages(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path(guild_id): Path<String>,
    axum::extract::Query(query): axum::extract::Query<GuildSearchQuery>,
) -> ApiResult<Json<Value>> {
    if !crate::api::is_member(&s, &guild_id, &me).await? {
        return Err(ApiError::Forbidden("not a member"));
    }
    let is_enc: i64 = sqlx::query_scalar("SELECT is_encrypted FROM guilds WHERE id = ?")
        .bind(&guild_id)
        .fetch_optional(&s.db)
        .await?
        .ok_or(ApiError::NotFound)?;
    if is_enc != 0 {
        return Err(ApiError::BadRequest(
            "server-side search is disabled in encrypted servers",
        ));
    }

    let mut from_user: Option<String> = None;
    let mut in_channel: Option<String> = None;
    let mut has_filter: Option<String> = None;
    let mut before_ts: Option<i64> = None;
    let mut after_ts: Option<i64> = None;
    let mut free_terms: Vec<String> = Vec::new();

    for tok in query.q.split_whitespace() {
        if let Some(v) = tok.strip_prefix("from:") {
            if !v.is_empty() {
                from_user = Some(v.to_string());
            }
        } else if let Some(v) = tok.strip_prefix("in:") {
            if !v.is_empty() {
                in_channel = Some(v.trim_start_matches('#').to_string());
            }
        } else if let Some(v) = tok.strip_prefix("has:") {
            if matches!(v, "file" | "image" | "link") {
                has_filter = Some(v.to_string());
            }
        } else if let Some(v) = tok.strip_prefix("before:") {
            if let Ok(ts) = v.parse::<i64>() {
                before_ts = Some(ts);
            }
        } else if let Some(v) = tok.strip_prefix("after:") {
            if let Ok(ts) = v.parse::<i64>() {
                after_ts = Some(ts);
            }
        } else {
            free_terms.push(tok.to_string());
        }
    }

    // Collect only channels the caller is permitted to view.
    let all_chans: Vec<(String, String)> = sqlx::query_as(
        "SELECT id, name FROM channels WHERE guild_id = ? AND kind IN ('text', 'voice')",
    )
    .bind(&guild_id)
    .fetch_all(&s.db)
    .await?;
    let mut allowed_channels = Vec::new();
    for (cid, cname) in all_chans {
        if let Some(ref target) = in_channel
            && !cname.eq_ignore_ascii_case(target)
            && cid != *target
        {
            continue;
        }
        let perms = crate::roles::effective_channel_permissions(&s, &guild_id, &cid, &me)
            .await?
            .unwrap_or(0);
        if crate::roles::has_perm(perms, PERM_VIEW_CHANNEL) {
            allowed_channels.push(cid);
        }
    }
    if allowed_channels.is_empty() {
        return Ok(Json(json!([])));
    }

    type GuildSearchRow = (
        String,
        String,
        String,
        String,
        String,
        Option<String>,
        Option<String>,
        i64,
    );
    let term = free_terms.join(" ");
    let limit = query.limit.unwrap_or(50).clamp(1, 100);
    let rows: Vec<GuildSearchRow> = sqlx::query_as(
        "SELECT m.id, m.channel_id, m.author_id, u.username, m.content, m.attachment_id, a.mime, m.created_at
         FROM messages m
         JOIN channels c ON c.id = m.channel_id
         JOIN users u ON u.id = m.author_id
         LEFT JOIN attachments a ON a.id = m.attachment_id
         WHERE c.guild_id = ? AND m.encryption_version = 0
         ORDER BY m.created_at DESC, m.rowid DESC",
    )
    .bind(&guild_id)
    .fetch_all(&s.db)
    .await?;

    let mut out = Vec::new();
    for (id, cid, author_id, username, content, att_id, mime, created_at) in rows {
        if !allowed_channels.contains(&cid) {
            continue;
        }
        if let Some(ref f) = from_user
            && !username.eq_ignore_ascii_case(f)
            && author_id != *f
        {
            continue;
        }
        if let Some(b) = before_ts
            && created_at >= b
        {
            continue;
        }
        if let Some(a) = after_ts
            && created_at <= a
        {
            continue;
        }
        if let Some(ref hf) = has_filter {
            match hf.as_str() {
                "file" if att_id.is_none() => continue,
                "image" if !mime.as_deref().unwrap_or("").starts_with("image/") => continue,
                "link" if !content.contains("http://") && !content.contains("https://") => continue,
                _ => {}
            }
        }
        if !term.is_empty() && !content.to_lowercase().contains(&term.to_lowercase()) {
            continue;
        }
        out.push(json!({
            "id": id,
            "channel_id": cid,
            "author_id": author_id,
            "author": username,
            "content": content,
            "created_at": created_at,
        }));
        if out.len() >= limit {
            break;
        }
    }
    Ok(Json(json!(out)))
}

// ---------- B03: Connected Accounts (GitHub, Spotify, Steam, Twitch) ----------

#[derive(Deserialize)]
pub struct ConnectionIn {
    pub external_id: String,
    pub display_name: String,
    #[serde(default = "default_true")]
    pub show_on_profile: bool,
}
fn default_true() -> bool {
    true
}

pub async fn list_connections(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
) -> ApiResult<Json<Value>> {
    let rows: Vec<(String, String, String, i64, i64)> = sqlx::query_as(
        "SELECT provider, external_id, display_name, show_on_profile, connected_at
         FROM user_connections WHERE user_id = ? ORDER BY connected_at DESC",
    )
    .bind(&me)
    .fetch_all(&s.db)
    .await?;
    Ok(Json(json!(
        rows.into_iter()
            .map(|(p, eid, dn, show, ca)| json!({
                "provider": p, "external_id": eid, "display_name": dn, "show_on_profile": show != 0, "connected_at": ca
            }))
            .collect::<Vec<_>>()
    )))
}

pub async fn upsert_connection(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path(provider): Path<String>,
    Json(body): Json<ConnectionIn>,
) -> ApiResult<Json<Value>> {
    let p = provider.trim().to_ascii_lowercase();
    if !matches!(p.as_str(), "github" | "spotify" | "steam" | "twitch") {
        return Err(ApiError::BadRequest("unsupported provider"));
    }
    let eid = body.external_id.trim();
    let dn = body.display_name.trim();
    if eid.is_empty() || dn.is_empty() {
        return Err(ApiError::BadRequest(
            "external_id and display_name are required",
        ));
    }
    let ts = now();
    sqlx::query(
        "INSERT INTO user_connections (user_id, provider, external_id, display_name, show_on_profile, connected_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id, provider) DO UPDATE SET
           external_id = excluded.external_id,
           display_name = excluded.display_name,
           show_on_profile = excluded.show_on_profile",
    )
    .bind(&me)
    .bind(&p)
    .bind(eid)
    .bind(dn)
    .bind(if body.show_on_profile { 1i64 } else { 0i64 })
    .bind(ts)
    .execute(&s.db)
    .await?;
    Ok(Json(
        json!({ "provider": p, "display_name": dn, "show_on_profile": body.show_on_profile }),
    ))
}

pub async fn delete_connection(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path(provider): Path<String>,
) -> ApiResult<Json<Value>> {
    let p = provider.trim().to_ascii_lowercase();
    sqlx::query("DELETE FROM user_connections WHERE user_id = ? AND provider = ?")
        .bind(&me)
        .bind(&p)
        .execute(&s.db)
        .await?;
    Ok(Json(json!({ "disconnected": true, "provider": p })))
}

// ---------- B05: Per-Guild Profiles & Expiring Timed Status ----------

#[derive(Deserialize)]
pub struct GuildProfileIn {
    pub pronouns: Option<String>,
    pub bio: Option<String>,
    pub banner_url: Option<String>,
}

pub async fn get_guild_profile(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path(guild_id): Path<String>,
) -> ApiResult<Json<Value>> {
    if !crate::api::is_member(&s, &guild_id, &me).await? {
        return Err(ApiError::Forbidden("not a member"));
    }
    let row: Option<(Option<String>, Option<String>, Option<String>)> = sqlx::query_as(
        "SELECT pronouns, bio, banner_url FROM guild_member_profiles WHERE guild_id = ? AND user_id = ?",
    )
    .bind(&guild_id)
    .bind(&me)
    .fetch_optional(&s.db)
    .await?;
    let (pronouns, bio, banner_url) = row.unwrap_or((None, None, None));
    Ok(Json(
        json!({ "guild_id": guild_id, "pronouns": pronouns, "bio": bio, "banner_url": banner_url }),
    ))
}

pub async fn update_guild_profile(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path(guild_id): Path<String>,
    Json(body): Json<GuildProfileIn>,
) -> ApiResult<Json<Value>> {
    if !crate::api::is_member(&s, &guild_id, &me).await? {
        return Err(ApiError::Forbidden("not a member"));
    }
    sqlx::query(
        "INSERT INTO guild_member_profiles (guild_id, user_id, pronouns, bio, banner_url, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(guild_id, user_id) DO UPDATE SET
           pronouns = excluded.pronouns, bio = excluded.bio, banner_url = excluded.banner_url, updated_at = excluded.updated_at",
    )
    .bind(&guild_id)
    .bind(&me)
    .bind(body.pronouns.as_deref().map(str::trim))
    .bind(body.bio.as_deref().map(str::trim))
    .bind(body.banner_url.as_deref().map(str::trim))
    .bind(now())
    .execute(&s.db)
    .await?;
    Ok(Json(json!({
        "guild_id": guild_id,
        "pronouns": body.pronouns,
        "bio": body.bio,
        "banner_url": body.banner_url,
    })))
}

#[derive(Deserialize)]
pub struct TimedStatusIn {
    pub status_text: String,
    pub expires_at: i64,
}

pub async fn set_timed_status(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Json(body): Json<TimedStatusIn>,
) -> ApiResult<Json<Value>> {
    sqlx::query(
        "INSERT INTO user_timed_status (user_id, status_text, expires_at) VALUES (?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET status_text = excluded.status_text, expires_at = excluded.expires_at",
    )
    .bind(&me)
    .bind(body.status_text.trim())
    .bind(body.expires_at)
    .execute(&s.db)
    .await?;
    Ok(Json(
        json!({ "status_text": body.status_text.trim(), "expires_at": body.expires_at }),
    ))
}

pub async fn get_timed_status(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
) -> ApiResult<Json<Value>> {
    let row: Option<(String, i64)> =
        sqlx::query_as("SELECT status_text, expires_at FROM user_timed_status WHERE user_id = ?")
            .bind(&me)
            .fetch_optional(&s.db)
            .await?;
    if let Some((text, exp)) = row {
        if exp > now() {
            return Ok(Json(json!({ "status_text": text, "expires_at": exp })));
        }
        let _ = sqlx::query("DELETE FROM user_timed_status WHERE user_id = ?")
            .bind(&me)
            .execute(&s.db)
            .await;
    }
    Ok(Json(
        json!({ "status_text": Value::Null, "expires_at": Value::Null }),
    ))
}
