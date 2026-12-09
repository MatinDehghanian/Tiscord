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
    #[serde(skip)]
    pub socket: u64,
}

#[derive(Clone, Default)]
pub struct Hub {
    inner: Arc<RwLock<HashMap<String, Vec<mpsc::UnboundedSender<String>>>>>,
    voice: Arc<RwLock<HashMap<String, VoiceState>>>,
}

#[derive(Serialize)]
pub struct Event<'a, T: Serialize> {
    pub t: &'a str,
    pub d: T,
}

impl Hub {
    pub async fn register(&self, user_id: &str) -> mpsc::UnboundedReceiver<String> {
        let (tx, rx) = mpsc::unbounded_channel();
        self.inner.write().await.entry(user_id.to_string()).or_default().push(tx);
        rx
    }

    pub async fn prune(&self, user_id: &str) {
        let mut map = self.inner.write().await;
        if let Some(v) = map.get_mut(user_id) {
            v.retain(|tx| !tx.is_closed());
            if v.is_empty() {
                map.remove(user_id);
            }
        }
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

    pub async fn is_online(&self, user_id: &str) -> bool {
        self.inner.read().await.get(user_id).is_some_and(|v| v.iter().any(|t| !t.is_closed()))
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
