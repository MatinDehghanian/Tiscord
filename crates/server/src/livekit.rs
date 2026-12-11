//! Server-side LiveKit RoomService helpers (room eviction, participant kick, server track mute).
use std::time::Duration;

use livekit_api::services::room::RoomClient;

use crate::config::Config;

fn client_for(config: &Config) -> Option<RoomClient> {
    if config.livekit_http_url.is_empty() {
        return None;
    }
    Some(
        RoomClient::with_api_key(
            &config.livekit_http_url,
            &config.livekit_api_key,
            &config.livekit_api_secret,
        )
        .with_failover(false)
        .with_request_timeout(Duration::from_secs(2)),
    )
}

/// Best-effort room deletion so revoked/ended remote sessions or calls cannot remain connected
/// until their short-lived LiveKit JWT expires.
pub async fn delete_room(config: &Config, room: &str) {
    let Some(client) = client_for(config) else { return };
    if let Err(err) = client.delete_room(room).await {
        let msg = err.to_string();
        if !msg.to_ascii_lowercase().contains("not_found") && !msg.contains("404") {
            tracing::warn!("livekit delete_room({room}) failed: {msg}");
        }
    }
}

/// Best-effort participant removal from a voice room (used for Voice Kick / Disconnect).
pub async fn remove_participant(config: &Config, room: &str, identity: &str) {
    let Some(client) = client_for(config) else { return };
    if let Err(err) = client.remove_participant(room, identity).await {
        let msg = err.to_string();
        if !msg.to_ascii_lowercase().contains("not_found") && !msg.contains("404") {
            tracing::warn!("livekit remove_participant({room}, {identity}) failed: {msg}");
        }
    }
}

/// Best-effort server-side microphone mute for a live participant in a LiveKit room.
pub async fn mute_participant_audio(config: &Config, room: &str, identity: &str, muted: bool) {
    let Some(client) = client_for(config) else { return };
    let Ok(info) = client.get_participant(room, identity).await else { return };
    for track in info.tracks {
        // TrackType::Audio == 0 in LiveKit protobuf.
        if track.r#type == 0 {
            let _ = client.mute_published_track(room, identity, &track.sid, muted).await;
        }
    }
}

/// Best-effort server-side mute of a specific published track (used by `voice_ingress` to block abusive >4K video streams).
pub async fn mute_published_track(
    config: &Config,
    room: &str,
    identity: &str,
    track_sid: &str,
    muted: bool,
) {
    let Some(client) = client_for(config) else { return };
    let _ = client
        .mute_published_track(room, identity, track_sid, muted)
        .await;
}
