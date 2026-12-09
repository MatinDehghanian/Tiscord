//! Tiscord desktop shell (Tauri 2). Hosts the shared web UI and owns the only code path that
//! can inject mouse/keyboard input on this machine, behind a native consent dialog.
use std::sync::mpsc::{Sender, channel};

use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};
use tiscord_remote::{EnigoBackend, Grant, InputEvent, Mode, RemoteGate};

enum Cmd {
    Grant(Grant, Sender<Result<(), String>>),
    Revoke,
    Input(InputEvent),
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
                Cmd::Revoke => {
                    if let Some(g) = &gate {
                        g.revoke();
                    }
                }
                Cmd::Input(ev) => {
                    if let Some(g) = &gate {
                        let _ = g.apply(ev);
                    }
                }
            }
        }
    });
    Agent { tx }
}

/// Ask the host (natively) whether to allow control, then arm the input gate.
/// Returns false if the host declined or input injection is unavailable.
#[tauri::command]
async fn remote_grant(
    app: AppHandle,
    agent: State<'_, Agent>,
    session_id: String,
    controller: String,
    mode: String,
) -> Result<bool, String> {
    if mode != "control" {
        return Ok(true); // view-only needs no native capability
    }
    let dialog_app = app.clone();
    let allowed = tauri::async_runtime::spawn_blocking(move || {
        dialog_app
            .dialog()
            .message(format!(
                "{controller} will be able to move your mouse and type on this computer until you stop the session.\n\nStop anytime with Ctrl/Cmd+Alt+Shift+Q."
            ))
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
fn remote_input(agent: State<'_, Agent>, event: InputEvent) {
    let _ = agent.tx.send(Cmd::Input(event));
}

/// Push-to-talk: register `code` (a DOM `KeyboardEvent.code`, e.g. "KeyV") as a system-wide hotkey
/// that emits `ptt` events (true on press, false on release) so it works while a game has focus.
/// Pass null to unregister.
#[tauri::command]
fn ptt_set(app: AppHandle, state: State<'_, PttKey>, code: Option<String>) -> Result<(), String> {
    let gs = app.global_shortcut();
    let mut current = state.0.lock().map_err(|e| e.to_string())?;
    if let Some(old) = current.take() {
        let _ = gs.unregister(old);
    }
    let Some(code) = code else { return Ok(()) };
    let shortcut: Shortcut = code.parse().map_err(|e| format!("unsupported key {code}: {e}"))?;
    let handle = app.clone();
    gs.on_shortcut(shortcut, move |_app, _sc, ev| {
        let _ = handle.emit("ptt", ev.state == ShortcutState::Pressed);
    })
    .map_err(|e| e.to_string())?;
    *current = Some(shortcut);
    Ok(())
}

#[derive(Default)]
struct PttKey(std::sync::Mutex<Option<Shortcut>>);

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .manage(spawn_agent())
        .manage(PttKey::default())
        .invoke_handler(tauri::generate_handler![remote_grant, remote_revoke, remote_input, ptt_set])
        .setup(|app| {
            // Panic button: works even if the window is hidden or unresponsive.
            let kill = Shortcut::new(Some(Modifiers::CONTROL | Modifiers::ALT | Modifiers::SHIFT), Code::KeyQ);
            let kill_mac = Shortcut::new(Some(Modifiers::META | Modifiers::ALT | Modifiers::SHIFT), Code::KeyQ);
            let handle = app.handle().clone();
            app.global_shortcut().on_shortcuts([kill, kill_mac], move |_app, _sc, ev| {
                if ev.state == ShortcutState::Pressed {
                    let _ = handle.state::<Agent>().tx.send(Cmd::Revoke);
                    let _ = handle.emit("remote-revoked", ());
                }
            })?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running Tiscord");
}
