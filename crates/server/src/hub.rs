//! In-memory fan-out of realtime events to connected WebSocket clients (Elixir-Gateway style):
//! - Bounded `mpsc::channel(512)` per socket (zero unbounded RAM growth)
//! - Priority backpressure: droppable ephemeral events (`typing`, `activity.update`, `presence.update`)
//!   are shed when a slow client's queue fills; stalled sockets failing critical events are evicted
//! - Dual wire serialization (`Json` text frames and `MsgPack` binary frames via `rmp-serde`)

use std::{
    collections::HashMap,
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
    },
};

use serde::Serialize;
use tokio::sync::{
    RwLock,
    mpsc::{self, error::TrySendError},
};

pub const SOCKET_QUEUE_CAPACITY: usize = 512;

static SINK_IDS: AtomicU64 = AtomicU64::new(1);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WireFormat {
    Json,
    MsgPack,
}

#[derive(Clone, Debug, Serialize)]
pub struct VoiceState {
    pub user_id: String,
    pub username: String,
    pub guild_id: String,
    pub channel_id: String,
    pub camera_on: bool,
    pub sharing: bool,
    pub self_muted: bool,
    pub self_deafened: bool,
    pub server_muted: bool,
    pub server_deafened: bool,
    pub priority: bool,
    #[serde(skip)]
    pub socket: u64,
}

#[derive(Clone, Debug, Serialize)]
pub struct GameActivity {
    pub game_id: String,
    pub name: String,
    pub started_at: i64,
    #[serde(skip)]
    pub socket: u64,
}

enum SocketChan {
    Json(mpsc::Sender<String>),
    MsgPack(mpsc::Sender<Vec<u8>>),
}

impl SocketChan {
    fn is_closed(&self) -> bool {
        match self {
            Self::Json(tx) => tx.is_closed(),
            Self::MsgPack(tx) => tx.is_closed(),
        }
    }
}

struct SocketSink {
    id: u64,
    chan: SocketChan,
}

type WhisperMap = HashMap<String, (String, Vec<String>)>;

#[derive(Clone, Default)]
pub struct Hub {
    inner: Arc<RwLock<HashMap<String, Vec<SocketSink>>>>,
    voice: Arc<RwLock<HashMap<String, VoiceState>>>,
    activity: Arc<RwLock<HashMap<String, GameActivity>>>,
    /// User's chosen presence preference ('online' | 'idle' | 'dnd' | 'invisible').
    presence_pref: Arc<RwLock<HashMap<String, String>>>,
    /// Active whisper targets per sender `(sender_id -> (guild_id, Vec<target_user_id>))`.
    whispers: Arc<RwLock<WhisperMap>>,
    /// Rate-limit map for pokes `(from_id, to_id) -> last_unix_sec`.
    poke_last: Arc<RwLock<HashMap<(String, String), i64>>>,
    /// Rate-limit map for soundboard `user_id -> last_unix_sec`.
    sound_last: Arc<RwLock<HashMap<String, i64>>>,
    /// Verified voice-token grants `(user_id, channel_id) -> expires_unix_sec` for passworded channels.
    voice_passes: Arc<RwLock<HashMap<(String, String), i64>>>,
}

#[derive(Serialize)]
pub struct Event<'a, T: Serialize> {
    pub t: &'a str,
    pub d: T,
}

#[inline]
fn is_droppable_event(kind: &str) -> bool {
    matches!(kind, "typing" | "activity.update" | "presence.update")
}

impl Hub {
    pub async fn register(&self, user_id: &str) -> mpsc::Receiver<String> {
        self.register_with_status(user_id).await.0
    }

    pub async fn register_with_capacity(&self, user_id: &str, cap: usize) -> mpsc::Receiver<String> {
        let (tx, rx) = mpsc::channel(cap.max(1));
        let sink = SocketSink {
            id: SINK_IDS.fetch_add(1, Ordering::Relaxed),
            chan: SocketChan::Json(tx),
        };
        let mut map = self.inner.write().await;
        let entry = map.entry(user_id.to_string()).or_default();
        entry.retain(|s| !s.chan.is_closed());
        entry.push(sink);
        rx
    }

    /// Registers a JSON WebSocket and returns `(rx, went_online)` where `went_online` is true
    /// when the user transitioned from offline (0 live sockets) to online.
    pub async fn register_with_status(&self, user_id: &str) -> (mpsc::Receiver<String>, bool) {
        let (tx, rx) = mpsc::channel(SOCKET_QUEUE_CAPACITY);
        let sink = SocketSink {
            id: SINK_IDS.fetch_add(1, Ordering::Relaxed),
            chan: SocketChan::Json(tx),
        };
        let mut map = self.inner.write().await;
        let entry = map.entry(user_id.to_string()).or_default();
        entry.retain(|s| !s.chan.is_closed());
        let went_online = entry.is_empty();
        entry.push(sink);
        (rx, went_online)
    }

    /// Registers a binary MessagePack WebSocket and returns `(rx, went_online)`.
    pub async fn register_msgpack_with_status(&self, user_id: &str) -> (mpsc::Receiver<Vec<u8>>, bool) {
        let (tx, rx) = mpsc::channel(SOCKET_QUEUE_CAPACITY);
        let sink = SocketSink {
            id: SINK_IDS.fetch_add(1, Ordering::Relaxed),
            chan: SocketChan::MsgPack(tx),
        };
        let mut map = self.inner.write().await;
        let entry = map.entry(user_id.to_string()).or_default();
        entry.retain(|s| !s.chan.is_closed());
        let went_online = entry.is_empty();
        entry.push(sink);
        (rx, went_online)
    }

    pub async fn disconnect_user(&self, user_id: &str) {
        self.inner.write().await.remove(user_id);
    }

    /// Prunes closed sockets and returns true if the user is now offline.
    pub async fn prune(&self, user_id: &str) -> bool {
        let mut map = self.inner.write().await;
        if let Some(v) = map.get_mut(user_id) {
            v.retain(|s| !s.chan.is_closed());
            if v.is_empty() {
                map.remove(user_id);
                return true;
            }
            return false;
        }
        true
    }

    pub async fn set_presence_pref(&self, user_id: &str, status: &str) {
        self.presence_pref
            .write()
            .await
            .insert(user_id.to_string(), status.to_string());
    }

    pub async fn get_presence_pref(&self, user_id: &str) -> String {
        self.presence_pref
            .read()
            .await
            .get(user_id)
            .cloned()
            .unwrap_or_else(|| "online".to_string())
    }

    /// Whether the user has an active WebSocket connection (ignores invisible mode).
    pub async fn is_connected(&self, user_id: &str) -> bool {
        self.inner
            .read()
            .await
            .get(user_id)
            .is_some_and(|v| v.iter().any(|s| !s.chan.is_closed()))
    }

    /// Public presence status as visible to other users (`online` | `idle` | `dnd` | `offline`).
    pub async fn public_presence(&self, user_id: &str, db_pref: Option<&str>) -> String {
        if !self.is_connected(user_id).await {
            return "offline".to_string();
        }
        let pref = match db_pref {
            Some(p) => p.to_string(),
            None => self.get_presence_pref(user_id).await,
        };
        if pref == "invisible" {
            "offline".to_string()
        } else {
            pref
        }
    }

    /// Whether the user appears online to peers (false when disconnected OR invisible).
    pub async fn is_online(&self, user_id: &str) -> bool {
        self.public_presence(user_id, None).await != "offline"
    }

    /// Record that `state.user_id` is in a voice channel (replacing any previous one).
    pub async fn voice_join(&self, state: VoiceState) {
        self.voice.write().await.insert(state.user_id.clone(), state);
    }

    /// Remove the user's voice state. With `socket`, only if it was set by that socket
    /// (so closing an old tab does not drop a newer connection's state).
    pub async fn voice_leave(&self, user_id: &str, socket: Option<u64>) -> Option<VoiceState> {
        let mut map = self.voice.write().await;
        match map.get(user_id) {
            Some(v) if socket.is_none_or(|s| s == v.socket) => map.remove(user_id),
            _ => None,
        }
    }

    /// Authoritatively remove `user_id` from `channel_id` (ignoring stale events if they already switched channels).
    pub async fn voice_leave_channel(&self, user_id: &str, channel_id: &str) -> Option<VoiceState> {
        let mut map = self.voice.write().await;
        match map.get(user_id) {
            Some(v) if v.channel_id == channel_id => map.remove(user_id),
            _ => None,
        }
    }

    /// Remove all participants currently tracked in `channel_id` (e.g. on LiveKit `room_finished`).
    pub async fn voice_leave_all_in_channel(&self, channel_id: &str) -> Vec<VoiceState> {
        let mut map = self.voice.write().await;
        let uids: Vec<String> = map
            .iter()
            .filter(|(_, v)| v.channel_id == channel_id)
            .map(|(uid, _)| uid.clone())
            .collect();
        let mut removed = Vec::with_capacity(uids.len());
        for uid in uids {
            if let Some(st) = map.remove(&uid) {
                removed.push(st);
            }
        }
        removed
    }

    pub async fn voice_in_guild(&self, guild_id: &str) -> Vec<VoiceState> {
        self.voice
            .read()
            .await
            .values()
            .filter(|v| v.guild_id == guild_id)
            .cloned()
            .collect()
    }

    pub async fn voice_in_channel(&self, channel_id: &str) -> Vec<VoiceState> {
        self.voice
            .read()
            .await
            .values()
            .filter(|v| v.channel_id == channel_id)
            .cloned()
            .collect()
    }

    pub async fn voice_get(&self, user_id: &str) -> Option<VoiceState> {
        self.voice.read().await.get(user_id).cloned()
    }

    pub async fn voice_update<F: FnOnce(&mut VoiceState)>(&self, user_id: &str, f: F) -> Option<VoiceState> {
        let mut map = self.voice.write().await;
        let st = map.get_mut(user_id)?;
        f(st);
        Some(st.clone())
    }

    pub async fn set_whisper(
        &self,
        sender_id: &str,
        guild_id: String,
        targets: Vec<String>,
    ) -> Option<(String, Vec<String>)> {
        self.whispers
            .write()
            .await
            .insert(sender_id.to_string(), (guild_id, targets))
    }

    pub async fn clear_whisper(&self, sender_id: &str) -> Option<(String, Vec<String>)> {
        self.whispers.write().await.remove(sender_id)
    }

    pub async fn check_poke_cooldown(
        &self,
        from_id: &str,
        to_id: &str,
        now_sec: i64,
        cooldown_secs: i64,
    ) -> bool {
        let mut map = self.poke_last.write().await;
        let key = (from_id.to_string(), to_id.to_string());
        if let Some(&last) = map.get(&key)
            && now_sec - last < cooldown_secs
        {
            return false;
        }
        map.insert(key, now_sec);
        true
    }

    pub async fn check_sound_cooldown(&self, user_id: &str, now_sec: i64, cooldown_secs: i64) -> bool {
        let mut map = self.sound_last.write().await;
        if let Some(&last) = map.get(user_id)
            && now_sec - last < cooldown_secs
        {
            return false;
        }
        map.insert(user_id.to_string(), now_sec);
        true
    }

    pub async fn set_activity(&self, user_id: &str, act: GameActivity) -> GameActivity {
        let mut map = self.activity.write().await;
        // Preserve original started_at when the same game stays active across reconnects/updates.
        let merged = match map.get(user_id) {
            Some(existing) if existing.game_id == act.game_id => GameActivity {
                started_at: existing.started_at,
                ..act
            },
            _ => act,
        };
        map.insert(user_id.to_string(), merged.clone());
        merged
    }

    pub async fn clear_activity(&self, user_id: &str, socket: Option<u64>) -> bool {
        let mut map = self.activity.write().await;
        match map.get(user_id) {
            Some(a) if socket.is_none_or(|s| s == a.socket) => map.remove(user_id).is_some(),
            _ => false,
        }
    }

    pub async fn get_activity(&self, user_id: &str) -> Option<GameActivity> {
        self.activity.read().await.get(user_id).cloned()
    }

    pub async fn send<T: Serialize>(&self, user_id: &str, kind: &str, data: T) {
        let droppable = is_droppable_event(kind);
        let mut evict_ids: Vec<u64> = Vec::new();
        let mut has_closed = false;

        {
            let guard = self.inner.read().await;
            let Some(sinks) = guard.get(user_id) else {
                return;
            };
            let mut need_json = false;
            let mut need_msgpack = false;
            for s in sinks {
                match &s.chan {
                    SocketChan::Json(tx) if !tx.is_closed() => need_json = true,
                    SocketChan::MsgPack(tx) if !tx.is_closed() => need_msgpack = true,
                    _ => has_closed = true,
                }
            }
            if !need_json && !need_msgpack {
                drop(guard);
                if has_closed {
                    let _ = self.prune(user_id).await;
                }
                return;
            }

            let evt = Event { t: kind, d: &data };
            let json_payload = if need_json {
                serde_json::to_string(&evt).ok()
            } else {
                None
            };
            let msgpack_payload = if need_msgpack {
                rmp_serde::to_vec_named(&evt).ok()
            } else {
                None
            };

            for sink in sinks {
                match &sink.chan {
                    SocketChan::Json(tx) => {
                        let Some(ref text) = json_payload else { continue };
                        match tx.try_send(text.clone()) {
                            Ok(()) => {}
                            Err(TrySendError::Closed(_)) => has_closed = true,
                            Err(TrySendError::Full(_)) => {
                                if !droppable {
                                    evict_ids.push(sink.id);
                                }
                            }
                        }
                    }
                    SocketChan::MsgPack(tx) => {
                        let Some(ref bin) = msgpack_payload else { continue };
                        match tx.try_send(bin.clone()) {
                            Ok(()) => {}
                            Err(TrySendError::Closed(_)) => has_closed = true,
                            Err(TrySendError::Full(_)) => {
                                if !droppable {
                                    evict_ids.push(sink.id);
                                }
                            }
                        }
                    }
                }
            }
        }

        if has_closed || !evict_ids.is_empty() {
            let mut map = self.inner.write().await;
            if let Some(v) = map.get_mut(user_id) {
                v.retain(|s| !s.chan.is_closed() && !evict_ids.contains(&s.id));
                if v.is_empty() {
                    map.remove(user_id);
                }
            }
        }
    }

    pub async fn record_voice_pass(&self, user_id: &str, channel_id: &str, expires_at: i64) {
        let mut map = self.voice_passes.write().await;
        if map.len() > 1024 {
            let now_ts = crate::now();
            map.retain(|_, exp| *exp > now_ts);
        }
        map.insert((user_id.to_string(), channel_id.to_string()), expires_at);
    }

    pub async fn has_voice_pass(&self, user_id: &str, channel_id: &str, now_ts: i64) -> bool {
        let map = self.voice_passes.read().await;
        map.get(&(user_id.to_string(), channel_id.to_string()))
            .is_some_and(|exp| *exp > now_ts)
    }
}
