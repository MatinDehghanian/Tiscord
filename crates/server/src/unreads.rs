//! Cross-device Unread & Mention Tracking with Write-Coalescing `Acker` + `Idempotency-Key` Store.
//! - `AckerBuffer`: batches high-frequency `ack` requests in RAM, broadcasts instant `unread.ack`
//!   across all connected tabs/devices of the user, and flushes coalesced rows to SQLite WAL every 3s.
//! - `IdempotencyStore`: bounded TTL/LRU cache ensuring message retries with the same `Idempotency-Key`
//!   header never duplicate messages on unstable links.

use std::{
    collections::{HashMap, VecDeque},
    sync::Arc,
    time::Duration,
};

use axum::{
    Json,
    extract::{Path, State},
    http::HeaderMap,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::sync::RwLock;

use crate::{
    AppState,
    auth::AuthUser,
    error::{ApiError, ApiResult},
    now,
};

const ACKER_FLUSH_INTERVAL_SECS: u64 = 3;
const IDEMPOTENCY_MAX_ENTRIES: usize = 4096;
const IDEMPOTENCY_TTL_SECS: i64 = 300; // 5 minutes

#[derive(Clone, Debug)]
struct PendingAck {
    last_read_message_id: Option<String>,
    last_read_at: i64,
    row: i64,
}

type AckKey = (String, String, String); // (user_id, scope, target_id)

#[derive(Clone, Default)]
pub struct AckerBuffer {
    dirty: Arc<RwLock<HashMap<AckKey, PendingAck>>>,
}

impl AckerBuffer {
    async fn record(
        &self,
        db: &sqlx::SqlitePool,
        user: &str,
        scope: &str,
        target: &str,
        message: Option<&str>,
    ) -> ApiResult<Option<PendingAck>> {
        let (table, filter) = match scope {
            "channel" => ("messages", "channel_id = ?2"),
            "dm" => (
                "dm_messages",
                "((sender_id = ?1 AND recipient_id = ?2) OR (sender_id = ?2 AND recipient_id = ?1))",
            ),
            "group" => ("dm_group_messages", "group_id = ?2"),
            _ => return Err(ApiError::BadRequest("invalid cursor scope")),
        };
        let row: Option<(String, i64, i64)> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
            "SELECT id, created_at, rowid FROM {table} WHERE {filter} AND (?3 IS NULL OR id = ?3)
             ORDER BY created_at DESC, rowid DESC LIMIT 1"
        )))
        .bind(user)
        .bind(target)
        .bind(message)
        .fetch_optional(db)
        .await?;
        let Some((id, ts, seq)) = row else {
            if message.is_some() {
                return Err(ApiError::NotFound);
            }
            return Ok(None);
        };
        let key = (user.to_string(), scope.to_string(), target.to_string());
        let mut guard = self.dirty.write().await;
        if guard
            .get(&key)
            .is_some_and(|prev| (prev.last_read_at, prev.row) > (ts, seq))
        {
            return Ok(None);
        }
        let stored: Option<(i64, i64)> = sqlx::query_as(
            "SELECT last_read_at, last_read_row FROM read_states WHERE user_id = ? AND scope = ? AND target_id = ?"
        ).bind(user).bind(scope).bind(target).fetch_optional(db).await?;
        if stored.is_some_and(|prev| prev > (ts, seq)) {
            return Ok(None);
        }
        let ack = PendingAck {
            last_read_message_id: Some(id),
            last_read_at: ts,
            row: seq,
        };
        guard.insert(key, ack.clone());
        Ok(Some(ack))
    }

    pub async fn flush_to_db(&self, db: &sqlx::SqlitePool) -> ApiResult<usize> {
        // Keep ownership until commit succeeds, even if the task is cancelled.
        let mut batch = self.dirty.write().await;
        let count = batch.len();
        if count == 0 {
            return Ok(0);
        }
        let mut tx = db.begin().await?;
        for ((user_id, scope, target_id), ack) in batch.iter() {
            sqlx::query(
                "INSERT INTO read_states (user_id, scope, target_id, last_read_message_id, last_read_at, last_read_row, mention_count)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0)
                 ON CONFLICT(user_id, scope, target_id) DO UPDATE SET
                     last_read_message_id = excluded.last_read_message_id,
                     last_read_at = excluded.last_read_at, last_read_row = excluded.last_read_row, mention_count = 0
                 WHERE (excluded.last_read_at, excluded.last_read_row) >= (read_states.last_read_at, read_states.last_read_row)",
            ).bind(user_id).bind(scope).bind(target_id).bind(&ack.last_read_message_id)
              .bind(ack.last_read_at).bind(ack.row).execute(&mut *tx).await?;
        }
        tx.commit().await?;
        batch.clear();
        Ok(count)
    }
}

pub fn spawn_acker_flusher(state: AppState) {
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_secs(ACKER_FLUSH_INTERVAL_SECS));
        interval.tick().await;
        loop {
            interval.tick().await;
            if let Err(e) = state.acker.flush_to_db(&state.db).await {
                tracing::warn!("acker flush error: {:?}", e);
            }
        }
    });
}

// ---------- Idempotency-Key Store ----------

#[derive(Clone)]
enum IdempEntry {
    InFlight { started_at: i64 },
    Completed { created_at: i64, body: Value },
}

type IdempKey = (String, String, String); // (user_id, endpoint_scope, key)

struct IdempInner {
    map: HashMap<IdempKey, IdempEntry>,
    order: VecDeque<(IdempKey, i64)>,
}

#[derive(Clone, Default)]
pub struct IdempotencyStore {
    inner: Arc<RwLock<Option<IdempInner>>>,
}

pub enum IdempCheck {
    NoKey,
    Proceed(String),
    Cached(Value),
}

pub fn extract_idempotency_header(headers: &HeaderMap) -> ApiResult<Option<String>> {
    let Some(val) = headers.get("idempotency-key") else {
        return Ok(None);
    };
    let raw = val
        .to_str()
        .map_err(|_| ApiError::BadRequest("invalid Idempotency-Key header"))?
        .trim();
    if raw.is_empty() {
        return Ok(None);
    }
    if raw.len() > 128 {
        return Err(ApiError::BadRequest(
            "Idempotency-Key must be at most 128 characters",
        ));
    }
    Ok(Some(raw.to_string()))
}

impl IdempotencyStore {
    pub async fn begin(
        &self,
        user_id: &str,
        scope: &str,
        headers: &HeaderMap,
    ) -> ApiResult<IdempCheck> {
        let Some(key_str) = extract_idempotency_header(headers)? else {
            return Ok(IdempCheck::NoKey);
        };
        let ts = now();
        let full_key = (user_id.to_string(), scope.to_string(), key_str.clone());
        let mut guard = self.inner.write().await;
        let store = guard.get_or_insert_with(|| IdempInner {
            map: HashMap::new(),
            order: VecDeque::new(),
        });

        // Evict expired or overflow entries.
        while let Some((front_k, front_ts)) = store.order.front() {
            if ts - *front_ts > IDEMPOTENCY_TTL_SECS || store.map.len() >= IDEMPOTENCY_MAX_ENTRIES {
                let (old_k, _) = store.order.pop_front().unwrap();
                store.map.remove(&old_k);
            } else {
                let _ = front_k;
                break;
            }
        }

        if let Some(existing) = store.map.get(&full_key) {
            match existing {
                IdempEntry::InFlight { started_at } if ts - *started_at < 30 => {
                    return Err(ApiError::Conflict(
                        "a request with this Idempotency-Key is already in progress",
                    ));
                }
                IdempEntry::Completed { created_at, body }
                    if ts - *created_at <= IDEMPOTENCY_TTL_SECS =>
                {
                    return Ok(IdempCheck::Cached(body.clone()));
                }
                _ => {}
            }
        }

        store
            .map
            .insert(full_key.clone(), IdempEntry::InFlight { started_at: ts });
        store.order.push_back((full_key, ts));
        Ok(IdempCheck::Proceed(key_str))
    }

    pub async fn complete<T: Serialize>(&self, user_id: &str, scope: &str, key: &str, val: &T) {
        let Ok(body) = serde_json::to_value(val) else {
            self.abort(user_id, scope, key).await;
            return;
        };
        let mut guard = self.inner.write().await;
        if let Some(store) = guard.as_mut() {
            store.map.insert(
                (user_id.to_string(), scope.to_string(), key.to_string()),
                IdempEntry::Completed {
                    created_at: now(),
                    body,
                },
            );
        }
    }

    pub async fn abort(&self, user_id: &str, scope: &str, key: &str) {
        let mut guard = self.inner.write().await;
        if let Some(store) = guard.as_mut() {
            store
                .map
                .remove(&(user_id.to_string(), scope.to_string(), key.to_string()));
        }
    }
}

// Derive unread counts from the same cursor as history. This also handles a late
// acknowledgement racing an insert, and messages edited/deleted after delivery.
pub async fn mark_sent(s: &AppState, user: &str, scope: &str, target: &str, id: &str) {
    if let Err(e) = s.acker.record(&s.db, user, scope, target, Some(id)).await {
        tracing::warn!("failed to advance sender cursor: {e:?}");
    }
}

pub async fn acknowledge(
    s: &AppState,
    user: &str,
    scope: &str,
    target: &str,
    guild: Option<&str>,
    body: &str,
) -> ApiResult<Json<Value>> {
    let parsed = if body.trim().is_empty() || body.trim() == "null" {
        AckBody::default()
    } else {
        serde_json::from_str(body).map_err(|_| ApiError::BadRequest("invalid acknowledgement"))?
    };
    let Some(ack) = s
        .acker
        .record(&s.db, user, scope, target, parsed.message_id.as_deref())
        .await?
    else {
        return Ok(Json(json!({"advanced": false})));
    };
    let payload = json!({"scope": scope, "target_id": target, "guild_id": guild,
        "last_read_message_id": ack.last_read_message_id, "last_read_at": ack.last_read_at});
    s.hub.send(user, "unread.ack", &payload).await;
    Ok(Json(payload))
}

// ---------- REST Endpoints ----------

#[derive(Serialize, Clone, Debug)]
pub struct UnreadEntry {
    pub unread: i64,
    pub mentions: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_read_message_id: Option<String>,
    pub last_read_at: i64,
}

#[derive(Serialize, Clone, Debug)]
pub struct UnreadsSnapshot {
    pub channels: HashMap<String, UnreadEntry>,
    pub dms: HashMap<String, UnreadEntry>,
    pub groups: HashMap<String, UnreadEntry>,
}

pub async fn compute_unreads_snapshot(s: &AppState, me: &str) -> ApiResult<UnreadsSnapshot> {
    s.acker.flush_to_db(&s.db).await?;

    #[derive(sqlx::FromRow)]
    struct ChanUnreadRow {
        channel_id: String,
        guild_id: String,
        last_read_message_id: Option<String>,
        last_read_at: i64,
        mention_count: i64,
        unread_count: i64,
    }

    let ch_rows: Vec<ChanUnreadRow> = sqlx::query_as(
        "SELECT c.id AS channel_id,
                c.guild_id,
                rs.last_read_message_id,
                CASE
                    WHEN rs.last_read_at IS NOT NULL AND rs.last_read_at > 0 THEN rs.last_read_at
                    ELSE gm.joined_at
                END AS last_read_at,
                (SELECT COUNT(*) FROM messages m
                 WHERE m.channel_id = c.id
                   AND m.author_id != ?1
                   AND (m.mentions_everyone != 0 OR EXISTS (SELECT 1 FROM json_each(m.mentions_json) WHERE value = ?1))
                   AND (
                       CASE
                           WHEN rs.last_read_message_id IS NOT NULL THEN
                               (m.created_at > rs.last_read_at
                                OR (m.created_at = rs.last_read_at
                                    AND m.rowid > rs.last_read_row))
                           WHEN rs.last_read_at IS NOT NULL AND rs.last_read_at > 0 THEN
                               m.created_at >= rs.last_read_at
                           ELSE
                               m.created_at >= gm.joined_at
                       END
                   )) AS mention_count,
                (SELECT COUNT(*) FROM messages m
                 WHERE m.channel_id = c.id
                   AND m.author_id != ?1
                   AND (
                       CASE
                           WHEN rs.last_read_message_id IS NOT NULL THEN
                               (m.created_at > rs.last_read_at
                                OR (m.created_at = rs.last_read_at
                                    AND m.rowid > rs.last_read_row))
                           WHEN rs.last_read_at IS NOT NULL AND rs.last_read_at > 0 THEN
                               m.created_at >= rs.last_read_at
                           ELSE
                               m.created_at >= gm.joined_at
                       END
                   )) AS unread_count
         FROM channels c
         JOIN guild_members gm ON gm.guild_id = c.guild_id AND gm.user_id = ?1
         LEFT JOIN read_states rs ON rs.user_id = ?1 AND rs.scope = 'channel' AND rs.target_id = c.id",
    )
    .bind(me)
    .fetch_all(&s.db)
    .await?;

    let mut channels = HashMap::new();
    for r in ch_rows {
        if r.unread_count == 0 && r.mention_count == 0 {
            continue;
        }
        let can_view =
            crate::roles::effective_channel_permissions(s, &r.guild_id, &r.channel_id, me)
                .await?
                .is_some_and(|p| crate::roles::has_perm(p, crate::roles::PERM_VIEW_CHANNEL));
        if can_view {
            channels.insert(
                r.channel_id,
                UnreadEntry {
                    unread: r.unread_count.max(r.mention_count),
                    mentions: r.mention_count,
                    last_read_message_id: r.last_read_message_id,
                    last_read_at: r.last_read_at,
                },
            );
        }
    }

    #[derive(sqlx::FromRow)]
    struct DmUnreadRow {
        peer_id: String,
        last_read_message_id: Option<String>,
        last_read_at: i64,
        mention_count: i64,
        unread_count: i64,
    }

    let dm_rows: Vec<DmUnreadRow> = sqlx::query_as(
        "SELECT peers.peer_id,
                rs.last_read_message_id,
                COALESCE(rs.last_read_at, 0) AS last_read_at,
                0 AS mention_count,
                (SELECT COUNT(*) FROM dm_messages m
                 WHERE m.sender_id = peers.peer_id
                   AND m.recipient_id = ?1
                   AND (
                       CASE
                           WHEN rs.last_read_message_id IS NOT NULL THEN
                               (m.created_at > rs.last_read_at
                                OR (m.created_at = rs.last_read_at
                                    AND m.rowid > rs.last_read_row))
                           WHEN rs.last_read_at IS NOT NULL AND rs.last_read_at > 0 THEN
                               m.created_at >= rs.last_read_at
                           ELSE
                               1
                       END
                   )) AS unread_count
         FROM (SELECT DISTINCT sender_id AS peer_id FROM dm_messages WHERE recipient_id = ?1 AND sender_id != ?1) peers
         LEFT JOIN read_states rs ON rs.user_id = ?1 AND rs.scope = 'dm' AND rs.target_id = peers.peer_id",
    )
    .bind(me)
    .fetch_all(&s.db)
    .await?;

    let mut dms = HashMap::new();
    for r in dm_rows {
        if r.unread_count > 0 || r.mention_count > 0 {
            dms.insert(
                r.peer_id,
                UnreadEntry {
                    unread: r.unread_count.max(r.mention_count),
                    mentions: r.mention_count.max(r.unread_count),
                    last_read_message_id: r.last_read_message_id,
                    last_read_at: r.last_read_at,
                },
            );
        }
    }

    // Group DMs (populated seamlessly once migration 0013 creates dm_groups / dm_group_messages).
    let mut groups = HashMap::new();
    if let Ok(grp_rows) = sqlx::query_as::<_, DmUnreadRow>(
        "SELECT gm.group_id AS peer_id,
                rs.last_read_message_id,
                CASE
                    WHEN rs.last_read_at IS NOT NULL AND rs.last_read_at > 0 THEN rs.last_read_at
                    ELSE gm.joined_at
                END AS last_read_at,
                0 AS mention_count,
                (SELECT COUNT(*) FROM dm_group_messages m
                 WHERE m.group_id = gm.group_id
                   AND m.author_id != ?1
                   AND (
                       CASE
                           WHEN rs.last_read_message_id IS NOT NULL THEN
                               (m.created_at > rs.last_read_at
                                OR (m.created_at = rs.last_read_at
                                    AND m.rowid > rs.last_read_row))
                           WHEN rs.last_read_at IS NOT NULL AND rs.last_read_at > 0 THEN
                               m.created_at >= rs.last_read_at
                           ELSE
                               m.created_at >= gm.joined_at
                       END
                   )) AS unread_count
         FROM dm_group_members gm
         LEFT JOIN read_states rs ON rs.user_id = ?1 AND rs.scope = 'group' AND rs.target_id = gm.group_id
         WHERE gm.user_id = ?1",
    )
    .bind(me)
    .fetch_all(&s.db)
    .await
    {
        for r in grp_rows {
            if r.unread_count > 0 || r.mention_count > 0 {
                groups.insert(
                    r.peer_id,
                    UnreadEntry {
                        unread: r.unread_count.max(r.mention_count),
                        mentions: r.unread_count,
                        last_read_message_id: r.last_read_message_id,
                        last_read_at: r.last_read_at,
                    },
                );
            }
        }
    }

    Ok(UnreadsSnapshot {
        channels,
        dms,
        groups,
    })
}

pub async fn get_unreads(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
) -> ApiResult<Json<UnreadsSnapshot>> {
    Ok(Json(compute_unreads_snapshot(&s, &me).await?))
}

#[derive(Deserialize, Default)]
pub struct AckBody {
    pub message_id: Option<String>,
}

pub async fn ack_channel(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path(channel_id): Path<String>,
    body: String,
) -> ApiResult<Json<Value>> {
    let ch: Option<(String,)> = sqlx::query_as("SELECT guild_id FROM channels WHERE id = ?")
        .bind(&channel_id)
        .fetch_optional(&s.db)
        .await?;
    let (guild_id,) = ch.ok_or(ApiError::NotFound)?;
    crate::roles::require_channel_perm(
        &s,
        &guild_id,
        &channel_id,
        &me,
        crate::roles::PERM_VIEW_CHANNEL,
        "cannot view this channel",
    )
    .await?;

    acknowledge(&s, &me, "channel", &channel_id, Some(&guild_id), &body).await
}

pub async fn ack_dm(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path(peer_id): Path<String>,
    body: String,
) -> ApiResult<Json<Value>> {
    acknowledge(&s, &me, "dm", &peer_id, None, &body).await
}

pub async fn ack_guild(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path(guild_id): Path<String>,
) -> ApiResult<Json<Value>> {
    if crate::roles::effective_permissions(&s, &guild_id, &me)
        .await?
        .is_none()
    {
        return Err(ApiError::Forbidden("not a member"));
    }
    let chs: Vec<(String,)> = sqlx::query_as("SELECT id FROM channels WHERE guild_id = ?")
        .bind(&guild_id)
        .fetch_all(&s.db)
        .await?;
    let ts = now();
    let mut acked_ids = Vec::new();
    for (cid,) in chs {
        if crate::roles::effective_channel_permissions(&s, &guild_id, &cid, &me)
            .await?
            .is_some_and(|p| crate::roles::has_perm(p, crate::roles::PERM_VIEW_CHANNEL))
        {
            s.acker.record(&s.db, &me, "channel", &cid, None).await?;
            acked_ids.push(cid);
        }
    }
    let payload = json!({
        "scope": "guild",
        "guild_id": guild_id,
        "channel_ids": acked_ids,
        "last_read_at": ts,
    });
    s.hub.send(&me, "unread.ack", &payload).await;
    Ok(Json(payload))
}
