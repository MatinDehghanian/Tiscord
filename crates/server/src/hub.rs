//! In-memory fan-out of realtime events to connected WebSocket clients.
use std::{collections::HashMap, sync::Arc};

use serde::Serialize;
use tokio::sync::{RwLock, mpsc};

#[derive(Clone, Debug, Serialize)]
pub struct VoiceState {
    pub user_id: String,
    pub username: String,
    pub guild_id: String,
    pub channel_id: String,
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

type WhisperMap = HashMap<String, (String, Vec<String>)>;

#[derive(Clone, Default)]
pub struct Hub {
    inner: Arc<RwLock<HashMap<String, Vec<mpsc::UnboundedSender<String>>>>>,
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
}

#[derive(Serialize)]
pub struct Event<'a, T: Serialize> {
    pub t: &'a str,
    pub d: T,
}

impl Hub {
    pub async fn register(&self, user_id: &str) -> mpsc::UnboundedReceiver<String> {
        self.register_with_status(user_id).await.0
    }

    /// Registers a socket and returns `(rx, went_online)` where `went_online` is true
    /// when the user transitioned from offline (0 live sockets) to online.
    pub async fn register_with_status(&self, user_id: &str) -> (mpsc::UnboundedReceiver<String>, bool) {
        let (tx, rx) = mpsc::unbounded_channel();
        let mut map = self.inner.write().await;
        let entry = map.entry(user_id.to_string()).or_default();
        entry.retain(|t| !t.is_closed());
        let went_online = entry.is_empty();
        entry.push(tx);
        (rx, went_online)
    }

    /// Prunes closed sockets and returns true if the user is now offline.
    pub async fn prune(&self, user_id: &str) -> bool {
        let mut map = self.inner.write().await;
        if let Some(v) = map.get_mut(user_id) {
            v.retain(|tx| !tx.is_closed());
            if v.is_empty() {
                map.remove(user_id);
                return true;
            }
            return false;
        }
        true
    }

    pub async fn set_presence_pref(&self, user_id: &str, status: &str) {
        self.presence_pref.write().await.insert(user_id.to_string(), status.to_string());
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
        self.inner.read().await.get(user_id).is_some_and(|v| v.iter().any(|t| !t.is_closed()))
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

    pub async fn voice_in_guild(&self, guild_id: &str) -> Vec<VoiceState> {
        self.voice.read().await.values().filter(|v| v.guild_id == guild_id).cloned().collect()
    }

    pub async fn voice_in_channel(&self, channel_id: &str) -> Vec<VoiceState> {
        self.voice.read().await.values().filter(|v| v.channel_id == channel_id).cloned().collect()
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

    pub async fn set_whisper(&self, sender_id: &str, guild_id: String, targets: Vec<String>) -> Option<(String, Vec<String>)> {
        self.whispers.write().await.insert(sender_id.to_string(), (guild_id, targets))
    }

    pub async fn clear_whisper(&self, sender_id: &str) -> Option<(String, Vec<String>)> {
        self.whispers.write().await.remove(sender_id)
    }

    pub async fn check_poke_cooldown(&self, from_id: &str, to_id: &str, now_sec: i64, cooldown_secs: i64) -> bool {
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
        let Ok(text) = serde_json::to_string(&Event { t: kind, d: data }) else { return };
        if let Some(v) = self.inner.read().await.get(user_id) {
            for tx in v {
                let _ = tx.send(text.clone());
            }
        }
    }
}
