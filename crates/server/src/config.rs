use std::env;

pub(crate) fn outbound_tls_config() -> rustls::ClientConfig {
    let mut roots = rustls::RootCertStore::empty();
    roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
    #[allow(deprecated)]
    let provider = std::sync::Arc::new(rustls::crypto::ring::default_provider());
    rustls::ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .expect("ring supports default TLS versions")
        .with_root_certificates(roots)
        .with_no_client_auth()
}

#[derive(Clone)]
pub struct Config {
    pub bind: String,
    /// Trusted origins for challenge signing, configured independently of request headers.
    pub key_origins: Vec<String>,
    pub database_url: String,
    pub jwt_secret: String,
    pub livekit_url: String,
    /// HTTP(S) base URL for LiveKit server-side RoomService calls (e.g. evicting ended remote rooms).
    /// Defaults to `livekit_url` with `ws://` -> `http://` and `wss://` -> `https://`.
    pub livekit_http_url: String,
    pub livekit_api_key: String,
    pub livekit_api_secret: String,
    pub web_dir: String,
    pub upload_dir: String,
    /// When true, a fresh deployment with zero guilds automatically seeds the default
    /// `Squad` Primary Hub Server (with bundled icon/banner, roles, categories, channels & guides).
    pub seed_default_guild: bool,
    /// Optional node identity metadata for Sovereign Multi-Node deployments (e.g. "Iran Node", "Tehran", "IR").
    pub node_name: Option<String>,
    pub node_region: Option<String>,
    pub node_country: Option<String>,
}

fn ws_to_http(url: &str) -> String {
    if let Some(rest) = url.strip_prefix("wss://") {
        format!("https://{rest}")
    } else if let Some(rest) = url.strip_prefix("ws://") {
        format!("http://{rest}")
    } else {
        url.to_string()
    }
}

impl Config {
    pub fn from_env() -> Self {
        let get = |k: &str, d: &str| env::var(k).unwrap_or_else(|_| d.to_string());
        let livekit_url = get("LIVEKIT_URL", "ws://localhost:7880");
        let livekit_http_url = env::var("LIVEKIT_HTTP_URL")
            .ok()
            .filter(|v| !v.trim().is_empty())
            .unwrap_or_else(|| ws_to_http(&livekit_url));
        let opt = |k: &str| {
            env::var(k)
                .ok()
                .map(|v| v.trim().to_string())
                .filter(|v| !v.is_empty())
        };
        Self {
            key_origins: opt("TISCORD_PUBLIC_URL")
                .or_else(|| opt("TISCORD_DOMAIN").map(|host| format!("https://{host}")))
                .unwrap_or_else(|| "http://localhost:8080,http://127.0.0.1:8080,http://localhost:5173,http://127.0.0.1:5173".into())
                .split(',').map(|s| s.trim().trim_end_matches('/').to_lowercase()).collect(),
            bind: get("TISCORD_BIND", "0.0.0.0:8080"),
            database_url: get("DATABASE_URL", "sqlite://tiscord.db?mode=rwc"),
            jwt_secret: get("TISCORD_JWT_SECRET", "dev-secret-change-me"),
            livekit_url,
            livekit_http_url,
            livekit_api_key: get("LIVEKIT_API_KEY", "devkey"),
            livekit_api_secret: get(
                "LIVEKIT_API_SECRET",
                "devsecretdevsecretdevsecretdevsecret",
            ),
            web_dir: get("TISCORD_WEB_DIR", "apps/ui/dist"),
            upload_dir: get("TISCORD_UPLOAD_DIR", "uploads"),
            seed_default_guild: env::var("TISCORD_SEED_DEFAULT_GUILD")
                .map(|v| !matches!(v.trim().to_ascii_lowercase().as_str(), "0" | "false" | "no"))
                .unwrap_or(true),
            node_name: opt("TISCORD_NODE_NAME"),
            node_region: opt("TISCORD_NODE_REGION"),
            node_country: opt("TISCORD_NODE_COUNTRY"),
        }
    }
}
