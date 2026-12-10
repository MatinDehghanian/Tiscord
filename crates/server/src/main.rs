mod api;
mod auth;
mod calls;
mod community;
mod config;
mod dm;
mod error;
mod games;
mod governance;
mod guild_extras;
mod hub;
mod livekit;
mod remote;
mod rich;
mod roles;
mod seed;
mod server_pro;
mod unfurl;
mod uploads;

use std::{
    net::SocketAddr,
    str::FromStr,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use axum::{
    Router,
    extract::DefaultBodyLimit,
    http::Request,
    routing::{delete, get, patch, post, put},
};
use sqlx::sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePool, SqlitePoolOptions};
use tower_http::{cors::CorsLayer, services::ServeDir, trace::TraceLayer};

#[derive(Clone)]
pub struct AppState {
    pub db: SqlitePool,
    pub config: config::Config,
    pub hub: hub::Hub,
    pub auth_limiter: auth::AuthRateLimiter,
    pub action_limiter: governance::ActionRateLimiter,
    pub unfurl_cache: unfurl::UnfurlCache,
}

pub fn now() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

pub fn new_id() -> String {
    uuid::Uuid::new_v4().to_string()
}

pub fn router(state: AppState) -> Router {
    let web = ServeDir::new(state.config.web_dir.clone());
    // Log method + path only so query strings (e.g. legacy /ws?token=...) never hit logs.
    let trace = TraceLayer::new_for_http().make_span_with(|req: &Request<_>| {
        tracing::info_span!("http", method = %req.method(), path = %req.uri().path())
    });
    Router::new()
        .route("/api/auth/register", post(api::register))
        .route("/api/auth/login", post(api::login))
        .route("/api/auth/refresh", post(api::refresh))
        .route("/api/me", get(api::me).patch(rich::update_profile))
        .route(
            "/api/me/avatar",
            post(rich::upload_avatar)
                .delete(rich::delete_avatar)
                .layer(DefaultBodyLimit::max(rich::MAX_AVATAR_BYTES + 1024 * 1024)),
        )
        .route(
            "/api/me/banner",
            post(server_pro::upload_user_banner)
                .delete(server_pro::delete_user_banner)
                .layer(DefaultBodyLimit::max(server_pro::MAX_BANNER_BYTES + 512 * 1024)),
        )
        .route("/api/me/password", post(api::change_password))
        .route("/api/instance/policy", get(governance::get_instance_policy).put(governance::update_instance_policy))
        .route("/api/users/{id}/avatar", get(rich::get_avatar))
        .route("/api/users/{id}/banner", get(server_pro::get_user_banner))
        .route("/api/guilds", get(api::list_guilds).post(api::create_guild))
        .route("/api/guilds/join", post(api::join_guild))
        .route("/api/guilds/{id}", patch(api::update_guild).delete(api::delete_guild))
        .route("/api/guilds/{id}/transfer", post(governance::transfer_ownership))
        .route(
            "/api/guilds/{id}/icon",
            get(server_pro::get_guild_icon)
                .post(server_pro::upload_guild_icon)
                .delete(server_pro::delete_guild_icon)
                .layer(DefaultBodyLimit::max(server_pro::MAX_ICON_BYTES + 512 * 1024)),
        )
        .route(
            "/api/guilds/{id}/banner",
            get(server_pro::get_guild_banner)
                .post(server_pro::upload_guild_banner)
                .delete(server_pro::delete_guild_banner)
                .layer(DefaultBodyLimit::max(server_pro::MAX_BANNER_BYTES + 512 * 1024)),
        )
        .route("/api/guilds/{id}/automod", get(server_pro::get_automod).put(server_pro::update_automod))
        .route(
            "/api/guilds/{id}/stickers",
            get(server_pro::list_stickers)
                .post(server_pro::upload_sticker)
                .layer(DefaultBodyLimit::max(server_pro::MAX_STICKER_BYTES + 512 * 1024)),
        )
        .route("/api/guilds/{id}/stickers/{sid}", delete(server_pro::delete_sticker))
        .route("/api/stickers/{sid}", get(server_pro::get_sticker))
        .route("/api/guilds/{id}/templates", get(server_pro::list_templates).post(server_pro::create_template))
        .route("/api/guilds/{id}/templates/{code}", delete(server_pro::delete_template))
        .route("/api/templates/{code}", get(server_pro::get_template))
        .route("/api/templates/{code}/apply", post(server_pro::apply_template))
        .route("/api/guilds/{id}/leave", post(api::leave_guild))
        .route("/api/guilds/{id}/invite", post(api::regenerate_invite))
        .route("/api/guilds/{id}/invites", get(guild_extras::list_invites).post(guild_extras::create_invite))
        .route("/api/guilds/{id}/invites/{code}", delete(guild_extras::delete_invite))
        .route("/api/guilds/{id}/categories", get(guild_extras::list_categories).post(guild_extras::create_category))
        .route("/api/guilds/{id}/categories/reorder", put(guild_extras::reorder_categories))
        .route("/api/guilds/{id}/categories/{cat}", patch(guild_extras::update_category).delete(guild_extras::delete_category))
        .route("/api/guilds/{id}/channels", get(api::list_channels).post(api::create_channel))
        .route("/api/guilds/{id}/channels/reorder", put(api::reorder_channels))
        .route("/api/guilds/{id}/channels/{cid}", patch(api::update_channel).delete(api::delete_channel))
        .route("/api/guilds/{id}/channels/{cid}/overrides", get(guild_extras::list_overrides))
        .route(
            "/api/guilds/{id}/channels/{cid}/overrides/{rid}",
            put(guild_extras::set_override).delete(guild_extras::delete_override),
        )
        .route("/api/guilds/{id}/members", get(api::list_members))
        .route("/api/guilds/{id}/members/{uid}", delete(api::kick_member))
        .route("/api/guilds/{id}/members/{uid}/role", put(api::set_member_role))
        .route("/api/guilds/{id}/members/{uid}/roles", put(roles::assign_member_roles))
        .route("/api/guilds/{id}/members/{uid}/timeout", put(guild_extras::timeout_member))
        .route("/api/guilds/{id}/bans", get(guild_extras::list_bans))
        .route("/api/guilds/{id}/bans/{uid}", delete(guild_extras::unban_member))
        .route("/api/guilds/{id}/audit-logs", get(guild_extras::list_audit_logs))
        .route("/api/guilds/{id}/roles", get(roles::list_roles).post(roles::create_role))
        .route("/api/guilds/{id}/roles/reorder", put(roles::reorder_roles))
        .route("/api/guilds/{id}/roles/{rid}", patch(roles::update_role).delete(roles::delete_role))
        .route(
            "/api/guilds/{id}/emojis",
            get(community::list_emojis)
                .post(community::upload_emoji)
                .layer(DefaultBodyLimit::max(community::MAX_EMOJI_BYTES + 256 * 1024)),
        )
        .route("/api/guilds/{id}/emojis/{eid}", delete(community::delete_emoji))
        .route("/api/emojis/{eid}", get(community::get_emoji))
        .route(
            "/api/guilds/{id}/soundboard",
            get(community::list_sounds)
                .post(community::upload_sound)
                .layer(DefaultBodyLimit::max(community::MAX_SOUND_BYTES + 512 * 1024)),
        )
        .route("/api/guilds/{id}/soundboard/play", post(community::play_sound))
        .route("/api/guilds/{id}/soundboard/{sid}", delete(community::delete_sound))
        .route("/api/sounds/{sid}", get(community::get_sound))
        .route("/api/guilds/{id}/voice", get(api::voice_snapshot))
        .route("/api/guilds/{id}/voice/afk", post(community::move_self_afk))
        .route("/api/guilds/{id}/voice/whisper/start", post(community::whisper_start))
        .route("/api/guilds/{id}/voice/whisper/stop", post(community::whisper_stop))
        .route("/api/guilds/{id}/voice/{uid}", post(roles::moderate_voice))
        .route("/api/channels/{id}/messages", get(api::list_messages).post(api::post_message))
        .route("/api/channels/{id}/messages/{mid}", patch(api::edit_message).delete(api::delete_message))
        .route("/api/channels/{id}/messages/{mid}/reactions", put(rich::toggle_channel_reaction))
        .route("/api/channels/{id}/messages/{mid}/thread", post(community::open_or_create_thread))
        .route("/api/channels/{id}/pins", get(community::list_pins))
        .route("/api/channels/{id}/pins/{mid}", put(community::pin_message).delete(community::unpin_message))
        .route("/api/channels/{id}/threads", get(community::list_threads))
        .route("/api/threads/{tid}/messages", get(community::list_thread_messages).post(community::post_thread_message))
        .route("/api/channels/{id}/voice-token", post(api::voice_token))
        .route("/api/poke/{uid}", post(community::poke_user))
        .route("/api/friends", get(api::list_friends).post(api::friend_request))
        .route("/api/friends/{id}", delete(api::friend_remove))
        .route("/api/friends/{id}/accept", post(api::friend_accept))
        .route("/api/friends/{id}/close", put(api::friend_close))
        .route("/api/blocks/{id}", post(dm::block_user).delete(dm::unblock_user))
        .route("/api/dms", get(dm::list_conversations))
        .route("/api/dms/{id}/messages", get(dm::list_dm_messages).post(dm::post_dm_message))
        .route("/api/dms/{id}/messages/{mid}", patch(dm::edit_dm_message).delete(dm::delete_dm_message))
        .route("/api/dms/{id}/messages/{mid}/reactions", put(rich::toggle_dm_reaction))
        .route(
            "/api/uploads",
            post(uploads::upload).layer(DefaultBodyLimit::max(uploads::MAX_UPLOAD_BYTES + 2 * 1024 * 1024)),
        )
        .route("/api/uploads/{id}", get(uploads::download))
        .route("/api/link-preview", get(unfurl::preview))
        .route("/api/link-preview/image", get(unfurl::preview_image))
        .route("/api/games", get(games::list_games))
        .route("/api/games/{id}/icon", get(games::game_icon))
        .route("/api/calls", post(calls::start_call))
        .route("/api/calls/{id}/respond", post(calls::respond_call))
        .route("/api/calls/{id}/token", post(calls::call_token))
        .route("/api/calls/{id}/end", post(calls::end_call))
        .route("/api/remote/request", post(remote::request))
        .route("/api/remote/{id}/respond", post(remote::respond))
        .route("/api/remote/{id}/token", post(remote::token))
        .route("/api/remote/{id}/end", post(remote::end))
        .route("/ws", get(api::ws))
        .fallback_service(web)
        .layer(CorsLayer::permissive())
        .layer(trace)
        .with_state(state)
}

pub async fn connect(url: &str) -> Result<SqlitePool, sqlx::Error> {
    let opts = SqliteConnectOptions::from_str(url)?
        .foreign_keys(true)
        .journal_mode(SqliteJournalMode::Wal)
        .busy_timeout(Duration::from_secs(5));
    let pool = SqlitePoolOptions::new().max_connections(8).connect_with(opts).await?;
    sqlx::migrate!("./migrations").run(&pool).await?;
    games::seed_games(&pool).await?;
    roles::backfill_guild_roles(&pool).await?;
    governance::init_instance_settings(&pool).await?;
    Ok(pool)
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "tiscord_server=info,tower_http=info".into()),
        )
        .init();
    let config = config::Config::from_env();
    if config.jwt_secret == "dev-secret-change-me" {
        tracing::warn!("TISCORD_JWT_SECRET is not set; using an insecure development secret");
    }
    let db = connect(&config.database_url).await?;
    let listener = tokio::net::TcpListener::bind(&config.bind).await?;
    tracing::info!("tiscord listening on {}", config.bind);
    let state = AppState {
        db,
        config,
        hub: hub::Hub::default(),
        auth_limiter: auth::AuthRateLimiter::default(),
        action_limiter: governance::ActionRateLimiter::default(),
        unfurl_cache: unfurl::UnfurlCache::default(),
    };
    seed::bootstrap_default_instance(&state).await;
    axum::serve(listener, router(state).into_make_service_with_connect_info::<SocketAddr>()).await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use axum::{
        body::Body,
        http::{Request, StatusCode},
    };
    use http_body_util::BodyExt;
    use serde_json::{Value, json};
    use tower::ServiceExt;

    use super::*;

    async fn test_state() -> AppState {
        let path = std::env::temp_dir().join(format!("tiscord-test-{}.db", new_id()));
        let uploads = std::env::temp_dir().join(format!("tiscord-uploads-{}", new_id()));
        let mut config = config::Config::from_env();
        config.database_url = format!("sqlite://{}?mode=rwc", path.display());
        config.web_dir = "does-not-exist".into();
        config.upload_dir = uploads.display().to_string();
        config.livekit_http_url = String::new(); // disabled unless a test mounts a mock LiveKit
        config.seed_default_guild = false;
        let db = connect(&config.database_url).await.unwrap();
        AppState {
            db,
            config,
            hub: hub::Hub::default(),
            auth_limiter: auth::AuthRateLimiter::default(),
            action_limiter: governance::ActionRateLimiter::default(),
            unfurl_cache: unfurl::UnfurlCache::default(),
        }
    }

    async fn call(app: &Router, method: &str, uri: &str, token: Option<&str>, body: Value) -> (StatusCode, Value) {
        let mut req = Request::builder().method(method).uri(uri).header("content-type", "application/json");
        if let Some(t) = token {
            req = req.header("authorization", format!("Bearer {t}"));
        }
        let res = app.clone().oneshot(req.body(Body::from(body.to_string())).unwrap()).await.unwrap();
        let status = res.status();
        let bytes = res.into_body().collect().await.unwrap().to_bytes();
        (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
    }

    async fn register(app: &Router, name: &str) -> (String, String) {
        let (st, v) = call(app, "POST", "/api/auth/register", None, json!({"username": name, "password": "password123"})).await;
        assert_eq!(st, StatusCode::OK, "{v}");
        (v["token"].as_str().unwrap().into(), v["user"]["id"].as_str().unwrap().into())
    }

    #[tokio::test]
    async fn guild_text_voice_flow() {
        let state = test_state().await;
        let app = router(state);
        let (ta, _) = register(&app, "alice").await;
        let (tb, _) = register(&app, "bob").await;
        let (st, g) = call(&app, "POST", "/api/guilds", Some(&ta), json!({"name": "Clan"})).await;
        assert_eq!(st, StatusCode::OK);
        let gid = g["id"].as_str().unwrap();
        // outsider cannot see channels
        let (st, _) = call(&app, "GET", &format!("/api/guilds/{gid}/channels"), Some(&tb), Value::Null).await;
        assert_eq!(st, StatusCode::FORBIDDEN);
        let (st, _) = call(&app, "POST", "/api/guilds/join", Some(&tb), json!({"code": g["invite_code"]})).await;
        assert_eq!(st, StatusCode::OK);
        let (_, chans) = call(&app, "GET", &format!("/api/guilds/{gid}/channels"), Some(&tb), Value::Null).await;
        let text = chans.as_array().unwrap().iter().find(|c| c["kind"] == "text").unwrap()["id"].as_str().unwrap().to_string();
        let voice = chans.as_array().unwrap().iter().find(|c| c["kind"] == "voice").unwrap()["id"].as_str().unwrap().to_string();
        let (st, _) = call(&app, "POST", &format!("/api/channels/{text}/messages"), Some(&tb), json!({"content": "hi"})).await;
        assert_eq!(st, StatusCode::OK);
        let (_, hist) = call(&app, "GET", &format!("/api/channels/{text}/messages"), Some(&ta), Value::Null).await;
        assert_eq!(hist[0]["content"], "hi");
        assert_eq!(hist[0]["author"], "bob");
        let (st, t) = call(&app, "POST", &format!("/api/channels/{voice}/voice-token"), Some(&tb), Value::Null).await;
        assert_eq!(st, StatusCode::OK);
        assert!(t["token"].as_str().unwrap().split('.').count() == 3);
        let (st, _) = call(&app, "POST", &format!("/api/channels/{text}/voice-token"), Some(&tb), Value::Null).await;
        assert_eq!(st, StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn remote_desktop_requires_mutual_close_and_consent() {
        let state = test_state().await;
        let hub = state.hub.clone();
        let app = router(state);
        let (ta, ida) = register(&app, "alice").await;
        let (tb, idb) = register(&app, "bob").await;
        let _host_ws = hub.register(&idb).await; // bob is online
        let _ctrl_ws = hub.register(&ida).await;

        // not friends at all
        let (st, _) = call(&app, "POST", "/api/remote/request", Some(&ta), json!({"host_id": idb})).await;
        assert_eq!(st, StatusCode::FORBIDDEN);

        // friends, but not close
        call(&app, "POST", "/api/friends", Some(&ta), json!({"username": "bob"})).await;
        let (st, _) = call(&app, "POST", &format!("/api/friends/{ida}/accept"), Some(&tb), Value::Null).await;
        assert_eq!(st, StatusCode::OK);
        let (st, _) = call(&app, "POST", "/api/remote/request", Some(&ta), json!({"host_id": idb})).await;
        assert_eq!(st, StatusCode::FORBIDDEN);

        // one-sided close is still not enough
        call(&app, "PUT", &format!("/api/friends/{idb}/close"), Some(&ta), json!({"close": true})).await;
        let (st, _) = call(&app, "POST", "/api/remote/request", Some(&ta), json!({"host_id": idb})).await;
        assert_eq!(st, StatusCode::FORBIDDEN);

        // mutual close: request goes through but nothing is active until the host accepts
        call(&app, "PUT", &format!("/api/friends/{ida}/close"), Some(&tb), json!({"close": true})).await;
        let (st, r) = call(&app, "POST", "/api/remote/request", Some(&ta), json!({"host_id": idb})).await;
        assert_eq!(st, StatusCode::OK, "{r}");
        let sid = r["id"].as_str().unwrap().to_string();
        let (st, _) = call(&app, "POST", &format!("/api/remote/{sid}/token"), Some(&ta), Value::Null).await;
        assert_eq!(st, StatusCode::CONFLICT, "no token before consent");

        // the controller cannot approve their own request
        let (st, _) = call(&app, "POST", &format!("/api/remote/{sid}/respond"), Some(&ta), json!({"accept": true, "mode": "control"})).await;
        assert_eq!(st, StatusCode::FORBIDDEN);

        // host accepts view-only
        let (st, _) = call(&app, "POST", &format!("/api/remote/{sid}/respond"), Some(&tb), json!({"accept": true, "mode": "view"})).await;
        assert_eq!(st, StatusCode::OK);
        let (st, t) = call(&app, "POST", &format!("/api/remote/{sid}/token"), Some(&ta), Value::Null).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(t["role"], "controller");
        assert_eq!(t["mode"], "view");
        let (st, t) = call(&app, "POST", &format!("/api/remote/{sid}/token"), Some(&tb), Value::Null).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(t["role"], "host");

        // a fresh request (e.g. after a client restart) supersedes the open session
        let (st, r2) = call(&app, "POST", "/api/remote/request", Some(&ta), json!({"host_id": idb})).await;
        assert_eq!(st, StatusCode::OK, "{r2}");
        let (st, _) = call(&app, "POST", &format!("/api/remote/{sid}/token"), Some(&ta), Value::Null).await;
        assert_eq!(st, StatusCode::CONFLICT, "superseded session is ended");
        let sid = r2["id"].as_str().unwrap().to_string();
        let (st, _) = call(&app, "POST", &format!("/api/remote/{sid}/token"), Some(&ta), Value::Null).await;
        assert_eq!(st, StatusCode::CONFLICT, "new session still needs consent");
        call(&app, "POST", &format!("/api/remote/{sid}/respond"), Some(&tb), json!({"accept": true, "mode": "view"})).await;

        // revoking Close Friend kills the session immediately
        call(&app, "PUT", &format!("/api/friends/{ida}/close"), Some(&tb), json!({"close": false})).await;
        let (st, _) = call(&app, "POST", &format!("/api/remote/{sid}/token"), Some(&ta), Value::Null).await;
        assert_eq!(st, StatusCode::CONFLICT);
    }

    #[tokio::test]
    async fn remote_host_can_deny_and_offline_host_is_rejected() {
        let state = test_state().await;
        let hub = state.hub.clone();
        let app = router(state);
        let (ta, ida) = register(&app, "carol").await;
        let (tb, idb) = register(&app, "dave").await;
        call(&app, "POST", "/api/friends", Some(&ta), json!({"username": "dave"})).await;
        call(&app, "POST", &format!("/api/friends/{ida}/accept"), Some(&tb), Value::Null).await;
        call(&app, "PUT", &format!("/api/friends/{idb}/close"), Some(&ta), json!({"close": true})).await;
        call(&app, "PUT", &format!("/api/friends/{ida}/close"), Some(&tb), json!({"close": true})).await;
        let (st, _) = call(&app, "POST", "/api/remote/request", Some(&ta), json!({"host_id": idb})).await;
        assert_eq!(st, StatusCode::CONFLICT, "offline host");
        let _ws = hub.register(&idb).await;
        let (_, r) = call(&app, "POST", "/api/remote/request", Some(&ta), json!({"host_id": idb})).await;
        let sid = r["id"].as_str().unwrap();
        let (st, _) = call(&app, "POST", &format!("/api/remote/{sid}/respond"), Some(&tb), json!({"accept": false})).await;
        assert_eq!(st, StatusCode::OK);
        let (st, _) = call(&app, "POST", &format!("/api/remote/{sid}/token"), Some(&ta), Value::Null).await;
        assert_eq!(st, StatusCode::CONFLICT);
    }

    #[tokio::test]
    async fn voice_presence_and_refresh() {
        let state = test_state().await;
        let hub = state.hub.clone();
        let app = router(state.clone());
        let (ta, ida) = register(&app, "erin").await;
        let (tb, _) = register(&app, "frank").await;
        let (_, g) = call(&app, "POST", "/api/guilds", Some(&ta), json!({"name": "G"})).await;
        let gid = g["id"].as_str().unwrap().to_string();
        call(&app, "POST", "/api/guilds/join", Some(&tb), json!({"code": g["invite_code"]})).await;
        let (_, chans) = call(&app, "GET", &format!("/api/guilds/{gid}/channels"), Some(&ta), Value::Null).await;
        let voice = chans.as_array().unwrap().iter().find(|c| c["kind"] == "voice").unwrap()["id"].as_str().unwrap().to_string();
        let text = chans.as_array().unwrap().iter().find(|c| c["kind"] == "text").unwrap()["id"].as_str().unwrap().to_string();

        let mut watcher = hub.register(&ida).await;
        // joining a text channel as voice is ignored
        api::handle_client_msg(&state, &ida, 1, &json!({"t":"voice.join","d":{"channel_id":text}}).to_string()).await;
        let (_, snap) = call(&app, "GET", &format!("/api/guilds/{gid}/voice"), Some(&tb), Value::Null).await;
        assert_eq!(snap.as_array().unwrap().len(), 0);

        api::handle_client_msg(&state, &ida, 1, &json!({"t":"voice.join","d":{"channel_id":voice}}).to_string()).await;
        let evt: Value = serde_json::from_str(&watcher.recv().await.unwrap()).unwrap();
        assert_eq!(evt["t"], "voice.state");
        assert_eq!(evt["d"]["joined"], true);
        let (_, snap) = call(&app, "GET", &format!("/api/guilds/{gid}/voice"), Some(&tb), Value::Null).await;
        assert_eq!(snap[0]["username"], "erin");

        // an older socket closing must not drop the newer connection's state
        api::handle_client_msg(&state, &ida, 0, &json!({"t":"voice.leave"}).to_string()).await;
        let (_, snap) = call(&app, "GET", &format!("/api/guilds/{gid}/voice"), Some(&tb), Value::Null).await;
        assert_eq!(snap.as_array().unwrap().len(), 1);
        api::handle_client_msg(&state, &ida, 1, &json!({"t":"voice.leave"}).to_string()).await;
        let (_, snap) = call(&app, "GET", &format!("/api/guilds/{gid}/voice"), Some(&tb), Value::Null).await;
        assert_eq!(snap.as_array().unwrap().len(), 0);

        // outsiders cannot read voice presence; refresh returns a working token
        let (tc, _) = register(&app, "gina").await;
        let (st, _) = call(&app, "GET", &format!("/api/guilds/{gid}/voice"), Some(&tc), Value::Null).await;
        assert_eq!(st, StatusCode::FORBIDDEN);
        let (st, r) = call(&app, "POST", "/api/auth/refresh", Some(&ta), Value::Null).await;
        assert_eq!(st, StatusCode::OK);
        let (st, me) = call(&app, "GET", "/api/me", Some(r["token"].as_str().unwrap()), Value::Null).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(me["username"], "erin");
    }

    #[tokio::test]
    async fn remote_end_and_revoke_evict_livekit_room() {
        use std::sync::{Arc, Mutex};

        let evicted: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
        let sink = evicted.clone();
        let lk_app = Router::new().route(
            "/twirp/livekit.RoomService/DeleteRoom",
            post(move |body: axum::body::Bytes| {
                let sink = sink.clone();
                async move {
                    // Twirp protobuf body contains the room name string; store raw UTF-8 lossily for assertion.
                    sink.lock().unwrap().push(String::from_utf8_lossy(&body).into_owned());
                    (StatusCode::OK, [("content-type", "application/protobuf")], Vec::<u8>::new())
                }
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server_task = tokio::spawn(async move {
            let _ = axum::serve(listener, lk_app).await;
        });

        let mut state = test_state().await;
        state.config.livekit_http_url = format!("http://{addr}");
        let hub = state.hub.clone();
        let app = router(state.clone());
        let (ta, ida) = register(&app, "hostuser").await;
        let (tb, idb) = register(&app, "ctrluser").await;
        let mut host_ws = hub.register(&ida).await;
        let mut ctrl_ws = hub.register(&idb).await;

        call(&app, "POST", "/api/friends", Some(&ta), json!({"username": "ctrluser"})).await;
        call(&app, "POST", &format!("/api/friends/{ida}/accept"), Some(&tb), Value::Null).await;
        call(&app, "PUT", &format!("/api/friends/{idb}/close"), Some(&ta), json!({"close": true})).await;
        call(&app, "PUT", &format!("/api/friends/{ida}/close"), Some(&tb), json!({"close": true})).await;

        // Session 1: ended explicitly via /api/remote/{id}/end -> notifies BOTH sides & deletes LiveKit room
        let (st, r1) = call(&app, "POST", "/api/remote/request", Some(&tb), json!({"host_id": ida})).await;
        assert_eq!(st, StatusCode::OK);
        let sid1 = r1["id"].as_str().unwrap().to_string();
        call(&app, "POST", &format!("/api/remote/{sid1}/respond"), Some(&ta), json!({"accept": true, "mode": "view"})).await;
        while host_ws.try_recv().is_ok() {}
        while ctrl_ws.try_recv().is_ok() {}
        let (st, _) = call(&app, "POST", &format!("/api/remote/{sid1}/end"), Some(&ta), Value::Null).await;
        assert_eq!(st, StatusCode::OK);
        let e_host: Value = serde_json::from_str(&host_ws.recv().await.unwrap()).unwrap();
        let e_ctrl: Value = serde_json::from_str(&ctrl_ws.recv().await.unwrap()).unwrap();
        assert_eq!(e_host["t"], "remote.ended");
        assert_eq!(e_ctrl["t"], "remote.ended");
        assert!(evicted.lock().unwrap().iter().any(|b| b.contains(&format!("remote-{sid1}"))));

        // Session 2: host drops offline -> end_sessions_for_user ends session & deletes LiveKit room
        let (_, r2) = call(&app, "POST", "/api/remote/request", Some(&tb), json!({"host_id": ida})).await;
        let sid2 = r2["id"].as_str().unwrap().to_string();
        call(&app, "POST", &format!("/api/remote/{sid2}/respond"), Some(&ta), json!({"accept": true, "mode": "control"})).await;
        remote::end_sessions_for_user(&state, &ida).await.unwrap();
        let (st, _) = call(&app, "POST", &format!("/api/remote/{sid2}/token"), Some(&tb), Value::Null).await;
        assert_eq!(st, StatusCode::CONFLICT);
        assert!(evicted.lock().unwrap().iter().any(|b| b.contains(&format!("remote-{sid2}"))));

        server_task.abort();
    }

    #[tokio::test]
    async fn auth_rate_limiter_blocks_burst() {
        let mut state = test_state().await;
        state.auth_limiter = auth::AuthRateLimiter::new(Duration::from_secs(60), 3);
        let app = router(state);
        for i in 0..3 {
            let (st, _) = call(&app, "POST", "/api/auth/login", None, json!({"username": format!("u{i}"), "password": "wrongpassword"})).await;
            assert_eq!(st, StatusCode::UNAUTHORIZED);
        }
        let (st, _) = call(&app, "POST", "/api/auth/login", None, json!({"username": "u3", "password": "wrongpassword"})).await;
        assert_eq!(st, StatusCode::TOO_MANY_REQUESTS);
    }

    #[tokio::test]
    async fn guild_roles_moderation_and_message_lifecycle() {
        let state = test_state().await;
        let app = router(state);
        let (to, ido) = register(&app, "owner1").await;
        let (ta, ida) = register(&app, "admin1").await;
        let (tm, idm) = register(&app, "member1").await;

        let (_, g) = call(&app, "POST", "/api/guilds", Some(&to), json!({"name": "OldName"})).await;
        let gid = g["id"].as_str().unwrap().to_string();
        let code = g["invite_code"].as_str().unwrap().to_string();

        call(&app, "POST", "/api/guilds/join", Some(&ta), json!({"code": code})).await;
        call(&app, "POST", "/api/guilds/join", Some(&tm), json!({"code": code})).await;

        // member cannot create channels or rename guild
        let (st, _) = call(&app, "PATCH", &format!("/api/guilds/{gid}"), Some(&tm), json!({"name": "Hack"})).await;
        assert_eq!(st, StatusCode::FORBIDDEN);

        // owner promotes admin1 -> admin1 can rename guild, create/rename/delete channel
        let (st, _) = call(&app, "PUT", &format!("/api/guilds/{gid}/members/{ida}/role"), Some(&to), json!({"role": "admin"})).await;
        assert_eq!(st, StatusCode::OK);
        let (st, g2) = call(&app, "PATCH", &format!("/api/guilds/{gid}"), Some(&ta), json!({"name": "NewName"})).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(g2["name"], "NewName");
        let (st, ch) = call(&app, "POST", &format!("/api/guilds/{gid}/channels"), Some(&ta), json!({"name": "dev", "kind": "text"})).await;
        assert_eq!(st, StatusCode::OK);
        let cid = ch["id"].as_str().unwrap().to_string();
        let (st, ch2) = call(&app, "PATCH", &format!("/api/guilds/{gid}/channels/{cid}"), Some(&ta), json!({"name": "engineering"})).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(ch2["name"], "engineering");

        // message edit (author only) & delete (admin can moderate others' messages)
        let (st, m) = call(&app, "POST", &format!("/api/channels/{cid}/messages"), Some(&tm), json!({"content": "typo"})).await;
        assert_eq!(st, StatusCode::OK);
        let mid = m["id"].as_str().unwrap().to_string();
        let (st, _) = call(&app, "PATCH", &format!("/api/channels/{cid}/messages/{mid}"), Some(&ta), json!({"content": "hijack"})).await;
        assert_eq!(st, StatusCode::FORBIDDEN);
        let (st, m2) = call(&app, "PATCH", &format!("/api/channels/{cid}/messages/{mid}"), Some(&tm), json!({"content": "fixed"})).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(m2["content"], "fixed");
        assert!(m2["edited_at"].is_i64());
        let (st, _) = call(&app, "DELETE", &format!("/api/channels/{cid}/messages/{mid}"), Some(&ta), Value::Null).await;
        assert_eq!(st, StatusCode::OK);

        // admin cannot kick owner, CAN ban regular member
        let (st, _) = call(&app, "DELETE", &format!("/api/guilds/{gid}/members/{ido}"), Some(&ta), Value::Null).await;
        assert_eq!(st, StatusCode::FORBIDDEN);
        let (st, _) = call(&app, "DELETE", &format!("/api/guilds/{gid}/members/{idm}?ban=true"), Some(&ta), Value::Null).await;
        assert_eq!(st, StatusCode::OK);
        let (st, _) = call(&app, "POST", "/api/guilds/join", Some(&tm), json!({"code": code})).await;
        assert_eq!(st, StatusCode::FORBIDDEN);

        // admin can leave, owner cannot leave (must delete)
        let (st, _) = call(&app, "POST", &format!("/api/guilds/{gid}/leave"), Some(&ta), Value::Null).await;
        assert_eq!(st, StatusCode::OK);
        let (st, _) = call(&app, "POST", &format!("/api/guilds/{gid}/leave"), Some(&to), Value::Null).await;
        assert_eq!(st, StatusCode::BAD_REQUEST);
        let (st, _) = call(&app, "DELETE", &format!("/api/guilds/{gid}"), Some(&to), Value::Null).await;
        assert_eq!(st, StatusCode::OK);
    }

    #[tokio::test]
    async fn friends_blocks_dms_and_password_change() {
        let state = test_state().await;
        let app = router(state);
        let (ta, ida) = register(&app, "dm_alice").await;
        let (tb, idb) = register(&app, "dm_bob").await;

        // cannot DM before being friends
        let (st, _) = call(&app, "POST", &format!("/api/dms/{idb}/messages"), Some(&ta), json!({"content": "hi"})).await;
        assert_eq!(st, StatusCode::FORBIDDEN);

        // send & cancel outgoing friend request
        call(&app, "POST", "/api/friends", Some(&ta), json!({"username": "dm_bob"})).await;
        let (st, _) = call(&app, "DELETE", &format!("/api/friends/{idb}"), Some(&ta), Value::Null).await;
        assert_eq!(st, StatusCode::OK);

        // become friends -> DM send, edit, list, delete
        call(&app, "POST", "/api/friends", Some(&ta), json!({"username": "dm_bob"})).await;
        call(&app, "POST", &format!("/api/friends/{ida}/accept"), Some(&tb), Value::Null).await;
        let (st, dm) = call(&app, "POST", &format!("/api/dms/{idb}/messages"), Some(&ta), json!({"content": "hello bob"})).await;
        assert_eq!(st, StatusCode::OK);
        let dmid = dm["id"].as_str().unwrap().to_string();
        let (st, dm2) = call(&app, "PATCH", &format!("/api/dms/{idb}/messages/{dmid}"), Some(&ta), json!({"content": "hello bob!"})).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(dm2["content"], "hello bob!");
        let (st, hist) = call(&app, "GET", &format!("/api/dms/{ida}/messages"), Some(&tb), Value::Null).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(hist[0]["content"], "hello bob!");
        let (st, _) = call(&app, "DELETE", &format!("/api/dms/{idb}/messages/{dmid}"), Some(&ta), Value::Null).await;
        assert_eq!(st, StatusCode::OK);

        // block removes friendship and blocks future friend requests & DMs
        let (st, _) = call(&app, "POST", &format!("/api/blocks/{idb}"), Some(&ta), Value::Null).await;
        assert_eq!(st, StatusCode::OK);
        let (st, _) = call(&app, "POST", "/api/friends", Some(&tb), json!({"username": "dm_alice"})).await;
        assert_eq!(st, StatusCode::FORBIDDEN);
        let (st, _) = call(&app, "POST", &format!("/api/dms/{ida}/messages"), Some(&tb), json!({"content": "hey"})).await;
        assert_eq!(st, StatusCode::FORBIDDEN);
        let (st, _) = call(&app, "DELETE", &format!("/api/blocks/{idb}"), Some(&ta), Value::Null).await;
        assert_eq!(st, StatusCode::OK);

        // change password -> old fails, new works
        let (st, _) = call(&app, "POST", "/api/me/password", Some(&ta), json!({"current_password": "wrong", "new_password": "newpassword123"})).await;
        assert_eq!(st, StatusCode::FORBIDDEN);
        let (st, _) = call(&app, "POST", "/api/me/password", Some(&ta), json!({"current_password": "password123", "new_password": "newpassword123"})).await;
        assert_eq!(st, StatusCode::OK);
        let (st, _) = call(&app, "POST", "/api/auth/login", None, json!({"username": "dm_alice", "password": "newpassword123"})).await;
        assert_eq!(st, StatusCode::OK);
    }

    #[tokio::test]
    async fn attachments_upload_access_control_and_sanitization() {
        let state = test_state().await;
        let app = router(state);
        let (ta, _) = register(&app, "up_alice").await;
        let (tb, _) = register(&app, "up_bob").await;
        let (tc, _) = register(&app, "up_outsider").await;

        let (_, g) = call(&app, "POST", "/api/guilds", Some(&ta), json!({"name": "Files"})).await;
        let gid = g["id"].as_str().unwrap();
        call(&app, "POST", "/api/guilds/join", Some(&tb), json!({"code": g["invite_code"]})).await;
        let (_, chans) = call(&app, "GET", &format!("/api/guilds/{gid}/channels"), Some(&ta), Value::Null).await;
        let text = chans.as_array().unwrap().iter().find(|c| c["kind"] == "text").unwrap()["id"].as_str().unwrap().to_string();

        // Upload an SVG (should be downgraded to application/octet-stream to prevent stored XSS)
        let boundary = "----tiscordtest";
        let multipart_body = format!(
            "--{boundary}\r\nContent-Disposition: form-data; name=\"scope\"\r\n\r\nchannel\r\n\
             --{boundary}\r\nContent-Disposition: form-data; name=\"scope_id\"\r\n\r\n{text}\r\n\
             --{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"evil.svg\"\r\nContent-Type: image/svg+xml\r\n\r\n<svg onload=alert(1)/>\r\n\
             --{boundary}--\r\n"
        );
        let req = Request::builder()
            .method("POST")
            .uri("/api/uploads")
            .header("authorization", format!("Bearer {ta}"))
            .header("content-type", format!("multipart/form-data; boundary={boundary}"))
            .body(Body::from(multipart_body))
            .unwrap();
        let res = app.clone().oneshot(req).await.unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let up: Value = serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(up["mime"], "application/octet-stream");
        let aid = up["id"].as_str().unwrap().to_string();

        // Attach to message with empty caption
        let (st, msg) = call(&app, "POST", &format!("/api/channels/{text}/messages"), Some(&ta), json!({"attachment_id": aid})).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(msg["attachment"]["filename"], "evil.svg");

        // Guild member can download with nosniff; outsider gets 403
        let req_ok = Request::builder()
            .method("GET")
            .uri(format!("/api/uploads/{aid}"))
            .header("authorization", format!("Bearer {tb}"))
            .body(Body::empty())
            .unwrap();
        let res_ok = app.clone().oneshot(req_ok).await.unwrap();
        assert_eq!(res_ok.status(), StatusCode::OK);
        assert_eq!(res_ok.headers().get("x-content-type-options").unwrap(), "nosniff");

        let req_deny = Request::builder()
            .method("GET")
            .uri(format!("/api/uploads/{aid}"))
            .header("authorization", format!("Bearer {tc}"))
            .body(Body::empty())
            .unwrap();
        let res_deny = app.clone().oneshot(req_deny).await.unwrap();
        assert_eq!(res_deny.status(), StatusCode::FORBIDDEN);
    }

    #[tokio::test]
    async fn replies_reactions_search_and_user_profiles() {
        let state = test_state().await;
        let app = router(state);
        let (ta, ida) = register(&app, "prof_alice").await;
        let (tb, _) = register(&app, "prof_bob").await;

        let (_, g) = call(&app, "POST", "/api/guilds", Some(&ta), json!({"name": "Rich"})).await;
        let gid = g["id"].as_str().unwrap();
        call(&app, "POST", "/api/guilds/join", Some(&tb), json!({"code": g["invite_code"]})).await;
        let (_, chans) = call(&app, "GET", &format!("/api/guilds/{gid}/channels"), Some(&ta), Value::Null).await;
        let text = chans.as_array().unwrap().iter().find(|c| c["kind"] == "text").unwrap()["id"].as_str().unwrap().to_string();

        // Post original message & reply to it
        let (st, m1) = call(&app, "POST", &format!("/api/channels/{text}/messages"), Some(&ta), json!({"content": "100% Rust_test ready"})).await;
        assert_eq!(st, StatusCode::OK);
        let m1_id = m1["id"].as_str().unwrap().to_string();
        let (st, m2) = call(&app, "POST", &format!("/api/channels/{text}/messages"), Some(&tb), json!({"content": "looks awesome", "reply_to_id": m1_id})).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(m2["reply_to"]["id"], m1_id);
        assert_eq!(m2["reply_to"]["author"], "prof_alice");

        // Invalid reply_to_id is rejected
        let (st, _) = call(&app, "POST", &format!("/api/channels/{text}/messages"), Some(&tb), json!({"content": "bad", "reply_to_id": "nonexistent"})).await;
        assert_eq!(st, StatusCode::BAD_REQUEST);

        // Reactions: alice & bob react with 👍, then alice toggles off
        let (st, r1) = call(&app, "PUT", &format!("/api/channels/{text}/messages/{m1_id}/reactions"), Some(&ta), json!({"emoji": "👍"})).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(r1["added"], true);
        assert_eq!(r1["count"], 1);
        let (st, r2) = call(&app, "PUT", &format!("/api/channels/{text}/messages/{m1_id}/reactions"), Some(&tb), json!({"emoji": "👍"})).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(r2["count"], 2);
        let (st, r3) = call(&app, "PUT", &format!("/api/channels/{text}/messages/{m1_id}/reactions"), Some(&ta), json!({"emoji": "👍"})).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(r3["added"], false);
        assert_eq!(r3["count"], 1);

        // Search respects literal % and _ without wildcard blowup
        let (st, found) = call(&app, "GET", &format!("/api/channels/{text}/messages?q=100%25%20Rust_test"), Some(&ta), Value::Null).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(found.as_array().unwrap().len(), 1);
        assert_eq!(found[0]["id"], m1_id);
        assert_eq!(found[0]["reactions"][0]["emoji"], "👍");
        assert_eq!(found[0]["reactions"][0]["count"], 1);
        assert_eq!(found[0]["reactions"][0]["me"], false);

        // Profile custom status
        let (st, prof) = call(&app, "PATCH", "/api/me", Some(&ta), json!({"status_text": "Playing GTA Online"})).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(prof["status_text"], "Playing GTA Online");

        // Avatar upload rejects fake SVG and accepts real PNG header
        let boundary = "----avtest";
        let bad_body = format!(
            "--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"a.svg\"\r\nContent-Type: image/png\r\n\r\n<svg/>\r\n--{boundary}--\r\n"
        );
        let req_bad = Request::builder()
            .method("POST")
            .uri("/api/me/avatar")
            .header("authorization", format!("Bearer {ta}"))
            .header("content-type", format!("multipart/form-data; boundary={boundary}"))
            .body(Body::from(bad_body))
            .unwrap();
        assert_eq!(app.clone().oneshot(req_bad).await.unwrap().status(), StatusCode::BAD_REQUEST);

        let mut png_body = format!(
            "--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"a.png\"\r\nContent-Type: image/png\r\n\r\n"
        )
        .into_bytes();
        png_body.extend_from_slice(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 0]);
        png_body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());
        let req_ok = Request::builder()
            .method("POST")
            .uri("/api/me/avatar")
            .header("authorization", format!("Bearer {ta}"))
            .header("content-type", format!("multipart/form-data; boundary={boundary}"))
            .body(Body::from(png_body))
            .unwrap();
        assert_eq!(app.clone().oneshot(req_ok).await.unwrap().status(), StatusCode::OK);

        let req_get = Request::builder().method("GET").uri(format!("/api/users/{ida}/avatar")).body(Body::empty()).unwrap();
        let res_get = app.clone().oneshot(req_get).await.unwrap();
        assert_eq!(res_get.status(), StatusCode::OK);
        assert_eq!(res_get.headers().get("content-type").unwrap(), "image/png");

        let (st, _) = call(&app, "DELETE", "/api/me/avatar", Some(&ta), Value::Null).await;
        assert_eq!(st, StatusCode::OK);
        let req_gone = Request::builder().method("GET").uri(format!("/api/users/{ida}/avatar")).body(Body::empty()).unwrap();
        assert_eq!(app.clone().oneshot(req_gone).await.unwrap().status(), StatusCode::NOT_FOUND);
    }

    #[tokio::test]
    async fn games_catalog_activity_and_dm_calls() {
        let state = test_state().await;
        let hub = state.hub.clone();
        let app = router(state.clone());
        let (ta, ida) = register(&app, "gamer_a").await;
        let (tb, idb) = register(&app, "gamer_b").await;

        // Server-stored games catalog & SVG logo
        let (st, list) = call(&app, "GET", "/api/games", Some(&ta), Value::Null).await;
        assert_eq!(st, StatusCode::OK);
        let arr = list.as_array().unwrap();
        assert!(arr.len() >= 25);
        assert!(arr.iter().any(|g| g["id"] == "cs2" && g["name"] == "Counter-Strike 2"));
        let req_ico = Request::builder().method("GET").uri("/api/games/cs2/icon").body(Body::empty()).unwrap();
        let res_ico = app.clone().oneshot(req_ico).await.unwrap();
        assert_eq!(res_ico.status(), StatusCode::OK);
        assert_eq!(res_ico.headers().get("content-type").unwrap(), "image/svg+xml; charset=utf-8");

        // Become friends & come online
        call(&app, "POST", "/api/friends", Some(&ta), json!({"username": "gamer_b"})).await;
        call(&app, "POST", &format!("/api/friends/{ida}/accept"), Some(&tb), Value::Null).await;
        let _wsa = hub.register(&ida).await;
        let mut wsb = hub.register(&idb).await;

        // Game activity broadcast via WebSocket
        api::handle_client_msg(&state, &ida, 1, &json!({"t": "activity.update", "d": {"game_id": "valorant"}}).to_string()).await;
        let evt: Value = serde_json::from_str(&wsb.recv().await.unwrap()).unwrap();
        assert_eq!(evt["t"], "activity.update");
        assert_eq!(evt["d"]["activity"]["game_id"], "valorant");
        assert_eq!(evt["d"]["activity"]["name"], "VALORANT");
        let (_, friends) = call(&app, "GET", "/api/friends", Some(&tb), Value::Null).await;
        assert_eq!(friends["friends"][0]["activity"]["game_id"], "valorant");

        // 1-on-1 DM Call lifecycle: start -> token blocked while ringing -> accept -> token works -> end
        let (st, c) = call(&app, "POST", "/api/calls", Some(&ta), json!({"peer_id": idb, "video": true})).await;
        assert_eq!(st, StatusCode::OK, "{c}");
        let cid = c["id"].as_str().unwrap().to_string();
        let incoming: Value = serde_json::from_str(&wsb.recv().await.unwrap()).unwrap();
        assert_eq!(incoming["t"], "call.incoming");
        assert_eq!(incoming["d"]["id"], cid);
        assert_eq!(incoming["d"]["video"], true);

        let (st, _) = call(&app, "POST", &format!("/api/calls/{cid}/token"), Some(&ta), Value::Null).await;
        assert_eq!(st, StatusCode::CONFLICT);
        let (st, _) = call(&app, "POST", &format!("/api/calls/{cid}/respond"), Some(&ta), json!({"accept": true})).await;
        assert_eq!(st, StatusCode::FORBIDDEN);
        let (st, _) = call(&app, "POST", &format!("/api/calls/{cid}/respond"), Some(&tb), json!({"accept": true})).await;
        assert_eq!(st, StatusCode::OK);
        let (st, tok) = call(&app, "POST", &format!("/api/calls/{cid}/token"), Some(&ta), Value::Null).await;
        assert_eq!(st, StatusCode::OK);
        assert!(tok["token"].as_str().unwrap().split('.').count() == 3);
        let (st, _) = call(&app, "POST", &format!("/api/calls/{cid}/end"), Some(&tb), Value::Null).await;
        assert_eq!(st, StatusCode::OK);
        let (st, _) = call(&app, "POST", &format!("/api/calls/{cid}/token"), Some(&ta), Value::Null).await;
        assert_eq!(st, StatusCode::CONFLICT);
    }

    #[tokio::test]
    async fn custom_roles_permissions_and_voice_moderation() {
        let state = test_state().await;
        let hub = state.hub.clone();
        let app = router(state.clone());
        let (to, ido) = register(&app, "rb_owner").await;
        let (tm, idm) = register(&app, "rb_mod").await;
        let (tu, idu) = register(&app, "rb_user").await;

        let (_, g) = call(&app, "POST", "/api/guilds", Some(&to), json!({"name": "RBAC Guild"})).await;
        let gid = g["id"].as_str().unwrap().to_string();
        let code = g["invite_code"].as_str().unwrap().to_string();
        call(&app, "POST", "/api/guilds/join", Some(&tm), json!({"code": code})).await;
        call(&app, "POST", "/api/guilds/join", Some(&tu), json!({"code": code})).await;

        let (_, chans) = call(&app, "GET", &format!("/api/guilds/{gid}/channels"), Some(&to), Value::Null).await;
        let text = chans.as_array().unwrap().iter().find(|c| c["kind"] == "text").unwrap()["id"].as_str().unwrap().to_string();
        let voice1 = chans.as_array().unwrap().iter().find(|c| c["kind"] == "voice").unwrap()["id"].as_str().unwrap().to_string();
        let (_, v2) = call(&app, "POST", &format!("/api/guilds/{gid}/channels"), Some(&to), json!({"name": "AFK", "kind": "voice"})).await;
        let voice2 = v2["id"].as_str().unwrap().to_string();

        // Default roles seeded (@everyone + Moderator)
        let (st, rlist) = call(&app, "GET", &format!("/api/guilds/{gid}/roles"), Some(&to), Value::Null).await;
        assert_eq!(st, StatusCode::OK);
        let roles_arr = rlist.as_array().unwrap();
        let everyone = roles_arr.iter().find(|r| r["is_default"] == true).unwrap();
        let everyone_id = everyone["id"].as_str().unwrap().to_string();
        assert_eq!(
            call(&app, "DELETE", &format!("/api/guilds/{gid}/roles/{everyone_id}"), Some(&to), Value::Null).await.0,
            StatusCode::BAD_REQUEST
        );

        // Create custom "Voice Mod" role with VOICE_MUTE_MEMBERS | VOICE_DEAFEN_MEMBERS | VOICE_MOVE_MEMBERS
        let vm_perms = roles::PERM_VOICE_MUTE_MEMBERS | roles::PERM_VOICE_DEAFEN_MEMBERS | roles::PERM_VOICE_MOVE_MEMBERS;
        let (st, custom_role) = call(
            &app,
            "POST",
            &format!("/api/guilds/{gid}/roles"),
            Some(&to),
            json!({"name": "Voice Mod", "color": "#f0b232", "permissions": vm_perms}),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "{custom_role}");
        let vmid = custom_role["id"].as_str().unwrap().to_string();

        // Assign Voice Mod to rb_mod -> can server-mute/deafen/move rb_user, cannot create channels or moderate owner
        let (st, _) = call(&app, "PUT", &format!("/api/guilds/{gid}/members/{idm}/roles"), Some(&to), json!({"role_ids": [vmid]})).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(
            call(&app, "POST", &format!("/api/guilds/{gid}/channels"), Some(&tm), json!({"name": "nope", "kind": "text"})).await.0,
            StatusCode::FORBIDDEN
        );
        assert_eq!(
            call(&app, "POST", &format!("/api/guilds/{gid}/voice/{ido}"), Some(&tm), json!({"server_muted": true})).await.0,
            StatusCode::FORBIDDEN
        );

        // rb_user joins voice, then rb_mod server-mutes, server-deafens, moves, and disconnects rb_user
        let mut wsu = hub.register(&idu).await;
        api::handle_client_msg(&state, &idu, 1, &json!({"t": "voice.join", "d": {"channel_id": voice1}}).to_string()).await;
        while wsu.try_recv().is_ok() {}

        let (st, res) = call(&app, "POST", &format!("/api/guilds/{gid}/voice/{idu}"), Some(&tm), json!({"server_muted": true, "server_deafened": true})).await;
        assert_eq!(st, StatusCode::OK, "{res}");
        assert_eq!(res["server_muted"], true);
        assert_eq!(res["server_deafened"], true);

        let (_, tok) = call(&app, "POST", &format!("/api/channels/{voice1}/voice-token"), Some(&tu), Value::Null).await;
        assert_eq!(tok["server_muted"], true);
        assert_eq!(tok["server_deafened"], true);

        // Move to AFK voice channel
        let (st, moved) = call(&app, "POST", &format!("/api/guilds/{gid}/voice/{idu}"), Some(&tm), json!({"move_channel_id": voice2})).await;
        assert_eq!(st, StatusCode::OK, "{moved}");
        assert_eq!(moved["moved_to"], voice2);

        // Disconnect from voice
        let (st, _) = call(&app, "POST", &format!("/api/guilds/{gid}/voice/{idu}"), Some(&tm), json!({"disconnect": true})).await;
        assert_eq!(st, StatusCode::OK);
        let (_, snap) = call(&app, "GET", &format!("/api/guilds/{gid}/voice"), Some(&to), Value::Null).await;
        assert_eq!(snap.as_array().unwrap().len(), 0);

        // Strip SEND_MESSAGES from @everyone -> rb_user can still READ channel, cannot SEND message
        let (st, _) = call(
            &app,
            "PATCH",
            &format!("/api/guilds/{gid}/roles/{everyone_id}"),
            Some(&to),
            json!({"permissions": roles::PERM_VOICE_CONNECT | roles::PERM_VIEW_CHANNEL}),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(
            call(&app, "POST", &format!("/api/channels/{text}/messages"), Some(&tu), json!({"content": "blocked"})).await.0,
            StatusCode::FORBIDDEN
        );
        assert_eq!(
            call(&app, "GET", &format!("/api/channels/{text}/messages"), Some(&tu), Value::Null).await.0,
            StatusCode::OK
        );
    }

    #[tokio::test]
    async fn community_suite_features_end_to_end() {
        let state = test_state().await;
        let hub = state.hub.clone();
        let app = router(state.clone());
        let (to, _ido) = register(&app, "suite_owner").await;
        let (tu, idu) = register(&app, "suite_member").await;
        let (tb, idb) = register(&app, "suite_banned").await;

        let (_, g) = call(&app, "POST", "/api/guilds", Some(&to), json!({"name": "ProGuild"})).await;
        let gid = g["id"].as_str().unwrap().to_string();

        // 1. Managed invite link with max_uses=1 -> suite_member joins, suite_banned fails max_uses
        let (st, inv) = call(
            &app,
            "POST",
            &format!("/api/guilds/{gid}/invites"),
            Some(&to),
            json!({"max_uses": 1, "expires_in_secs": 3600}),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "{inv}");
        let mcode = inv["code"].as_str().unwrap().to_string();
        assert_eq!(call(&app, "POST", "/api/guilds/join", Some(&tu), json!({"code": mcode})).await.0, StatusCode::OK);
        assert_eq!(call(&app, "POST", "/api/guilds/join", Some(&tb), json!({"code": mcode})).await.0, StatusCode::BAD_REQUEST);

        // Ban + List Bans + Unban flow
        let base_code = g["invite_code"].as_str().unwrap().to_string();
        call(&app, "POST", "/api/guilds/join", Some(&tb), json!({"code": base_code})).await;
        assert_eq!(call(&app, "DELETE", &format!("/api/guilds/{gid}/members/{idb}?ban=true"), Some(&to), Value::Null).await.0, StatusCode::OK);
        let (st, bans) = call(&app, "GET", &format!("/api/guilds/{gid}/bans"), Some(&to), Value::Null).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(bans.as_array().unwrap().len(), 1);
        assert_eq!(call(&app, "DELETE", &format!("/api/guilds/{gid}/bans/{idb}"), Some(&to), Value::Null).await.0, StatusCode::OK);

        // 2. Categories + per-channel overrides (private VIP channel hidden from @everyone)
        let (st, cat) = call(&app, "POST", &format!("/api/guilds/{gid}/categories"), Some(&to), json!({"name": "Staff Only"})).await;
        assert_eq!(st, StatusCode::OK, "{cat}");
        let cat_id = cat["id"].as_str().unwrap().to_string();
        let (st, secret_ch) = call(
            &app,
            "POST",
            &format!("/api/guilds/{gid}/channels"),
            Some(&to),
            json!({"name": "secret", "kind": "text", "category_id": cat_id}),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "{secret_ch}");
        let secret_id = secret_ch["id"].as_str().unwrap().to_string();

        let (_, roles_val) = call(&app, "GET", &format!("/api/guilds/{gid}/roles"), Some(&to), Value::Null).await;
        let everyone_id = roles_val.as_array().unwrap().iter().find(|r| r["is_default"] == true).unwrap()["id"].as_str().unwrap().to_string();

        let (st, _) = call(
            &app,
            "PUT",
            &format!("/api/guilds/{gid}/channels/{secret_id}/overrides/{everyone_id}"),
            Some(&to),
            json!({"allow_perms": 0, "deny_perms": roles::PERM_VIEW_CHANNEL}),
        )
        .await;
        assert_eq!(st, StatusCode::OK);

        // suite_member cannot see or read #secret
        let (_, mem_chans) = call(&app, "GET", &format!("/api/guilds/{gid}/channels"), Some(&tu), Value::Null).await;
        assert!(!mem_chans.as_array().unwrap().iter().any(|c| c["id"] == secret_id));
        assert_eq!(call(&app, "GET", &format!("/api/channels/{secret_id}/messages"), Some(&tu), Value::Null).await.0, StatusCode::FORBIDDEN);

        // 3. Voice channel settings: password, user_limit, bitrate + AFK channel
        let (st, vch) = call(
            &app,
            "POST",
            &format!("/api/guilds/{gid}/channels"),
            Some(&to),
            json!({"name": "VIP Voice", "kind": "voice", "user_limit": 1, "bitrate": 128000, "password": "secret42"}),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "{vch}");
        let vid = vch["id"].as_str().unwrap().to_string();
        assert_eq!(vch["has_password"], true);
        assert_eq!(vch["bitrate"], 128000);
        assert_eq!(vch["user_limit"], 1);
        // Wrong/missing password rejected for non-admin; correct password succeeds
        assert_eq!(call(&app, "POST", &format!("/api/channels/{vid}/voice-token"), Some(&tu), json!({"password": "wrong"})).await.0, StatusCode::FORBIDDEN);
        let (st, tok) = call(&app, "POST", &format!("/api/channels/{vid}/voice-token"), Some(&tu), json!({"password": "secret42"})).await;
        assert_eq!(st, StatusCode::OK, "{tok}");
        assert_eq!(tok["bitrate"], 128000);

        // Guild AFK setting
        let (st, gupd) = call(&app, "PATCH", &format!("/api/guilds/{gid}"), Some(&to), json!({"afk_channel_id": vid, "afk_timeout_secs": 120})).await;
        assert_eq!(st, StatusCode::OK, "{gupd}");
        assert_eq!(gupd["afk_channel_id"], vid);
        assert_eq!(gupd["afk_timeout_secs"], 120);

        // 4. Member Timeout blocks messaging
        let general = mem_chans.as_array().unwrap().iter().find(|c| c["kind"] == "text").unwrap()["id"].as_str().unwrap().to_string();
        let (st, _) = call(&app, "PUT", &format!("/api/guilds/{gid}/members/{idu}/timeout"), Some(&to), json!({"duration_secs": 300})).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(call(&app, "POST", &format!("/api/channels/{general}/messages"), Some(&tu), json!({"content": "muted!"})).await.0, StatusCode::FORBIDDEN);
        // Clear timeout -> messaging works again
        assert_eq!(call(&app, "PUT", &format!("/api/guilds/{gid}/members/{idu}/timeout"), Some(&to), json!({"duration_secs": 0})).await.0, StatusCode::OK);
        let (st, m) = call(&app, "POST", &format!("/api/channels/{general}/messages"), Some(&tu), json!({"content": "hello world"})).await;
        assert_eq!(st, StatusCode::OK, "{m}");
        let mid = m["id"].as_str().unwrap().to_string();

        // 5. Pinned messages & Threads
        assert_eq!(call(&app, "PUT", &format!("/api/channels/{general}/pins/{mid}"), Some(&to), Value::Null).await.0, StatusCode::OK);
        let (st, pins) = call(&app, "GET", &format!("/api/channels/{general}/pins"), Some(&tu), Value::Null).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(pins.as_array().unwrap().len(), 1);

        let (st, thread) = call(&app, "POST", &format!("/api/channels/{general}/messages/{mid}/thread"), Some(&tu), json!({"name": "Discussion"})).await;
        assert_eq!(st, StatusCode::OK, "{thread}");
        let tid = thread["id"].as_str().unwrap().to_string();
        let (st, tmsg) = call(&app, "POST", &format!("/api/threads/{tid}/messages"), Some(&to), json!({"content": "Inside thread!"})).await;
        assert_eq!(st, StatusCode::OK, "{tmsg}");
        let (_, tlist) = call(&app, "GET", &format!("/api/threads/{tid}/messages"), Some(&tu), Value::Null).await;
        assert_eq!(tlist.as_array().unwrap().len(), 1);

        // 6. Presence status (DND / Invisible)
        let (st, me_upd) = call(&app, "PATCH", "/api/me", Some(&tu), json!({"presence_status": "invisible"})).await;
        assert_eq!(st, StatusCode::OK, "{me_upd}");
        assert_eq!(me_upd["presence_status"], "invisible");
        let mut wsu = hub.register(&idu).await;
        hub.set_presence_pref(&idu, "invisible").await;
        let (_, mems) = call(&app, "GET", &format!("/api/guilds/{gid}/members"), Some(&to), Value::Null).await;
        let mem_u = mems.as_array().unwrap().iter().find(|x| x["id"] == idu).unwrap();
        assert_eq!(mem_u["online"], false);
        assert_eq!(mem_u["presence_status"], "offline");

        // 7. TeamSpeak Poke & Soundboard & Whisper Lists
        let (st, _) = call(&app, "POST", &format!("/api/poke/{idu}"), Some(&to), json!({"message": "Jump in!", "guild_id": gid})).await;
        assert_eq!(st, StatusCode::OK);
        let mut saw_poke = false;
        while let Ok(raw) = wsu.try_recv() {
            if raw.contains("\"user.poke\"") && raw.contains("Jump in!") {
                saw_poke = true;
            }
        }
        assert!(saw_poke, "expected user.poke event");

        // Join voice and play built-in soundboard clip + start/stop whisper
        api::handle_client_msg(&state, &idu, 2, &json!({"t": "voice.join", "d": {"channel_id": vid}}).to_string()).await;
        let (st, sounds) = call(&app, "GET", &format!("/api/guilds/{gid}/soundboard"), Some(&tu), Value::Null).await;
        assert_eq!(st, StatusCode::OK);
        assert!(sounds.as_array().unwrap().len() >= 6);
        let (st, _) = call(&app, "POST", &format!("/api/guilds/{gid}/soundboard/play"), Some(&tu), json!({"sound_id": "builtin:airhorn"})).await;
        assert_eq!(st, StatusCode::OK);

        let (st, wh) = call(
            &app,
            "POST",
            &format!("/api/guilds/{gid}/voice/whisper/start"),
            Some(&to),
            json!({"target_channel_ids": [vid]}),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "{wh}");
        assert_eq!(wh["recipient_count"], 1);
        assert_eq!(call(&app, "POST", &format!("/api/guilds/{gid}/voice/whisper/stop"), Some(&to), Value::Null).await.0, StatusCode::OK);

        // 8. Audit Log captured our server actions
        let (st, logs) = call(&app, "GET", &format!("/api/guilds/{gid}/audit-logs"), Some(&to), Value::Null).await;
        assert_eq!(st, StatusCode::OK);
        assert!(logs.as_array().unwrap().len() >= 5);
    }

    #[tokio::test]
    async fn server_pro_suite_end_to_end() {
        let state = test_state().await;
        let app = router(state);
        let (to, _ido) = register(&app, "pro_owner").await;
        let (tu, idu) = register(&app, "pro_member").await;

        let (_, g) = call(&app, "POST", "/api/guilds", Some(&to), json!({"name": "AlphaHQ"})).await;
        let gid = g["id"].as_str().unwrap().to_string();
        let invite = g["invite_code"].as_str().unwrap().to_string();
        assert_eq!(call(&app, "POST", "/api/guilds/join", Some(&tu), json!({"code": invite})).await.0, StatusCode::OK);

        // 1. Server description + User bio
        let (st, gupd) = call(&app, "PATCH", &format!("/api/guilds/{gid}"), Some(&to), json!({"description": "Competitive gaming hub"})).await;
        assert_eq!(st, StatusCode::OK, "{gupd}");
        assert_eq!(gupd["description"], "Competitive gaming hub");

        let (st, me_upd) = call(&app, "PATCH", "/api/me", Some(&tu), json!({"bio": "FPS player & Rust fan"})).await;
        assert_eq!(st, StatusCode::OK, "{me_upd}");
        assert_eq!(me_upd["bio"], "FPS player & Rust fan");

        // 2. Role Hoist & Role Icon
        let (st, role) = call(
            &app,
            "POST",
            &format!("/api/guilds/{gid}/roles"),
            Some(&to),
            json!({"name": "VIP", "color": "#f1c40f", "permissions": 0, "hoist": true, "icon": "👑"}),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "{role}");
        assert_eq!(role["hoist"], true);
        assert_eq!(role["icon"], "👑");
        let rid = role["id"].as_str().unwrap().to_string();

        assert_eq!(
            call(&app, "PUT", &format!("/api/guilds/{gid}/members/{idu}/roles"), Some(&to), json!({"role_ids": [rid]})).await.0,
            StatusCode::OK
        );
        let (_, mems) = call(&app, "GET", &format!("/api/guilds/{gid}/members"), Some(&to), Value::Null).await;
        let mem_u = mems.as_array().unwrap().iter().find(|x| x["id"] == idu).unwrap();
        assert_eq!(mem_u["bio"], "FPS player & Rust fan");
        assert!(mem_u["joined_at"].as_i64().unwrap() > 0);
        assert_eq!(mem_u["roles"][0]["hoist"], true);
        assert_eq!(mem_u["roles"][0]["icon"], "👑");

        // 3. Channel Slowmode (enforcement for normal member, bypass for owner)
        let (_, chans) = call(&app, "GET", &format!("/api/guilds/{gid}/channels"), Some(&to), Value::Null).await;
        let general = chans.as_array().unwrap().iter().find(|c| c["kind"] == "text").unwrap()["id"].as_str().unwrap().to_string();
        let (st, ch_upd) = call(&app, "PATCH", &format!("/api/guilds/{gid}/channels/{general}"), Some(&to), json!({"slowmode_secs": 30})).await;
        assert_eq!(st, StatusCode::OK, "{ch_upd}");
        assert_eq!(ch_upd["slowmode_secs"], 30);

        assert_eq!(call(&app, "POST", &format!("/api/channels/{general}/messages"), Some(&tu), json!({"content": "first"})).await.0, StatusCode::OK);
        assert_eq!(call(&app, "POST", &format!("/api/channels/{general}/messages"), Some(&tu), json!({"content": "too fast"})).await.0, StatusCode::BAD_REQUEST);
        // Owner bypasses slowmode
        assert_eq!(call(&app, "POST", &format!("/api/channels/{general}/messages"), Some(&to), json!({"content": "mod 1"})).await.0, StatusCode::OK);
        assert_eq!(call(&app, "POST", &format!("/api/channels/{general}/messages"), Some(&to), json!({"content": "mod 2"})).await.0, StatusCode::OK);
        // Disable slowmode before AutoMod test
        assert_eq!(call(&app, "PATCH", &format!("/api/guilds/{gid}/channels/{general}"), Some(&to), json!({"slowmode_secs": 0})).await.0, StatusCode::OK);

        // 4. AutoMod (word filter, link blocker, max mentions, and timeout action)
        let (st, am) = call(
            &app,
            "PUT",
            &format!("/api/guilds/{gid}/automod"),
            Some(&to),
            json!({
                "enabled": true,
                "blocked_words": ["scamcoin"],
                "block_links": true,
                "max_mentions": 2,
                "action": "block",
                "timeout_secs": 120
            }),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "{am}");
        assert_eq!(call(&app, "POST", &format!("/api/channels/{general}/messages"), Some(&tu), json!({"content": "buy ScamCoin now"})).await.0, StatusCode::FORBIDDEN);
        assert_eq!(call(&app, "POST", &format!("/api/channels/{general}/messages"), Some(&tu), json!({"content": "visit evil.com now"})).await.0, StatusCode::FORBIDDEN);
        assert_eq!(call(&app, "POST", &format!("/api/channels/{general}/messages"), Some(&tu), json!({"content": "@aaa @bbb @ccc hi"})).await.0, StatusCode::FORBIDDEN);
        // Clean message allowed; owner bypasses word filter
        assert_eq!(call(&app, "POST", &format!("/api/channels/{general}/messages"), Some(&tu), json!({"content": "hello friends"})).await.0, StatusCode::OK);
        assert_eq!(call(&app, "POST", &format!("/api/channels/{general}/messages"), Some(&to), json!({"content": "owner scamcoin ok"})).await.0, StatusCode::OK);

        // Switch AutoMod action to timeout -> triggers automatic timeout
        assert_eq!(
            call(
                &app,
                "PUT",
                &format!("/api/guilds/{gid}/automod"),
                Some(&to),
                json!({"enabled": true, "blocked_words": ["spam"], "block_links": false, "max_mentions": 0, "action": "timeout", "timeout_secs": 120}),
            )
            .await
            .0,
            StatusCode::OK
        );
        assert_eq!(call(&app, "POST", &format!("/api/channels/{general}/messages"), Some(&tu), json!({"content": "spam alert"})).await.0, StatusCode::FORBIDDEN);
        // Now even clean message is blocked due to active timeout
        assert_eq!(call(&app, "POST", &format!("/api/channels/{general}/messages"), Some(&tu), json!({"content": "clean msg"})).await.0, StatusCode::FORBIDDEN);

        // 5. Ban with reason & delete_message_secs cleanup
        let (st, ban_res) = call(
            &app,
            "DELETE",
            &format!("/api/guilds/{gid}/members/{idu}?ban=true&reason=Spamming+chat&delete_message_secs=3600"),
            Some(&to),
            Value::Null,
        )
        .await;
        assert_eq!(st, StatusCode::OK, "{ban_res}");
        assert_eq!(ban_res["deleted_messages"], 2); // "first" and "hello friends"
        let (st, bans) = call(&app, "GET", &format!("/api/guilds/{gid}/bans"), Some(&to), Value::Null).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(bans[0]["reason"], "Spamming chat");
        assert_eq!(bans[0]["banned_by_name"], "pro_owner");

        // 6. Server Templates (create, preview, apply -> clones category, channel with slowmode, and hoisted role)
        let (_, cat) = call(&app, "POST", &format!("/api/guilds/{gid}/categories"), Some(&to), json!({"name": "Esports"})).await;
        let cat_id = cat["id"].as_str().unwrap().to_string();
        let _ = call(
            &app,
            "POST",
            &format!("/api/guilds/{gid}/channels"),
            Some(&to),
            json!({"name": "scrims", "kind": "text", "category_id": cat_id, "slowmode_secs": 15}),
        )
        .await;

        let (st, tpl) = call(
            &app,
            "POST",
            &format!("/api/guilds/{gid}/templates"),
            Some(&to),
            json!({"name": "Gaming Squad", "description": "Ready-to-play layout"}),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "{tpl}");
        let code = tpl["code"].as_str().unwrap().to_string();
        assert_eq!(tpl["summary"]["categories"], 1);
        assert!(tpl["summary"]["channels"].as_i64().unwrap() >= 3);

        let (st, prev) = call(&app, "GET", &format!("/api/templates/{code}"), Some(&tu), Value::Null).await;
        assert_eq!(st, StatusCode::OK, "{prev}");
        assert_eq!(prev["name"], "Gaming Squad");

        let (st, cloned) = call(&app, "POST", &format!("/api/templates/{code}/apply"), Some(&to), json!({"name": "ClonedHQ"})).await;
        assert_eq!(st, StatusCode::OK, "{cloned}");
        let cid = cloned["id"].as_str().unwrap().to_string();
        let (_, cloned_cats) = call(&app, "GET", &format!("/api/guilds/{cid}/categories"), Some(&to), Value::Null).await;
        assert_eq!(cloned_cats[0]["name"], "Esports");
        let (_, cloned_chans) = call(&app, "GET", &format!("/api/guilds/{cid}/channels"), Some(&to), Value::Null).await;
        let scrim = cloned_chans.as_array().unwrap().iter().find(|c| c["name"] == "scrims").unwrap();
        assert_eq!(scrim["slowmode_secs"], 15);
        let (_, cloned_roles) = call(&app, "GET", &format!("/api/guilds/{cid}/roles"), Some(&to), Value::Null).await;
        let vip = cloned_roles.as_array().unwrap().iter().find(|r| r["name"] == "VIP").unwrap();
        assert_eq!(vip["hoist"], true);
        assert_eq!(vip["icon"], "👑");
    }

    #[tokio::test]
    async fn governance_quotas_and_security_hardening() {
        let state = test_state().await;
        let app = router(state);
        let (t_admin, _id_admin) = register(&app, "hub_admin").await;
        let (t_mem, id_mem) = register(&app, "hub_member").await;
        let (t_mod, id_mod) = register(&app, "hub_helper").await;

        // 1. First server becomes Primary Hub Server
        let (st, main_g) = call(&app, "POST", "/api/guilds", Some(&t_admin), json!({"name": "MainHub"})).await;
        assert_eq!(st, StatusCode::OK, "{main_g}");
        assert_eq!(main_g["is_primary"], true);
        let main_id = main_g["id"].as_str().unwrap().to_string();
        let main_inv = main_g["invite_code"].as_str().unwrap().to_string();

        // Regular user cannot create servers before joining or with default @everyone quota (0)
        assert_eq!(call(&app, "POST", "/api/guilds", Some(&t_mem), json!({"name": "Spam1"})).await.0, StatusCode::FORBIDDEN);
        assert_eq!(call(&app, "POST", "/api/guilds/join", Some(&t_mem), json!({"code": main_inv})).await.0, StatusCode::OK);
        assert_eq!(call(&app, "POST", "/api/guilds/join", Some(&t_mod), json!({"code": main_inv})).await.0, StatusCode::OK);
        assert_eq!(call(&app, "POST", "/api/guilds", Some(&t_mem), json!({"name": "Spam2"})).await.0, StatusCode::FORBIDDEN);

        // Regular member without PERM_CREATE_INVITES gets invite_code redacted in list_guilds
        let (_, mem_guilds) = call(&app, "GET", "/api/guilds", Some(&t_mem), Value::Null).await;
        assert_eq!(mem_guilds[0]["invite_code"], "");

        // Admin grants a role with max_owned_servers = 2 inside MainHub
        let (st, creator_role) = call(
            &app,
            "POST",
            &format!("/api/guilds/{main_id}/roles"),
            Some(&t_admin),
            json!({"name": "Creator", "color": "#23a55a", "permissions": 0, "position": 20, "max_owned_servers": 2}),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "{creator_role}");
        assert_eq!(creator_role["max_owned_servers"], 2);
        let creator_rid = creator_role["id"].as_str().unwrap().to_string();
        assert_eq!(
            call(&app, "PUT", &format!("/api/guilds/{main_id}/members/{id_mem}/roles"), Some(&t_admin), json!({"role_ids": [creator_rid]})).await.0,
            StatusCode::OK
        );

        let (st, pol) = call(&app, "GET", "/api/instance/policy", Some(&t_mem), Value::Null).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(pol["quota"]["max_owned_servers"], 2);
        assert_eq!(pol["quota"]["can_create_servers"], true);

        // Member can create 2 servers, 3rd is blocked
        let (st, s1) = call(&app, "POST", "/api/guilds", Some(&t_mem), json!({"name": "Sub1"})).await;
        assert_eq!(st, StatusCode::OK, "{s1}");
        assert_eq!(s1["is_primary"], false);
        let s1_id = s1["id"].as_str().unwrap().to_string();
        let s1_inv = s1["invite_code"].as_str().unwrap().to_string();
        assert_eq!(call(&app, "POST", "/api/guilds", Some(&t_mem), json!({"name": "Sub2"})).await.0, StatusCode::OK);
        assert_eq!(call(&app, "POST", "/api/guilds", Some(&t_mem), json!({"name": "Sub3"})).await.0, StatusCode::FORBIDDEN);

        // Non-primary server owner CANNOT configure max_owned_servers on their server's roles
        assert_eq!(
            call(&app, "POST", &format!("/api/guilds/{s1_id}/roles"), Some(&t_mem), json!({"name": "Sneaky", "max_owned_servers": 99})).await.0,
            StatusCode::FORBIDDEN
        );

        // 2. Privilege Escalation Prevention in Roles
        let (_, helper_role) = call(
            &app,
            "POST",
            &format!("/api/guilds/{main_id}/roles"),
            Some(&t_admin),
            json!({"name": "JuniorMod", "permissions": roles::PERM_MANAGE_ROLES, "position": 5}),
        )
        .await;
        let helper_rid = helper_role["id"].as_str().unwrap().to_string();
        call(&app, "PUT", &format!("/api/guilds/{main_id}/members/{id_mod}/roles"), Some(&t_admin), json!({"role_ids": [helper_rid]})).await;

        // JuniorMod cannot grant PERM_ADMINISTRATOR (does not hold it)
        assert_eq!(
            call(&app, "POST", &format!("/api/guilds/{main_id}/roles"), Some(&t_mod), json!({"name": "Escalate", "permissions": roles::PERM_ADMINISTRATOR, "position": 2})).await.0,
            StatusCode::FORBIDDEN
        );
        // JuniorMod cannot delete higher-ranked Creator role (pos 20 > pos 5)
        assert_eq!(
            call(&app, "DELETE", &format!("/api/guilds/{main_id}/roles/{creator_rid}"), Some(&t_mod), Value::Null).await.0,
            StatusCode::FORBIDDEN
        );

        // 3. @everyone mention guard + verification_level + invites_paused
        let (_, chans) = call(&app, "GET", &format!("/api/guilds/{main_id}/channels"), Some(&t_admin), Value::Null).await;
        let general = chans.as_array().unwrap().iter().find(|c| c["kind"] == "text").unwrap()["id"].as_str().unwrap().to_string();
        assert_eq!(
            call(&app, "POST", &format!("/api/channels/{general}/messages"), Some(&t_mem), json!({"content": "@everyone wake up"})).await.0,
            StatusCode::FORBIDDEN
        );
        assert_eq!(
            call(&app, "POST", &format!("/api/channels/{general}/messages"), Some(&t_admin), json!({"content": "@everyone announcement"})).await.0,
            StatusCode::OK
        );

        // Verification level 1 blocks brand-new accounts from chatting; owner bypasses
        assert_eq!(
            call(&app, "PATCH", &format!("/api/guilds/{main_id}"), Some(&t_admin), json!({"verification_level": 1, "invites_paused": true})).await.0,
            StatusCode::OK
        );
        assert_eq!(
            call(&app, "POST", &format!("/api/channels/{general}/messages"), Some(&t_mem), json!({"content": "too new"})).await.0,
            StatusCode::FORBIDDEN
        );
        assert_eq!(
            call(&app, "POST", &format!("/api/channels/{general}/messages"), Some(&t_admin), json!({"content": "admin ok"})).await.0,
            StatusCode::OK
        );

        // Paused invites block new joiner
        let (t_new, _) = register(&app, "latecomer").await;
        assert_eq!(call(&app, "POST", "/api/guilds/join", Some(&t_new), json!({"code": main_inv})).await.0, StatusCode::FORBIDDEN);

        // 4. Instance Policy: Closed Registration & Auto-Join Primary
        assert_eq!(
            call(&app, "PUT", "/api/instance/policy", Some(&t_mem), json!({"registration_mode": "closed"})).await.0,
            StatusCode::FORBIDDEN
        );
        assert_eq!(
            call(&app, "PUT", "/api/instance/policy", Some(&t_admin), json!({"registration_mode": "closed"})).await.0,
            StatusCode::OK
        );
        let (st, _) = call(&app, "POST", "/api/auth/register", None, json!({"username": "blocked_reg", "password": "password123"})).await;
        assert_eq!(st, StatusCode::FORBIDDEN);

        // Re-open with auto_join_primary = true -> new user automatically joins MainHub!
        assert_eq!(
            call(&app, "PUT", "/api/instance/policy", Some(&t_admin), json!({"registration_mode": "open", "auto_join_primary": true})).await.0,
            StatusCode::OK
        );
        let (t_auto, _) = register(&app, "auto_joined_user").await;
        let (_, auto_gs) = call(&app, "GET", "/api/guilds", Some(&t_auto), Value::Null).await;
        assert!(auto_gs.as_array().unwrap().iter().any(|g| g["id"] == main_id));

        // 5. Ownership Transfer (requires owner password)
        call(&app, "POST", "/api/guilds/join", Some(&t_mod), json!({"code": s1_inv})).await;
        assert_eq!(
            call(&app, "POST", &format!("/api/guilds/{s1_id}/transfer"), Some(&t_mem), json!({"target_user_id": id_mod, "password": "wrongpassword"})).await.0,
            StatusCode::FORBIDDEN
        );
        let (st, tr) = call(
            &app,
            "POST",
            &format!("/api/guilds/{s1_id}/transfer"),
            Some(&t_mem),
            json!({"target_user_id": id_mod, "password": "password123"}),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "{tr}");
        assert_eq!(tr["owner_id"], id_mod);
    }

    #[tokio::test]
    async fn default_squad_seed_and_drag_sort() {
        let mut state = test_state().await;
        state.config.seed_default_guild = true;
        let app = router(state);

        // 1. First user registers on fresh deploy -> automatically gets default Squad Hub Server!
        let (t_owner, owner_id) = register(&app, "founder1").await;
        let (st, gs) = call(&app, "GET", "/api/guilds", Some(&t_owner), Value::Null).await;
        assert_eq!(st, StatusCode::OK);
        let arr = gs.as_array().unwrap();
        assert_eq!(arr.len(), 1);
        assert_eq!(arr[0]["name"], "Squad");
        assert_eq!(arr[0]["owner_id"], owner_id);
        assert_eq!(arr[0]["is_primary"], true);
        assert!(arr[0]["icon_updated_at"].is_i64());
        assert!(arr[0]["banner_updated_at"].is_i64());
        assert!(arr[0]["afk_channel_id"].is_string());
        let gid = arr[0]["id"].as_str().unwrap().to_string();

        // Bundled Squad icon & banner serve valid WebP images!
        let icon_req = Request::builder().method("GET").uri(format!("/api/guilds/{gid}/icon")).body(Body::empty()).unwrap();
        let icon_res = app.clone().oneshot(icon_req).await.unwrap();
        assert_eq!(icon_res.status(), StatusCode::OK);
        assert_eq!(icon_res.headers().get("content-type").unwrap(), "image/webp");
        let banner_req = Request::builder().method("GET").uri(format!("/api/guilds/{gid}/banner")).body(Body::empty()).unwrap();
        let banner_res = app.clone().oneshot(banner_req).await.unwrap();
        assert_eq!(banner_res.status(), StatusCode::OK);
        assert_eq!(banner_res.headers().get("content-type").unwrap(), "image/webp");

        // Verify default categories, channels, roles, and guide messages exist
        let (_, cats) = call(&app, "GET", &format!("/api/guilds/{gid}/categories"), Some(&t_owner), Value::Null).await;
        let cat_arr = cats.as_array().unwrap();
        assert_eq!(cat_arr.len(), 3);
        let (_, chans) = call(&app, "GET", &format!("/api/guilds/{gid}/channels"), Some(&t_owner), Value::Null).await;
        let chan_arr = chans.as_array().unwrap();
        assert_eq!(chan_arr.len(), 10);
        let guide_ch = chan_arr.iter().find(|c| c["name"] == "tiscord-guide").unwrap()["id"].as_str().unwrap().to_string();
        let (_, guide_msgs) = call(&app, "GET", &format!("/api/channels/{guide_ch}/messages"), Some(&t_owner), Value::Null).await;
        assert_eq!(guide_msgs.as_array().unwrap().len(), 1);
        assert!(guide_msgs[0]["content"].as_str().unwrap().contains("Tiscord Feature Guide"));
        assert!(guide_msgs[0]["pinned_at"].is_i64());

        // 2. Second user registers -> automatically joined into Squad, read-only in #tiscord-guide, cannot create servers!
        let (t_mem, _) = register(&app, "newcomer").await;
        let (_, mem_gs) = call(&app, "GET", "/api/guilds", Some(&t_mem), Value::Null).await;
        assert_eq!(mem_gs.as_array().unwrap().len(), 1);
        assert_eq!(mem_gs[0]["id"], gid);
        assert_eq!(
            call(&app, "POST", &format!("/api/channels/{guide_ch}/messages"), Some(&t_mem), json!({"content": "spam"})).await.0,
            StatusCode::FORBIDDEN
        );
        assert_eq!(
            call(&app, "POST", "/api/guilds", Some(&t_mem), json!({"name": "RogueServer"})).await.0,
            StatusCode::FORBIDDEN
        );

        // 3. Drag & Sort: reorder categories
        let cat_ids: Vec<String> = cat_arr.iter().rev().map(|c| c["id"].as_str().unwrap().to_string()).collect();
        assert_eq!(
            call(&app, "PUT", &format!("/api/guilds/{gid}/categories/reorder"), Some(&t_mem), json!({"ids": cat_ids})).await.0,
            StatusCode::FORBIDDEN
        );
        let (st, _) = call(&app, "PUT", &format!("/api/guilds/{gid}/categories/reorder"), Some(&t_owner), json!({"ids": cat_ids})).await;
        assert_eq!(st, StatusCode::OK);
        let (_, cats2) = call(&app, "GET", &format!("/api/guilds/{gid}/categories"), Some(&t_owner), Value::Null).await;
        assert_eq!(cats2[0]["id"], cat_ids[0]);
        assert_eq!(cats2[2]["id"], cat_ids[2]);

        // 4. Drag & Sort: reorder channels and move a channel across categories
        let c_general = chan_arr.iter().find(|c| c["name"] == "general").unwrap()["id"].as_str().unwrap().to_string();
        let c_offtopic = chan_arr.iter().find(|c| c["name"] == "off-topic").unwrap()["id"].as_str().unwrap().to_string();
        let target_cat = cat_ids[0].clone();
        let (st, _) = call(
            &app,
            "PUT",
            &format!("/api/guilds/{gid}/channels/reorder"),
            Some(&t_owner),
            json!({
                "items": [
                    { "id": c_offtopic, "category_id": target_cat, "position": 0 },
                    { "id": c_general, "category_id": target_cat, "position": 1 }
                ]
            }),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        let (_, chans2) = call(&app, "GET", &format!("/api/guilds/{gid}/channels"), Some(&t_owner), Value::Null).await;
        let off_after = chans2.as_array().unwrap().iter().find(|c| c["id"] == c_offtopic).unwrap();
        assert_eq!(off_after["category_id"], target_cat);
        assert_eq!(off_after["position"], 0);

        // 5. Drag & Sort: reorder custom roles
        let (_, roles_before) = call(&app, "GET", &format!("/api/guilds/{gid}/roles"), Some(&t_owner), Value::Null).await;
        let custom_ids: Vec<String> = roles_before
            .as_array()
            .unwrap()
            .iter()
            .filter(|r| !r["is_default"].as_bool().unwrap())
            .map(|r| r["id"].as_str().unwrap().to_string())
            .collect();
        assert_eq!(custom_ids.len(), 5);
        let mut flipped = custom_ids.clone();
        flipped.swap(1, 2); // swap Moderator & VIP
        let (st, roles_after) = call(
            &app,
            "PUT",
            &format!("/api/guilds/{gid}/roles/reorder"),
            Some(&t_owner),
            json!({ "ids": flipped }),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "{roles_after}");
        let custom_after: Vec<String> = roles_after
            .as_array()
            .unwrap()
            .iter()
            .filter(|r| !r["is_default"].as_bool().unwrap())
            .map(|r| r["id"].as_str().unwrap().to_string())
            .collect();
        assert_eq!(custom_after, flipped);
    }
}
