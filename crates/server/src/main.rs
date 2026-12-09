mod api;
mod auth;
mod config;
mod error;
mod hub;
mod remote;

use std::time::{SystemTime, UNIX_EPOCH};

use axum::{
    Router,
    routing::{get, post, put},
};
use std::str::FromStr;

use sqlx::sqlite::{SqliteConnectOptions, SqlitePool, SqlitePoolOptions};
use tower_http::{cors::CorsLayer, services::ServeDir, trace::TraceLayer};

#[derive(Clone)]
pub struct AppState {
    pub db: SqlitePool,
    pub config: config::Config,
    pub hub: hub::Hub,
}

pub fn now() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

pub fn new_id() -> String {
    uuid::Uuid::new_v4().to_string()
}

pub fn router(state: AppState) -> Router {
    let web = ServeDir::new(state.config.web_dir.clone());
    Router::new()
        .route("/api/auth/register", post(api::register))
        .route("/api/auth/login", post(api::login))
        .route("/api/auth/refresh", post(api::refresh))
        .route("/api/me", get(api::me))
        .route("/api/guilds", get(api::list_guilds).post(api::create_guild))
        .route("/api/guilds/join", post(api::join_guild))
        .route("/api/guilds/{id}/channels", get(api::list_channels).post(api::create_channel))
        .route("/api/guilds/{id}/members", get(api::list_members))
        .route("/api/guilds/{id}/voice", get(api::voice_snapshot))
        .route("/api/channels/{id}/messages", get(api::list_messages).post(api::post_message))
        .route("/api/channels/{id}/voice-token", post(api::voice_token))
        .route("/api/friends", get(api::list_friends).post(api::friend_request))
        .route("/api/friends/{id}/accept", post(api::friend_accept))
        .route("/api/friends/{id}/close", put(api::friend_close))
        .route("/api/remote/request", post(remote::request))
        .route("/api/remote/{id}/respond", post(remote::respond))
        .route("/api/remote/{id}/token", post(remote::token))
        .route("/api/remote/{id}/end", post(remote::end))
        .route("/ws", get(api::ws))
        .fallback_service(web)
        .layer(CorsLayer::permissive())
        .layer(TraceLayer::new_for_http())
        .with_state(state)
}

pub async fn connect(url: &str) -> Result<SqlitePool, sqlx::Error> {
    let opts = SqliteConnectOptions::from_str(url)?.foreign_keys(true);
    let pool = SqlitePoolOptions::new().max_connections(8).connect_with(opts).await?;
    sqlx::migrate!("./migrations").run(&pool).await?;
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
    axum::serve(listener, router(AppState { db, config, hub: hub::Hub::default() })).await?;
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
        let mut config = config::Config::from_env();
        config.database_url = format!("sqlite://{}?mode=rwc", path.display());
        config.web_dir = "does-not-exist".into();
        let db = connect(&config.database_url).await.unwrap();
        AppState { db, config, hub: hub::Hub::default() }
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
}
