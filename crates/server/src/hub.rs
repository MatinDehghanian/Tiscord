//! In-memory fan-out of realtime events to connected WebSocket clients.
use std::{collections::HashMap, sync::Arc};

use serde::Serialize;
use tokio::sync::{RwLock, mpsc};

#[derive(Clone, Default)]
pub struct Hub {
    inner: Arc<RwLock<HashMap<String, Vec<mpsc::UnboundedSender<String>>>>>,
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
