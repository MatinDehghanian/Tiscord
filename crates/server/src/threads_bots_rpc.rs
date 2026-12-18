//! C09 (Private/Locked/Auto-Archive Threads), B01 (Bot Slash/Component/Modal & Ephemeral Interactions),
//! and B02 (Rich Presence with user consent & automatic disconnect cleanup).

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
    roles::{
        PERM_CREATE_THREADS, PERM_MANAGE_CHANNELS, PERM_SEND_MESSAGES, PERM_VIEW_CHANNEL,
        effective_channel_permissions, has_perm, require_channel_perm,
    },
};

// ---------- C09: Private, Archived, and Auto-Locked Threads ----------

#[derive(Deserialize)]
pub struct CreatePrivateThreadIn {
    pub name: String,
    #[serde(default)]
    pub is_private: bool,
    #[serde(default)]
    pub auto_archive_mins: Option<i64>,
    #[serde(default)]
    pub member_ids: Vec<String>,
}

pub async fn create_channel_thread(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path(channel_id): Path<String>,
    Json(body): Json<CreatePrivateThreadIn>,
) -> ApiResult<Json<Value>> {
    s.action_limiter.check_message(&me)?;
    let ch: Option<(String, String)> =
        sqlx::query_as("SELECT guild_id, kind FROM channels WHERE id = ?")
            .bind(&channel_id)
            .fetch_optional(&s.db)
            .await?;
    let (guild_id, kind) = ch.ok_or(ApiError::NotFound)?;
    if kind != "text" && kind != "voice" {
        return Err(ApiError::BadRequest("not a text or voice channel"));
    }
    require_channel_perm(
        &s,
        &guild_id,
        &channel_id,
        &me,
        PERM_CREATE_THREADS | PERM_SEND_MESSAGES,
        "cannot create threads here",
    )
    .await?;
    crate::roles::check_not_timed_out(&s, &guild_id, &me).await?;

    let name = body.name.trim();
    if name.is_empty() || name.chars().count() > 100 {
        return Err(ApiError::BadRequest("thread name must be 1-100 characters"));
    }
    if body.member_ids.len() > 50 {
        return Err(ApiError::BadRequest(
            "at most 50 initial thread members allowed",
        ));
    }
    let tid = new_id();
    let ts = now();
    let auto_mins = body.auto_archive_mins.unwrap_or(1440).clamp(1, 10080);

    // Find an existing message without an attached thread, or create a dedicated anchor in unencrypted guilds.
    let parent_mid: Option<String> = sqlx::query_scalar(
        "SELECT m.id FROM messages m
         LEFT JOIN threads t ON t.parent_message_id = m.id
         WHERE m.channel_id = ? AND t.id IS NULL
         ORDER BY m.created_at DESC LIMIT 1",
    )
    .bind(&channel_id)
    .fetch_optional(&s.db)
    .await?;

    let parent_id = match parent_mid {
        Some(m) => m,
        None => {
            let is_enc: i64 = sqlx::query_scalar("SELECT is_encrypted FROM guilds WHERE id = ?")
                .bind(&guild_id)
                .fetch_optional(&s.db)
                .await?
                .unwrap_or(0);
            if is_enc != 0 {
                return Err(ApiError::BadRequest(
                    "encrypted channels require an existing message anchor to start a thread",
                ));
            }
            let mid = new_id();
            sqlx::query("INSERT INTO messages (id, channel_id, author_id, content, created_at) VALUES (?, ?, ?, ?, ?)")
                .bind(&mid)
                .bind(&channel_id)
                .bind(&me)
                .bind(format!("Thread: {name}"))
                .bind(ts)
                .execute(&s.db)
                .await?;
            mid
        }
    };

    sqlx::query(
        "INSERT INTO threads (id, guild_id, channel_id, parent_message_id, name, created_by, created_at, archived, is_private, locked, auto_archive_mins, last_activity_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, 0, ?, ?)",
    )
    .bind(&tid)
    .bind(&guild_id)
    .bind(&channel_id)
    .bind(&parent_id)
    .bind(name)
    .bind(&me)
    .bind(ts)
    .bind(if body.is_private { 1i64 } else { 0i64 })
    .bind(auto_mins)
    .bind(ts)
    .execute(&s.db)
    .await?;

    sqlx::query(
        "INSERT OR IGNORE INTO thread_members (thread_id, user_id, added_at) VALUES (?, ?, ?)",
    )
    .bind(&tid)
    .bind(&me)
    .bind(ts)
    .execute(&s.db)
    .await?;

    for uid in body.member_ids {
        let uid = uid.trim();
        if uid.is_empty() || uid == me {
            continue;
        }
        // Only add actual guild members who can view the parent channel.
        let target_perms = effective_channel_permissions(&s, &guild_id, &channel_id, uid)
            .await?
            .unwrap_or(0);
        if !has_perm(target_perms, PERM_VIEW_CHANNEL) {
            continue;
        }
        sqlx::query(
            "INSERT OR IGNORE INTO thread_members (thread_id, user_id, added_at) VALUES (?, ?, ?)",
        )
        .bind(&tid)
        .bind(uid)
        .bind(ts)
        .execute(&s.db)
        .await?;
    }

    Ok(Json(json!({
        "id": tid,
        "guild_id": guild_id,
        "channel_id": channel_id,
        "name": name,
        "is_private": body.is_private,
        "archived": false,
        "locked": false,
        "auto_archive_mins": auto_mins,
    })))
}

#[derive(Deserialize)]
pub struct UpdateThreadStateIn {
    #[serde(default)]
    pub archived: Option<bool>,
    #[serde(default)]
    pub locked: Option<bool>,
}

pub async fn update_thread_state(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path(tid): Path<String>,
    Json(body): Json<UpdateThreadStateIn>,
) -> ApiResult<Json<Value>> {
    let row: Option<(String, String, String, i64, i64)> = sqlx::query_as(
        "SELECT guild_id, channel_id, created_by, archived, locked FROM threads WHERE id = ?",
    )
    .bind(&tid)
    .fetch_optional(&s.db)
    .await?;
    let (gid, cid, creator, cur_arch, cur_lock) = row.ok_or(ApiError::NotFound)?;
    let perms = effective_channel_permissions(&s, &gid, &cid, &me)
        .await?
        .ok_or(ApiError::Forbidden("not a member"))?;
    if !has_perm(perms, PERM_VIEW_CHANNEL) {
        return Err(ApiError::Forbidden("cannot view this channel"));
    }
    let is_mod = has_perm(perms, PERM_MANAGE_CHANNELS);
    if creator != me && !is_mod {
        return Err(ApiError::Forbidden("cannot modify thread state"));
    }
    // Only moderators may lock or unlock a thread once locked.
    if body.locked.is_some() && !is_mod {
        return Err(ApiError::Forbidden(
            "missing Manage Channels permission to lock or unlock thread",
        ));
    }
    let next_arch = body
        .archived
        .map(|v| if v { 1i64 } else { 0i64 })
        .unwrap_or(cur_arch);
    let next_lock = body
        .locked
        .map(|v| if v { 1i64 } else { 0i64 })
        .unwrap_or(cur_lock);
    sqlx::query("UPDATE threads SET archived = ?, locked = ? WHERE id = ?")
        .bind(next_arch)
        .bind(next_lock)
        .bind(&tid)
        .execute(&s.db)
        .await?;
    Ok(Json(
        json!({ "id": tid, "archived": next_arch != 0, "locked": next_lock != 0 }),
    ))
}

/// Enforces C09 privacy, archive, and auto-lock rules before viewing or posting in a thread.
pub async fn check_thread_access(
    s: &AppState,
    tid: &str,
    user_id: &str,
    write: bool,
) -> ApiResult<()> {
    let row: Option<(String, String, i64, i64, i64, i64, i64)> = sqlx::query_as(
        "SELECT guild_id, channel_id, is_private, archived, locked, auto_archive_mins, last_activity_at FROM threads WHERE id = ?",
    )
    .bind(tid)
    .fetch_optional(&s.db)
    .await?;
    let (gid, cid, is_private, archived, locked, auto_mins, last_act) =
        row.ok_or(ApiError::NotFound)?;
    let perms = effective_channel_permissions(s, &gid, &cid, user_id)
        .await?
        .ok_or(ApiError::Forbidden("not a member"))?;
    if !has_perm(perms, PERM_VIEW_CHANNEL) {
        return Err(ApiError::Forbidden("cannot view this channel"));
    }
    if is_private != 0 && !has_perm(perms, PERM_MANAGE_CHANNELS) {
        let is_tm: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM thread_members WHERE thread_id = ? AND user_id = ?",
        )
        .bind(tid)
        .bind(user_id)
        .fetch_one(&s.db)
        .await?;
        if is_tm == 0 {
            return Err(ApiError::Forbidden("private thread: membership required"));
        }
    }
    if write {
        let auto_expired = last_act > 0 && (now() - last_act) > (auto_mins * 60);
        if archived != 0 || locked != 0 || auto_expired {
            return Err(ApiError::Forbidden("thread is archived or locked"));
        }
        if !has_perm(perms, PERM_SEND_MESSAGES) {
            return Err(ApiError::Forbidden("missing Send Messages permission"));
        }
    }
    Ok(())
}

// ---------- B01: Bot Slash Commands, Components, Modals & Ephemeral Responses ----------

#[derive(Deserialize)]
pub struct RegisterSlashIn {
    pub guild_id: Option<String>,
    pub name: String,
    pub description: String,
    #[serde(default)]
    pub options: Value,
}

pub async fn register_slash_command(
    State(s): State<AppState>,
    AuthUser(bot_id): AuthUser,
    Json(body): Json<RegisterSlashIn>,
) -> ApiResult<Json<Value>> {
    let is_bot: i64 = sqlx::query_scalar("SELECT is_bot FROM users WHERE id = ?")
        .bind(&bot_id)
        .fetch_optional(&s.db)
        .await?
        .unwrap_or(0);
    if is_bot == 0 {
        return Err(ApiError::Forbidden(
            "only bot accounts can register slash commands",
        ));
    }
    if let Some(ref gid) = body.guild_id
        && !crate::api::is_member(&s, gid, &bot_id).await?
    {
        return Err(ApiError::Forbidden(
            "bot must be a member of the target guild",
        ));
    }
    let name = body.name.trim().to_ascii_lowercase();
    if name.is_empty()
        || name.len() > 32
        || !name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err(ApiError::BadRequest("invalid slash command name"));
    }
    let desc = body.description.trim();
    if desc.is_empty() || desc.chars().count() > 200 {
        return Err(ApiError::BadRequest("description must be 1-200 characters"));
    }
    let opts = if body.options.is_null() {
        "[]".to_string()
    } else {
        body.options.to_string()
    };
    if opts.len() > 16 * 1024 {
        return Err(ApiError::BadRequest("command options payload too large"));
    }
    let ts = now();
    let id = if let Some(ref gid) = body.guild_id {
        let new_cmd_id = new_id();
        sqlx::query(
            "INSERT INTO bot_slash_commands (id, bot_id, guild_id, name, description, options_json, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(bot_id, guild_id, name) DO UPDATE SET description = excluded.description, options_json = excluded.options_json",
        )
        .bind(&new_cmd_id)
        .bind(&bot_id)
        .bind(gid)
        .bind(&name)
        .bind(desc)
        .bind(&opts)
        .bind(ts)
        .execute(&s.db)
        .await?;
        sqlx::query_scalar::<_, String>(
            "SELECT id FROM bot_slash_commands WHERE bot_id = ? AND guild_id = ? AND name = ?",
        )
        .bind(&bot_id)
        .bind(gid)
        .bind(&name)
        .fetch_one(&s.db)
        .await?
    } else {
        // SQLite treats NULLs as distinct in UNIQUE(bot_id, guild_id, name), so upsert global commands explicitly.
        let existing: Option<String> = sqlx::query_scalar(
            "SELECT id FROM bot_slash_commands WHERE bot_id = ? AND guild_id IS NULL AND name = ?",
        )
        .bind(&bot_id)
        .bind(&name)
        .fetch_optional(&s.db)
        .await?;
        if let Some(eid) = existing {
            sqlx::query(
                "UPDATE bot_slash_commands SET description = ?, options_json = ? WHERE id = ?",
            )
            .bind(desc)
            .bind(&opts)
            .bind(&eid)
            .execute(&s.db)
            .await?;
            eid
        } else {
            let new_cmd_id = new_id();
            sqlx::query(
                "INSERT INTO bot_slash_commands (id, bot_id, guild_id, name, description, options_json, created_at)
                 VALUES (?, ?, NULL, ?, ?, ?, ?)",
            )
            .bind(&new_cmd_id)
            .bind(&bot_id)
            .bind(&name)
            .bind(desc)
            .bind(&opts)
            .bind(ts)
            .execute(&s.db)
            .await?;
            new_cmd_id
        }
    };
    Ok(Json(
        json!({ "id": id, "bot_id": bot_id, "name": name, "description": desc }),
    ))
}

#[derive(Deserialize)]
pub struct InvokeInteractionIn {
    pub bot_id: String,
    pub kind: String, // slash | button | select | modal
    pub payload: Value,
    #[serde(default)]
    pub response_content: Option<String>,
    #[serde(default)]
    pub ephemeral: bool,
}

pub async fn invoke_interaction(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path(channel_id): Path<String>,
    Json(body): Json<InvokeInteractionIn>,
) -> ApiResult<Json<Value>> {
    s.action_limiter.check_message(&me)?;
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
        "cannot interact in this channel",
    )
    .await?;
    if !matches!(body.kind.as_str(), "slash" | "button" | "select" | "modal") {
        return Err(ApiError::BadRequest("invalid interaction kind"));
    }
    let bot_id = body.bot_id.trim();
    let bot_row: Option<(i64, Option<String>)> =
        sqlx::query_as("SELECT is_bot, bot_owner_id FROM users WHERE id = ?")
            .bind(bot_id)
            .fetch_optional(&s.db)
            .await?;
    let (is_bot, bot_owner_id) = bot_row.ok_or(ApiError::NotFound)?;
    if is_bot == 0 {
        return Err(ApiError::BadRequest("target user is not a bot"));
    }
    if !crate::api::is_member(&s, &guild_id, bot_id).await? {
        return Err(ApiError::Forbidden("bot is not a member of this guild"));
    }
    let payload_str = body.payload.to_string();
    if payload_str.len() > 16 * 1024 {
        return Err(ApiError::BadRequest("interaction payload too large"));
    }
    // Only the bot itself (or its owner for inline slash testing) may attach a direct response_content;
    // regular users cannot spoof public messages from another user's bot.
    let response_content = match body.response_content.as_deref() {
        Some(resp) => {
            if resp.chars().count() > 4000 {
                return Err(ApiError::BadRequest("response_content exceeds 4000 chars"));
            }
            if me != bot_id && bot_owner_id.as_deref() != Some(me.as_str()) {
                return Err(ApiError::Forbidden(
                    "only the bot or its owner may supply response_content",
                ));
            }
            Some(resp)
        }
        None => None,
    };

    let id = new_id();
    let ts = now();
    sqlx::query(
        "INSERT INTO bot_interactions (id, bot_id, channel_id, requester_id, kind, payload_json, response_content, ephemeral, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&id)
    .bind(bot_id)
    .bind(&channel_id)
    .bind(&me)
    .bind(&body.kind)
    .bind(&payload_str)
    .bind(response_content)
    .bind(if body.ephemeral { 1i64 } else { 0i64 })
    .bind(ts)
    .execute(&s.db)
    .await?;

    // Dispatch interaction event to the bot over WebSocket if connected.
    s.hub
        .send(
            bot_id,
            "interaction.create",
            json!({
                "id": id,
                "guild_id": guild_id,
                "channel_id": channel_id,
                "requester_id": me,
                "kind": body.kind,
                "payload": body.payload,
                "created_at": ts,
            }),
        )
        .await;

    Ok(Json(json!({
        "id": id,
        "kind": body.kind,
        "ephemeral": body.ephemeral,
        "requester_id": me,
        "response_content": response_content,
    })))
}

/// Lists channel interactions, ensuring `ephemeral = 1` responses are ONLY visible to `requester_id`.
pub async fn list_channel_interactions(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path(channel_id): Path<String>,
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
        PERM_VIEW_CHANNEL,
        "cannot view this channel",
    )
    .await?;
    type InteractionRow = (String, String, String, String, Option<String>, i64, i64);
    let rows: Vec<InteractionRow> = sqlx::query_as(
        "SELECT id, bot_id, requester_id, kind, response_content, ephemeral, created_at
         FROM bot_interactions
         WHERE channel_id = ? AND (ephemeral = 0 OR requester_id = ?)
         ORDER BY created_at DESC LIMIT 50",
    )
    .bind(&channel_id)
    .bind(&me)
    .fetch_all(&s.db)
    .await?;
    Ok(Json(json!(
        rows.into_iter()
            .map(|(id, bot_id, req, kind, resp, eph, ca)| json!({
                "id": id, "bot_id": bot_id, "requester_id": req, "kind": kind,
                "response_content": resp, "ephemeral": eph != 0, "created_at": ca
            }))
            .collect::<Vec<_>>()
    )))
}

// ---------- B02: Rich Presence (with consent & automatic disconnect cleanup) ----------

#[derive(Deserialize)]
pub struct RichPresenceIn {
    pub app_name: String,
    #[serde(default)]
    pub details: Option<String>,
    #[serde(default)]
    pub state: Option<String>,
    #[serde(default)]
    pub join_secret: Option<String>,
    #[serde(default = "default_enabled")]
    pub enabled: bool,
}
fn default_enabled() -> bool {
    true
}

pub async fn set_rich_presence(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Json(body): Json<RichPresenceIn>,
) -> ApiResult<Json<Value>> {
    if !body.enabled {
        sqlx::query("DELETE FROM user_rich_presence WHERE user_id = ?")
            .bind(&me)
            .execute(&s.db)
            .await?;
        return Ok(Json(json!({ "active": false })));
    }
    let app = body.app_name.trim();
    if app.is_empty() || app.chars().count() > 80 {
        return Err(ApiError::BadRequest("app_name must be 1-80 characters"));
    }
    let details = body
        .details
        .as_deref()
        .map(str::trim)
        .filter(|v| !v.is_empty());
    let state_txt = body
        .state
        .as_deref()
        .map(str::trim)
        .filter(|v| !v.is_empty());
    let join_secret = body
        .join_secret
        .as_deref()
        .map(str::trim)
        .filter(|v| !v.is_empty());
    if details.is_some_and(|v| v.chars().count() > 128)
        || state_txt.is_some_and(|v| v.chars().count() > 128)
        || join_secret.is_some_and(|v| v.chars().count() > 128)
    {
        return Err(ApiError::BadRequest(
            "rich presence fields must be at most 128 characters",
        ));
    }
    let ts = now();
    sqlx::query(
        "INSERT INTO user_rich_presence (user_id, app_name, details, state, join_secret, enabled, updated_at)
         VALUES (?, ?, ?, ?, ?, 1, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           app_name = excluded.app_name, details = excluded.details, state = excluded.state,
           join_secret = excluded.join_secret, enabled = 1, updated_at = excluded.updated_at",
    )
    .bind(&me)
    .bind(app)
    .bind(details)
    .bind(state_txt)
    .bind(join_secret)
    .bind(ts)
    .execute(&s.db)
    .await?;
    Ok(Json(json!({
        "active": true,
        "app_name": app,
        "details": details,
        "state": state_txt,
        "join_secret": join_secret,
    })))
}

pub async fn clear_rich_presence(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
) -> ApiResult<Json<Value>> {
    sqlx::query("DELETE FROM user_rich_presence WHERE user_id = ?")
        .bind(&me)
        .execute(&s.db)
        .await?;
    Ok(Json(json!({ "active": false })))
}

pub async fn get_rich_presence(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
) -> ApiResult<Json<Value>> {
    type RichPresenceRow = (String, Option<String>, Option<String>, Option<String>);
    let row: Option<RichPresenceRow> = sqlx::query_as(
        "SELECT app_name, details, state, join_secret FROM user_rich_presence WHERE user_id = ? AND enabled = 1",
    )
    .bind(&me)
    .fetch_optional(&s.db)
    .await?;
    match row {
        Some((app, details, state, join_secret)) => Ok(Json(json!({
            "active": true, "app_name": app, "details": details, "state": state, "join_secret": join_secret
        }))),
        None => Ok(Json(json!({ "active": false }))),
    }
}
