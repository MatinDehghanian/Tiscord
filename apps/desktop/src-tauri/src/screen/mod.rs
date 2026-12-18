//! View-only RustDesk capture. A single native consent grants one display to one
//! session. No input, clipboard, network transport or unattended access.
#[cfg(target_os = "windows")]
pub(crate) mod dxgi;
#[cfg(target_os = "linux")]
#[path = "x11.rs"]
mod platform;
#[cfg(target_os = "windows")]
#[path = "gdi.rs"]
mod platform;
#[cfg(target_os = "macos")]
#[path = "quartz/mod.rs"]
mod platform;
#[cfg(target_os = "windows")]
pub(crate) mod wasapi;

use std::{
    sync::{Arc, Mutex, mpsc},
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager, State, WebviewWindow, ipc::Response};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};

#[derive(serde::Serialize, Clone, PartialEq, Eq)]
pub struct Display {
    id: String,
    label: String,
    width: u32,
    height: u32,
    audio: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Format {
    width: u16,
    height: u16,
    fps: u8,
    audio: bool,
}

impl Format {
    fn fit(display: &Display, resolution: &str, fps: u8) -> Result<Self, String> {
        let (w, h) = match resolution {
            "720p" => (1280., 720.),
            "1080p" => (1920., 1080.),
            "source" => (2560., 1440.),
            _ => return Err("Invalid share resolution".into()),
        };
        if !matches!(fps, 5 | 15 | 30 | 60) || display.width < 2 || display.height < 2 {
            return Err("Invalid capture format".into());
        }
        let (x, y) = (display.width as f64, display.height as f64);
        let scale = (w / x).min(h / y).min(1.);
        Ok(Self {
            width: ((x * scale).round() as u16 & !1).max(2),
            height: ((y * scale).round() as u16 & !1).max(2),
            fps,
            audio: false,
        })
    }

    #[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
    fn encode(self, pixels: &[u8]) -> Result<Vec<u8>, String> {
        let est = ((self.width as usize * self.height as usize) / 4).max(32 * 1024);
        let mut bytes = Vec::with_capacity(est);
        jpeg_encoder::Encoder::new(&mut bytes, 85)
            .encode(
                pixels,
                self.width,
                self.height,
                jpeg_encoder::ColorType::Bgra,
            )
            .map_err(|e| e.to_string())?;
        Ok(bytes)
    }
}

type Reply = mpsc::SyncSender<Result<Vec<u8>, String>>;
struct Session {
    id: String,
    requests: mpsc::SyncSender<Reply>,
}

enum StateSlot {
    Pending(String),
    Active(Session),
}

impl StateSlot {
    fn id(&self) -> &str {
        match self {
            Self::Pending(id) => id,
            Self::Active(s) => &s.id,
        }
    }
}

#[derive(Default, Clone)]
pub struct Capture(Arc<Mutex<Option<StateSlot>>>);

impl Capture {
    fn active(&self, id: &str) -> bool {
        matches!(
            self.0.lock().unwrap_or_else(|e| e.into_inner()).as_ref(),
            Some(StateSlot::Active(s)) if s.id == id
        )
    }

    fn reserved(&self, id: &str) -> bool {
        self.0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .as_ref()
            .is_some_and(|s| s.id() == id)
    }

    fn reserve(&self, id: &str) -> Result<(), String> {
        let mut slot = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if slot.is_some() {
            return Err("A display is already being shared or awaiting confirmation".into());
        }
        *slot = Some(StateSlot::Pending(id.into()));
        Ok(())
    }

    fn activate(&self, id: &str) -> Result<mpsc::Receiver<Reply>, String> {
        let mut slot = self.0.lock().unwrap_or_else(|e| e.into_inner());
        match slot.as_ref() {
            Some(StateSlot::Pending(cur)) if cur == id => {
                let (requests, rx) = mpsc::sync_channel(1);
                *slot = Some(StateSlot::Active(Session {
                    id: id.into(),
                    requests,
                }));
                Ok(rx)
            }
            _ => Err("Screen sharing cancelled".into()),
        }
    }

    pub fn revoke(&self, id: Option<&str>) {
        let mut slot = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if id.is_none() || slot.as_ref().map(|s| s.id()) == id {
            *slot = None;
        }
    }

    fn request(&self, id: &str) -> Result<mpsc::Receiver<Result<Vec<u8>, String>>, String> {
        let slot = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let session = match slot.as_ref() {
            Some(StateSlot::Active(s)) if s.id == id => s,
            Some(StateSlot::Pending(cur)) if cur == id => {
                return Err("Screen capture awaiting confirmation".into());
            }
            _ => return Err("Screen sharing ended".into()),
        };
        let (tx, rx) = mpsc::sync_channel(1);
        session
            .requests
            .try_send(tx)
            .map_err(|_| "Screen capture unavailable")?;
        Ok(rx)
    }
}

#[tauri::command]
pub fn screen_displays(app: AppHandle) -> Result<Vec<Display>, String> {
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    return platform::displays(&app);
    #[cfg(target_os = "linux")]
    {
        let _ = app;
        platform::displays()
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    {
        let _ = app;
        Ok(Vec::new())
    }
}

#[tauri::command]
pub async fn screen_start(
    window: WebviewWindow,
    state: State<'_, Capture>,
    session: String,
    display: String,
    resolution: String,
    fps: u8,
    audio: bool,
) -> Result<(), String> {
    let app = window.app_handle().clone();
    if session.len() != 36 || !session.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-') {
        return Err("Invalid screen session".into());
    }
    let selected = screen_displays(app.clone())?
        .into_iter()
        .find(|d| d.id == display)
        .ok_or("Display is no longer available")?;
    let mut format = Format::fit(&selected, &resolution, fps)?;
    if audio && !selected.audio {
        return Err("System audio is unavailable on this display".into());
    }
    format.audio = audio;
    let sound = if audio {
        "System audio will also be shared."
    } else {
        "System audio is off."
    };
    state.reserve(&session)?;
    let owner = state.inner().clone();
    let worker_id = session.clone();
    let prompt = format!(
        "Share the entire {} ({} × {}) with viewers in this Tiscord call?\n\nAll visible windows and notifications may appear. {sound} Remote control is off.",
        selected.label, selected.width, selected.height
    );
    let result = tauri::async_runtime::spawn_blocking(move || {
        let allowed = app
            .dialog()
            .message(prompt)
            .parent(&window)
            .title("Share this display?")
            .buttons(MessageDialogButtons::OkCancelCustom(
                "Share display".into(),
                "Cancel".into(),
            ))
            .blocking_show();
        if !allowed || !owner.reserved(&worker_id) {
            return Err("Screen sharing cancelled".to_string());
        }
        #[cfg(target_os = "macos")]
        platform::request_permission()?;
        if !screen_displays(app)?.contains(&selected) {
            return Err("Display configuration changed. Choose a display again.".into());
        }
        let rx = owner.activate(&worker_id)?;
        std::thread::Builder::new()
            .name("screen-capture".into())
            .spawn(move || {
                run(rx, selected, format, &owner, &worker_id);
                owner.revoke(Some(&worker_id));
            })
            .map_err(|e| e.to_string())?;
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())
    .and_then(|r| r);
    if result.is_err() {
        state.revoke(Some(&session));
    }
    result
}

// Open the display only after the first request. A cancelled dialog, crashed
// webview or dropped command must never leave a free-running recorder.
fn run(rx: mpsc::Receiver<Reply>, display: Display, format: Format, owner: &Capture, id: &str) {
    #[cfg(any(target_os = "windows", target_os = "macos", target_os = "linux"))]
    {
        let mut source = None;
        let mut next = Instant::now();
        while let Ok(reply) = rx.recv_timeout(Duration::from_secs(8)) {
            std::thread::sleep(next.saturating_duration_since(Instant::now()));
            if !owner.active(id) {
                break;
            }
            next = Instant::now() + Duration::from_secs_f64(1.0 / format.fps as f64);
            let result = (|| {
                if source.is_none() {
                    source = Some(platform::Capturer::new(&display, format)?);
                }
                source.as_mut().unwrap().frame()
            })();
            let failed = result.is_err();
            if reply.send(result).is_err() || failed {
                break;
            }
        }
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
    let _ = (rx, display, format, owner, id, Instant::now());
}

#[tauri::command]
pub async fn screen_frame(state: State<'_, Capture>, session: String) -> Result<Response, String> {
    let rx = state.request(&session)?;
    let bytes = tauri::async_runtime::spawn_blocking(move || {
        rx.recv_timeout(Duration::from_secs(5))
            .map_err(|_| "Screen capture timed out".to_string())?
    })
    .await
    .map_err(|e| e.to_string())??;
    if !state.active(&session) {
        return Err("Screen sharing ended".into());
    }
    Ok(Response::new(bytes))
}

#[tauri::command]
pub fn screen_stop(state: State<'_, Capture>, session: String) {
    state.revoke(Some(&session));
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn fit_preserves_aspect_and_limits_size() {
        let mut d = Display {
            id: "1".into(),
            label: "Main".into(),
            width: 3840,
            height: 2160,
            audio: false,
        };
        assert_eq!(
            Format::fit(&d, "720p", 5).unwrap(),
            Format {
                width: 1280,
                height: 720,
                fps: 5,
                audio: false
            }
        );
        d.width = 1920;
        d.height = 1080;
        assert_eq!(
            Format::fit(&d, "720p", 30).unwrap(),
            Format {
                width: 1280,
                height: 720,
                fps: 30,
                audio: false
            }
        );
        d.width = 1080;
        d.height = 1920;
        assert_eq!(
            Format::fit(&d, "source", 30).unwrap(),
            Format {
                width: 810,
                height: 1440,
                fps: 30,
                audio: false
            }
        );
        assert!(Format::fit(&d, "source", 0).is_err());
        assert!(Format::fit(&d, "4k", 30).is_err());
    }
    #[test]
    fn only_one_session_and_no_stale_requests() {
        let owner = Capture::default();
        owner.reserve("one").unwrap();
        assert!(owner.reserve("two").is_err());
        // Requests during pending confirmation must fail cleanly without poisoning activation.
        assert!(owner.request("one").is_err());
        assert!(owner.request("two").is_err());
        let first = owner.activate("one").unwrap();
        assert!(owner.request("two").is_err());
        let reply = owner.request("one").unwrap();
        assert!(owner.request("one").is_err());
        first.recv().unwrap().send(Ok(vec![3])).unwrap();
        assert_eq!(reply.recv().unwrap().unwrap(), vec![3]);
        owner.revoke(Some("one"));
        assert!(first.recv().is_err());
        owner.reserve("two").unwrap();
        let second = owner.activate("two").unwrap();
        owner.revoke(Some("one"));
        assert!(owner.request("one").is_err());
        assert!(owner.request("two").is_ok());
        owner.revoke(None);
        assert!(second.recv().is_ok());
        assert!(second.recv().is_err());
    }
}
