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
    pub recipient_id: String,
    pub content: String,
    pub created_at: i64,
    pub edited_at: Option<i64>,
    pub attachment: Option<crate::uploads::AttachmentOut>,
}

#[derive(sqlx::FromRow)]
struct DmMessageRow {
    id: String,
    sender_id: String,
    sender: String,
    recipient_id: String,
    content: String,
    created_at: i64,
    edited_at: Option<i64>,
    att_id: Option<String>,
    att_filename: Option<String>,
    att_mime: Option<String>,
    att_size: Option<i64>,
}

impl From<DmMessageRow> for DmMessageOut {
    fn from(r: DmMessageRow) -> Self {
        let attachment = match (r.att_id, r.att_filename, r.att_mime, r.att_size) {
            (Some(id), Some(filename), Some(mime), Some(size)) => {
                Some(crate::uploads::AttachmentOut { id, filename, mime, size })
            }
            _ => None,
        };
        Self {
            id: r.id,
            sender_id: r.sender_id,
            sender: r.sender,
            recipient_id: r.recipient_id,
            content: r.content,
            created_at: r.created_at,
            edited_at: r.edited_at,
            attachment,
        }
    }
}

#[derive(Deserialize)]
pub struct DmHistoryQuery {
    before: Option<i64>,
    limit: Option<i64>,
}

#[derive(Deserialize)]
pub struct DmBody {
    #[serde(default)]
    content: String,
    #[serde(default)]
    attachment_id: Option<String>,
}

pub async fn list_conversations(State(s): State<AppState>, AuthUser(me): AuthUser) -> ApiResult<Json<Value>> {
    let rows: Vec<(String, String, i64)> = sqlx::query_as(
        "SELECT u.id, u.username, MAX(m.created_at) AS last_at
         FROM dm_messages m
         JOIN users u ON u.id = CASE WHEN m.sender_id = ?1 THEN m.recipient_id ELSE m.sender_id END
         WHERE m.sender_id = ?1 OR m.recipient_id = ?1
         GROUP BY u.id, u.username
         ORDER BY last_at DESC",
    )
    .bind(&me)
    .fetch_all(&s.db)
    .await?;
    let mut out = Vec::with_capacity(rows.len());
    for (id, username, last_message_at) in rows {
        out.push(json!({
            "id": id,
            "username": username,
            "last_message_at": last_message_at,
            "online": s.hub.is_online(&id).await,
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
    let mut rows: Vec<DmMessageRow> = sqlx::query_as(
        "SELECT m.id, m.sender_id, u.username AS sender, m.recipient_id, m.content, m.created_at, m.edited_at,
                a.id AS att_id, a.filename AS att_filename, a.mime AS att_mime, a.size AS att_size
         FROM dm_messages m
         JOIN users u ON u.id = m.sender_id
         LEFT JOIN attachments a ON a.id = m.attachment_id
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
    .await?;
    rows.reverse();
    Ok(Json(rows.into_iter().map(DmMessageOut::from).collect()))
}

pub async fn post_dm_message(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path(peer): Path<String>,
    Json(b): Json<DmBody>,
) -> ApiResult<Json<DmMessageOut>> {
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
    if content.is_empty() && attachment.is_none() {
        return Err(ApiError::BadRequest("message must not be empty"));
    }
    let id = new_id();
    let created_at = now();
    sqlx::query(
        "INSERT INTO dm_messages (id, sender_id, recipient_id, content, created_at, attachment_id) VALUES (?, ?, ?, ?, ?, ?)",
    )
    .bind(&id)
    .bind(&me)
    .bind(&peer)
    .bind(content)
    .bind(created_at)
    .bind(attachment.as_ref().map(|a| a.id.as_str()))
    .execute(&s.db)
    .await?;
    let (sender,): (String,) = sqlx::query_as("SELECT username FROM users WHERE id = ?")
        .bind(&me)
        .fetch_one(&s.db)
        .await?;
    let msg = DmMessageOut {
        id,
        sender_id: me.clone(),
        sender,
        recipient_id: peer.clone(),
        content: content.to_string(),
        created_at,
        edited_at: None,
        attachment,
    };
    for uid in [&me, &peer] {
        s.hub.send(uid, "dm.message", &msg).await;
    }
    Ok(Json(msg))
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
    let row: Option<(String, String, i64, Option<String>)> = sqlx::query_as(
        "SELECT sender_id, recipient_id, created_at, attachment_id FROM dm_messages
         WHERE id = ? AND ((sender_id = ?2 AND recipient_id = ?3) OR (sender_id = ?3 AND recipient_id = ?2))",
    )
    .bind(&msg_id)
    .bind(&me)
    .bind(&peer)
    .fetch_optional(&s.db)
    .await?;
    let (sender_id, recipient_id, created_at, att_id) = row.ok_or(ApiError::NotFound)?;
    if sender_id != me {
        return Err(ApiError::Forbidden("you can only edit your own messages"));
    }
    let edited_at = now();
    sqlx::query("UPDATE dm_messages SET content = ?, edited_at = ? WHERE id = ?")
        .bind(content)
        .bind(edited_at)
        .bind(&msg_id)
        .execute(&s.db)
        .await?;
    let (sender,): (String,) = sqlx::query_as("SELECT username FROM users WHERE id = ?")
        .bind(&me)
        .fetch_one(&s.db)
        .await?;
    let attachment = match att_id {
        Some(aid) => crate::uploads::load_attachment(&s, &aid).await?,
        None => None,
    };
    let msg = DmMessageOut {
        id: msg_id,
        sender_id,
        sender,
        recipient_id: recipient_id.clone(),
        content: content.to_string(),
        created_at,
        edited_at: Some(edited_at),
        attachment,
    };
    for uid in [&me, &recipient_id] {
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
