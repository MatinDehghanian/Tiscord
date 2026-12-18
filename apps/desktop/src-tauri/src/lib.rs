//! Tiscord desktop shell (Tauri 2). Hosts the shared web UI and owns the only code path that
//! can inject mouse/keyboard input on this machine, behind a native consent dialog.
mod crypto_store;
mod diagnostics;
mod games;
mod network;
mod ptt;
mod screen;
mod updater;
mod window_state;

use std::{
    collections::HashMap,
    sync::{
        Mutex,
        atomic::{AtomicBool, Ordering},
        mpsc::{Sender, channel},
    },
};

use serde::Serialize;
use tauri::{
    AppHandle, Emitter, Manager, State, WebviewWindow, WindowEvent,
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};
use tiscord_remote::{DisplayRect, EnigoBackend, Grant, InputEvent, Mode, RemoteGate};

enum Cmd {
    Grant(Grant, Sender<Result<(), String>>),
    SetDisplay(Option<DisplayRect>),
    Revoke,
    Input(String, InputEvent),
}

/// Input injection runs on one dedicated thread: OS input handles are often not `Send`.
struct Agent {
    tx: Sender<Cmd>,
}

fn spawn_agent() -> Agent {
    let (tx, rx) = channel::<Cmd>();
    std::thread::spawn(move || {
        let mut gate: Option<RemoteGate<EnigoBackend>> = None;
        for cmd in rx {
            match cmd {
                Cmd::Grant(g, reply) => {
                    if gate.is_none() {
                        match EnigoBackend::new() {
                            Ok(b) => gate = Some(RemoteGate::new(b)),
                            Err(e) => {
                                let _ = reply.send(Err(e.to_string()));
                                continue;
                            }
                        }
                    }
                    gate.as_ref().unwrap().grant(g);
                    let _ = reply.send(Ok(()));
                }
                Cmd::SetDisplay(rect) => {
                    if let Some(g) = &gate {
                        g.set_display(rect);
                    }
                }
                Cmd::Revoke => {
                    if let Some(g) = &gate {
                        g.revoke();
                    }
                }
                Cmd::Input(session_id, ev) => {
                    if let Some(g) = &gate {
                        let _ = g.apply_for(&session_id, ev);
                    }
                }
            }
        }
    });
    Agent { tx }
}

fn sanitize_controller(name: &str) -> String {
    let clean: String = name.chars().filter(|c| !c.is_control()).take(64).collect();
    let trimmed = clean.trim();
    if trimmed.is_empty() {
        "A remote participant".into()
    } else {
        trimmed.into()
    }
}

/// Ask the host (natively) whether to allow control, then arm the input gate.
/// Returns false if the host declined or input injection is unavailable.
#[tauri::command]
async fn remote_grant(
    app: AppHandle,
    window: WebviewWindow,
    agent: State<'_, Agent>,
    session_id: String,
    controller: String,
    mode: String,
) -> Result<bool, String> {
    if mode != "control" {
        return Ok(true); // view-only needs no native capability
    }
    let controller = sanitize_controller(&controller);
    let dialog_app = app.clone();
    let allowed = tauri::async_runtime::spawn_blocking(move || {
        dialog_app
            .dialog()
            .message(format!(
                "{controller} will be able to move your mouse and type on this computer until you stop the session.\n\nStop anytime with Ctrl/Cmd+Alt+Shift+Q."
            ))
            .parent(&window)
            .title("Allow remote control?")
            .buttons(MessageDialogButtons::OkCancelCustom("Allow control".into(), "Decline".into()))
            .blocking_show()
    })
    .await
    .map_err(|e| e.to_string())?;
    if !allowed {
        return Ok(false);
    }
    let (rtx, rrx) = channel();
    agent
        .tx
        .send(Cmd::Grant(
            Grant {
                session_id,
                mode: Mode::Control,
            },
            rtx,
        ))
        .map_err(|e| e.to_string())?;
    rrx.recv().map_err(|e| e.to_string())??;
    Ok(true)
}

#[tauri::command]
fn remote_revoke(agent: State<'_, Agent>) {
    let _ = agent.tx.send(Cmd::Revoke);
}

#[tauri::command]
fn remote_input(agent: State<'_, Agent>, session_id: String, event: InputEvent) {
    let _ = agent.tx.send(Cmd::Input(session_id, event));
}

/// Match a shared screen's pixel dimensions against the host's monitors so secondary displays
/// with a distinct resolution map remote mouse coordinates accurately.
#[tauri::command]
fn remote_set_display(app: AppHandle, agent: State<'_, Agent>, width: u32, height: u32) {
    let matched = app.available_monitors().ok().and_then(|monitors| {
        let primary = app.primary_monitor().ok().flatten();
        if let Some(ref p) = primary {
            let ps = p.size();
            if ps.width == width && ps.height == height {
                let pos = p.position();
                return Some(DisplayRect {
                    x: pos.x,
                    y: pos.y,
                    width: ps.width as i32,
                    height: ps.height as i32,
                });
            }
        }
        monitors.into_iter().find_map(|m| {
            let s = m.size();
            if s.width == width && s.height == height {
                let pos = m.position();
                Some(DisplayRect {
                    x: pos.x,
                    y: pos.y,
                    width: s.width as i32,
                    height: s.height as i32,
                })
            } else {
                None
            }
        })
    });
    let _ = agent.tx.send(Cmd::SetDisplay(matched));
}

/// Push-to-talk: monitor `code` (a DOM `KeyboardEvent.code`, e.g. "KeyV" or "ControlLeft") globally
/// without swallowing keystrokes in other apps, emitting `ptt` (true on press, false on release).
/// Pass null to stop monitoring.
#[tauri::command]
fn ptt_supported(code: String) -> bool {
    ptt::supported(&code)
}

#[tauri::command]
fn ptt_set(
    app: AppHandle,
    monitor: State<'_, ptt::PttMonitor>,
    code: Option<String>,
) -> Result<(), String> {
    monitor.set(app, code)
}

#[tauri::command]
fn list_running_processes() -> Vec<String> {
    games::list_running_processes()
}

#[tauri::command]
fn crypto_native_status() -> crypto_store::NativeCryptoStatus {
    crypto_store::status()
}

#[tauri::command]
fn crypto_keychain_get(key: String) -> Result<Option<String>, String> {
    crypto_store::keychain_get(&key)
}

#[tauri::command]
fn crypto_keychain_set(key: String, value: String) -> Result<(), String> {
    crypto_store::keychain_set(&key, &value)
}

#[tauri::command]
fn crypto_keychain_delete(key: String) -> Result<(), String> {
    crypto_store::keychain_delete(&key)
}

#[tauri::command]
fn crypto_generate_identity() -> Result<crypto_store::NativeIdentityOut, String> {
    crypto_store::native_generate_identity()
}

#[tauri::command]
fn crypto_generate_xwing() -> Result<crypto_store::NativeXWingOut, String> {
    crypto_store::native_generate_xwing()
}

#[tauri::command]
fn crypto_xwing_encapsulate(public_b64: String) -> Result<crypto_store::NativeEncapOut, String> {
    crypto_store::native_xwing_encapsulate(&public_b64)
}

#[tauri::command]
fn crypto_xwing_decapsulate(seed_b64: String, ciphertext_b64: String) -> Result<String, String> {
    crypto_store::native_xwing_decapsulate(&seed_b64, &ciphertext_b64)
}

#[tauri::command]
fn crypto_ed25519_sign(secret_b64: String, message: String) -> Result<String, String> {
    crypto_store::native_ed25519_sign(&secret_b64, &message)
}

#[derive(Serialize)]
struct HotkeyCapabilities {
    platform: &'static str,
    wayland: bool,
    global_hotkeys_supported: bool,
    note: Option<&'static str>,
}

#[tauri::command]
fn hotkey_capabilities() -> HotkeyCapabilities {
    let wayland = cfg!(target_os = "linux")
        && (std::env::var_os("WAYLAND_DISPLAY").is_some()
            || std::env::var("XDG_SESSION_TYPE")
                .map(|v| v.eq_ignore_ascii_case("wayland"))
                .unwrap_or(false));
    HotkeyCapabilities {
        platform: std::env::consts::OS,
        wayland,
        global_hotkeys_supported: !wayland,
        note: if wayland {
            Some(
                "Wayland restricts background global shortcuts and PTT key-release events. Use X11/XWayland or compositor shortcut bindings for background hotkeys.",
            )
        } else {
            None
        },
    }
}

#[derive(Default)]
struct ManagedHotkeys(Mutex<Vec<Shortcut>>);

#[derive(Serialize)]
struct ScreenCaptureCapabilities {
    platform: &'static str,
    session_type: &'static str,
    portal_available: bool,
    pipewire_available: bool,
    window_capture_supported: bool,
    app_audio_capture_supported: bool,
    limitations: Vec<&'static str>,
}

#[tauri::command]
fn screen_capture_capabilities() -> ScreenCaptureCapabilities {
    #[cfg(target_os = "macos")]
    {
        ScreenCaptureCapabilities {
            platform: "macos",
            session_type: "quartz",
            portal_available: false,
            pipewire_available: false,
            window_capture_supported: true,
            app_audio_capture_supported: true,
            limitations: vec![
                "Requires macOS Screen Recording permission in System Settings.",
                "Per-window system/app audio capture requires ScreenCaptureKit (macOS 12.3+).",
            ],
        }
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let wayland = std::env::var_os("WAYLAND_DISPLAY").is_some()
            || std::env::var("XDG_SESSION_TYPE")
                .map(|v| v.eq_ignore_ascii_case("wayland"))
                .unwrap_or(false);
        let pipewire_available = std::env::var_os("XDG_RUNTIME_DIR")
            .map(|dir| std::path::Path::new(&dir).join("pipewire-0").exists())
            .unwrap_or(false);
        let portal_available = wayland && std::env::var_os("DBUS_SESSION_BUS_ADDRESS").is_some();
        let mut limitations = Vec::new();
        if wayland {
            limitations.push(
                "Wayland screen and window sharing uses xdg-desktop-portal ScreenCast + PipeWire.",
            );
            limitations.push("Cancelling the portal picker stops capture cleanly without leaking PipeWire nodes.");
        } else {
            limitations.push("X11 window sharing uses XComposite/XShm; per-application audio requires PipeWire/PulseAudio loopback.");
        }
        ScreenCaptureCapabilities {
            platform: "linux",
            session_type: if wayland { "wayland" } else { "x11" },
            portal_available,
            pipewire_available,
            window_capture_supported: true,
            app_audio_capture_supported: pipewire_available,
            limitations,
        }
    }
    #[cfg(target_os = "windows")]
    {
        let wasapi_probe_ok = screen::dxgi::probe_wasapi_loopback().is_ok();
        let mut limitations = vec![
            "Native display capture prefers DXGI Desktop Duplication with automatic GDI fallback on UAC/RDP/mode switches.",
            "Window-only capture uses Chromium/WebView2 getDisplayMedia (Windows.Graphics.Capture) when selecting an individual window.",
        ];
        if wasapi_probe_ok {
            limitations.push(
                "WASAPI loopback endpoint is available on this device, but native Rust display audio streaming is not yet wired; use browser/WebView2 tab or window audio where available.",
            );
        } else {
            limitations.push(
                "No default WASAPI loopback render endpoint detected; native display audio capture is unavailable.",
            );
        }
        ScreenCaptureCapabilities {
            platform: "windows",
            session_type: "win32",
            portal_available: false,
            pipewire_available: false,
            window_capture_supported: true,
            app_audio_capture_supported: false,
            limitations,
        }
    }
}

pub(crate) fn parse_global_shortcut(binding: &str) -> Option<Shortcut> {
    let mut mods = Modifiers::empty();
    let mut key_code: Option<Code> = None;
    for part in binding.split('+').map(str::trim).filter(|s| !s.is_empty()) {
        match part {
            "Ctrl" => mods |= Modifiers::CONTROL,
            "Alt" => mods |= Modifiers::ALT,
            "Shift" => mods |= Modifiers::SHIFT,
            "Meta" => mods |= Modifiers::META,
            other => {
                let c = match other {
                    "KeyA" => Code::KeyA,
                    "KeyB" => Code::KeyB,
                    "KeyC" => Code::KeyC,
                    "KeyD" => Code::KeyD,
                    "KeyE" => Code::KeyE,
                    "KeyF" => Code::KeyF,
                    "KeyG" => Code::KeyG,
                    "KeyH" => Code::KeyH,
                    "KeyI" => Code::KeyI,
                    "KeyJ" => Code::KeyJ,
                    "KeyK" => Code::KeyK,
                    "KeyL" => Code::KeyL,
                    "KeyM" => Code::KeyM,
                    "KeyN" => Code::KeyN,
                    "KeyO" => Code::KeyO,
                    "KeyP" => Code::KeyP,
                    "KeyQ" => Code::KeyQ,
                    "KeyR" => Code::KeyR,
                    "KeyS" => Code::KeyS,
                    "KeyT" => Code::KeyT,
                    "KeyU" => Code::KeyU,
                    "KeyV" => Code::KeyV,
                    "KeyW" => Code::KeyW,
                    "KeyX" => Code::KeyX,
                    "KeyY" => Code::KeyY,
                    "KeyZ" => Code::KeyZ,
                    "Digit0" => Code::Digit0,
                    "Digit1" => Code::Digit1,
                    "Digit2" => Code::Digit2,
                    "Digit3" => Code::Digit3,
                    "Digit4" => Code::Digit4,
                    "Digit5" => Code::Digit5,
                    "Digit6" => Code::Digit6,
                    "Digit7" => Code::Digit7,
                    "Digit8" => Code::Digit8,
                    "Digit9" => Code::Digit9,
                    "F1" => Code::F1,
                    "F2" => Code::F2,
                    "F3" => Code::F3,
                    "F4" => Code::F4,
                    "F5" => Code::F5,
                    "F6" => Code::F6,
                    "F7" => Code::F7,
                    "F8" => Code::F8,
                    "F9" => Code::F9,
                    "F10" => Code::F10,
                    "F11" => Code::F11,
                    "F12" => Code::F12,
                    "Space" => Code::Space,
                    "Backquote" => Code::Backquote,
                    "Minus" => Code::Minus,
                    "Equal" => Code::Equal,
                    "BracketLeft" => Code::BracketLeft,
                    "BracketRight" => Code::BracketRight,
                    "Backslash" => Code::Backslash,
                    "Semicolon" => Code::Semicolon,
                    "Quote" => Code::Quote,
                    "Comma" => Code::Comma,
                    "Period" => Code::Period,
                    "Slash" => Code::Slash,
                    "Enter" => Code::Enter,
                    "Tab" => Code::Tab,
                    "Backspace" => Code::Backspace,
                    "Escape" => Code::Escape,
                    "CapsLock" => Code::CapsLock,
                    "Insert" => Code::Insert,
                    "Delete" => Code::Delete,
                    "Home" => Code::Home,
                    "End" => Code::End,
                    "PageUp" => Code::PageUp,
                    "PageDown" => Code::PageDown,
                    "ArrowUp" => Code::ArrowUp,
                    "ArrowDown" => Code::ArrowDown,
                    "ArrowLeft" => Code::ArrowLeft,
                    "ArrowRight" => Code::ArrowRight,
                    "Numpad0" => Code::Numpad0,
                    "Numpad1" => Code::Numpad1,
                    "Numpad2" => Code::Numpad2,
                    "Numpad3" => Code::Numpad3,
                    "Numpad4" => Code::Numpad4,
                    "Numpad5" => Code::Numpad5,
                    "Numpad6" => Code::Numpad6,
                    "Numpad7" => Code::Numpad7,
                    "Numpad8" => Code::Numpad8,
                    "Numpad9" => Code::Numpad9,
                    "NumpadAdd" => Code::NumpadAdd,
                    "NumpadSubtract" => Code::NumpadSubtract,
                    "NumpadMultiply" => Code::NumpadMultiply,
                    "NumpadDivide" => Code::NumpadDivide,
                    "NumpadDecimal" => Code::NumpadDecimal,
                    "NumpadEnter" => Code::NumpadEnter,
                    _ => return None,
                };
                key_code = Some(c);
            }
        }
    }
    let code = key_code?;
    Some(Shortcut::new((!mods.is_empty()).then_some(mods), code))
}

#[tauri::command]
fn global_hotkeys_sync(
    app: AppHandle,
    managed: State<'_, ManagedHotkeys>,
    bindings: HashMap<String, String>,
) -> Result<Vec<String>, String> {
    let gs = app.global_shortcut();
    let mut prev = managed.0.lock().unwrap_or_else(|e| e.into_inner());
    for sc in prev.drain(..) {
        let _ = gs.unregister(sc);
    }

    let mut failed = Vec::new();
    for (action, binding) in bindings {
        if !matches!(action.as_str(), "mute" | "deafen" | "camera" | "leave")
            || binding.trim().is_empty()
        {
            continue;
        }
        let Some(shortcut) = parse_global_shortcut(&binding) else {
            failed.push(format!("{action}:{binding}"));
            continue;
        };
        let action_name = action.clone();
        let h = app.clone();
        if gs
            .on_shortcut(shortcut, move |_app, _sc, ev| {
                if ev.state == ShortcutState::Pressed {
                    let _ = h.emit("global-action", &action_name);
                }
            })
            .is_err()
        {
            failed.push(format!("{action}:{binding}"));
        } else {
            prev.push(shortcut);
        }
    }
    Ok(failed)
}

/// Opens an already-validated URI (`http://`, `https://`, `ms-settings:`, or `x-apple.systempreferences:`)
/// directly via the OS shell API without invoking `cmd.exe` or any command interpreter.
fn open_uri_os(target: &str) -> Result<(), String> {
    if target.contains('\0') || target.chars().any(|c| c.is_control()) {
        return Err("invalid URI characters".to_string());
    }
    #[cfg(target_os = "windows")]
    {
        use std::ptr::{null, null_mut};
        use windows_sys::Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL};
        let op: Vec<u16> = "open".encode_utf16().chain(Some(0)).collect();
        let uri: Vec<u16> = target.encode_utf16().chain(Some(0)).collect();
        // SAFETY: Both strings are valid null-terminated UTF-16 buffers.
        let rc = unsafe {
            ShellExecuteW(
                null_mut(),
                op.as_ptr(),
                uri.as_ptr(),
                null(),
                null(),
                SW_SHOWNORMAL,
            )
        };
        if (rc as isize) <= 32 {
            return Err(format!("ShellExecuteW failed with code {}", rc as isize));
        }
        Ok(())
    }
    #[cfg(target_os = "macos")]
    {
        let mut child = std::process::Command::new("open")
            .arg("--")
            .arg(target)
            .spawn()
            .map_err(|e| format!("failed to launch system handler: {e}"))?;
        std::thread::spawn(move || {
            let _ = child.wait();
        });
        Ok(())
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let mut child = std::process::Command::new("xdg-open")
            .arg(target)
            .spawn()
            .map_err(|e| format!("failed to launch system handler: {e}"))?;
        std::thread::spawn(move || {
            let _ = child.wait();
        });
        Ok(())
    }
}

#[tauri::command]
fn open_system_permission_settings(kind: String) -> Result<(), String> {
    if !matches!(
        kind.as_str(),
        "microphone" | "camera" | "screen" | "accessibility"
    ) {
        return Err("unknown permission kind".to_string());
    }
    #[cfg(target_os = "windows")]
    {
        let target = match kind.as_str() {
            "microphone" => "ms-settings:privacy-microphone",
            "camera" => "ms-settings:privacy-webcam",
            "screen" => "ms-settings:privacy-graphicsCaptureProgrammatic",
            "accessibility" => "ms-settings:easeofaccess",
            _ => unreachable!(),
        };
        open_uri_os(target).map_err(|e| format!("failed to open system settings: {e}"))
    }
    #[cfg(target_os = "macos")]
    {
        let target = match kind.as_str() {
            "microphone" => {
                "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone"
            }
            "camera" => "x-apple.systempreferences:com.apple.preference.security?Privacy_Camera",
            "screen" => {
                "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture"
            }
            "accessibility" => {
                "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"
            }
            _ => unreachable!(),
        };
        open_uri_os(target).map_err(|e| format!("failed to open system settings: {e}"))
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let mut child = std::process::Command::new("gnome-control-center")
            .arg("privacy")
            .spawn()
            .or_else(|_| std::process::Command::new("systemsettings").spawn())
            .map_err(|e| format!("failed to open system settings: {e}"))?;
        std::thread::spawn(move || {
            let _ = child.wait();
        });
        Ok(())
    }
}

#[tauri::command]
fn window_set_zoom(app: AppHandle, factor: f64) -> Result<f64, String> {
    let clamped = factor.clamp(0.7, 2.0);
    if let Some(w) = app.get_webview_window("main") {
        w.set_zoom(clamped).map_err(|e| e.to_string())?;
    }
    Ok(clamped)
}

struct TrayHandles {
    mute: MenuItem<tauri::Wry>,
    deafen: MenuItem<tauri::Wry>,
    online: MenuItem<tauri::Wry>,
    idle: MenuItem<tauri::Wry>,
    dnd: MenuItem<tauri::Wry>,
    invisible: MenuItem<tauri::Wry>,
}

#[tauri::command]
fn tray_sync_state(
    app: AppHandle,
    handles: State<'_, TrayHandles>,
    in_call: bool,
    muted: bool,
    deafened: bool,
    unread: u64,
    presence: String,
) {
    let _ = handles.mute.set_enabled(in_call);
    let _ = handles.deafen.set_enabled(in_call);
    let _ = handles
        .mute
        .set_text(if muted { "✓ Unmute" } else { "Toggle Mute" });
    let _ = handles.deafen.set_text(if deafened {
        "✓ Undeafen"
    } else {
        "Toggle Deafen"
    });
    let _ = handles.online.set_text(if presence == "online" {
        "● Online"
    } else {
        "Online"
    });
    let _ = handles.idle.set_text(if presence == "idle" {
        "● Idle"
    } else {
        "Idle"
    });
    let _ = handles.dnd.set_text(if presence == "dnd" {
        "● Do Not Disturb"
    } else {
        "Do Not Disturb"
    });
    let _ = handles.invisible.set_text(if presence == "invisible" {
        "● Invisible"
    } else {
        "Invisible"
    });
    if let Some(tray) = app.tray_by_id("main-tray") {
        let mut parts = vec!["Tiscord".to_string()];
        if in_call {
            parts.push(if deafened {
                "In call (Deafened)".into()
            } else if muted {
                "In call (Muted)".into()
            } else {
                "In call".into()
            });
        }
        if unread > 0 {
            parts.push(format!("{unread} unread"));
        }
        let _ = tray.set_tooltip(Some(&parts.join(" · ")));
    }
}

#[cfg(any(test, all(unix, not(target_os = "macos"))))]
fn parse_idle_ms_output(raw: &str) -> Option<u32> {
    raw.split(|c: char| !c.is_ascii_digit())
        .rev()
        .find(|s| !s.is_empty())
        .and_then(|s| s.parse::<u64>().ok())
        .map(|v| v.min(u32::MAX as u64) as u32)
}

#[tauri::command]
fn system_idle_ms() -> Option<u32> {
    #[cfg(windows)]
    {
        use windows_sys::Win32::{
            System::SystemInformation::GetTickCount,
            UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO},
        };
        let mut info = LASTINPUTINFO {
            cbSize: size_of::<LASTINPUTINFO>() as u32,
            dwTime: 0,
        };
        // SAFETY: info is writable and its size matches the Win32 structure.
        unsafe {
            if GetLastInputInfo(&mut info) != 0 {
                return Some(GetTickCount().wrapping_sub(info.dwTime));
            }
        }
    }
    #[cfg(target_os = "macos")]
    {
        #[link(name = "CoreGraphics", kind = "framework")]
        unsafe extern "C" {
            fn CGEventSourceSecondsSinceLastEventType(source_state_id: i32, event_type: u32)
            -> f64;
        }
        // kCGEventSourceStateCombinedSessionState = 0, kCGAnyInputEventType = u32::MAX
        let secs = unsafe { CGEventSourceSecondsSinceLastEventType(0, u32::MAX) };
        if secs.is_finite() && secs >= 0.0 {
            return Some((secs * 1000.0).min(u32::MAX as f64) as u32);
        }
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        if let Ok(out) = std::process::Command::new("xprintidle").output()
            && out.status.success()
            && let Some(ms) = parse_idle_ms_output(&String::from_utf8_lossy(&out.stdout))
        {
            return Some(ms);
        }
        if let Ok(out) = std::process::Command::new("gdbus")
            .args([
                "call",
                "--session",
                "--dest",
                "org.gnome.Mutter.IdleMonitor",
                "--object-path",
                "/org/gnome/Mutter/IdleMonitor/Core",
                "--method",
                "org.gnome.Mutter.IdleMonitor.GetIdletime",
            ])
            .output()
            && out.status.success()
            && let Some(ms) = parse_idle_ms_output(&String::from_utf8_lossy(&out.stdout))
        {
            return Some(ms);
        }
    }
    None
}

const STARTUP_ARG: &str = "--autostart";

fn startup_visibility(autostart: bool, tray: bool) -> bool {
    !(autostart && tray)
}

#[tauri::command]
fn startup_tray(app: AppHandle, enabled: Option<bool>) -> Result<bool, String> {
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    tray_preference(&dir, enabled).map_err(|e| e.to_string())
}

fn tray_preference(dir: &std::path::Path, enabled: Option<bool>) -> std::io::Result<bool> {
    let path = dir.join("startup-tray");
    match enabled {
        Some(true) => {
            std::fs::create_dir_all(dir)?;
            std::fs::write(&path, b"1")?;
        }
        Some(false) if path.try_exists()? => std::fs::remove_file(&path)?,
        _ => {}
    }
    path.try_exists()
}

#[test]
fn startup_tray_only_hides_automatic_launches() {
    let dir = std::env::temp_dir().join(format!("tiscord-startup-{}", std::process::id()));
    assert!(startup_visibility(
        true,
        tray_preference(&dir, None).unwrap()
    ));
    assert!(tray_preference(&dir, Some(true)).unwrap());
    let saved = tray_preference(&dir, None).unwrap();
    assert!(!startup_visibility(true, saved));
    assert!(startup_visibility(false, saved));
    assert!(!tray_preference(&dir, Some(false)).unwrap());
    std::fs::remove_dir(dir).unwrap();
}

#[derive(Default)]
struct PendingDeepLink {
    pending: Mutex<Option<String>>,
    frontend_ready: AtomicBool,
}

fn extract_deep_link(args: &[String]) -> Option<String> {
    args.iter().find_map(|arg| {
        let trimmed = arg.trim();
        if trimmed.len() > 2048 || !trimmed.to_ascii_lowercase().starts_with("tiscord://") {
            return None;
        }
        let parsed = url::Url::parse(trimmed).ok()?;
        (parsed.scheme() == "tiscord").then(|| parsed.to_string())
    })
}

fn validate_external_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 4096 {
        return Err("invalid URL length".to_string());
    }
    let parsed = url::Url::parse(trimmed).map_err(|_| "invalid URL".to_string())?;
    match parsed.scheme() {
        "http" | "https" => Ok(parsed.to_string()),
        scheme => Err(format!("disallowed URL scheme: {scheme}")),
    }
}

#[tauri::command]
fn take_pending_deep_link(state: State<'_, PendingDeepLink>) -> Option<String> {
    state.frontend_ready.store(true, Ordering::Release);
    state
        .pending
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .take()
}

#[tauri::command]
fn open_external_url(url: String) -> Result<(), String> {
    let safe = validate_external_url(&url)?;
    open_uri_os(&safe).map_err(|e| format!("failed to launch system browser: {e}"))
}

#[tauri::command]
fn window_focus_main(app: AppHandle) {
    show_main_window(&app);
}

#[tauri::command]
fn window_request_attention(app: AppHandle, critical: bool) {
    if let Some(w) = app.get_webview_window("main") {
        let kind = if critical {
            tauri::UserAttentionType::Critical
        } else {
            tauri::UserAttentionType::Informational
        };
        let _ = w.request_user_attention(Some(kind));
    }
}

#[tauri::command]
fn window_set_badge_count(app: AppHandle, count: u64) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.set_badge_count(if count == 0 { None } else { Some(count as i64) });
    }
}

#[tauri::command]
fn diagnostics_export(app: AppHandle) -> Result<String, String> {
    let dir = app.path().app_log_dir().map_err(|e| e.to_string())?;
    Ok(diagnostics::read_diagnostics(
        &dir,
        env!("CARGO_PKG_VERSION"),
    ))
}

#[tauri::command]
fn diagnostics_log(app: AppHandle, level: String, message: String) {
    if let Ok(dir) = app.path().app_log_dir() {
        let lvl = match level.to_ascii_uppercase().as_str() {
            "ERROR" | "WARN" | "INFO" => level.to_ascii_uppercase(),
            _ => "INFO".to_string(),
        };
        let bounded: String = message.chars().take(4096).collect();
        diagnostics::append_log(&dir, &lvl, &bounded);
    }
}

#[test]
fn deep_link_and_external_url_validation_enforce_schemes() {
    assert_eq!(
        extract_deep_link(&["tiscord.exe".into(), "tiscord://join?code=abc123".into()]),
        Some("tiscord://join?code=abc123".into())
    );
    assert_eq!(
        extract_deep_link(&["tiscord.exe".into(), "https://example.com".into()]),
        None
    );

    assert!(validate_external_url("https://example.com/help").is_ok());
    assert!(validate_external_url("http://localhost:8080").is_ok());
    assert!(validate_external_url("file:///etc/passwd").is_err());
    assert!(validate_external_url("javascript:alert(1)").is_err());
    assert!(validate_external_url("data:text/html,<h1>x</h1>").is_err());

    assert!(parse_global_shortcut("Ctrl+Shift+KeyM").is_some());
    assert!(parse_global_shortcut("InvalidKey").is_none());
    assert_eq!(parse_idle_ms_output("(uint64 42500,)\n"), Some(42500));
    assert_eq!(parse_idle_ms_output("1200\n"), Some(1200));

    let hk = hotkey_capabilities();
    assert_eq!(hk.platform, std::env::consts::OS);
    let sc = screen_capture_capabilities();
    assert_eq!(sc.platform, std::env::consts::OS);
    assert!(sc.window_capture_supported);
    assert!(!sc.limitations.is_empty());
}

#[cfg(target_os = "macos")]
#[test]
fn macos_system_idle_ms_reports_coregraphics_value() {
    let first = system_idle_ms().expect("CoreGraphics idle time should be available on macOS");
    std::thread::sleep(std::time::Duration::from_millis(120));
    let second = system_idle_ms().expect("CoreGraphics idle time should stay available");
    // Either user remained idle (second >= first) or real input occurred (second < first);
    // both prove CoreGraphics returns a live finite millisecond reading.
    assert!(first < u32::MAX && second < u32::MAX);
}

#[cfg(all(unix, not(target_os = "macos")))]
#[test]
fn linux_system_idle_ms_reads_xprintidle_when_display_available() {
    if std::env::var_os("DISPLAY").is_some()
        && std::process::Command::new("xprintidle").output().is_ok()
    {
        let idle = system_idle_ms().expect("xprintidle should return idle ms under X11 DISPLAY");
        assert!(idle < u32::MAX);
    }
}

fn show_main_window(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, args, _| {
            if let Some(link) = extract_deep_link(&args) {
                let state = app.state::<PendingDeepLink>();
                if state.frontend_ready.load(Ordering::Acquire) {
                    let _ = app.emit("deep-link", link);
                } else if let Ok(mut slot) = state.pending.lock() {
                    *slot = Some(link);
                }
                show_main_window(app);
                return;
            }
            if !args.iter().any(|arg| arg == STARTUP_ARG) {
                show_main_window(app);
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec![STARTUP_ARG]),
        ))
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(spawn_agent())
        .manage(ptt::PttMonitor::default())
        .manage(screen::Capture::default())
        .manage(updater::PendingUpdate::default())
        .manage(PendingDeepLink::default())
        .manage(ManagedHotkeys::default())
        .manage(window_state::WindowStateStore::default())
        .invoke_handler(tauri::generate_handler![
            screen::screen_displays,
            screen::screen_start,
            screen::screen_frame,
            screen::screen_stop,
            remote_grant,
            remote_revoke,
            remote_input,
            remote_set_display,
            ptt_set,
            ptt_supported,
            system_idle_ms,
            startup_tray,
            list_running_processes,
            crypto_native_status,
            crypto_keychain_get,
            crypto_keychain_set,
            crypto_keychain_delete,
            crypto_generate_identity,
            crypto_generate_xwing,
            crypto_xwing_encapsulate,
            crypto_xwing_decapsulate,
            crypto_ed25519_sign,
            take_pending_deep_link,
            open_external_url,
            window_focus_main,
            window_request_attention,
            window_set_badge_count,
            window_set_zoom,
            diagnostics_export,
            diagnostics_log,
            hotkey_capabilities,
            global_hotkeys_sync,
            screen_capture_capabilities,
            open_system_permission_settings,
            tray_sync_state,
            network::network_config_get,
            network::network_config_set,
            network::network_test_connection,
            updater::updater_current_version,
            updater::updater_check,
            updater::updater_install,
            open_help_link
        ])
        .on_window_event(|window, event| {
            if window.label() != "main" {
                return;
            }
            match event {
                WindowEvent::Moved(_) | WindowEvent::Resized(_) => {
                    if let Some(w) = window.app_handle().get_webview_window("main") {
                        window_state::persist_window(window.app_handle(), &w, false);
                    }
                }
                // Keep voice calls running in the background when the main window is closed,
                // but immediately revoke any active screen capture or remote control grant.
                WindowEvent::CloseRequested { api, .. } => {
                    if let Some(w) = window.app_handle().get_webview_window("main") {
                        window_state::persist_window(window.app_handle(), &w, true);
                    }
                    api.prevent_close();
                    window.state::<screen::Capture>().revoke(None);
                    let _ = window.state::<Agent>().tx.send(Cmd::Revoke);
                    let _ = window.app_handle().emit("remote-revoked", ());
                    let _ = window.hide();
                }
                _ => {}
            }
        })
        .setup(|app| {
            // Panic button: works even if the window is hidden or unresponsive.
            let kill = Shortcut::new(
                Some(Modifiers::CONTROL | Modifiers::ALT | Modifiers::SHIFT),
                Code::KeyQ,
            );
            let kill_mac = Shortcut::new(
                Some(Modifiers::META | Modifiers::ALT | Modifiers::SHIFT),
                Code::KeyQ,
            );
            let handle = app.handle().clone();
            app.global_shortcut()
                .on_shortcuts([kill, kill_mac], move |_app, _sc, ev| {
                    if ev.state == ShortcutState::Pressed {
                        handle.state::<screen::Capture>().revoke(None);
                        let _ = handle.state::<Agent>().tx.send(Cmd::Revoke);
                        let _ = handle.emit("remote-revoked", ());
                    }
                })?;

            // System tray with quick voice controls, presence, updater, and clean exit.
            let show_i = MenuItem::with_id(app, "show", "Show / Hide Tiscord", true, None::<&str>)?;
            let sep1 = PredefinedMenuItem::separator(app)?;
            let mute_i = MenuItem::with_id(app, "mute", "Toggle Mute", false, None::<&str>)?;
            let deafen_i = MenuItem::with_id(app, "deafen", "Toggle Deafen", false, None::<&str>)?;
            let sep_status = PredefinedMenuItem::separator(app)?;
            let online_i = MenuItem::with_id(app, "status-online", "● Online", true, None::<&str>)?;
            let idle_i = MenuItem::with_id(app, "status-idle", "Idle", true, None::<&str>)?;
            let dnd_i = MenuItem::with_id(app, "status-dnd", "Do Not Disturb", true, None::<&str>)?;
            let invisible_i =
                MenuItem::with_id(app, "status-invisible", "Invisible", true, None::<&str>)?;
            let sep2 = PredefinedMenuItem::separator(app)?;
            let update_i = MenuItem::with_id(
                app,
                "check-updates",
                "Check for Updates…",
                true,
                None::<&str>,
            )?;
            let quit_i = MenuItem::with_id(app, "quit", "Quit Tiscord", true, None::<&str>)?;
            let tray_menu = Menu::with_items(
                app,
                &[
                    &show_i,
                    &sep1,
                    &mute_i,
                    &deafen_i,
                    &sep_status,
                    &online_i,
                    &idle_i,
                    &dnd_i,
                    &invisible_i,
                    &sep2,
                    &update_i,
                    &quit_i,
                ],
            )?;
            app.manage(TrayHandles {
                mute: mute_i,
                deafen: deafen_i,
                online: online_i,
                idle: idle_i,
                dnd: dnd_i,
                invisible: invisible_i,
            });

            #[cfg(target_os = "macos")]
            {
                use tauri::menu::Submenu;
                let app_menu = Submenu::with_items(
                    app,
                    "Tiscord",
                    true,
                    &[
                        &PredefinedMenuItem::about(app, None, None)?,
                        &PredefinedMenuItem::separator(app)?,
                        &PredefinedMenuItem::services(app, None)?,
                        &PredefinedMenuItem::separator(app)?,
                        &PredefinedMenuItem::hide(app, None)?,
                        &PredefinedMenuItem::hide_others(app, None)?,
                        &PredefinedMenuItem::show_all(app, None)?,
                        &PredefinedMenuItem::separator(app)?,
                        &PredefinedMenuItem::quit(app, None)?,
                    ],
                )?;
                let edit_menu = Submenu::with_items(
                    app,
                    "Edit",
                    true,
                    &[
                        &PredefinedMenuItem::undo(app, None)?,
                        &PredefinedMenuItem::redo(app, None)?,
                        &PredefinedMenuItem::separator(app)?,
                        &PredefinedMenuItem::cut(app, None)?,
                        &PredefinedMenuItem::copy(app, None)?,
                        &PredefinedMenuItem::paste(app, None)?,
                        &PredefinedMenuItem::select_all(app, None)?,
                    ],
                )?;
                let view_menu = Submenu::with_items(
                    app,
                    "View",
                    true,
                    &[&PredefinedMenuItem::fullscreen(app, None)?],
                )?;
                let window_menu = Submenu::with_items(
                    app,
                    "Window",
                    true,
                    &[
                        &PredefinedMenuItem::minimize(app, None)?,
                        &PredefinedMenuItem::close_window(app, None)?,
                    ],
                )?;
                let bar =
                    Menu::with_items(app, &[&app_menu, &edit_menu, &view_menu, &window_menu])?;
                let _ = app.set_menu(bar);
            }

            let mut tray = TrayIconBuilder::with_id("main-tray")
                .menu(&tray_menu)
                .tooltip("Tiscord")
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id().as_ref() {
                    "show" => {
                        if let Some(w) = app.get_webview_window("main") {
                            if w.is_visible().unwrap_or(false) {
                                let _ = w.hide();
                            } else {
                                show_main_window(app);
                            }
                        }
                    }
                    "mute" => {
                        let _ = app.emit("tray-toggle-mute", ());
                    }
                    "deafen" => {
                        let _ = app.emit("tray-toggle-deafen", ());
                    }
                    "status-online" => {
                        let _ = app.emit("tray-set-presence", "online");
                    }
                    "status-idle" => {
                        let _ = app.emit("tray-set-presence", "idle");
                    }
                    "status-dnd" => {
                        let _ = app.emit("tray-set-presence", "dnd");
                    }
                    "status-invisible" => {
                        let _ = app.emit("tray-set-presence", "invisible");
                    }
                    "check-updates" => {
                        show_main_window(app);
                        let _ = app.emit("tray-check-updates", ());
                    }
                    "quit" => {
                        app.state::<screen::Capture>().revoke(None);
                        let _ = app.state::<Agent>().tx.send(Cmd::Revoke);
                        app.exit(0);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        show_main_window(tray.app_handle());
                    }
                });
            if let Some(icon) = app.default_window_icon().cloned() {
                tray = tray.icon(icon);
            }
            let _ = tray.build(app)?;
            #[cfg(target_os = "windows")]
            {
                use tauri_plugin_autostart::ManagerExt;
                // Refresh HKCU\...\Run\Tiscord after upgrades that rename tiscord-desktop.exe -> Tiscord.exe.
                if app.autolaunch().is_enabled().unwrap_or(false) {
                    let _ = app.autolaunch().enable();
                }
            }
            if let Ok(log_dir) = app.path().app_log_dir() {
                diagnostics::install_panic_hook(log_dir.clone());
                diagnostics::append_log(
                    &log_dir,
                    "INFO",
                    &format!("Tiscord {} started", env!("CARGO_PKG_VERSION")),
                );
            }
            let args: Vec<String> = std::env::args().collect();
            if let Some(link) = extract_deep_link(&args)
                && let Ok(mut slot) = app.state::<PendingDeepLink>().pending.lock()
            {
                *slot = Some(link);
            }
            if let Some(w) = app.get_webview_window("main") {
                window_state::restore_window(app.handle(), &w);
            }
            let autostart = std::env::args_os().any(|arg| arg == STARTUP_ARG);
            let tray = startup_tray(app.handle().clone(), None).unwrap_or(false);
            if startup_visibility(autostart, tray) {
                show_main_window(app.handle());
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building Tiscord")
        .run(|app, event| {
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = event {
                show_main_window(app);
            }
            if let tauri::RunEvent::Exit = event {
                window_state::flush_cached(app);
                app.state::<screen::Capture>().revoke(None);
                let _ = app.state::<Agent>().tx.send(Cmd::Revoke);
            }
        });
}

#[tauri::command]
fn open_help_link(kind: String) -> Result<(), String> {
    let url = match kind.as_str() {
        "donate" => "https://nowpayments.io/donation/MattDev",
        "github" => "https://github.com/MatinDehghanian/Tiscord",
        "issues" => "https://github.com/MatinDehghanian/Tiscord/issues",
        _ => return Err("unknown help link".into()),
    };
    open_uri_os(url)
}

#[test]
fn sanitize_controller_strips_control_chars_and_bounds_length() {
    assert_eq!(sanitize_controller("Alice\nAllow\r\tBob"), "AliceAllowBob");
    assert_eq!(sanitize_controller("  \n\t  "), "A remote participant");
    assert_eq!(sanitize_controller(&"a".repeat(100)).len(), 64);
}
