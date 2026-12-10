//! Server-side LiveKit RoomService helpers (e.g. evicting ended remote-desktop rooms).
use std::time::Duration;

use livekit_api::services::room::RoomClient;

use crate::config::Config;

/// Best-effort room deletion so revoked/ended remote sessions cannot remain connected
/// until their short-lived LiveKit JWT expires.
pub async fn delete_room(config: &Config, room: &str) {
    if config.livekit_http_url.is_empty() {
        return;
    }
    let client = RoomClient::with_api_key(
        &config.livekit_http_url,
        &config.livekit_api_key,
        &config.livekit_api_secret,
    )
    .with_failover(false)
    .with_request_timeout(Duration::from_secs(2));

    if let Err(err) = client.delete_room(room).await {
        // LiveKit returns 404/not_found when the room was never created or already empty.
        let msg = err.to_string();
        if !msg.to_ascii_lowercase().contains("not_found") && !msg.contains("404") {
            tracing::warn!("livekit delete_room({room}) failed: {msg}");
        }
    }
}
