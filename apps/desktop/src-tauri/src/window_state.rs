use std::{
    path::{Path, PathBuf},
    sync::Mutex,
    time::{Duration, Instant},
};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, PhysicalPosition, PhysicalSize, WebviewWindow};

const STATE_FILE: &str = "window-state.json";
const MIN_WIDTH: u32 = 900;
const MIN_HEIGHT: u32 = 560;
const DEFAULT_WIDTH: u32 = 1180;
const DEFAULT_HEIGHT: u32 = 760;
const PERSIST_DEBOUNCE: Duration = Duration::from_millis(500);

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct WindowState {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub maximized: bool,
}

impl Default for WindowState {
    fn default() -> Self {
        Self {
            x: 100,
            y: 100,
            width: DEFAULT_WIDTH,
            height: DEFAULT_HEIGHT,
            maximized: false,
        }
    }
}

struct CachedState {
    last: Option<WindowState>,
    last_written: Option<Instant>,
    dirty: bool,
}

pub struct WindowStateStore(Mutex<CachedState>);

impl Default for WindowStateStore {
    fn default() -> Self {
        Self(Mutex::new(CachedState {
            last: None,
            last_written: None,
            dirty: false,
        }))
    }
}

/// Monitor rectangle `(x, y, width, height)` in physical pixels.
/// Index `0` is treated as the primary monitor.
pub type MonitorRect = (i32, i32, u32, u32);

/// Clamps a saved window rectangle so the title bar and a usable area remain visible on a
/// connected monitor. If the saved monitor was disconnected, moves and resizes the window
/// onto `monitors[0]` (the primary monitor).
pub fn clamp_to_monitors(state: &WindowState, monitors: &[MonitorRect]) -> (i32, i32, u32, u32) {
    let w = state.width.max(MIN_WIDTH);
    let h = state.height.max(MIN_HEIGHT);
    if monitors.is_empty() {
        return (state.x.max(0), state.y.max(0), w, h);
    }

    let matching = monitors.iter().copied().find(|&(mx, my, mw, mh)| {
        let mr = mx.saturating_add(mw as i32);
        let mb = my.saturating_add(mh as i32);
        let wr = state.x.saturating_add(w as i32);
        let wb = state.y.saturating_add(h as i32);
        let overlap_x = wr.min(mr) - state.x.max(mx);
        let overlap_y = wb.min(mb) - state.y.max(my);
        overlap_x >= 120 && overlap_y >= 80
    });

    if let Some((mx, my, mw, mh)) = matching {
        // Ensure the top title bar is never positioned above the monitor's top edge or off the bottom.
        let clamped_w = w.min(mw).max(MIN_WIDTH.min(mw));
        let clamped_h = h.min(mh).max(MIN_HEIGHT.min(mh));
        let max_y = my.saturating_add(mh as i32).saturating_sub(48);
        let clamped_y = state.y.clamp(my, max_y.max(my));
        let min_x = mx.saturating_sub((clamped_w as i32).saturating_sub(120));
        let max_x = mx.saturating_add(mw as i32).saturating_sub(120);
        let clamped_x = state.x.clamp(min_x, max_x.max(min_x));
        return (clamped_x, clamped_y, clamped_w, clamped_h);
    }

    // Saved monitor is no longer connected: clamp cleanly onto the primary monitor.
    let (mx, my, mw, mh) = monitors[0];
    let clamped_w = w.min(mw).max(MIN_WIDTH.min(mw));
    let clamped_h = h.min(mh).max(MIN_HEIGHT.min(mh));
    let cx = mx + ((mw.saturating_sub(clamped_w)) / 2) as i32;
    let cy = my + ((mh.saturating_sub(clamped_h)) / 2) as i32;
    (cx, cy, clamped_w, clamped_h)
}

fn state_path(dir: &Path) -> PathBuf {
    dir.join(STATE_FILE)
}

pub fn load_from_dir(dir: &Path) -> Option<WindowState> {
    let raw = std::fs::read_to_string(state_path(dir)).ok()?;
    serde_json::from_str(&raw).ok()
}

pub fn save_to_dir(dir: &Path, state: &WindowState) -> Result<(), String> {
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let json = serde_json::to_string_pretty(state).map_err(|e| e.to_string())?;
    let target = state_path(dir);
    let tmp = dir.join(format!("{STATE_FILE}.tmp"));
    std::fs::write(&tmp, json).map_err(|e| e.to_string())?;
    if std::fs::rename(&tmp, &target).is_err() {
        // Windows rename can fail if target exists; fall back cleanly.
        std::fs::copy(&tmp, &target).map_err(|e| e.to_string())?;
        let _ = std::fs::remove_file(&tmp);
    }
    Ok(())
}

pub fn restore_window(app: &AppHandle, window: &WebviewWindow) {
    let Ok(dir) = app.path().app_config_dir() else {
        return;
    };
    let Some(saved) = load_from_dir(&dir) else {
        return;
    };
    if let Ok(mut cache) = app.state::<WindowStateStore>().0.lock() {
        cache.last = Some(saved.clone());
        cache.last_written = Some(Instant::now());
        cache.dirty = false;
    }

    let mut monitors: Vec<MonitorRect> = Vec::new();
    if let Ok(Some(primary)) = window.primary_monitor() {
        let p = primary.position();
        let s = primary.size();
        monitors.push((p.x, p.y, s.width, s.height));
    }
    for m in window.available_monitors().unwrap_or_default() {
        let p = m.position();
        let s = m.size();
        let rect = (p.x, p.y, s.width, s.height);
        if !monitors.contains(&rect) {
            monitors.push(rect);
        }
    }

    let (x, y, w, h) = clamp_to_monitors(&saved, &monitors);
    // Position before sizing so mixed-DPI monitors apply the destination scale factor first.
    let _ = window.set_position(PhysicalPosition::new(x, y));
    let _ = window.set_size(PhysicalSize::new(w, h));
    if saved.maximized {
        let _ = window.maximize();
    }
}

fn capture_window_state(window: &WebviewWindow, prev: WindowState) -> Option<WindowState> {
    if window.is_minimized().unwrap_or(false) {
        return None;
    }
    let maximized = window.is_maximized().unwrap_or(false);
    if maximized {
        // Preserve previous unmaximized geometry while recording maximized = true.
        Some(WindowState {
            maximized: true,
            ..prev
        })
    } else {
        let pos = window.outer_position().ok()?;
        // Save inner_size() to match set_size() on restore (avoids frame-chrome growth every launch).
        let size = window.inner_size().ok()?;
        if size.width < 200 || size.height < 200 {
            return None;
        }
        Some(WindowState {
            x: pos.x,
            y: pos.y,
            width: size.width,
            height: size.height,
            maximized: false,
        })
    }
}

pub fn persist_window(app: &AppHandle, window: &WebviewWindow, force_flush: bool) {
    let Ok(dir) = app.path().app_config_dir() else {
        return;
    };
    let store = app.state::<WindowStateStore>();
    let to_write = {
        let mut cache = store.0.lock().unwrap_or_else(|e| e.into_inner());
        let prev = cache
            .last
            .clone()
            .or_else(|| load_from_dir(&dir))
            .unwrap_or_default();
        if let Some(next) = capture_window_state(window, prev)
            && cache.last.as_ref() != Some(&next)
        {
            cache.last = Some(next);
            cache.dirty = true;
        }
        let elapsed_ok = cache
            .last_written
            .map(|t| t.elapsed() >= PERSIST_DEBOUNCE)
            .unwrap_or(true);
        if cache.dirty && (force_flush || elapsed_ok) {
            cache.dirty = false;
            cache.last_written = Some(Instant::now());
            cache.last.clone()
        } else {
            None
        }
    };
    if let Some(state) = to_write {
        let _ = save_to_dir(&dir, &state);
    }
}

pub fn flush_cached(app: &AppHandle) {
    let Ok(dir) = app.path().app_config_dir() else {
        return;
    };
    let store = app.state::<WindowStateStore>();
    let to_write = {
        let mut cache = store.0.lock().unwrap_or_else(|e| e.into_inner());
        if cache.dirty {
            cache.dirty = false;
            cache.last_written = Some(Instant::now());
            cache.last.clone()
        } else {
            None
        }
    };
    if let Some(state) = to_write {
        let _ = save_to_dir(&dir, &state);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trip_persists_geometry_and_maximized() {
        let dir = std::env::temp_dir().join(format!("tiscord-winstate-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let state = WindowState {
            x: 160,
            y: 90,
            width: 1440,
            height: 900,
            maximized: true,
        };
        save_to_dir(&dir, &state).unwrap();
        assert_eq!(load_from_dir(&dir), Some(state));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn clamps_offscreen_window_when_secondary_monitor_disconnects() {
        let primary = vec![(0, 0, 1920, 1080)];
        // Window was previously on a disconnected monitor to the right (x = 2400).
        let offscreen = WindowState {
            x: 2400,
            y: 120,
            width: 1200,
            height: 800,
            maximized: false,
        };
        let (x, y, w, h) = clamp_to_monitors(&offscreen, &primary);
        assert!(x >= 0 && x + (w as i32) <= 1920);
        assert!(y >= 0 && y + (h as i32) <= 1080);
        assert_eq!((w, h), (1200, 800));
    }

    #[test]
    fn clamps_title_bar_onto_monitor_when_y_is_above_top_edge() {
        let primary = vec![(0, 0, 1920, 1080)];
        let off_top = WindowState {
            x: 100,
            y: -120,
            width: 1200,
            height: 800,
            maximized: false,
        };
        let (_, y, _, _) = clamp_to_monitors(&off_top, &primary);
        assert_eq!(y, 0);
    }

    #[test]
    fn preserves_position_when_monitor_is_still_connected() {
        let monitors = vec![(0, 0, 1920, 1080), (1920, 0, 2560, 1440)];
        let on_second = WindowState {
            x: 2100,
            y: 150,
            width: 1280,
            height: 820,
            maximized: false,
        };
        assert_eq!(
            clamp_to_monitors(&on_second, &monitors),
            (2100, 150, 1280, 820)
        );
    }
}
