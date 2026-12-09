use std::env;

#[derive(Clone)]
pub struct Config {
    pub bind: String,
    pub database_url: String,
    pub jwt_secret: String,
    pub livekit_url: String,
    pub livekit_api_key: String,
    pub livekit_api_secret: String,
    pub web_dir: String,
}

impl Config {
    pub fn from_env() -> Self {
        let get = |k: &str, d: &str| env::var(k).unwrap_or_else(|_| d.to_string());
        Self {
            bind: get("TISCORD_BIND", "0.0.0.0:8080"),
            database_url: get("DATABASE_URL", "sqlite://tiscord.db?mode=rwc"),
            jwt_secret: get("TISCORD_JWT_SECRET", "dev-secret-change-me"),
            livekit_url: get("LIVEKIT_URL", "ws://localhost:7880"),
            livekit_api_key: get("LIVEKIT_API_KEY", "devkey"),
            livekit_api_secret: get(
                "LIVEKIT_API_SECRET",
                "devsecretdevsecretdevsecretdevsecret",
            ),
            web_dir: get("TISCORD_WEB_DIR", "apps/ui/dist"),
        }
    }
}
