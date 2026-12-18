//! Tiscord desktop shell (Tauri 2). Hosts the shared web UI and owns the only code path that
//! can inject mouse/keyboard input on this machine, behind a native consent dialog.
mod crypto_store;
mod games;
mod ptt;
mod screen;
mod updater;

use std::sync::mpsc::{Sender, channel};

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
    agent.tx.send(Cmd::Grant(Grant { session_id, mode: Mode::Control }, rtx)).map_err(|e| e.to_string())?;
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
                return Some(DisplayRect { x: pos.x, y: pos.y, width: ps.width as i32, height: ps.height as i32 });
            }
        }
        monitors.into_iter().find_map(|m| {
            let s = m.size();
            if s.width == width && s.height == height {
                let pos = m.position();
                Some(DisplayRect { x: pos.x, y: pos.y, width: s.width as i32, height: s.height as i32 })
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
fn ptt_set(app: AppHandle, monitor: State<'_, ptt::PttMonitor>, code: Option<String>) -> Result<(), String> {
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

#[tauri::command]
fn system_idle_ms() -> Option<u32> {
    #[cfg(windows)]
    {
        use windows_sys::Win32::{
            System::SystemInformation::GetTickCount,
            UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO},
        };
        let mut info = LASTINPUTINFO { cbSize: size_of::<LASTINPUTINFO>() as u32, dwTime: 0 };
        // SAFETY: info is writable and its size matches the Win32 structure.
        unsafe {
            if GetLastInputInfo(&mut info) != 0 {
                return Some(GetTickCount().wrapping_sub(info.dwTime));
            }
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
    assert!(startup_visibility(true, tray_preference(&dir, None).unwrap()));
    assert!(tray_preference(&dir, Some(true)).unwrap());
    let saved = tray_preference(&dir, None).unwrap();
    assert!(!startup_visibility(true, saved));
    assert!(startup_visibility(false, saved));
    assert!(!tray_preference(&dir, Some(false)).unwrap());
    std::fs::remove_dir(dir).unwrap();
}

#[test]
fn sanitize_controller_strips_control_chars_and_bounds_length() {
    assert_eq!(sanitize_controller("Alice\nAllow\r\tBob"), "AliceAllowBob");
    assert_eq!(sanitize_controller("  \n\t  "), "A remote participant");
    assert_eq!(sanitize_controller(&"a".repeat(100)).len(), 64);
}

#[tauri::command]
fn open_help_link(kind: String) -> Result<(), String> {
    let url = match kind.as_str() {
        "donate" => "https://nowpayments.io/donation/MattDev",
        "github" => "https://github.com/MatinDehghanian/Tiscord",
        "issues" => "https://github.com/MatinDehghanian/Tiscord/issues",
        _ => return Err("unknown help link".into()),
    };
    #[cfg(target_os = "windows")]
    let child = {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        std::process::Command::new("cmd")
            .args(["/C", "start", "", url])
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
    };
    #[cfg(target_os = "macos")]
    let child = std::process::Command::new("open").arg(url).spawn();
    #[cfg(target_os = "linux")]
    let child = std::process::Command::new("xdg-open").arg(url).spawn();
    let mut child = child.map_err(|e| e.to_string())?;
    // Reap the helper process in the background so it does not linger as a zombie.
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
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
            if !args.iter().any(|arg| arg == STARTUP_ARG) {
                show_main_window(app);
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_autostart::init(tauri_plugin_autostart::MacosLauncher::LaunchAgent, Some(vec![STARTUP_ARG])))
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(spawn_agent())
        .manage(ptt::PttMonitor::default())
        .manage(screen::Capture::default())
        .manage(updater::PendingUpdate::default())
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
            updater::updater_current_version,
            updater::updater_check,
            updater::updater_install,
            open_help_link
        ])
        .on_window_event(|window, event| {
            // Keep voice calls running in the background when the main window is closed.
            if window.label() == "main"
                && let WindowEvent::CloseRequested { api, .. } = event
            {
                api.prevent_close();
                window.state::<screen::Capture>().revoke(None);
                let _ = window.hide();
            }
        })
        .setup(|app| {
            // Panic button: works even if the window is hidden or unresponsive.
            let kill = Shortcut::new(Some(Modifiers::CONTROL | Modifiers::ALT | Modifiers::SHIFT), Code::KeyQ);
            let kill_mac = Shortcut::new(Some(Modifiers::META | Modifiers::ALT | Modifiers::SHIFT), Code::KeyQ);
            let handle = app.handle().clone();
            app.global_shortcut().on_shortcuts([kill, kill_mac], move |_app, _sc, ev| {
                if ev.state == ShortcutState::Pressed {
                    handle.state::<screen::Capture>().revoke(None);
                    let _ = handle.state::<Agent>().tx.send(Cmd::Revoke);
                    let _ = handle.emit("remote-revoked", ());
                }
            })?;

            // System tray with quick voice controls, updater, and clean exit.
            let show_i = MenuItem::with_id(app, "show", "Show / Hide Tiscord", true, None::<&str>)?;
            let sep1 = PredefinedMenuItem::separator(app)?;
            let mute_i = MenuItem::with_id(app, "mute", "Toggle Mute", true, None::<&str>)?;
            let deafen_i = MenuItem::with_id(app, "deafen", "Toggle Deafen", true, None::<&str>)?;
            let sep2 = PredefinedMenuItem::separator(app)?;
            let update_i = MenuItem::with_id(app, "check-updates", "Check for Updates…", true, None::<&str>)?;
            let quit_i = MenuItem::with_id(app, "quit", "Quit Tiscord", true, None::<&str>)?;
            let tray_menu = Menu::with_items(app, &[&show_i, &sep1, &mute_i, &deafen_i, &sep2, &update_i, &quit_i])?;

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
            let autostart = std::env::args_os().any(|arg| arg == STARTUP_ARG);
            let tray = startup_tray(app.handle().clone(), None).unwrap_or(false);
            if startup_visibility(autostart, tray) {
                show_main_window(app.handle());
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running Tiscord");
}
