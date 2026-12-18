//! Rich chat helpers (replies, emoji reactions, search) and user profile updates (status & avatars).
use std::{
    collections::{HashMap, HashSet},
    path::PathBuf,
};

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
    now,
};

pub const MAX_AVATAR_BYTES: usize = 2 * 1024 * 1024; // 2 MiB

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct ReplyRef {
    pub id: String,
    pub author: String,
    pub content: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct ReactionOut {
    pub emoji: String,
    pub count: usize,
    pub me: bool,
}

pub fn make_reply_ref(
    id: Option<String>,
    author: Option<String>,
    content: Option<String>,
) -> Option<ReplyRef> {
    let (Some(id), Some(author)) = (id, author) else {
        return None;
    };
    let raw = content.unwrap_or_default();
    let trimmed = raw.trim();
    let snippet = if trimmed.is_empty() {
        "[Attachment]".to_string()
    } else {
        let mut s: String = trimmed.chars().take(140).collect();
        if trimmed.chars().count() > 140 {
            s.push('…');
        }
        s
    };
    Some(ReplyRef {
        id,
        author,
        content: snippet,
    })
}

pub fn escape_like(q: &str) -> String {
    let mut out = String::with_capacity(q.len() + 2);
    out.push('%');
    for ch in q.chars() {
        match ch {
            '\\' | '%' | '_' => {
                out.push('\\');
                out.push(ch);
            }
            _ => out.push(ch),
        }
    }
    out.push('%');
    out
}

pub fn validate_emoji(raw: &str) -> Result<String, ApiError> {
    let s = raw.trim();
    if let Some(rest) = s.strip_prefix("custom:") {
        let mut parts = rest.splitn(2, ':');
        let id = parts.next().unwrap_or("");
        let name = parts.next().unwrap_or("");
        if id.len() >= 8
            && id.len() <= 40
            && (2..=32).contains(&name.len())
            && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
            && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
        {
            return Ok(s.to_string());
        }
        return Err(ApiError::BadRequest("invalid custom emoji"));
    }
    let count = s.chars().count();
    if count == 0 || count > 16 {
        return Err(ApiError::BadRequest("invalid emoji"));
    }
    if s.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err(ApiError::BadRequest("invalid emoji"));
    }
    Ok(s.to_string())
}

fn aggregate_reactions(
    rows: Vec<(String, String, String)>,
    viewer_id: &str,
) -> HashMap<String, Vec<ReactionOut>> {
    // Preserve first-seen emoji order per message.
    let mut grouped: HashMap<String, Vec<(String, usize, bool)>> = HashMap::new();
    for (msg_id, emoji, user_id) in rows {
        let list = grouped.entry(msg_id).or_default();
        if let Some(entry) = list.iter_mut().find(|(e, _, _)| e == &emoji) {
            entry.1 += 1;
            if user_id == viewer_id {
                entry.2 = true;
            }
        } else {
            list.push((emoji, 1, user_id == viewer_id));
        }
    }
    grouped
        .into_iter()
        .map(|(k, v)| {
            (
                k,
                v.into_iter()
                    .map(|(emoji, count, me)| ReactionOut { emoji, count, me })
                    .collect(),
            )
        })
        .collect()
}

pub async fn load_reactions(
    s: &AppState,
    is_dm: bool,
    msg_ids: &[String],
    viewer_id: &str,
) -> ApiResult<HashMap<String, Vec<ReactionOut>>> {
    if msg_ids.is_empty() {
        return Ok(HashMap::new());
    }
    let mut qb: sqlx::QueryBuilder<sqlx::Sqlite> = sqlx::QueryBuilder::new(if is_dm {
        "SELECT message_id, emoji, user_id FROM dm_reactions WHERE message_id IN ("
    } else {
        "SELECT message_id, emoji, user_id FROM message_reactions WHERE message_id IN ("
    });
    let mut sep = qb.separated(", ");
    for id in msg_ids {
        sep.push_bind(id);
    }
    sep.push_unseparated(") ORDER BY created_at ASC");
    let rows: Vec<(String, String, String)> = qb.build_query_as().fetch_all(&s.db).await?;
    Ok(aggregate_reactions(rows, viewer_id))
}

#[derive(Deserialize)]
pub struct ReactionBody {
    emoji: String,
}

pub async fn toggle_channel_reaction(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path((channel, msg_id)): Path<(String, String)>,
    Json(b): Json<ReactionBody>,
) -> ApiResult<Json<Value>> {
    let emoji = validate_emoji(&b.emoji)?;
    let row: Option<(String,)> = sqlx::query_as(
        "SELECT c.guild_id FROM messages m
         JOIN channels c ON c.id = m.channel_id
         JOIN guild_members gm ON gm.guild_id = c.guild_id AND gm.user_id = ?3
         WHERE m.id = ?1 AND m.channel_id = ?2",
    )
    .bind(&msg_id)
    .bind(&channel)
    .bind(&me)
    .fetch_optional(&s.db)
    .await?;
    let (guild_id,) = row.ok_or(ApiError::NotFound)?;
    crate::roles::require_channel_perm(
        &s,
        &guild_id,
        &channel,
        &me,
        crate::roles::PERM_VIEW_CHANNEL | crate::roles::PERM_ADD_REACTIONS,
        "missing Add Reactions permission in this channel",
    )
    .await?;
    crate::roles::check_not_timed_out(&s, &guild_id, &me).await?;

    let deleted = sqlx::query(
        "DELETE FROM message_reactions WHERE message_id = ? AND user_id = ? AND emoji = ?",
    )
    .bind(&msg_id)
    .bind(&me)
    .bind(&emoji)
    .execute(&s.db)
    .await?;
    let added = if deleted.rows_affected() > 0 {
        false
    } else {
        sqlx::query("INSERT OR IGNORE INTO message_reactions (message_id, user_id, emoji, created_at) VALUES (?, ?, ?, ?)")
            .bind(&msg_id)
            .bind(&me)
            .bind(&emoji)
            .bind(now())
            .execute(&s.db)
            .await?;
        true
    };

    let (count,): (i64,) =
        sqlx::query_as("SELECT COUNT(*) FROM message_reactions WHERE message_id = ? AND emoji = ?")
            .bind(&msg_id)
            .bind(&emoji)
            .fetch_one(&s.db)
            .await?;

    let payload = json!({
        "channel_id": channel,
        "message_id": msg_id,
        "emoji": emoji,
        "user_id": me,
        "added": added,
        "count": count,
    });
    crate::roles::broadcast_channel_viewers(&s, &guild_id, &channel, "message.reaction", &payload)
        .await;
    Ok(Json(payload))
}

pub async fn toggle_dm_reaction(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path((peer, msg_id)): Path<(String, String)>,
    Json(b): Json<ReactionBody>,
) -> ApiResult<Json<Value>> {
    let emoji = validate_emoji(&b.emoji)?;
    let exists: Option<(i64,)> = sqlx::query_as(
        "SELECT 1 FROM dm_messages
         WHERE id = ?1 AND ((sender_id = ?2 AND recipient_id = ?3) OR (sender_id = ?3 AND recipient_id = ?2))",
    )
    .bind(&msg_id)
    .bind(&me)
    .bind(&peer)
    .fetch_optional(&s.db)
    .await?;
    if exists.is_none() {
        return Err(ApiError::NotFound);
    }

    let deleted =
        sqlx::query("DELETE FROM dm_reactions WHERE message_id = ? AND user_id = ? AND emoji = ?")
            .bind(&msg_id)
            .bind(&me)
            .bind(&emoji)
            .execute(&s.db)
            .await?;
    let added = if deleted.rows_affected() > 0 {
        false
    } else {
        sqlx::query("INSERT OR IGNORE INTO dm_reactions (message_id, user_id, emoji, created_at) VALUES (?, ?, ?, ?)")
            .bind(&msg_id)
            .bind(&me)
            .bind(&emoji)
            .bind(now())
            .execute(&s.db)
            .await?;
        true
    };

    let (count,): (i64,) =
        sqlx::query_as("SELECT COUNT(*) FROM dm_reactions WHERE message_id = ? AND emoji = ?")
            .bind(&msg_id)
            .bind(&emoji)
            .fetch_one(&s.db)
            .await?;

    let payload = json!({
        "peer_a": me,
        "peer_b": peer,
        "message_id": msg_id,
        "emoji": emoji,
        "user_id": me,
        "added": added,
        "count": count,
    });
    for uid in [&me, &peer] {
        s.hub.send(uid, "dm.reaction", &payload).await;
    }
    Ok(Json(payload))
}

// ---------- user profile (custom status & avatars) ----------

fn detect_image_mime(bytes: &[u8]) -> Option<&'static str> {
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

fn avatar_path(s: &AppState, user_id: &str) -> PathBuf {
    PathBuf::from(&s.config.upload_dir)
        .join("avatars")
        .join(user_id)
}

#[derive(sqlx::FromRow)]
struct UserProfileRow {
    status_text: Option<String>,
    avatar_updated_at: Option<i64>,
    bio: Option<String>,
    banner_updated_at: Option<i64>,
}

pub(crate) async fn broadcast_user_profile(s: &AppState, user_id: &str) {
    let Ok(Some(row)) = sqlx::query_as::<_, UserProfileRow>(
        "SELECT status_text, avatar_updated_at, bio, banner_updated_at FROM users WHERE id = ?",
    )
    .bind(user_id)
    .fetch_optional(&s.db)
    .await
    else {
        return;
    };
    let mut targets: HashSet<String> = HashSet::new();
    targets.insert(user_id.to_string());
    let friends: Vec<(String,)> = sqlx::query_as(
        "SELECT friend_id FROM friendships WHERE owner_id = ? AND status = 'accepted'",
    )
    .bind(user_id)
    .fetch_all(&s.db)
    .await
    .unwrap_or_default();
    targets.extend(friends.into_iter().map(|(id,)| id));
    let peers: Vec<(String,)> = sqlx::query_as(
        "SELECT DISTINCT gm2.user_id FROM guild_members gm1
         JOIN guilds g ON g.id = gm1.guild_id
         JOIN guild_members gm2 ON gm2.guild_id = gm1.guild_id
         WHERE gm1.user_id = ? AND g.hide_members = 0",
    )
    .bind(user_id)
    .fetch_all(&s.db)
    .await
    .unwrap_or_default();
    targets.extend(peers.into_iter().map(|(id,)| id));
    let hidden_guilds: Vec<(String,)> = sqlx::query_as(
        "SELECT gm.guild_id FROM guild_members gm
         JOIN guilds g ON g.id = gm.guild_id
         WHERE gm.user_id = ? AND g.hide_members = 1",
    )
    .bind(user_id)
    .fetch_all(&s.db)
    .await
    .unwrap_or_default();
    for (gid,) in hidden_guilds {
        if let Ok(cache) = crate::roles::GuildPermCache::load(s, &gid, None).await {
            for uid in cache.member_ids() {
                if s.hub.is_connected(uid).await
                    && cache.guild_perms(uid).is_some_and(|p| {
                        crate::roles::has_perm(p, crate::roles::PERM_MANAGE_SERVER)
                    })
                {
                    targets.insert(uid.to_string());
                }
            }
        }
    }

    let payload = json!({
        "id": user_id,
        "status_text": row.status_text,
        "avatar_updated_at": row.avatar_updated_at,
        "bio": row.bio,
        "banner_updated_at": row.banner_updated_at,
    });
    for uid in targets {
        s.hub.send(&uid, "user.updated", &payload).await;
    }
}

#[derive(Deserialize)]
pub struct UpdateProfileBody {
    /// If omitted, existing status_text is preserved; if provided (including empty string), it is updated.
    status_text: Option<String>,
    /// Optional presence mode: 'online' | 'idle' | 'dnd' | 'invisible'.
    presence_status: Option<String>,
    /// Optional bio ("About Me", max 300 chars; empty string clears).
    bio: Option<String>,
}

#[derive(sqlx::FromRow)]
struct ProfileEditRow {
    username: String,
    status_text: Option<String>,
    avatar_updated_at: Option<i64>,
    presence_status: String,
    bio: Option<String>,
    banner_updated_at: Option<i64>,
}

pub async fn update_profile(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Json(b): Json<UpdateProfileBody>,
) -> ApiResult<Json<Value>> {
    let change_status = b.status_text.is_some();
    let change_bio = b.bio.is_some();
    let presence_changed = b.presence_status.is_some();
    let final_status = match b.status_text {
        Some(raw) => {
            let trimmed = raw.trim();
            if trimmed.chars().count() > 100 {
                return Err(ApiError::BadRequest(
                    "status must be at most 100 characters",
                ));
            }
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed.to_string())
            }
        }
        None => None,
    };

    let final_bio = match b.bio {
        Some(raw) => {
            let trimmed = raw.trim();
            if trimmed.chars().count() > 300 {
                return Err(ApiError::BadRequest("bio must be at most 300 characters"));
            }
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed.to_string())
            }
        }
        None => None,
    };

    let final_presence = match b.presence_status {
        Some(raw) => {
            let st = raw.trim().to_ascii_lowercase();
            if !matches!(st.as_str(), "online" | "idle" | "dnd" | "invisible") {
                return Err(ApiError::BadRequest(
                    "presence_status must be online, idle, dnd, or invisible",
                ));
            }
            Some(st)
        }
        None => None,
    };

    // Only write submitted fields. Concurrent bio/status edits must not restore stale presence.
    let updated: ProfileEditRow = sqlx::query_as(
        "UPDATE users SET status_text = CASE WHEN ? THEN ? ELSE status_text END,
             presence_status = COALESCE(?, presence_status),
             bio = CASE WHEN ? THEN ? ELSE bio END
         WHERE id = ?
         RETURNING username, status_text, avatar_updated_at, presence_status, bio, banner_updated_at",
    )
    .bind(change_status)
    .bind(final_status)
    .bind(final_presence)
    .bind(change_bio)
    .bind(final_bio)
    .bind(&me)
    .fetch_one(&s.db)
    .await?;

    if presence_changed {
        s.hub.set_presence_pref(&me, &updated.presence_status).await;
        crate::api::broadcast_presence_status(&s, &me).await;
        if updated.presence_status != "invisible" {
            let activity = s.hub.get_activity(&me).await;
            crate::games::broadcast_activity(&s, &me, activity.as_ref()).await;
        }
    }

    broadcast_user_profile(&s, &me).await;
    Ok(Json(json!({
        "id": me,
        "username": updated.username,
        "status_text": updated.status_text,
        "avatar_updated_at": updated.avatar_updated_at,
        "presence_status": updated.presence_status,
        "bio": updated.bio,
        "banner_updated_at": updated.banner_updated_at,
    })))
}

pub async fn upload_avatar(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    mut multipart: Multipart,
) -> ApiResult<Json<Value>> {
    let mut bytes: Option<Vec<u8>> = None;
    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|_| ApiError::BadRequest("invalid multipart body"))?
    {
        if field.name() == Some("file") {
            let data = field
                .bytes()
                .await
                .map_err(|_| ApiError::BadRequest("avatar too large or unreadable"))?;
            if data.is_empty() {
                return Err(ApiError::BadRequest("empty file"));
            }
            if data.len() > MAX_AVATAR_BYTES {
                return Err(ApiError::BadRequest("avatar exceeds 2 MB limit"));
            }
            bytes = Some(data.to_vec());
            break;
        }
    }
    let bytes = bytes.ok_or(ApiError::BadRequest("missing file"))?;
    let mime = detect_image_mime(&bytes).ok_or(ApiError::BadRequest(
        "avatar must be a PNG, JPEG, GIF, or WebP image",
    ))?;

    let path = avatar_path(&s, &me);
    if let Some(parent) = path.parent() {
        tokio::fs::create_dir_all(parent)
            .await
            .map_err(|e| ApiError::Internal(e.to_string()))?;
    }
    tokio::fs::write(&path, &bytes)
        .await
        .map_err(|e| ApiError::Internal(e.to_string()))?;

    let ts = now();
    sqlx::query("UPDATE users SET avatar_mime = ?, avatar_updated_at = ? WHERE id = ?")
        .bind(mime)
        .bind(ts)
        .bind(&me)
        .execute(&s.db)
        .await?;
    broadcast_user_profile(&s, &me).await;
    Ok(Json(json!({ "avatar_updated_at": ts })))
}

pub async fn delete_avatar(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
) -> ApiResult<Json<Value>> {
    let _ = tokio::fs::remove_file(avatar_path(&s, &me)).await;
    sqlx::query("UPDATE users SET avatar_mime = NULL, avatar_updated_at = NULL WHERE id = ?")
        .bind(&me)
        .execute(&s.db)
        .await?;
    broadcast_user_profile(&s, &me).await;
    Ok(Json(json!({ "avatar_updated_at": null })))
}

pub async fn get_avatar(
    State(s): State<AppState>,
    Path(user_id): Path<String>,
) -> ApiResult<impl IntoResponse> {
    let row: Option<(Option<String>,)> =
        sqlx::query_as("SELECT avatar_mime FROM users WHERE id = ?")
            .bind(&user_id)
            .fetch_optional(&s.db)
            .await?;
    let mime = row.and_then(|(m,)| m).ok_or(ApiError::NotFound)?;
    let data = tokio::fs::read(avatar_path(&s, &user_id))
        .await
        .map_err(|_| ApiError::NotFound)?;
    let mut headers = HeaderMap::new();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_str(&mime).unwrap_or_else(|_| HeaderValue::from_static("image/png")),
    );
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("public, max-age=3600"),
    );
    Ok((headers, data))
}

pub async fn upload_guild_avatar(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path(guild): Path<String>,
    multipart: Multipart,
) -> ApiResult<Json<Value>> {
    s.action_limiter.check_upload(&me)?;
    let (data, mime) = crate::server_pro::read_multipart_image(multipart, MAX_AVATAR_BYTES).await?;
    let key = crate::new_id();
    let result = sqlx::query("UPDATE guild_members SET avatar_key = ?, avatar_data = ?, avatar_mime = ? WHERE guild_id = ? AND user_id = ?")
        .bind(&key).bind(data).bind(mime).bind(&guild).bind(&me).execute(&s.db).await?;
    if result.rows_affected() == 0 {
        return Err(ApiError::Forbidden("not a member"));
    }
    let event = json!({ "guild_id": guild, "user_id": me, "guild_avatar_key": key });
    crate::roles::broadcast_roster_viewers(&s, &guild, Some(&me), "guild.avatar", &event).await;
    Ok(Json(event))
}

pub async fn delete_guild_avatar(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path(guild): Path<String>,
) -> ApiResult<Json<Value>> {
    let result = sqlx::query("UPDATE guild_members SET avatar_key = NULL, avatar_data = NULL, avatar_mime = NULL WHERE guild_id = ? AND user_id = ?")
        .bind(&guild).bind(&me).execute(&s.db).await?;
    if result.rows_affected() == 0 {
        return Err(ApiError::Forbidden("not a member"));
    }
    let event = json!({ "guild_id": guild, "user_id": me, "guild_avatar_key": null });
    crate::roles::broadcast_roster_viewers(&s, &guild, Some(&me), "guild.avatar", &event).await;
    Ok(Json(event))
}

pub async fn get_guild_avatar(
    State(s): State<AppState>,
    Path(key): Path<String>,
) -> ApiResult<impl IntoResponse> {
    let (mime, data): (String, Vec<u8>) =
        sqlx::query_as("SELECT avatar_mime, avatar_data FROM guild_members WHERE avatar_key = ?")
            .bind(key)
            .fetch_optional(&s.db)
            .await?
            .ok_or(ApiError::NotFound)?;
    Ok((
        [
            (
                header::CONTENT_TYPE,
                HeaderValue::from_str(&mime)
                    .unwrap_or_else(|_| HeaderValue::from_static("image/png")),
            ),
            (
                header::X_CONTENT_TYPE_OPTIONS,
                HeaderValue::from_static("nosniff"),
            ),
            (
                header::CACHE_CONTROL,
                HeaderValue::from_static("private, no-store"),
            ),
        ],
        data,
    ))
}
