use axum::{
    Json,
    extract::{
        Path, Query, State, WebSocketUpgrade,
        ws::{Message, WebSocket},
    },
    response::Response,
};
use livekit_api::access_token::{AccessToken, VideoGrants};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::{
    AppState,
    auth::{AuthUser, hash_password, issue_token, verify_password, verify_token},
    error::{ApiError, ApiResult},
    new_id, now,
};

// ---------- auth ----------

#[derive(Deserialize)]
pub struct Credentials {
    username: String,
    password: String,
}

fn valid_username(u: &str) -> bool {
    (2..=32).contains(&u.len()) && u.chars().all(|c| c.is_alphanumeric() || c == '_' || c == '.' || c == '-')
}

pub async fn register(State(s): State<AppState>, Json(c): Json<Credentials>) -> ApiResult<Json<Value>> {
    if !valid_username(&c.username) {
        return Err(ApiError::BadRequest("username must be 2-32 chars: letters, digits, _ . -"));
    }
    if c.password.len() < 8 {
        return Err(ApiError::BadRequest("password must be at least 8 characters"));
    }
    let id = new_id();
    let hash = hash_password(&c.password)?;
    let res = sqlx::query("INSERT INTO users (id, username, password_hash, created_at) VALUES (?, ?, ?, ?)")
        .bind(&id)
        .bind(&c.username)
        .bind(&hash)
        .bind(now())
        .execute(&s.db)
        .await;
    match res {
        Ok(_) => {}
        Err(sqlx::Error::Database(e)) if e.is_unique_violation() => {
            return Err(ApiError::Conflict("username already taken"));
        }
        Err(e) => return Err(e.into()),
    }
    let token = issue_token(&s.config.jwt_secret, &id)?;
    Ok(Json(json!({ "token": token, "user": { "id": id, "username": c.username } })))
}

pub async fn login(State(s): State<AppState>, Json(c): Json<Credentials>) -> ApiResult<Json<Value>> {
    let row: Option<(String, String, String)> =
        sqlx::query_as("SELECT id, username, password_hash FROM users WHERE username = ?")
            .bind(&c.username)
            .fetch_optional(&s.db)
            .await?;
    let (id, username, hash) = row.ok_or(ApiError::Unauthorized)?;
    if !verify_password(&c.password, &hash) {
        return Err(ApiError::Unauthorized);
    }
    let token = issue_token(&s.config.jwt_secret, &id)?;
    Ok(Json(json!({ "token": token, "user": { "id": id, "username": username } })))
}

/// Roll the session forward so an active client never has to log in again.
pub async fn refresh(State(s): State<AppState>, AuthUser(me): AuthUser) -> ApiResult<Json<Value>> {
    let (username,): (String,) = sqlx::query_as("SELECT username FROM users WHERE id = ?")
        .bind(&me)
        .fetch_optional(&s.db)
        .await?
        .ok_or(ApiError::Unauthorized)?;
    let token = issue_token(&s.config.jwt_secret, &me)?;
    Ok(Json(json!({ "token": token, "user": { "id": me, "username": username } })))
}

pub async fn me(State(s): State<AppState>, AuthUser(me): AuthUser) -> ApiResult<Json<Value>> {
    let (username,): (String,) = sqlx::query_as("SELECT username FROM users WHERE id = ?")
        .bind(&me)
        .fetch_optional(&s.db)
        .await?
        .ok_or(ApiError::Unauthorized)?;
    Ok(Json(json!({ "id": me, "username": username })))
}

// ---------- guilds & channels ----------

#[derive(Serialize, sqlx::FromRow)]
pub struct Guild {
    id: String,
    name: String,
    owner_id: String,
    invite_code: String,
}

#[derive(Serialize, sqlx::FromRow)]
pub struct Channel {
    id: String,
    guild_id: String,
    name: String,
    kind: String,
}

#[derive(Deserialize)]
pub struct NameBody {
    name: String,
}

async fn is_member(s: &AppState, guild: &str, user: &str) -> ApiResult<bool> {
    let r: Option<(i64,)> = sqlx::query_as("SELECT 1 FROM guild_members WHERE guild_id = ? AND user_id = ?")
        .bind(guild)
        .bind(user)
        .fetch_optional(&s.db)
        .await?;
    Ok(r.is_some())
}

pub async fn create_guild(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Json(b): Json<NameBody>,
) -> ApiResult<Json<Guild>> {
    let name = b.name.trim();
    if name.is_empty() || name.len() > 64 {
        return Err(ApiError::BadRequest("name must be 1-64 characters"));
    }
    let id = new_id();
    let invite: String = new_id().chars().filter(|c| *c != '-').take(8).collect();
    let mut tx = s.db.begin().await?;
    sqlx::query("INSERT INTO guilds (id, name, owner_id, invite_code, created_at) VALUES (?, ?, ?, ?, ?)")
        .bind(&id)
        .bind(name)
        .bind(&me)
        .bind(&invite)
        .bind(now())
        .execute(&mut *tx)
        .await?;
    sqlx::query("INSERT INTO guild_members (guild_id, user_id, joined_at) VALUES (?, ?, ?)")
        .bind(&id)
        .bind(&me)
        .bind(now())
        .execute(&mut *tx)
        .await?;
    for (n, k) in [("general", "text"), ("Lobby", "voice")] {
        sqlx::query("INSERT INTO channels (id, guild_id, name, kind, created_at) VALUES (?, ?, ?, ?, ?)")
            .bind(new_id())
            .bind(&id)
            .bind(n)
            .bind(k)
            .bind(now())
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    Ok(Json(Guild { id, name: name.to_string(), owner_id: me, invite_code: invite }))
}

pub async fn list_guilds(State(s): State<AppState>, AuthUser(me): AuthUser) -> ApiResult<Json<Vec<Guild>>> {
    let rows = sqlx::query_as(
        "SELECT g.id, g.name, g.owner_id, g.invite_code FROM guilds g
         JOIN guild_members m ON m.guild_id = g.id WHERE m.user_id = ? ORDER BY g.created_at",
    )
    .bind(&me)
    .fetch_all(&s.db)
    .await?;
    Ok(Json(rows))
}

#[derive(Deserialize)]
pub struct JoinBody {
    code: String,
}

pub async fn join_guild(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Json(b): Json<JoinBody>,
) -> ApiResult<Json<Guild>> {
    let g: Guild = sqlx::query_as("SELECT id, name, owner_id, invite_code FROM guilds WHERE invite_code = ?")
        .bind(b.code.trim())
        .fetch_optional(&s.db)
        .await?
        .ok_or(ApiError::NotFound)?;
    sqlx::query("INSERT OR IGNORE INTO guild_members (guild_id, user_id, joined_at) VALUES (?, ?, ?)")
        .bind(&g.id)
        .bind(&me)
        .bind(now())
        .execute(&s.db)
        .await?;
    Ok(Json(g))
}

pub async fn list_channels(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path(guild): Path<String>,
) -> ApiResult<Json<Vec<Channel>>> {
    if !is_member(&s, &guild, &me).await? {
        return Err(ApiError::Forbidden("not a member"));
    }
    let rows = sqlx::query_as("SELECT id, guild_id, name, kind FROM channels WHERE guild_id = ? ORDER BY created_at")
        .bind(&guild)
        .fetch_all(&s.db)
        .await?;
    Ok(Json(rows))
}

#[derive(Deserialize)]
pub struct NewChannel {
    name: String,
    kind: String,
}

pub async fn create_channel(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path(guild): Path<String>,
    Json(b): Json<NewChannel>,
) -> ApiResult<Json<Channel>> {
    let owner: Option<(String,)> = sqlx::query_as("SELECT owner_id FROM guilds WHERE id = ?")
        .bind(&guild)
        .fetch_optional(&s.db)
        .await?;
    match owner {
        None => return Err(ApiError::NotFound),
        Some((o,)) if o != me => return Err(ApiError::Forbidden("only the owner can create channels")),
        _ => {}
    }
    if b.kind != "text" && b.kind != "voice" {
        return Err(ApiError::BadRequest("kind must be 'text' or 'voice'"));
    }
    let name = b.name.trim();
    if name.is_empty() || name.len() > 64 {
        return Err(ApiError::BadRequest("name must be 1-64 characters"));
    }
    let id = new_id();
    sqlx::query("INSERT INTO channels (id, guild_id, name, kind, created_at) VALUES (?, ?, ?, ?, ?)")
        .bind(&id)
        .bind(&guild)
        .bind(name)
        .bind(&b.kind)
        .bind(now())
        .execute(&s.db)
        .await?;
    Ok(Json(Channel { id, guild_id: guild, name: name.to_string(), kind: b.kind }))
}

pub async fn list_members(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path(guild): Path<String>,
) -> ApiResult<Json<Value>> {
    if !is_member(&s, &guild, &me).await? {
        return Err(ApiError::Forbidden("not a member"));
    }
    let rows: Vec<(String, String)> = sqlx::query_as(
        "SELECT u.id, u.username FROM guild_members m JOIN users u ON u.id = m.user_id
         WHERE m.guild_id = ? ORDER BY u.username",
    )
    .bind(&guild)
    .fetch_all(&s.db)
    .await?;
    let mut out = Vec::new();
    for (id, username) in rows {
        out.push(json!({ "id": id, "username": username, "online": s.hub.is_online(&id).await }));
    }
    Ok(Json(Value::Array(out)))
}

pub async fn voice_snapshot(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path(guild): Path<String>,
) -> ApiResult<Json<Vec<crate::hub::VoiceState>>> {
    if !is_member(&s, &guild, &me).await? {
        return Err(ApiError::Forbidden("not a member"));
    }
    Ok(Json(s.hub.voice_in_guild(&guild).await))
}

async fn channel_info(s: &AppState, channel: &str, user: &str) -> ApiResult<Channel> {
    let c: Channel = sqlx::query_as("SELECT id, guild_id, name, kind FROM channels WHERE id = ?")
        .bind(channel)
        .fetch_optional(&s.db)
        .await?
        .ok_or(ApiError::NotFound)?;
    if !is_member(s, &c.guild_id, user).await? {
        return Err(ApiError::Forbidden("not a member"));
    }
    Ok(c)
}

// ---------- messages ----------

#[derive(Serialize, sqlx::FromRow, Clone)]
pub struct MessageOut {
    id: String,
    channel_id: String,
    author_id: String,
    author: String,
    content: String,
    created_at: i64,
}

#[derive(Deserialize)]
pub struct HistoryQuery {
    before: Option<i64>,
    limit: Option<i64>,
}

pub async fn list_messages(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path(channel): Path<String>,
    Query(q): Query<HistoryQuery>,
) -> ApiResult<Json<Vec<MessageOut>>> {
    let c = channel_info(&s, &channel, &me).await?;
    if c.kind != "text" {
        return Err(ApiError::BadRequest("not a text channel"));
    }
    let mut rows: Vec<MessageOut> = sqlx::query_as(
        "SELECT m.id, m.channel_id, m.author_id, u.username AS author, m.content, m.created_at
         FROM messages m JOIN users u ON u.id = m.author_id
         WHERE m.channel_id = ? AND m.created_at < ?
         ORDER BY m.created_at DESC, m.rowid DESC LIMIT ?",
    )
    .bind(&channel)
    .bind(q.before.unwrap_or(i64::MAX))
    .bind(q.limit.unwrap_or(50).clamp(1, 100))
    .fetch_all(&s.db)
    .await?;
    rows.reverse();
    Ok(Json(rows))
}

#[derive(Deserialize)]
pub struct NewMessage {
    content: String,
}

pub async fn post_message(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path(channel): Path<String>,
    Json(b): Json<NewMessage>,
) -> ApiResult<Json<MessageOut>> {
    let c = channel_info(&s, &channel, &me).await?;
    if c.kind != "text" {
        return Err(ApiError::BadRequest("not a text channel"));
    }
    let content = b.content.trim();
    if content.is_empty() || content.len() > 4000 {
        return Err(ApiError::BadRequest("message must be 1-4000 characters"));
    }
    let id = new_id();
    let created_at = now();
    sqlx::query("INSERT INTO messages (id, channel_id, author_id, content, created_at) VALUES (?, ?, ?, ?, ?)")
        .bind(&id)
        .bind(&channel)
        .bind(&me)
        .bind(content)
        .bind(created_at)
        .execute(&s.db)
        .await?;
    let (author,): (String,) = sqlx::query_as("SELECT username FROM users WHERE id = ?")
        .bind(&me)
        .fetch_one(&s.db)
        .await?;
    let msg = MessageOut {
        id,
        channel_id: channel,
        author_id: me,
        author,
        content: content.to_string(),
        created_at,
    };
    let members: Vec<(String,)> = sqlx::query_as("SELECT user_id FROM guild_members WHERE guild_id = ?")
        .bind(&c.guild_id)
        .fetch_all(&s.db)
        .await?;
    for (uid,) in members {
        s.hub.send(&uid, "message", &msg).await;
    }
    Ok(Json(msg))
}

// ---------- voice ----------

pub async fn voice_token(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path(channel): Path<String>,
) -> ApiResult<Json<Value>> {
    let c = channel_info(&s, &channel, &me).await?;
    if c.kind != "voice" {
        return Err(ApiError::BadRequest("not a voice channel"));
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
            room: format!("voice-{}", c.id),
            can_publish: Some(true),
            can_subscribe: Some(true),
            can_publish_data: Some(true),
            ..Default::default()
        })
        .with_ttl(std::time::Duration::from_secs(60 * 60))
        .to_jwt()
        .map_err(|e| ApiError::Internal(e.to_string()))?;
    Ok(Json(json!({ "url": s.config.livekit_url, "token": token, "room": format!("voice-{}", c.id) })))
}

// ---------- friends ----------

#[derive(Serialize, sqlx::FromRow)]
struct FriendRow {
    id: String,
    username: String,
    close: i64,
}

#[derive(Serialize)]
struct FriendOut {
    id: String,
    username: String,
    /// I marked them as Close Friend
    close: bool,
    /// They marked me as Close Friend (remote desktop needs both)
    close_back: bool,
    online: bool,
}

pub async fn list_friends(State(s): State<AppState>, AuthUser(me): AuthUser) -> ApiResult<Json<Value>> {
    let mine: Vec<FriendRow> = sqlx::query_as(
        "SELECT u.id, u.username, f.close FROM friendships f JOIN users u ON u.id = f.friend_id
         WHERE f.owner_id = ? AND f.status = 'accepted' ORDER BY u.username",
    )
    .bind(&me)
    .fetch_all(&s.db)
    .await?;
    let mut friends = Vec::new();
    for f in mine {
        let back: Option<(i64,)> =
            sqlx::query_as("SELECT close FROM friendships WHERE owner_id = ? AND friend_id = ? AND status = 'accepted'")
                .bind(&f.id)
                .bind(&me)
                .fetch_optional(&s.db)
                .await?;
        friends.push(FriendOut {
            online: s.hub.is_online(&f.id).await,
            close: f.close != 0,
            close_back: back.is_some_and(|(c,)| c != 0),
            id: f.id,
            username: f.username,
        });
    }
    let incoming: Vec<(String, String)> = sqlx::query_as(
        "SELECT u.id, u.username FROM friendships f JOIN users u ON u.id = f.owner_id
         WHERE f.friend_id = ? AND f.status = 'pending'",
    )
    .bind(&me)
    .fetch_all(&s.db)
    .await?;
    let outgoing: Vec<(String, String)> = sqlx::query_as(
        "SELECT u.id, u.username FROM friendships f JOIN users u ON u.id = f.friend_id
         WHERE f.owner_id = ? AND f.status = 'pending'",
    )
    .bind(&me)
    .fetch_all(&s.db)
    .await?;
    let pair = |v: Vec<(String, String)>| -> Vec<Value> {
        v.into_iter().map(|(id, username)| json!({ "id": id, "username": username })).collect()
    };
    Ok(Json(json!({ "friends": friends, "incoming": pair(incoming), "outgoing": pair(outgoing) })))
}

#[derive(Deserialize)]
pub struct FriendRequestBody {
    username: String,
}

pub async fn friend_request(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Json(b): Json<FriendRequestBody>,
) -> ApiResult<Json<Value>> {
    let (target,): (String,) = sqlx::query_as("SELECT id FROM users WHERE username = ?")
        .bind(b.username.trim())
        .fetch_optional(&s.db)
        .await?
        .ok_or(ApiError::NotFound)?;
    if target == me {
        return Err(ApiError::BadRequest("cannot add yourself"));
    }
    // If they already asked me, this is an implicit accept.
    let theirs: Option<(String,)> =
        sqlx::query_as("SELECT status FROM friendships WHERE owner_id = ? AND friend_id = ?")
            .bind(&target)
            .bind(&me)
            .fetch_optional(&s.db)
            .await?;
    if theirs.as_ref().is_some_and(|(st,)| st == "pending") {
        accept(&s, &me, &target).await?;
        return Ok(Json(json!({ "status": "accepted" })));
    }
    let res = sqlx::query(
        "INSERT OR IGNORE INTO friendships (owner_id, friend_id, status, close, created_at) VALUES (?, ?, 'pending', 0, ?)",
    )
    .bind(&me)
    .bind(&target)
    .bind(now())
    .execute(&s.db)
    .await?;
    if res.rows_affected() == 0 {
        return Err(ApiError::Conflict("already friends or request pending"));
    }
    s.hub.send(&target, "friend.request", json!({ "from_id": me })).await;
    Ok(Json(json!({ "status": "pending" })))
}

async fn accept(s: &AppState, me: &str, requester: &str) -> ApiResult<()> {
    let mut tx = s.db.begin().await?;
    let r = sqlx::query(
        "UPDATE friendships SET status = 'accepted' WHERE owner_id = ? AND friend_id = ? AND status = 'pending'",
    )
    .bind(requester)
    .bind(me)
    .execute(&mut *tx)
    .await?;
    if r.rows_affected() == 0 {
        return Err(ApiError::NotFound);
    }
    sqlx::query(
        "INSERT INTO friendships (owner_id, friend_id, status, close, created_at) VALUES (?, ?, 'accepted', 0, ?)
         ON CONFLICT(owner_id, friend_id) DO UPDATE SET status = 'accepted'",
    )
    .bind(me)
    .bind(requester)
    .bind(now())
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    s.hub.send(requester, "friend.accepted", json!({ "by": me })).await;
    Ok(())
}

pub async fn friend_accept(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path(requester): Path<String>,
) -> ApiResult<Json<Value>> {
    accept(&s, &me, &requester).await?;
    Ok(Json(json!({ "status": "accepted" })))
}

#[derive(Deserialize)]
pub struct CloseBody {
    close: bool,
}

pub async fn friend_close(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path(friend): Path<String>,
    Json(b): Json<CloseBody>,
) -> ApiResult<Json<Value>> {
    let r = sqlx::query(
        "UPDATE friendships SET close = ? WHERE owner_id = ? AND friend_id = ? AND status = 'accepted'",
    )
    .bind(b.close as i64)
    .bind(&me)
    .bind(&friend)
    .execute(&s.db)
    .await?;
    if r.rows_affected() == 0 {
        return Err(ApiError::NotFound);
    }
    // Revoking Close Friend ends any open remote session between the pair.
    if !b.close {
        let open: Vec<(String, String, String)> = sqlx::query_as(
            "SELECT id, controller_id, host_id FROM remote_sessions WHERE status IN ('pending','active')
             AND ((controller_id = ?1 AND host_id = ?2) OR (controller_id = ?2 AND host_id = ?1))",
        )
        .bind(&me)
        .bind(&friend)
        .fetch_all(&s.db)
        .await?;
        for (id, c, h) in open {
            sqlx::query("UPDATE remote_sessions SET status = 'ended', ended_at = ? WHERE id = ?")
                .bind(now())
                .bind(&id)
                .execute(&s.db)
                .await?;
            for uid in [c, h] {
                s.hub.send(&uid, "remote.ended", json!({ "id": id })).await;
            }
        }
    }
    Ok(Json(json!({ "close": b.close })))
}

// ---------- websocket ----------

#[derive(Deserialize)]
pub struct WsQuery {
    token: String,
}

pub async fn ws(State(s): State<AppState>, Query(q): Query<WsQuery>, upgrade: WebSocketUpgrade) -> Result<Response, ApiError> {
    let user = verify_token(&s.config.jwt_secret, &q.token).ok_or(ApiError::Unauthorized)?;
    Ok(upgrade.on_upgrade(move |socket| handle_socket(s, user, socket)))
}

static SOCKET_IDS: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);

#[derive(Deserialize)]
struct ClientMsg {
    t: String,
    #[serde(default)]
    d: Value,
}

async fn broadcast_voice(s: &AppState, guild_id: &str, v: &crate::hub::VoiceState, joined: bool) {
    let members: Vec<(String,)> = sqlx::query_as("SELECT user_id FROM guild_members WHERE guild_id = ?")
        .bind(guild_id)
        .fetch_all(&s.db)
        .await
        .unwrap_or_default();
    let payload = json!({
        "user_id": v.user_id, "username": v.username,
        "guild_id": v.guild_id, "channel_id": v.channel_id, "joined": joined
    });
    for (uid,) in members {
        s.hub.send(&uid, "voice.state", &payload).await;
    }
}

pub(crate) async fn handle_client_msg(s: &AppState, user: &str, socket_id: u64, text: &str) {
    let Ok(msg) = serde_json::from_str::<ClientMsg>(text) else { return };
    match msg.t.as_str() {
        "voice.join" => {
            let Some(channel) = msg.d.get("channel_id").and_then(Value::as_str) else { return };
            let Ok(c) = channel_info(s, channel, user).await else { return };
            if c.kind != "voice" {
                return;
            }
            let Ok((username,)) = sqlx::query_as::<_, (String,)>("SELECT username FROM users WHERE id = ?")
                .bind(user)
                .fetch_one(&s.db)
                .await
            else {
                return;
            };
            if let Some(old) = s.hub.voice_leave(user, None).await {
                broadcast_voice(s, &old.guild_id.clone(), &old, false).await;
            }
            let v = crate::hub::VoiceState {
                user_id: user.to_string(),
                username,
                guild_id: c.guild_id.clone(),
                channel_id: c.id,
                socket: socket_id,
            };
            s.hub.voice_join(v.clone()).await;
            broadcast_voice(s, &c.guild_id, &v, true).await;
        }
        "voice.leave" => {
            if let Some(old) = s.hub.voice_leave(user, Some(socket_id)).await {
                broadcast_voice(s, &old.guild_id.clone(), &old, false).await;
            }
        }
        _ => {}
    }
}

async fn handle_socket(s: AppState, user: String, mut socket: WebSocket) {
    let socket_id = SOCKET_IDS.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let mut rx = s.hub.register(&user).await;
    loop {
        tokio::select! {
            out = rx.recv() => match out {
                Some(text) => if socket.send(Message::Text(text.into())).await.is_err() { break },
                None => break,
            },
            incoming = socket.recv() => match incoming {
                Some(Ok(Message::Text(t))) => handle_client_msg(&s, &user, socket_id, t.as_str()).await,
                Some(Ok(Message::Close(_))) | None | Some(Err(_)) => break,
                _ => {}
            },
        }
    }
    drop(rx);
    s.hub.prune(&user).await;
    // A dropped connection leaves the voice channel.
    if let Some(old) = s.hub.voice_leave(&user, Some(socket_id)).await {
        broadcast_voice(&s, &old.guild_id.clone(), &old, false).await;
    }
}
