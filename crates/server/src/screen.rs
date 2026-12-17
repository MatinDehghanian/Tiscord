//! A one-way, authenticated WebSocket leg to the private RustDesk relay.
//! Only hbbr pairs legs. The gateway never decrypts or decodes screen frames.
use std::{net::SocketAddr, time::Duration};

use axum::Json;
use axum::extract::{
    State,
    ws::{Message, WebSocket, WebSocketUpgrade},
};
use futures_util::{SinkExt, StreamExt};
use jsonwebtoken::{DecodingKey, EncodingKey, Header, Validation};
use prost::Message as _;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tokio::{net::TcpStream, time::timeout};
use tokio_tungstenite::tungstenite::Message as Relay;

use crate::{
    AppState,
    auth::AuthUser,
    error::{ApiError, ApiResult},
};

const MAX_FRAME: usize = 4 * 1024 * 1024;
const DEADLINE: Duration = Duration::from_secs(5);
const RELAY_HANDSHAKE: Duration = Duration::from_secs(12);

pub fn sources() -> Vec<String> {
    ["microphone", "camera", "screen_share_audio"]
        .map(String::from)
        .into()
}

#[derive(Clone, Serialize, Deserialize)]
struct Ticket {
    room: String,
    user: String,
    publish: bool,
    exp: i64,
}

fn signing_key(secret: &str) -> Vec<u8> {
    Sha256::digest(format!("tiscord/rustdesk/v1/{secret}")).to_vec()
}

pub fn ticket(s: &AppState, room: &str, user: &str, publish: bool) -> ApiResult<String> {
    let claims = Ticket {
        room: room.into(),
        user: user.into(),
        publish,
        exp: crate::now() + crate::media::TOKEN_TTL as i64,
    };
    jsonwebtoken::encode(
        &Header::default(),
        &claims,
        &EncodingKey::from_secret(&signing_key(&s.config.jwt_secret))
            .map_err(|e| ApiError::Internal(e.to_string()))?,
    )
    .map_err(|e| ApiError::Internal(e.to_string()))
}

#[derive(Deserialize)]
struct Join {
    ticket: String,
    sid: String,
    peer: String,
    pair: String,
    sender: bool,
}

// hbb_common/protos/rendezvous.proto, only the outbound fields hbbr needs.
#[derive(prost::Message)]
struct RendezvousMessage {
    #[prost(message, required, tag = "18")]
    request_relay: RequestRelay,
}
#[derive(prost::Message)]
struct RequestRelay {
    #[prost(string, tag = "2")]
    uuid: String,
}

fn relay_id(ticket: &Ticket, join: &Join) -> Option<String> {
    if (join.sender && !ticket.publish)
        || join.peer == ticket.user
        || join.peer.is_empty()
        || join.peer.len() > 128
        || join.sid.is_empty()
        || join.sid.len() > 128
        || uuid::Uuid::parse_str(&join.pair).is_err()
    {
        return None;
    }
    let (host, viewer) = if join.sender {
        (&ticket.user, &join.peer)
    } else {
        (&join.peer, &ticket.user)
    };
    let scope = serde_json::to_vec(&(&ticket.room, host, viewer, &join.pair)).ok()?;
    Some(
        Sha256::digest(scope)
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect(),
    )
}

async fn admitted(s: &AppState, ticket: &Ticket, sid: &str, sender: bool) -> bool {
    let Some(client) = crate::livekit::client_for(&s.config.media.default) else {
        return false;
    };
    let Ok(p) = client.get_participant(&ticket.room, &ticket.user).await else {
        return false;
    };
    p.sid == sid
        && p.permission.is_some_and(|grant| {
            if sender {
                grant.can_publish && grant.can_publish_data
            } else {
                grant.can_subscribe
            }
        })
}

#[derive(Deserialize)]
pub struct Renewal {
    ticket: String,
    sid: String,
}

fn verify(s: &AppState, encoded: &str, validation: &Validation) -> Option<Ticket> {
    jsonwebtoken::decode::<Ticket>(
        encoded,
        &DecodingKey::from_secret(&signing_key(&s.config.jwt_secret)).ok()?,
        validation,
    )
    .ok()
    .map(|data| data.claims)
}

pub async fn renew(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Json(req): Json<Renewal>,
) -> ApiResult<Json<String>> {
    s.action_limiter.check(
        "renew-screen",
        &me,
        Duration::from_secs(10),
        8,
        "too many renewals",
    )?;
    // The authenticated account and its *current* LiveKit SID authorize renewal.
    // The old signature only identifies the original room and permission ceiling.
    let validation = Validation {
        validate_exp: false,
        ..Validation::default()
    };
    let original = verify(&s, &req.ticket, &validation).ok_or(ApiError::Unauthorized)?;
    if me != original.user || !admitted(&s, &original, &req.sid, false).await {
        return Err(ApiError::Forbidden("inactive screen session"));
    }
    Ok(Json(ticket(&s, &original.room, &me, original.publish)?))
}

pub async fn upgrade(
    State(s): State<AppState>,
    ws: WebSocketUpgrade,
) -> impl axum::response::IntoResponse {
    ws.max_message_size(MAX_FRAME)
        .max_frame_size(MAX_FRAME)
        .on_upgrade(move |mut ws| async move {
            forward(&s, &mut ws).await;
            // Flush the peer's close acknowledgement, or initiate a clean
            // close if authorization failed or the other relay leg went away.
            let _ = timeout(DEADLINE, ws.close()).await;
        })
}

async fn forward(s: &AppState, ws: &mut WebSocket) -> Option<()> {
    let Message::Text(first) = timeout(DEADLINE, ws.recv()).await.ok()??.ok()? else {
        return None;
    };
    if first.len() > 4096 {
        return None;
    }
    let join: Join = serde_json::from_str(&first).ok()?;
    let ticket = verify(s, &join.ticket, &Validation::default())?;
    let uuid = relay_id(&ticket, &join)?;
    s.action_limiter
        .check(
            "screen",
            &ticket.user,
            Duration::from_secs(10),
            60,
            "too many relay requests",
        )
        .ok()?;
    if !admitted(s, &ticket, &join.sid, join.sender).await {
        return None;
    }
    let addr: SocketAddr = std::env::var("TISCORD_HBBR_WS")
        .unwrap_or_else(|_| "127.0.0.1:21119".into())
        .parse()
        .ok()?;
    if !addr.ip().is_loopback() {
        return None;
    }
    let relay = timeout(RELAY_HANDSHAKE, async {
        let socket = TcpStream::connect(addr).await.ok()?;
        socket.set_nodelay(true).ok()?;
        let (mut relay, _) = tokio_tungstenite::client_async(format!("ws://{addr}/"), socket)
            .await
            .ok()?;
        let request = RendezvousMessage {
            request_relay: RequestRelay { uuid },
        };
        relay
            .send(Relay::Binary(request.encode_to_vec().into()))
            .await
            .ok()?;
        Some(relay)
    })
    .await;
    let Ok(Some(mut relay)) = relay else {
        tracing::warn!("RustDesk hbbr unavailable or WebSocket handshake timed out");
        return None;
    };
    ws.send(Message::Text("ready".into())).await.ok()?;
    let transfer = async {
        loop {
            tokio::select! {
                msg = ws.recv() => match msg?.ok()? {
                    Message::Binary(data) if join.sender && data.len() > 16 =>
                        timeout(DEADLINE, relay.send(Relay::Binary(data))).await.ok()?.ok()?,
                    Message::Ping(_) | Message::Pong(_) => (),
                    _ => return None::<()>,
                },
                msg = relay.next() => match msg?.ok()? {
                    Relay::Binary(data) if !join.sender && data.len() <= MAX_FRAME =>
                        timeout(DEADLINE, ws.send(Message::Binary(data))).await.ok()?.ok()?,
                    Relay::Ping(_) | Relay::Pong(_) => (),
                    _ => return None,
                }
            }
        }
    };
    let monitor = async {
        loop {
            tokio::time::sleep(Duration::from_secs(10)).await;
            if !admitted(s, &ticket, &join.sid, join.sender).await {
                break;
            }
        }
    };
    tokio::select! { _ = transfer => (), _ = monitor => () }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn relay_request_matches_hbb_common_wire_tags() {
        let request = RendezvousMessage {
            request_relay: RequestRelay { uuid: "ab".into() },
        };
        assert_eq!(
            request.encode_to_vec(),
            [0x92, 0x01, 4, 0x12, 2, b'a', b'b']
        );
    }

    #[test]
    fn relay_requires_opposite_roles_and_matching_room_peers_and_watch() {
        let mut ticket = Ticket {
            user: "a".into(),
            publish: true,
            room: "one".into(),
            exp: 0,
        };
        let mut join = Join {
            ticket: String::new(),
            sid: "PA_a".into(),
            peer: "b".into(),
            sender: true,
            pair: crate::new_id(),
        };
        let id = relay_id(&ticket, &join).unwrap();
        ticket.publish = false;
        assert!(relay_id(&ticket, &join).is_none());
        join.sender = false;
        assert_ne!(relay_id(&ticket, &join).unwrap(), id);
        std::mem::swap(&mut ticket.user, &mut join.peer);
        assert_eq!(relay_id(&ticket, &join).unwrap(), id);
        ticket.room = "two".into();
        assert_ne!(relay_id(&ticket, &join).unwrap(), id);
        ticket.room = "one".into();
        join.pair = crate::new_id();
        assert_ne!(relay_id(&ticket, &join).unwrap(), id);
        join.peer = ticket.user.clone();
        assert!(relay_id(&ticket, &join).is_none());
    }
}
