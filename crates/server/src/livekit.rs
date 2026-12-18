//! Server-side LiveKit RoomService helpers (room eviction, participant kick, server track mute).
use std::time::Duration;

use livekit_api::services::room::RoomClient;

use crate::media::Backend;

pub(crate) fn client_for(config: &Backend) -> Option<RoomClient> {
    if config.control_url.is_empty() {
        return None;
    }
    Some(
        RoomClient::with_api_key(&config.control_url, &config.key, &config.secret)
            .with_failover(false)
            .with_request_timeout(Duration::from_secs(2)),
    )
}

/// Best-effort room deletion so revoked/ended remote sessions or calls cannot remain connected
/// until their short-lived LiveKit JWT expires.
pub async fn delete_room(config: &Backend, room: &str) {
    let Some(client) = client_for(config) else {
        return;
    };
    if let Err(err) = client.delete_room(room).await {
        let msg = err.to_string();
        if !msg.to_ascii_lowercase().contains("not_found") && !msg.contains("404") {
            tracing::warn!("livekit delete_room({room}) failed: {msg}");
        }
    }
}

/// Best-effort participant removal from a voice room (used for Voice Kick / Disconnect).
pub async fn remove_participant(config: &Backend, room: &str, identity: &str) {
    let Some(client) = client_for(config) else {
        return;
    };
    if let Err(err) = client.remove_participant(room, identity).await {
        let msg = err.to_string();
        if !msg.to_ascii_lowercase().contains("not_found") && !msg.contains("404") {
            tracing::warn!("livekit remove_participant({room}, {identity}) failed: {msg}");
        }
    }
}

/// Best-effort server-side microphone mute for a live participant in a LiveKit room.
pub async fn mute_participant_audio(config: &Backend, room: &str, identity: &str, muted: bool) {
    let Some(client) = client_for(config) else {
        return;
    };
    let Ok(info) = client.get_participant(room, identity).await else {
        return;
    };
    for track in info.tracks {
        // TrackType::Audio == 0 in LiveKit protobuf.
        if track.r#type == 0 {
            let _ = client
                .mute_published_track(room, identity, &track.sid, muted)
                .await;
        }
    }
}

/// Only acknowledge enforcement after the SFU confirms the track update.
pub async fn mute_published_track(
    config: &Backend,
    room: &str,
    identity: &str,
    track_sid: &str,
    muted: bool,
) -> crate::error::ApiResult<()> {
    use crate::error::ApiError;
    let client = client_for(config)
        .ok_or_else(|| ApiError::Internal("LiveKit RoomService unavailable".into()))?;
    for attempt in 0..3 {
        match client
            .mute_published_track(room, identity, track_sid, muted)
            .await
        {
            Ok(_) => return Ok(()),
            Err(err) if attempt == 2 => {
                return Err(ApiError::Internal(format!("LiveKit mute failed: {err}")));
            }
            Err(_) => tokio::time::sleep(Duration::from_millis(100)).await,
        }
    }
    unreachable!()
}
