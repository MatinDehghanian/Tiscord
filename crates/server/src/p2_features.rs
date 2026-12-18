//! P2 features: Polls (C03), Permission-Checked Bookmarks (C04), Message Edit History (C06),
//! DM Privacy (B06), Guild Filtered Search (C02), Connected Accounts (B03), and Per-Guild Profiles/Timed Status (B05).

use axum::{
    Json,
    extract::{Path, State},
};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{QueryBuilder, Sqlite};

use crate::{
    AppState,
    auth::AuthUser,
    error::{ApiError, ApiResult},
    new_id, now,
    roles::{
        PERM_MANAGE_MESSAGES, PERM_SEND_MESSAGES, PERM_VIEW_CHANNEL, effective_channel_permissions,
        has_perm, require_channel_perm,
    },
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
    s.action_limiter.check_message(&me)?;
    let ch: Option<(String, String)> =
        sqlx::query_as("SELECT guild_id, kind FROM channels WHERE id = ?")
            .bind(&channel_id)
            .fetch_optional(&s.db)
            .await?;
    let (guild_id, kind) = ch.ok_or(ApiError::NotFound)?;
    if kind != "text" && kind != "voice" {
        return Err(ApiError::BadRequest(
            "polls require a text or voice channel",
        ));
    }
    require_channel_perm(
        &s,
        &guild_id,
        &channel_id,
        &me,
        PERM_SEND_MESSAGES,
        "cannot send messages here",
    )
    .await?;
    crate::roles::check_not_timed_out(&s, &guild_id, &me).await?;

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
    if options.iter().any(|o| o.chars().count() > 120) {
        return Err(ApiError::BadRequest(
            "poll options must be at most 120 characters",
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

    // Atomically verify poll is still open inside a transaction before recording the vote.
    let mut tx = s.db.begin().await?;
    let still_open: Option<Option<i64>> =
        sqlx::query_scalar("SELECT closed_at FROM polls WHERE id = ?")
            .bind(&poll_id)
            .fetch_optional(&mut *tx)
            .await?;
    match still_open {
        Some(None) => {}
        Some(Some(_)) => return Err(ApiError::Conflict("poll is already closed")),
        None => return Err(ApiError::NotFound),
    }
    sqlx::query(
        "INSERT INTO poll_votes (poll_id, user_id, option_idx, created_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(poll_id, user_id) DO UPDATE SET option_idx = excluded.option_idx, created_at = excluded.created_at",
    )
    .bind(&poll_id)
    .bind(&me)
    .bind(body.option_idx as i64)
    .bind(now())
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;

    poll_results(&s, &poll_id, &options, None).await
}

pub async fn close_poll(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path(poll_id): Path<String>,
) -> ApiResult<Json<Value>> {
    let row: Option<(String, String, String, Option<i64>)> = sqlx::query_as(
        "SELECT channel_id, creator_id, options_json, closed_at FROM polls WHERE id = ?",
    )
    .bind(&poll_id)
    .fetch_optional(&s.db)
    .await?;
    let (channel_id, creator_id, opts_json, closed_at) = row.ok_or(ApiError::NotFound)?;
    let guild_id: String = sqlx::query_scalar("SELECT guild_id FROM channels WHERE id = ?")
        .bind(&channel_id)
        .fetch_optional(&s.db)
        .await?
        .ok_or(ApiError::NotFound)?;
    let perms = effective_channel_permissions(&s, &guild_id, &channel_id, &me)
        .await?
        .ok_or(ApiError::Forbidden("not a member"))?;
    if !has_perm(perms, PERM_VIEW_CHANNEL) {
        return Err(ApiError::Forbidden("cannot view this channel"));
    }
    if creator_id != me && !has_perm(perms, PERM_MANAGE_MESSAGES) {
        return Err(ApiError::Forbidden(
            "only the poll creator or a channel moderator can close this poll",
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
        if idx >= 0
            && let Some(slot) = counts.get_mut(idx as usize)
        {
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
    type BookmarkRow = (
        String,
        String,
        String,
        String,
        i64,
        i64,
        i64,
        Option<i64>,
        Option<String>,
    );
    let rows: Vec<BookmarkRow> = sqlx::query_as(
        "SELECT b.message_id, b.channel_id, c.guild_id, m.content, m.created_at, b.created_at,
                m.encryption_version, m.e2ee_epoch, m.sender_device_id
         FROM user_bookmarks b
         JOIN messages m ON m.id = b.message_id
         JOIN channels c ON c.id = b.channel_id
         WHERE b.user_id = ?
         ORDER BY b.created_at DESC
         LIMIT 500",
    )
    .bind(&me)
    .fetch_all(&s.db)
    .await?;

    let mut perm_cache: std::collections::HashMap<String, bool> = std::collections::HashMap::new();
    let mut out = Vec::new();
    for (mid, cid, gid, content, msg_ts, bm_ts, enc_ver, e2ee_epoch, sender_dev) in rows {
        let allowed = if let Some(&cached) = perm_cache.get(&cid) {
            cached
        } else {
            let perms = effective_channel_permissions(&s, &gid, &cid, &me)
                .await
                .ok()
                .flatten()
                .unwrap_or(0);
            let ok = has_perm(perms, PERM_VIEW_CHANNEL);
            perm_cache.insert(cid.clone(), ok);
            ok
        };
        if !allowed {
            continue;
        }
        out.push(json!({
            "message_id": mid,
            "channel_id": cid,
            "guild_id": gid,
            "content": content,
            "message_created_at": msg_ts,
            "bookmarked_at": bm_ts,
            "encryption_version": enc_ver,
            "e2ee_epoch": e2ee_epoch,
            "sender_device_id": sender_dev,
        }));
    }
    Ok(Json(json!(out)))
}

// ---------- C06: Message Edit History ----------

pub async fn record_edit_version_tx(
    tx: &mut sqlx::Transaction<'_, Sqlite>,
    message_id: &str,
    previous_content: &str,
    edited_at: i64,
) -> ApiResult<()> {
    sqlx::query(
        "INSERT INTO message_edit_history (id, message_id, previous_content, edited_at) VALUES (?, ?, ?, ?)",
    )
    .bind(new_id())
    .bind(message_id)
    .bind(previous_content)
    .bind(edited_at)
    .execute(&mut **tx)
    .await?;
    Ok(())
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

/// Returns whether `recipient_id` allows DMs from non-friend mutual guild members.
/// Propagates DB errors instead of failing open.
pub async fn recipient_allows_non_friend_dm(
    db: &sqlx::SqlitePool,
    recipient_id: &str,
) -> ApiResult<bool> {
    let allow: Option<i64> = sqlx::query_scalar(
        "SELECT allow_guild_non_friend_dms FROM user_privacy_settings WHERE user_id = ?",
    )
    .bind(recipient_id)
    .fetch_optional(db)
    .await?;
    Ok(allow.unwrap_or(1) != 0)
}

// ---------- C02: Server-Wide Filtered Search (SQL + FTS5 pushed down, bounded LIMIT) ----------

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
    s.action_limiter.check_message(&me)?;
    if query.q.chars().count() > 200 {
        return Err(ApiError::BadRequest("search query too long"));
    }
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
        let perms = effective_channel_permissions(&s, &guild_id, &cid, &me)
            .await?
            .unwrap_or(0);
        if has_perm(perms, PERM_VIEW_CHANNEL) {
            allowed_channels.push(cid);
        }
    }
    if allowed_channels.is_empty() {
        return Ok(Json(json!([])));
    }

    let term = free_terms.join(" ");
    let fts_tokens: Vec<String> = term
        .split(|c: char| !c.is_alphanumeric())
        .filter(|tok| !tok.is_empty())
        .take(8)
        .map(|tok| format!("\"{}\"*", tok.replace('"', "")))
        .collect();
    let limit = query.limit.unwrap_or(50).clamp(1, 100) as i64;

    let mut qb: QueryBuilder<Sqlite> = QueryBuilder::new(
        "SELECT m.id, m.channel_id, m.author_id, u.username, m.content, m.created_at
         FROM messages m
         JOIN users u ON u.id = m.author_id ",
    );
    if !fts_tokens.is_empty() {
        qb.push("JOIN messages_fts ON messages_fts.rowid = m.rowid ");
    }
    qb.push("WHERE m.encryption_version = 0 AND m.channel_id IN (");
    {
        let mut sep = qb.separated(", ");
        for cid in &allowed_channels {
            sep.push_bind(cid);
        }
    }
    qb.push(")");

    if let Some(ref f) = from_user {
        qb.push(" AND (LOWER(u.username) = LOWER(")
            .push_bind(f)
            .push(") OR m.author_id = ")
            .push_bind(f)
            .push(")");
    }
    if let Some(b) = before_ts {
        qb.push(" AND m.created_at < ").push_bind(b);
    }
    if let Some(a) = after_ts {
        qb.push(" AND m.created_at > ").push_bind(a);
    }
    if let Some(ref hf) = has_filter {
        match hf.as_str() {
            "file" => {
                qb.push(
                    " AND (m.attachment_id IS NOT NULL OR EXISTS (SELECT 1 FROM message_attachments ma WHERE ma.scope = 'channel' AND ma.message_id = m.id))",
                );
            }
            "image" => {
                qb.push(
                    " AND (EXISTS (SELECT 1 FROM attachments a WHERE a.id = m.attachment_id AND a.mime LIKE 'image/%')
                           OR EXISTS (SELECT 1 FROM message_attachments ma JOIN attachments a ON a.id = ma.attachment_id WHERE ma.scope = 'channel' AND ma.message_id = m.id AND a.mime LIKE 'image/%'))",
                );
            }
            "link" => {
                qb.push(" AND (m.content LIKE '%http://%' OR m.content LIKE '%https://%')");
            }
            _ => {}
        }
    }
    if !fts_tokens.is_empty() {
        qb.push(" AND messages_fts MATCH ")
            .push_bind(fts_tokens.join(" "));
    } else if !term.is_empty() {
        qb.push(" AND m.content LIKE ")
            .push_bind(crate::rich::escape_like(&term))
            .push(" ESCAPE '\\'");
    }
    qb.push(" ORDER BY m.created_at DESC, m.rowid DESC LIMIT ")
        .push_bind(limit);

    type GuildSearchRow = (String, String, String, String, String, i64);
    let rows: Vec<GuildSearchRow> = qb.build_query_as().fetch_all(&s.db).await?;

    let out: Vec<Value> = rows
        .into_iter()
        .map(|(id, cid, author_id, username, content, created_at)| {
            json!({
                "id": id,
                "channel_id": cid,
                "author_id": author_id,
                "author": username,
                "content": content,
                "created_at": created_at,
            })
        })
        .collect();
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
    if eid.is_empty() || eid.chars().count() > 128 || dn.is_empty() || dn.chars().count() > 128 {
        return Err(ApiError::BadRequest(
            "external_id and display_name must be 1-128 characters",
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

fn validate_banner_url(raw: Option<&str>) -> ApiResult<Option<String>> {
    let Some(s) = raw.map(str::trim).filter(|v| !v.is_empty()) else {
        return Ok(None);
    };
    if s.len() > 512 {
        return Err(ApiError::BadRequest("banner_url too long"));
    }
    if s.starts_with("/api/") {
        return Ok(Some(s.to_string()));
    }
    let parsed = url::Url::parse(s).map_err(|_| ApiError::BadRequest("invalid banner_url"))?;
    if parsed.scheme() != "https" || parsed.host_str().is_none() {
        return Err(ApiError::BadRequest(
            "banner_url must be an https:// URL or relative /api/ path",
        ));
    }
    Ok(Some(parsed.to_string()))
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
    let pronouns = body
        .pronouns
        .as_deref()
        .map(str::trim)
        .filter(|v| !v.is_empty());
    if pronouns.is_some_and(|v| v.chars().count() > 64) {
        return Err(ApiError::BadRequest(
            "pronouns must be at most 64 characters",
        ));
    }
    let bio = body.bio.as_deref().map(str::trim).filter(|v| !v.is_empty());
    if bio.is_some_and(|v| v.chars().count() > 500) {
        return Err(ApiError::BadRequest("bio must be at most 500 characters"));
    }
    let banner_url = validate_banner_url(body.banner_url.as_deref())?;
    sqlx::query(
        "INSERT INTO guild_member_profiles (guild_id, user_id, pronouns, bio, banner_url, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(guild_id, user_id) DO UPDATE SET
           pronouns = excluded.pronouns, bio = excluded.bio, banner_url = excluded.banner_url, updated_at = excluded.updated_at",
    )
    .bind(&guild_id)
    .bind(&me)
    .bind(pronouns)
    .bind(bio)
    .bind(&banner_url)
    .bind(now())
    .execute(&s.db)
    .await?;
    Ok(Json(json!({
        "guild_id": guild_id,
        "pronouns": pronouns,
        "bio": bio,
        "banner_url": banner_url,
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
    let text = body.status_text.trim();
    if text.chars().count() > 128 {
        return Err(ApiError::BadRequest(
            "status_text must be at most 128 characters",
        ));
    }
    sqlx::query(
        "INSERT INTO user_timed_status (user_id, status_text, expires_at) VALUES (?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET status_text = excluded.status_text, expires_at = excluded.expires_at",
    )
    .bind(&me)
    .bind(text)
    .bind(body.expires_at)
    .execute(&s.db)
    .await?;
    Ok(Json(
        json!({ "status_text": text, "expires_at": body.expires_at }),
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
