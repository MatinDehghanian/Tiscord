//! 1-on-1 Direct Message voice & video calls between friends, backed by LiveKit rooms.
use axum::{
    Json,
    extract::{Path, State},
};
use livekit_api::access_token::{AccessToken, VideoGrants};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::{
    AppState,
    auth::AuthUser,
    error::{ApiError, ApiResult},
    new_id, now,
};

#[derive(Deserialize)]
pub struct StartCallBody {
    peer_id: String,
    #[serde(default)]
    video: bool,
}

#[derive(Deserialize)]
pub struct RespondCallBody {
    accept: bool,
}

#[derive(sqlx::FromRow)]
struct CallRow {
    id: String,
    caller_id: String,
    callee_id: String,
    status: String,
    video: i64,
    room: String,
    created_at: i64,
}

pub async fn start_call(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Json(b): Json<StartCallBody>,
) -> ApiResult<Json<Value>> {
    if b.peer_id == me {
        return Err(ApiError::BadRequest("cannot call yourself"));
    }
    if crate::dm::is_blocked_either(&s, &me, &b.peer_id).await? {
        return Err(ApiError::Forbidden("cannot call this user"));
    }
    if !crate::dm::are_friends(&s, &me, &b.peer_id).await? {
        return Err(ApiError::Forbidden("you can only call friends"));
    }
    if !s.hub.is_online(&b.peer_id).await {
        return Err(ApiError::Conflict("user is offline"));
    }

    // End any superseded open call between this pair.
    end_calls_between(&s, &me, &b.peer_id).await?;

    let id = new_id();
    let room = format!("call-{id}");
    sqlx::query(
        "INSERT INTO dm_calls (id, caller_id, callee_id, status, video, room, created_at)
         VALUES (?, ?, ?, 'ringing', ?, ?, ?)",
    )
    .bind(&id)
    .bind(&me)
    .bind(&b.peer_id)
    .bind(b.video as i64)
    .bind(&room)
    .bind(now())
    .execute(&s.db)
    .await?;

    let (caller_name, caller_avatar): (String, Option<i64>) =
        sqlx::query_as("SELECT username, avatar_updated_at FROM users WHERE id = ?")
            .bind(&me)
            .fetch_one(&s.db)
            .await?;

    s.hub
        .send(
            &b.peer_id,
            "call.incoming",
            json!({
                "id": id,
                "from_id": me,
                "from": caller_name,
                "from_avatar_updated_at": caller_avatar,
                "video": b.video,
            }),
        )
        .await;

    Ok(Json(json!({ "id": id, "peer_id": b.peer_id, "video": b.video })))
}

pub async fn respond_call(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path(id): Path<String>,
    Json(b): Json<RespondCallBody>,
) -> ApiResult<Json<Value>> {
    let row: CallRow = sqlx::query_as(
        "SELECT id, caller_id, callee_id, status, video, room, created_at FROM dm_calls WHERE id = ?",
    )
    .bind(&id)
    .fetch_optional(&s.db)
    .await?
    .ok_or(ApiError::NotFound)?;

    if row.callee_id != me {
        return Err(ApiError::Forbidden("only the callee can answer this call"));
    }
    if row.status != "ringing" {
        return Err(ApiError::Conflict("call is no longer ringing"));
    }

    if !b.accept {
        let ended_ts = now();
        sqlx::query("UPDATE dm_calls SET status = 'declined', ended_at = ? WHERE id = ?")
            .bind(ended_ts)
            .bind(&id)
            .execute(&s.db)
            .await?;
        s.hub.send(&row.caller_id, "call.declined", json!({ "id": id })).await;
        record_call_summary_dm(&s, &row, ended_ts, true).await;
        return Ok(Json(json!({ "status": "declined" })));
    }

    sqlx::query("UPDATE dm_calls SET status = 'active' WHERE id = ?")
        .bind(&id)
        .execute(&s.db)
        .await?;
    s.hub
        .send(&row.caller_id, "call.accepted", json!({ "id": id, "video": row.video != 0 }))
        .await;
    Ok(Json(json!({ "status": "active", "video": row.video != 0 })))
}

pub async fn call_token(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path(id): Path<String>,
) -> ApiResult<Json<Value>> {
    let row: CallRow = sqlx::query_as(
        "SELECT id, caller_id, callee_id, status, video, room, created_at FROM dm_calls WHERE id = ?",
    )
    .bind(&id)
    .fetch_optional(&s.db)
    .await?
    .ok_or(ApiError::NotFound)?;

    if row.caller_id != me && row.callee_id != me {
        return Err(ApiError::Forbidden("not a participant of this call"));
    }
    if row.status != "active" {
        return Err(ApiError::Conflict("call is not active"));
    }
    let (username,): (String,) = sqlx::query_as("SELECT username FROM users WHERE id = ?")
        .bind(&me)
        .fetch_one(&s.db)
        .await?;

    let token = AccessToken::with_api_key(&s.config.livekit_api_key, &s.config.livekit_api_secret)
        .with_identity(&me)
        .with_name(&username)
        .with_grants(VideoGrants {
            room_join: true,
            room: row.room.clone(),
            can_publish: Some(true),
            can_subscribe: Some(true),
            can_publish_data: Some(true),
            ..Default::default()
        })
        .with_ttl(std::time::Duration::from_secs(60 * 60))
        .to_jwt()
        .map_err(|e| ApiError::Internal(e.to_string()))?;

    Ok(Json(json!({
        "url": s.config.livekit_url,
        "token": token,
        "room": row.room,
        "video": row.video != 0,
    })))
}

pub async fn end_call(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path(id): Path<String>,
) -> ApiResult<Json<Value>> {
    let row: CallRow = sqlx::query_as(
        "SELECT id, caller_id, callee_id, status, video, room, created_at FROM dm_calls WHERE id = ?",
    )
    .bind(&id)
    .fetch_optional(&s.db)
    .await?
    .ok_or(ApiError::NotFound)?;

    if row.caller_id != me && row.callee_id != me {
        return Err(ApiError::Forbidden("not a participant of this call"));
    }
    finish_call(&s, &row).await?;
    Ok(Json(json!({ "ended": true })))
}

async fn finish_call(s: &AppState, row: &CallRow) -> ApiResult<()> {
    let ended_ts = now();
    let r = sqlx::query(
        "UPDATE dm_calls SET status = 'ended', ended_at = ? WHERE id = ? AND status IN ('ringing', 'active')",
    )
    .bind(ended_ts)
    .bind(&row.id)
    .execute(&s.db)
    .await?;
    if r.rows_affected() > 0 {
        for uid in [&row.caller_id, &row.callee_id] {
            s.hub.send(uid, "call.ended", json!({ "id": row.id })).await;
        }
        record_call_summary_dm(s, row, ended_ts, row.status == "ringing").await;
        crate::livekit::delete_room(&s.config, &row.room).await;
    }
    Ok(())
}

pub async fn finish_call_by_id(s: &AppState, call_id: &str) -> ApiResult<()> {
    let row: Option<CallRow> = sqlx::query_as(
        "SELECT id, caller_id, callee_id, status, video, room, created_at FROM dm_calls WHERE id = ?",
    )
    .bind(call_id)
    .fetch_optional(&s.db)
    .await?;
    if let Some(r) = row {
        finish_call(s, &r).await?;
    }
    Ok(())
}

fn format_call_duration(secs: i64) -> String {
    let secs = secs.max(1);
    if secs >= 3600 {
        format!("{}h {:02}m", secs / 3600, (secs % 3600) / 60)
    } else if secs >= 60 {
        format!("{}m {:02}s", secs / 60, secs % 60)
    } else {
        format!("{secs}s")
    }
}

async fn record_call_summary_dm(s: &AppState, row: &CallRow, ended_ts: i64, missed: bool) {
    // Zero-Knowledge invariant: never insert server-generated plaintext into a PQ-E2EE DM conversation.
    let g1 = format!("dm:{}:{}", row.caller_id, row.callee_id);
    let g2 = format!("dm:{}:{}", row.callee_id, row.caller_id);
    let is_enc: Option<(i64,)> =
        sqlx::query_as("SELECT 1 FROM e2ee_groups WHERE id = ?1 OR id = ?2 LIMIT 1")
            .bind(&g1)
            .bind(&g2)
            .fetch_optional(&s.db)
            .await
            .ok()
            .flatten();
    if is_enc.is_some() {
        return;
    }

    let is_video = row.video != 0;
    let content = if missed {
        if is_video {
            "📹 Missed video call".to_string()
        } else {
            "📞 Missed voice call".to_string()
        }
    } else {
        let dur = format_call_duration(ended_ts - row.created_at);
        if is_video {
            format!("📹 Video call ended · {dur}")
        } else {
            format!("📞 Voice call ended · {dur}")
        }
    };

    let Ok((sender, sender_avatar)) = sqlx::query_as::<_, (String, Option<i64>)>(
        "SELECT username, avatar_updated_at FROM users WHERE id = ?",
    )
    .bind(&row.caller_id)
    .fetch_one(&s.db)
    .await
    else {
        return;
    };

    let id = new_id();
    if sqlx::query(
        "INSERT INTO dm_messages (id, sender_id, recipient_id, content, created_at)
         VALUES (?, ?, ?, ?, ?)",
    )
    .bind(&id)
    .bind(&row.caller_id)
    .bind(&row.callee_id)
    .bind(&content)
    .bind(ended_ts)
    .execute(&s.db)
    .await
    .is_err()
    {
        return;
    }

    let msg = crate::dm::DmMessageOut {
        id,
        sender_id: row.caller_id.clone(),
        sender,
        sender_avatar_updated_at: sender_avatar,
        recipient_id: row.callee_id.clone(),
        content,
        created_at: ended_ts,
        edited_at: None,
        attachment: None,
        attachments: Vec::new(),
        reply_to: None,
        reactions: Vec::new(),
        encryption_version: 0,
        e2ee_epoch: None,
        sender_device_id: None,
    };
    s.hub.send(&row.caller_id, "dm.message", &msg).await;
    s.hub.send(&row.callee_id, "dm.message", &msg).await;
}

pub async fn end_calls_between(s: &AppState, a: &str, b: &str) -> ApiResult<()> {
    let rows: Vec<CallRow> = sqlx::query_as(
        "SELECT id, caller_id, callee_id, status, video, room, created_at FROM dm_calls
         WHERE status IN ('ringing', 'active')
           AND ((caller_id = ?1 AND callee_id = ?2) OR (caller_id = ?2 AND callee_id = ?1))",
    )
    .bind(a)
    .bind(b)
    .fetch_all(&s.db)
    .await?;
    for r in rows {
        finish_call(s, &r).await?;
    }
    Ok(())
}

pub async fn end_calls_for_user(s: &AppState, user_id: &str) -> ApiResult<()> {
    let rows: Vec<CallRow> = sqlx::query_as(
        "SELECT id, caller_id, callee_id, status, video, room, created_at FROM dm_calls
         WHERE status IN ('ringing', 'active') AND (caller_id = ?1 OR callee_id = ?1)",
    )
    .bind(user_id)
    .fetch_all(&s.db)
    .await?;
    for r in rows {
        finish_call(s, &r).await?;
    }
    Ok(())
}
