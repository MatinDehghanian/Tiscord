use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, PhysicalPosition, PhysicalSize, WebviewWindow};

const STATE_FILE: &str = "window-state.json";
const MIN_WIDTH: u32 = 900;
const MIN_HEIGHT: u32 = 560;
const DEFAULT_WIDTH: u32 = 1180;
const DEFAULT_HEIGHT: u32 = 760;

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

/// Monitor rectangle `(x, y, width, height)` in physical pixels.
pub type MonitorRect = (i32, i32, u32, u32);

/// Clamps a saved window rectangle so at least a usable portion is visible on a connected monitor.
/// If the saved monitor was disconnected, moves and resizes the window into `monitors[0]`.
pub fn clamp_to_monitors(state: &WindowState, monitors: &[MonitorRect]) -> (i32, i32, u32, u32) {
    let w = state.width.max(MIN_WIDTH);
    let h = state.height.max(MIN_HEIGHT);
    if monitors.is_empty() {
        return (state.x.max(0), state.y.max(0), w, h);
    }

    let fits_any = monitors.iter().any(|&(mx, my, mw, mh)| {
        let mr = mx.saturating_add(mw as i32);
        let mb = my.saturating_add(mh as i32);
        let wr = state.x.saturating_add(w as i32);
        let wb = state.y.saturating_add(h as i32);
        let overlap_x = wr.min(mr) - state.x.max(mx);
        let overlap_y = wb.min(mb) - state.y.max(my);
        overlap_x >= 120 && overlap_y >= 80
    });

    if fits_any {
        return (state.x, state.y, w, h);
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
    std::fs::write(state_path(dir), json).map_err(|e| e.to_string())
}

pub fn restore_window(app: &AppHandle, window: &WebviewWindow) {
    let Ok(dir) = app.path().app_config_dir() else {
        return;
    };
    let Some(saved) = load_from_dir(&dir) else {
        return;
    };
    let monitors: Vec<MonitorRect> = window
        .available_monitors()
        .unwrap_or_default()
        .into_iter()
        .map(|m| {
            let p = m.position();
            let s = m.size();
            (p.x, p.y, s.width, s.height)
        })
        .collect();
    let (x, y, w, h) = clamp_to_monitors(&saved, &monitors);
    let _ = window.set_size(PhysicalSize::new(w, h));
    let _ = window.set_position(PhysicalPosition::new(x, y));
    if saved.maximized {
        let _ = window.maximize();
    }
}

pub fn persist_window(app: &AppHandle, window: &WebviewWindow) {
    let Ok(dir) = app.path().app_config_dir() else {
        return;
    };
    if window.is_minimized().unwrap_or(false) {
        return;
    }
    let maximized = window.is_maximized().unwrap_or(false);
    let prev = load_from_dir(&dir).unwrap_or_default();
    let state = if maximized {
        // Preserve previous unmaximized geometry while recording maximized = true.
        WindowState {
            maximized: true,
            ..prev
        }
    } else {
        let Ok(pos) = window.outer_position() else {
            return;
        };
        let Ok(size) = window.outer_size() else {
            return;
        };
        if size.width < 200 || size.height < 200 {
            return;
        }
        WindowState {
            x: pos.x,
            y: pos.y,
            width: size.width,
            height: size.height,
            maximized: false,
        }
    };
    let _ = save_to_dir(&dir, &state);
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
