use std::time::Duration;

use axum::{
    Json,
    extract::{Path, State},
};
use futures_util::{StreamExt, stream};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::sync::mpsc;
use webpush::{Client, Subscription, Urgency, VapidKey};

use crate::{
    AppState,
    auth::AuthUser,
    error::{ApiError, ApiResult},
    now,
};

#[derive(Clone, Default)]
pub struct Push {
    queue: Option<mpsc::Sender<Notice>>,
    public_key: Option<String>,
}

struct Notice {
    scope: &'static str,
    target: String,
    author: String,
    guild: Option<String>,
    message: Option<String>,
    mentions: Vec<String>,
    mention_names: Vec<String>,
    mentions_everyone: bool,
    call_id: Option<String>,
}

impl Push {
    pub async fn initialize(state: &mut AppState) -> Result<(), Box<dyn std::error::Error>> {
        let db = &state.db;
        sqlx::query("INSERT OR IGNORE INTO push_credentials (id, private_key) VALUES (1, ?)")
            .bind(VapidKey::generate().to_base64())
            .execute(db)
            .await?;
        let key: String =
            sqlx::query_scalar("SELECT private_key FROM push_credentials WHERE id = 1")
                .fetch_one(db)
                .await?;
        let subject = std::env::var("TISCORD_VAPID_SUBJECT")
            .ok()
            .filter(|value| !value.trim().is_empty())
            .or_else(|| {
                state
                    .config
                    .key_origins
                    .iter()
                    .find(|url| url.starts_with("https://") && !url.contains("localhost"))
                    .cloned()
            })
            .unwrap_or_else(|| "mailto:admin@tiscord.invalid".into());
        let push = Client::new(key.parse()?, subject)?.with_ttl(Duration::from_secs(3600));
        let mut tls = crate::config::outbound_tls_config();
        tls.alpn_protocols = vec![b"h2".to_vec(), b"http/1.1".to_vec()];
        let http = reqwest::Client::builder()
            .tls_backend_preconfigured(tls)
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(8))
            .build()?;
        let node: String = sqlx::query_scalar("SELECT node_id FROM app_settings WHERE id = 1")
            .fetch_one(db)
            .await?;
        let (sender, mut receiver) = mpsc::channel(256);
        state.push = Self {
            queue: Some(sender),
            public_key: Some(push.public_key().to_string()),
        };
        let mut delivery = state.clone();
        delivery.push = Self::default();
        tokio::spawn(async move {
            while let Some(notice) = receiver.recv().await {
                if let Err(error) = deliver(&delivery, &http, &push, &node, notice).await {
                    tracing::warn!(?error, "could not prepare push notification");
                }
            }
        });
        Ok(())
    }

    fn enqueue(&self, notice: Notice) {
        if let Some(queue) = &self.queue {
            let _ = queue.try_send(notice);
        }
    }

    pub fn channel(
        &self,
        guild: &str,
        channel: &str,
        author: &str,
        message: &str,
        mentions: crate::parser::ResolvedGuildMentions,
    ) {
        self.enqueue(Notice {
            scope: "channel",
            target: channel.into(),
            author: author.into(),
            guild: Some(guild.into()),
            message: Some(message.into()),
            mentions: mentions.mentioned_user_ids,
            mention_names: Vec::new(),
            mentions_everyone: mentions.mentions_everyone,
            call_id: None,
        });
    }

    pub fn conversation(
        &self,
        scope: &'static str,
        target: &str,
        author: &str,
        message: &str,
        content: Option<&str>,
    ) {
        let parsed = content
            .map(crate::parser::parse_mentions)
            .unwrap_or_default();
        let mentions_everyone = parsed.mentions_everyone_or_here();
        self.enqueue(Notice {
            scope,
            target: target.into(),
            author: author.into(),
            guild: None,
            message: Some(message.into()),
            mentions: parsed.user_ids,
            mention_names: parsed.usernames,
            mentions_everyone,
            call_id: None,
        });
    }

    pub fn call(&self, recipient: &str, caller: &str, id: &str) {
        self.enqueue(Notice {
            scope: "dm",
            target: recipient.into(),
            author: caller.into(),
            guild: None,
            message: None,
            mentions: Vec::new(),
            mention_names: Vec::new(),
            mentions_everyone: false,
            call_id: Some(id.into()),
        });
    }
}

#[derive(Serialize, sqlx::FromRow)]
pub struct Preference {
    scope: String,
    target_id: String,
    mode: String,
}

pub async fn preferences(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
) -> ApiResult<Json<Vec<Preference>>> {
    Ok(Json(
        sqlx::query_as(
            "SELECT scope, target_id, mode FROM notification_preferences WHERE user_id = ?",
        )
        .bind(&me)
        .fetch_all(&s.db)
        .await?,
    ))
}

#[derive(Deserialize)]
pub struct PreferenceBody {
    mode: String,
}

pub async fn set_preference(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path((scope, target)): Path<(String, String)>,
    Json(body): Json<PreferenceBody>,
) -> ApiResult<Json<Value>> {
    if !matches!(body.mode.as_str(), "all" | "mentions" | "mute" | "inherit") {
        return Err(ApiError::BadRequest("invalid notification mode"));
    }
    let allowed = match scope.as_str() {
        "guild" => sqlx::query_scalar::<_, i64>(
            "SELECT 1 FROM guild_members WHERE guild_id = ? AND user_id = ?",
        )
        .bind(&target)
        .bind(&me)
        .fetch_optional(&s.db)
        .await?
        .is_some(),
        "channel" => {
            let guild: Option<String> =
                sqlx::query_scalar("SELECT guild_id FROM channels WHERE id = ?")
                    .bind(&target)
                    .fetch_optional(&s.db)
                    .await?;
            if let Some(guild) = guild {
                crate::roles::effective_channel_permissions(&s, &guild, &target, &me)
                    .await?
                    .is_some_and(|p| crate::roles::has_perm(p, crate::roles::PERM_VIEW_CHANNEL))
            } else {
                false
            }
        }
        "dm" => me != target && crate::dm::are_friends(&s, &me, &target).await?,
        "group" => crate::groups::group_member_ids(&s, &target)
            .await?
            .contains(&me),
        _ => return Err(ApiError::BadRequest("invalid notification scope")),
    };
    if body.mode == "inherit" {
        sqlx::query("DELETE FROM notification_preferences WHERE user_id = ? AND scope = ? AND target_id = ?")
            .bind(&me).bind(&scope).bind(&target).execute(&s.db).await?;
    } else {
        if !allowed {
            return Err(ApiError::Forbidden("conversation unavailable"));
        }
        sqlx::query("INSERT INTO notification_preferences (user_id, scope, target_id, mode) VALUES (?, ?, ?, ?)
            ON CONFLICT(user_id, scope, target_id) DO UPDATE SET mode = excluded.mode")
            .bind(&me).bind(&scope).bind(&target).bind(&body.mode).execute(&s.db).await?;
    }
    let event = json!({ "scope": scope, "target_id": target, "mode": body.mode });
    s.hub.send(&me, "notifications.updated", &event).await;
    Ok(Json(event))
}

// A subscription is supplied by the browser. Restrict outbound requests to browser push providers.
fn allowed_endpoint(endpoint: &str) -> bool {
    if endpoint.len() > 4096 {
        return false;
    }
    let Ok(url) = url::Url::parse(endpoint) else {
        return false;
    };
    let Some(host) = url.host_str() else {
        return false;
    };
    url.scheme() == "https"
        && url.username().is_empty()
        && url.password().is_none()
        && url.port_or_known_default() == Some(443)
        && url.fragment().is_none()
        && (matches!(
            host,
            "fcm.googleapis.com"
                | "android.googleapis.com"
                | "updates.push.services.mozilla.com"
                | "push.services.mozilla.com"
                | "web.push.apple.com"
                | "notify.windows.com"
        ) || host.ends_with(".push.apple.com")
            || host.ends_with(".notify.windows.com"))
}

pub async fn public_key(
    State(s): State<AppState>,
    AuthUser(_): AuthUser,
) -> ApiResult<Json<Value>> {
    let key = s.push.public_key.as_deref().ok_or(ApiError::NotFound)?;
    Ok(Json(json!({ "public_key": key })))
}

pub async fn subscribe(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Json(sub): Json<Subscription>,
) -> ApiResult<Json<Value>> {
    if s.push.public_key.is_none() {
        return Err(ApiError::NotFound);
    }
    if !allowed_endpoint(&sub.endpoint)
        || sub.keys.auth.len() > 32
        || sub.keys.p256dh.len() > 100
        || sub.validate().is_err()
    {
        return Err(ApiError::BadRequest("invalid browser push subscription"));
    }
    let value = serde_json::to_string(&sub).map_err(|e| ApiError::Internal(e.to_string()))?;
    let mut tx = s.db.begin().await?;
    sqlx::query("INSERT INTO push_subscriptions (endpoint, user_id, session_version, subscription, updated_at)
        SELECT ?, id, session_version, ?, ? FROM users WHERE id = ? AND is_bot = 0
        ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, session_version = excluded.session_version,
          subscription = excluded.subscription, updated_at = excluded.updated_at")
        .bind(&sub.endpoint).bind(value).bind(now()).bind(&me).execute(&mut *tx).await?;
    sqlx::query("DELETE FROM push_subscriptions WHERE user_id = ?1 AND endpoint NOT IN
        (SELECT endpoint FROM push_subscriptions WHERE user_id = ?1 ORDER BY (endpoint = ?2) DESC, updated_at DESC LIMIT 16)")
        .bind(&me).bind(&sub.endpoint).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(json!({ "enabled": true })))
}

#[derive(Deserialize)]
pub struct EndpointBody {
    endpoint: String,
}

pub async fn unsubscribe(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Json(body): Json<EndpointBody>,
) -> ApiResult<Json<Value>> {
    sqlx::query("DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?")
        .bind(&body.endpoint)
        .bind(&me)
        .execute(&s.db)
        .await?;
    Ok(Json(json!({ "enabled": false })))
}

pub async fn accepts_call(s: &AppState, recipient: &str, caller: &str) -> bool {
    sqlx::query_scalar::<_, i64>("SELECT 1 FROM push_subscriptions p JOIN users u ON u.id = p.user_id
        WHERE p.user_id = ? AND u.session_version = p.session_version AND u.presence_status <> 'dnd'
          AND NOT EXISTS (SELECT 1 FROM notification_preferences n WHERE n.user_id = u.id AND n.scope = 'dm'
                          AND n.target_id = ? AND n.mode = 'mute') LIMIT 1")
        .bind(recipient).bind(caller).fetch_optional(&s.db).await.ok().flatten().is_some()
}

#[derive(sqlx::FromRow)]
struct Delivery {
    user_id: String,
    username: String,
    subscription: String,
    endpoint: String,
    mode: Option<String>,
}

async fn deliver(
    s: &AppState,
    http: &reqwest::Client,
    push: &Client,
    node: &str,
    notice: Notice,
) -> ApiResult<()> {
    if let Some(call) = &notice.call_id {
        let ringing = sqlx::query_scalar::<_, i64>(
            "SELECT 1 FROM dm_calls WHERE id = ? AND status = 'ringing' AND created_at > ?",
        )
        .bind(call)
        .bind(now() - crate::calls::RING_SECONDS)
        .fetch_optional(&s.db)
        .await?;
        if ringing.is_none() {
            return Ok(());
        }
    }
    let rows: Vec<Delivery> = sqlx::query_as(
        "SELECT u.id AS user_id, u.username, p.subscription, p.endpoint, COALESCE(d.mode, g.mode) AS mode
         FROM push_subscriptions p JOIN users u ON u.id = p.user_id AND u.session_version = p.session_version
         LEFT JOIN notification_preferences d ON d.user_id = u.id AND d.scope = ?1 AND d.target_id = ?2
         LEFT JOIN notification_preferences g ON g.user_id = u.id AND g.scope = 'guild' AND g.target_id = ?3
         WHERE u.id <> ?4 AND u.presence_status <> 'dnd'
           AND ((?1 = 'dm' AND u.id = ?5) OR
                (?1 = 'group' AND EXISTS (SELECT 1 FROM dm_group_members m WHERE m.group_id = ?2 AND m.user_id = u.id)) OR
                (?1 = 'channel' AND EXISTS (SELECT 1 FROM guild_members m WHERE m.guild_id = ?3 AND m.user_id = u.id)))")
        .bind(notice.scope)
        .bind(if notice.scope == "dm" { &notice.author } else { &notice.target })
        .bind(&notice.guild).bind(&notice.author).bind(&notice.target).fetch_all(&s.db).await?;
    let mut recipients = Vec::new();
    for row in rows {
        let mentioned = notice.mentions_everyone
            || notice.mentions.contains(&row.user_id)
            || notice
                .mention_names
                .contains(&row.username.to_ascii_lowercase());
        let mode = row.mode.as_deref().unwrap_or(if notice.scope == "channel" {
            "mentions"
        } else {
            "all"
        });
        if mode == "mute" || (mode == "mentions" && !mentioned && notice.call_id.is_none()) {
            continue;
        }
        if let Some(guild) = &notice.guild {
            let perms =
                crate::roles::effective_channel_permissions(s, guild, &notice.target, &row.user_id)
                    .await?;
            if !perms.is_some_and(|p| crate::roles::has_perm(p, crate::roles::PERM_VIEW_CHANNEL)) {
                continue;
            }
        }
        if crate::dm::is_blocked_either(s, &row.user_id, &notice.author).await? {
            continue;
        }
        recipients.push((row, mentioned));
    }
    let target = if notice.scope == "dm" {
        &notice.author
    } else {
        &notice.target
    };
    let sender = if notice.call_id.is_some() {
        push.clone()
            .with_ttl(Duration::from_secs(crate::calls::RING_SECONDS as u64))
            .with_urgency(Urgency::High)
    } else {
        push.clone()
    };
    stream::iter(recipients).for_each_concurrent(12, |(row, mentioned)| {
        let notice = &notice;
        let sender = &sender;
        async move {
            let title = match (notice.call_id.is_some(), notice.scope, mentioned) {
                (true, _, _) => "Incoming call",
                (_, "dm", _) => "New direct message",
                (_, _, true) => "New mention",
                (_, "group", _) => "New group message",
                _ => "New channel message",
            };
            let href = {
                let mut query = url::form_urlencoded::Serializer::new(String::from("/?"));
                query.append_pair("notification", notice.scope).append_pair("target", target)
                    .append_pair("node", node).append_pair("account", &row.user_id);
                if let Some(guild) = &notice.guild { query.append_pair("guild", guild); }
                if let Some(message) = &notice.message { query.append_pair("message", message); }
                if let Some(call) = &notice.call_id { query.append_pair("call", call); }
                query.finish()
            };
            let data = json!({ "title": title, "url": href, "tag": format!("{node}:{}:{target}:{}", notice.scope, notice.call_id.is_some()) });
            let Ok(subscription) = serde_json::from_str::<Subscription>(&row.subscription) else { return; };
            if !allowed_endpoint(&subscription.endpoint) { return; }
            let Ok(request) = sender.request(&subscription, data.to_string().as_bytes()) else { return; };
            let Ok(request) = reqwest::Request::try_from(request) else { return; };
            if let Ok(response) = http.execute(request).await
                && matches!(response.status().as_u16(), 404 | 410)
            {
                let _ = sqlx::query("DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ? AND subscription = ?")
                    .bind(&row.endpoint).bind(&row.user_id).bind(&row.subscription).execute(&s.db).await;
            }
        }
    }).await;
    Ok(())
}
