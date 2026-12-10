//! Direct Messages (1-on-1 between friends) and user blocks.
use axum::{
    Json,
    extract::{Path, Query, State},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::{
    AppState,
    auth::AuthUser,
    error::{ApiError, ApiResult},
    new_id, now,
};

pub async fn is_blocked_either(s: &AppState, a: &str, b: &str) -> ApiResult<bool> {
    let row: Option<(i64,)> = sqlx::query_as(
        "SELECT 1 FROM blocks WHERE (blocker_id = ?1 AND blocked_id = ?2) OR (blocker_id = ?2 AND blocked_id = ?1)",
    )
    .bind(a)
    .bind(b)
    .fetch_optional(&s.db)
    .await?;
    Ok(row.is_some())
}

pub async fn are_friends(s: &AppState, a: &str, b: &str) -> ApiResult<bool> {
    let row: Option<(i64,)> = sqlx::query_as(
        "SELECT 1 FROM friendships WHERE owner_id = ?1 AND friend_id = ?2 AND status = 'accepted'",
    )
    .bind(a)
    .bind(b)
    .fetch_optional(&s.db)
    .await?;
    Ok(row.is_some())
}

// ---------- blocks ----------

pub async fn block_user(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path(target): Path<String>,
) -> ApiResult<Json<Value>> {
    if target == me {
        return Err(ApiError::BadRequest("cannot block yourself"));
    }
    let exists: Option<(i64,)> = sqlx::query_as("SELECT 1 FROM users WHERE id = ?")
        .bind(&target)
        .fetch_optional(&s.db)
        .await?;
    if exists.is_none() {
        return Err(ApiError::NotFound);
    }
    let mut tx = s.db.begin().await?;
    sqlx::query("INSERT OR IGNORE INTO blocks (blocker_id, blocked_id, created_at) VALUES (?, ?, ?)")
        .bind(&me)
        .bind(&target)
        .bind(now())
        .execute(&mut *tx)
        .await?;
    sqlx::query(
        "DELETE FROM friendships WHERE (owner_id = ?1 AND friend_id = ?2) OR (owner_id = ?2 AND friend_id = ?1)",
    )
    .bind(&me)
    .bind(&target)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;

    crate::remote::end_sessions_between(&s, &me, &target).await?;
    crate::calls::end_calls_between(&s, &me, &target).await?;
    for uid in [&me, &target] {
        s.hub.send(uid, "friend.updated", json!({ "by": me })).await;
    }
    Ok(Json(json!({ "blocked": true })))
}

pub async fn unblock_user(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path(target): Path<String>,
) -> ApiResult<Json<Value>> {
    sqlx::query("DELETE FROM blocks WHERE blocker_id = ? AND blocked_id = ?")
        .bind(&me)
        .bind(&target)
        .execute(&s.db)
        .await?;
    s.hub.send(&me, "friend.updated", json!({ "by": me })).await;
    Ok(Json(json!({ "blocked": false })))
}

// ---------- direct messages ----------

#[derive(Serialize, Clone)]
pub struct DmMessageOut {
    pub id: String,
    pub sender_id: String,
    pub sender: String,
    pub sender_avatar_updated_at: Option<i64>,
    pub recipient_id: String,
    pub content: String,
    pub created_at: i64,
    pub edited_at: Option<i64>,
    pub attachment: Option<crate::uploads::AttachmentOut>,
    pub reply_to: Option<crate::rich::ReplyRef>,
    pub reactions: Vec<crate::rich::ReactionOut>,
}

#[derive(sqlx::FromRow)]
struct DmMessageRow {
    id: String,
    sender_id: String,
    sender: String,
    sender_avatar_updated_at: Option<i64>,
    recipient_id: String,
    content: String,
    created_at: i64,
    edited_at: Option<i64>,
    att_id: Option<String>,
    att_filename: Option<String>,
    att_mime: Option<String>,
    att_size: Option<i64>,
    rep_id: Option<String>,
    rep_author: Option<String>,
    rep_content: Option<String>,
}

impl DmMessageRow {
    fn into_out(self, reactions: Vec<crate::rich::ReactionOut>) -> DmMessageOut {
        let attachment = match (self.att_id, self.att_filename, self.att_mime, self.att_size) {
            (Some(id), Some(filename), Some(mime), Some(size)) => {
                Some(crate::uploads::AttachmentOut { id, filename, mime, size })
            }
            _ => None,
        };
        let reply_to = crate::rich::make_reply_ref(self.rep_id, self.rep_author, self.rep_content);
        DmMessageOut {
            id: self.id,
            sender_id: self.sender_id,
            sender: self.sender,
            sender_avatar_updated_at: self.sender_avatar_updated_at,
            recipient_id: self.recipient_id,
            content: self.content,
            created_at: self.created_at,
            edited_at: self.edited_at,
            attachment,
            reply_to,
            reactions,
        }
    }
}

#[derive(Deserialize)]
pub struct DmHistoryQuery {
    before: Option<i64>,
    limit: Option<i64>,
    q: Option<String>,
}

#[derive(Deserialize)]
pub struct DmBody {
    #[serde(default)]
    content: String,
    #[serde(default)]
    attachment_id: Option<String>,
    #[serde(default)]
    reply_to_id: Option<String>,
}

async fn load_dm_reply(s: &AppState, a: &str, b: &str, reply_id: &str) -> ApiResult<crate::rich::ReplyRef> {
    let row: Option<(String, String, String)> = sqlx::query_as(
        "SELECT m.id, u.username, m.content FROM dm_messages m JOIN users u ON u.id = m.sender_id
         WHERE m.id = ?1 AND ((m.sender_id = ?2 AND m.recipient_id = ?3) OR (m.sender_id = ?3 AND m.recipient_id = ?2))",
    )
    .bind(reply_id)
    .bind(a)
    .bind(b)
    .fetch_optional(&s.db)
    .await?;
    let (id, author, content) = row.ok_or(ApiError::BadRequest("referenced message not found in this conversation"))?;
    Ok(crate::rich::make_reply_ref(Some(id), Some(author), Some(content)).expect("id and author present"))
}

#[derive(sqlx::FromRow)]
struct ConversationRow {
    id: String,
    username: String,
    status_text: Option<String>,
    avatar_updated_at: Option<i64>,
    last_at: i64,
}

pub async fn list_conversations(State(s): State<AppState>, AuthUser(me): AuthUser) -> ApiResult<Json<Value>> {
    let rows: Vec<ConversationRow> = sqlx::query_as(
        "SELECT u.id, u.username, u.status_text, u.avatar_updated_at, MAX(m.created_at) AS last_at
         FROM dm_messages m
         JOIN users u ON u.id = CASE WHEN m.sender_id = ?1 THEN m.recipient_id ELSE m.sender_id END
         WHERE m.sender_id = ?1 OR m.recipient_id = ?1
         GROUP BY u.id, u.username, u.status_text, u.avatar_updated_at
         ORDER BY last_at DESC",
    )
    .bind(&me)
    .fetch_all(&s.db)
    .await?;
    let mut out = Vec::with_capacity(rows.len());
    for r in rows {
        out.push(json!({
            "id": r.id,
            "username": r.username,
            "status_text": r.status_text,
            "avatar_updated_at": r.avatar_updated_at,
            "last_message_at": r.last_at,
            "online": s.hub.is_online(&r.id).await,
        }));
    }
    Ok(Json(Value::Array(out)))
}

pub async fn list_dm_messages(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path(peer): Path<String>,
    Query(q): Query<DmHistoryQuery>,
) -> ApiResult<Json<Vec<DmMessageOut>>> {
    if peer == me {
        return Err(ApiError::BadRequest("invalid peer"));
    }
    let exists: Option<(i64,)> = sqlx::query_as("SELECT 1 FROM users WHERE id = ?")
        .bind(&peer)
        .fetch_optional(&s.db)
        .await?;
    if exists.is_none() {
        return Err(ApiError::NotFound);
    }
    let search = q.q.as_deref().map(str::trim).filter(|t| !t.is_empty());
    let mut rows: Vec<DmMessageRow> = if let Some(term) = search {
        if term.chars().count() > 100 {
            return Err(ApiError::BadRequest("search query too long"));
        }
        sqlx::query_as(
            "SELECT m.id, m.sender_id, u.username AS sender, u.avatar_updated_at AS sender_avatar_updated_at,
                    m.recipient_id, m.content, m.created_at, m.edited_at,
                    a.id AS att_id, a.filename AS att_filename, a.mime AS att_mime, a.size AS att_size,
                    rm.id AS rep_id, ru.username AS rep_author, rm.content AS rep_content
             FROM dm_messages m
             JOIN users u ON u.id = m.sender_id
             LEFT JOIN attachments a ON a.id = m.attachment_id
             LEFT JOIN dm_messages rm ON rm.id = m.reply_to_id
             LEFT JOIN users ru ON ru.id = rm.sender_id
             WHERE ((m.sender_id = ?1 AND m.recipient_id = ?2) OR (m.sender_id = ?2 AND m.recipient_id = ?1))
               AND m.created_at < ?3 AND m.content LIKE ?4 ESCAPE '\\'
             ORDER BY m.created_at DESC, m.rowid DESC
             LIMIT ?5",
        )
        .bind(&me)
        .bind(&peer)
        .bind(q.before.unwrap_or(i64::MAX))
        .bind(crate::rich::escape_like(term))
        .bind(q.limit.unwrap_or(50).clamp(1, 100))
        .fetch_all(&s.db)
        .await?
    } else {
        sqlx::query_as(
            "SELECT m.id, m.sender_id, u.username AS sender, u.avatar_updated_at AS sender_avatar_updated_at,
                    m.recipient_id, m.content, m.created_at, m.edited_at,
                    a.id AS att_id, a.filename AS att_filename, a.mime AS att_mime, a.size AS att_size,
                    rm.id AS rep_id, ru.username AS rep_author, rm.content AS rep_content
             FROM dm_messages m
             JOIN users u ON u.id = m.sender_id
             LEFT JOIN attachments a ON a.id = m.attachment_id
             LEFT JOIN dm_messages rm ON rm.id = m.reply_to_id
             LEFT JOIN users ru ON ru.id = rm.sender_id
             WHERE ((m.sender_id = ?1 AND m.recipient_id = ?2) OR (m.sender_id = ?2 AND m.recipient_id = ?1))
               AND m.created_at < ?3
             ORDER BY m.created_at DESC, m.rowid DESC
             LIMIT ?4",
        )
        .bind(&me)
        .bind(&peer)
        .bind(q.before.unwrap_or(i64::MAX))
        .bind(q.limit.unwrap_or(50).clamp(1, 100))
        .fetch_all(&s.db)
        .await?
    };
    rows.reverse();
    let ids: Vec<String> = rows.iter().map(|r| r.id.clone()).collect();
    let mut rx_map = crate::rich::load_reactions(&s, true, &ids, &me).await?;
    let out = rows
        .into_iter()
        .map(|r| {
            let rx = rx_map.remove(&r.id).unwrap_or_default();
            r.into_out(rx)
        })
        .collect();
    Ok(Json(out))
}

pub async fn post_dm_message(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path(peer): Path<String>,
    Json(b): Json<DmBody>,
) -> ApiResult<Json<DmMessageOut>> {
    s.action_limiter.check_message(&me)?;
    if peer == me {
        return Err(ApiError::BadRequest("cannot message yourself"));
    }
    if is_blocked_either(&s, &me, &peer).await? {
        return Err(ApiError::Forbidden("cannot message this user"));
    }
    if !are_friends(&s, &me, &peer).await? {
        return Err(ApiError::Forbidden("you can only message friends"));
    }
    let content = b.content.trim();
    if content.len() > 4000 {
        return Err(ApiError::BadRequest("message must be at most 4000 characters"));
    }
    let attachment = match b.attachment_id.as_deref() {
        Some(aid) => Some(crate::uploads::verify_owned_attachment(&s, &me, "dm", &peer, aid).await?),
        None => None,
    };
    let reply_to = match b.reply_to_id.as_deref() {
        Some(rid) if !rid.is_empty() => Some(load_dm_reply(&s, &me, &peer, rid).await?),
        _ => None,
    };
    if content.is_empty() && attachment.is_none() {
        return Err(ApiError::BadRequest("message must not be empty"));
    }
    let id = new_id();
    let created_at = now();
    sqlx::query(
        "INSERT INTO dm_messages (id, sender_id, recipient_id, content, created_at, attachment_id, reply_to_id)
         VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&id)
    .bind(&me)
    .bind(&peer)
    .bind(content)
    .bind(created_at)
    .bind(attachment.as_ref().map(|a| a.id.as_str()))
    .bind(reply_to.as_ref().map(|r| r.id.as_str()))
    .execute(&s.db)
    .await?;
    let (sender, sender_avatar_updated_at): (String, Option<i64>) =
        sqlx::query_as("SELECT username, avatar_updated_at FROM users WHERE id = ?")
            .bind(&me)
            .fetch_one(&s.db)
            .await?;
    let msg = DmMessageOut {
        id,
        sender_id: me.clone(),
        sender,
        sender_avatar_updated_at,
        recipient_id: peer.clone(),
        content: content.to_string(),
        created_at,
        edited_at: None,
        attachment,
        reply_to,
        reactions: Vec::new(),
    };
    for uid in [&me, &peer] {
        s.hub.send(uid, "dm.message", &msg).await;
    }
    Ok(Json(msg))
}

#[derive(sqlx::FromRow)]
struct DmEditRow {
    sender_id: String,
    recipient_id: String,
    created_at: i64,
    attachment_id: Option<String>,
    reply_to_id: Option<String>,
}

pub async fn edit_dm_message(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path((peer, msg_id)): Path<(String, String)>,
    Json(b): Json<DmBody>,
) -> ApiResult<Json<DmMessageOut>> {
    let content = b.content.trim();
    if content.is_empty() || content.len() > 4000 {
        return Err(ApiError::BadRequest("message must be 1-4000 characters"));
    }
    let row: Option<DmEditRow> = sqlx::query_as(
        "SELECT sender_id, recipient_id, created_at, attachment_id, reply_to_id FROM dm_messages
         WHERE id = ? AND ((sender_id = ?2 AND recipient_id = ?3) OR (sender_id = ?3 AND recipient_id = ?2))",
    )
    .bind(&msg_id)
    .bind(&me)
    .bind(&peer)
    .fetch_optional(&s.db)
    .await?;
    let existing = row.ok_or(ApiError::NotFound)?;
    if existing.sender_id != me {
        return Err(ApiError::Forbidden("you can only edit your own messages"));
    }
    let edited_at = now();
    sqlx::query("UPDATE dm_messages SET content = ?, edited_at = ? WHERE id = ?")
        .bind(content)
        .bind(edited_at)
        .bind(&msg_id)
        .execute(&s.db)
        .await?;
    let (sender, sender_avatar_updated_at): (String, Option<i64>) =
        sqlx::query_as("SELECT username, avatar_updated_at FROM users WHERE id = ?")
            .bind(&me)
            .fetch_one(&s.db)
            .await?;
    let attachment = match existing.attachment_id {
        Some(aid) => crate::uploads::load_attachment(&s, &aid).await?,
        None => None,
    };
    let reply_to = match existing.reply_to_id {
        Some(rid) => load_dm_reply(&s, &me, &peer, &rid).await.ok(),
        None => None,
    };
    let mut rx_map = crate::rich::load_reactions(&s, true, std::slice::from_ref(&msg_id), &me).await?;
    let reactions = rx_map.remove(&msg_id).unwrap_or_default();
    let msg = DmMessageOut {
        id: msg_id,
        sender_id: existing.sender_id,
        sender,
        sender_avatar_updated_at,
        recipient_id: existing.recipient_id.clone(),
        content: content.to_string(),
        created_at: existing.created_at,
        edited_at: Some(edited_at),
        attachment,
        reply_to,
        reactions,
    };
    for uid in [&me, &existing.recipient_id] {
        s.hub.send(uid, "dm.updated", &msg).await;
    }
    Ok(Json(msg))
}

pub async fn delete_dm_message(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path((peer, msg_id)): Path<(String, String)>,
) -> ApiResult<Json<Value>> {
    let row: Option<(String, String, Option<String>)> = sqlx::query_as(
        "SELECT sender_id, recipient_id, attachment_id FROM dm_messages
         WHERE id = ? AND ((sender_id = ?2 AND recipient_id = ?3) OR (sender_id = ?3 AND recipient_id = ?2))",
    )
    .bind(&msg_id)
    .bind(&me)
    .bind(&peer)
    .fetch_optional(&s.db)
    .await?;
    let (sender_id, recipient_id, att_id) = row.ok_or(ApiError::NotFound)?;
    if sender_id != me {
        return Err(ApiError::Forbidden("you can only delete your own messages"));
    }
    sqlx::query("DELETE FROM dm_messages WHERE id = ?").bind(&msg_id).execute(&s.db).await?;
    if let Some(aid) = att_id {
        crate::uploads::cleanup_attachment(&s, &aid).await;
    }
    let payload = json!({ "id": msg_id, "sender_id": sender_id, "recipient_id": recipient_id });
    for uid in [&me, &recipient_id] {
        s.hub.send(uid, "dm.deleted", &payload).await;
    }
    Ok(Json(json!({ "deleted": true })))
}
