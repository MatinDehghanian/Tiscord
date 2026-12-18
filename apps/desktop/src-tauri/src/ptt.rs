//! System-wide push-to-talk key monitor.
//!
//! On Windows and macOS this polls the OS key state non-destructively (`GetAsyncKeyState` /
//! `CGEventSourceKeyState`) so the bound key is *never swallowed* in games, chat or other apps,
//! and standalone modifier keys (Ctrl, Alt, Shift, CapsLock) work cleanly.
//! The monitor thread sleeps on a condvar (0% CPU) whenever PTT is inactive.
//! On Linux it falls back to `tauri-plugin-global-shortcut`.
use tauri::{AppHandle, Emitter};

#[cfg(any(target_os = "windows", target_os = "macos"))]
mod poll {
    use std::{
        sync::{Arc, Condvar, Mutex},
        time::Duration,
    };

    use super::*;

    #[derive(Clone, Copy)]
    struct Binding {
        key: i32,
        modifiers: [Option<(i32, i32)>; 4],
    }

    impl Binding {
        fn parse(code: &str) -> Option<Self> {
            let mut parts = code.rsplit('+');
            let key = os_keycode(parts.next()?)?;
            let mut modifiers = [None; 4];
            for part in parts {
                let (index, name) = match part {
                    "Ctrl" => (0, "Control"),
                    "Alt" => (1, "Alt"),
                    "Shift" => (2, "Shift"),
                    "Meta" => (3, "Meta"),
                    _ => return None,
                };
                modifiers[index] = Some((
                    os_keycode(&format!("{name}Left"))?,
                    os_keycode(&format!("{name}Right"))?,
                ));
            }
            Some(Self { key, modifiers })
        }

        fn held(self) -> bool {
            is_key_down(self.key)
                && self
                    .modifiers
                    .iter()
                    .flatten()
                    .all(|&(left, right)| is_key_down(left) || is_key_down(right))
        }
    }

    pub fn supported(code: &str) -> bool {
        Binding::parse(code).is_some()
    }

    struct Shared {
        key: Option<Binding>,
        app: Option<AppHandle>,
    }

    pub struct PttMonitor {
        state: Arc<(Mutex<Shared>, Condvar)>,
    }

    impl Default for PttMonitor {
        fn default() -> Self {
            let state = Arc::new((
                Mutex::new(Shared {
                    key: None,
                    app: None,
                }),
                Condvar::new(),
            ));
            let bg = state.clone();
            std::thread::spawn(move || run_loop(bg));
            Self { state }
        }
    }

    impl PttMonitor {
        pub fn set(&self, app: AppHandle, code: Option<String>) -> Result<(), String> {
            let mapped = match code {
                Some(c) => Some(
                    Binding::parse(&c)
                        .ok_or_else(|| format!("Unsupported push-to-talk key: {c}"))?,
                ),
                None => None,
            };
            let (lock, cvar) = &*self.state;
            let mut guard = lock.lock().map_err(|e| e.to_string())?;
            guard.app = Some(app);
            guard.key = mapped;
            cvar.notify_all();
            Ok(())
        }
    }

    fn run_loop(state: Arc<(Mutex<Shared>, Condvar)>) {
        let (lock, cvar) = &*state;
        let mut was_down = false;
        let mut last_app: Option<AppHandle> = None;

        loop {
            let (vk, app) = {
                let mut guard = lock.lock().unwrap_or_else(|e| e.into_inner());
                while guard.key.is_none() {
                    if was_down {
                        was_down = false;
                        if let Some(a) = guard.app.as_ref().or(last_app.as_ref()) {
                            let _ = a.emit("ptt", false);
                        }
                    }
                    guard = cvar.wait(guard).unwrap_or_else(|e| e.into_inner());
                }
                (guard.key.unwrap(), guard.app.clone())
            };
            if let Some(ref a) = app {
                last_app = Some(a.clone());
            }

            let down = vk.held();
            if down != was_down {
                was_down = down;
                if let Some(ref a) = app {
                    let _ = a.emit("ptt", down);
                }
            }
            std::thread::sleep(Duration::from_millis(15));
        }
    }

    #[cfg(target_os = "windows")]
    fn is_key_down(vk: i32) -> bool {
        // High bit is set while the key is physically down.
        unsafe { windows_sys::Win32::UI::Input::KeyboardAndMouse::GetAsyncKeyState(vk) < 0 }
    }

    #[cfg(target_os = "windows")]
    pub(crate) fn os_keycode(code: &str) -> Option<i32> {
        if let Some(rest) = code.strip_prefix("Key") {
            let b = rest.as_bytes();
            if b.len() == 1 && b[0].is_ascii_uppercase() {
                return Some(b[0] as i32); // 'A'..'Z' == 0x41..0x5A
            }
        }
        if let Some(rest) = code.strip_prefix("Digit") {
            let b = rest.as_bytes();
            if b.len() == 1 && b[0].is_ascii_digit() {
                return Some(b[0] as i32); // '0'..'9' == 0x30..0x39
            }
        }
        if let Some(rest) = code.strip_prefix("Numpad") {
            let b = rest.as_bytes();
            if b.len() == 1 && b[0].is_ascii_digit() {
                return Some(0x60 + (b[0] - b'0') as i32);
            }
        }
        Some(match code {
            "F1" => 0x70,
            "F2" => 0x71,
            "F3" => 0x72,
            "F4" => 0x73,
            "F5" => 0x74,
            "F6" => 0x75,
            "F7" => 0x76,
            "F8" => 0x77,
            "F9" => 0x78,
            "F10" => 0x79,
            "F11" => 0x7A,
            "F12" => 0x7B,
            "Space" => 0x20,
            "Tab" => 0x09,
            "CapsLock" => 0x14,
            "MetaLeft" => 0x5B,
            "MetaRight" => 0x5C,
            "Enter" => 0x0D,
            "Backspace" => 0x08,
            "ShiftLeft" => 0xA0,
            "ShiftRight" => 0xA1,
            "ControlLeft" => 0xA2,
            "ControlRight" => 0xA3,
            "AltLeft" => 0xA4,
            "AltRight" => 0xA5,
            "Backquote" => 0xC0,
            "Minus" => 0xBD,
            "Equal" => 0xBB,
            "BracketLeft" => 0xDB,
            "BracketRight" => 0xDD,
            "Backslash" => 0xDC,
            "Semicolon" => 0xBA,
            "Quote" => 0xDE,
            "Comma" => 0xBC,
            "Period" => 0xBE,
            "Slash" => 0xBF,
            "Insert" => 0x2D,
            "Delete" => 0x2E,
            "Home" => 0x24,
            "End" => 0x23,
            "PageUp" => 0x21,
            "PageDown" => 0x22,
            "ArrowLeft" => 0x25,
            "ArrowUp" => 0x26,
            "ArrowRight" => 0x27,
            "ArrowDown" => 0x28,
            "NumpadMultiply" => 0x6A,
            "NumpadAdd" => 0x6B,
            "NumpadSubtract" => 0x6D,
            "NumpadDecimal" => 0x6E,
            "NumpadDivide" => 0x6F,
            "MouseMiddle" => 0x04,
            "Mouse3" => 0x05,
            "Mouse4" => 0x06,
            _ => return None,
        })
    }

    #[cfg(target_os = "macos")]
    fn is_key_down(keycode: i32) -> bool {
        #[link(name = "CoreGraphics", kind = "framework")]
        unsafe extern "C" {
            fn CGEventSourceKeyState(state_id: i32, key: u16) -> bool;
        }
        // kCGEventSourceStateCombinedSessionState = 0
        unsafe { CGEventSourceKeyState(0, keycode as u16) }
    }

    #[cfg(target_os = "macos")]
    pub(crate) fn os_keycode(code: &str) -> Option<i32> {
        // Standard Carbon virtual keycodes (HIToolbox/Events.h)
        Some(match code {
            "KeyA" => 0x00,
            "KeyS" => 0x01,
            "KeyD" => 0x02,
            "KeyF" => 0x03,
            "KeyH" => 0x04,
            "KeyG" => 0x05,
            "KeyZ" => 0x06,
            "KeyX" => 0x07,
            "KeyC" => 0x08,
            "KeyV" => 0x09,
            "KeyB" => 0x0B,
            "KeyQ" => 0x0C,
            "KeyW" => 0x0D,
            "KeyE" => 0x0E,
            "KeyR" => 0x0F,
            "KeyY" => 0x10,
            "KeyT" => 0x11,
            "Digit1" => 0x12,
            "Digit2" => 0x13,
            "Digit3" => 0x14,
            "Digit4" => 0x15,
            "Digit6" => 0x16,
            "Digit5" => 0x17,
            "Equal" => 0x18,
            "Digit9" => 0x19,
            "Digit7" => 0x1A,
            "Minus" => 0x1B,
            "Digit8" => 0x1C,
            "Digit0" => 0x1D,
            "BracketRight" => 0x1E,
            "KeyO" => 0x1F,
            "KeyU" => 0x20,
            "BracketLeft" => 0x21,
            "KeyI" => 0x22,
            "KeyP" => 0x23,
            "KeyL" => 0x25,
            "KeyJ" => 0x26,
            "Quote" => 0x27,
            "KeyK" => 0x28,
            "Semicolon" => 0x29,
            "Backslash" => 0x2A,
            "Comma" => 0x2B,
            "Slash" => 0x2C,
            "KeyN" => 0x2D,
            "KeyM" => 0x2E,
            "Period" => 0x2F,
            "Tab" => 0x30,
            "Space" => 0x31,
            "Backquote" => 0x32,
            "MetaLeft" => 0x37,
            "MetaRight" => 0x36,
            "Enter" => 0x24,
            "Backspace" => 0x33,
            "ShiftLeft" => 0x38,
            "CapsLock" => 0x39,
            "AltLeft" => 0x3A,
            "ControlLeft" => 0x3B,
            "ShiftRight" => 0x3C,
            "AltRight" => 0x3D,
            "ControlRight" => 0x3E,
            "F1" => 0x7A,
            "F2" => 0x78,
            "F3" => 0x63,
            "F4" => 0x76,
            "F5" => 0x60,
            "F6" => 0x61,
            "F7" => 0x62,
            "F8" => 0x64,
            "F9" => 0x65,
            "F10" => 0x6D,
            "F11" => 0x67,
            "F12" => 0x6F,
            "ArrowLeft" => 0x7B,
            "ArrowRight" => 0x7C,
            "ArrowDown" => 0x7D,
            "ArrowUp" => 0x7E,
            _ => return None,
        })
    }

    #[cfg(test)]
    mod tests {
        use super::os_keycode;

        #[test]
        fn maps_common_ptt_codes() {
            assert!(super::supported("Ctrl+Shift+KeyV"));
            assert!(!super::supported("Bad+KeyV"));
            #[cfg(target_os = "windows")]
            assert!(super::supported("Mouse3"));
            assert!(os_keycode("KeyV").is_some());
            assert!(os_keycode("ControlLeft").is_some());
            assert!(os_keycode("AltLeft").is_some());
            assert!(os_keycode("CapsLock").is_some());
            assert!(os_keycode("Backquote").is_some());
            assert!(os_keycode("F8").is_some());
            assert!(os_keycode("NotARealKey").is_none());
        }
    }
}

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
mod fallback {
    use std::sync::Mutex;

    use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

    use super::*;

    pub fn supported(code: &str) -> bool {
        crate::parse_global_shortcut(code).is_some() || code.parse::<Shortcut>().is_ok()
    }

    #[derive(Default)]
    pub struct PttMonitor(Mutex<Option<Shortcut>>);

    impl PttMonitor {
        pub fn set(&self, app: AppHandle, code: Option<String>) -> Result<(), String> {
            let gs = app.global_shortcut();
            let mut current = self.0.lock().map_err(|e| e.to_string())?;
            if let Some(old) = current.take() {
                let _ = gs.unregister(old);
                let _ = app.emit("ptt", false);
            }
            let Some(code) = code else { return Ok(()) };
            let shortcut: Shortcut = crate::parse_global_shortcut(&code)
                .or_else(|| code.parse::<Shortcut>().ok())
                .ok_or_else(|| format!("Unsupported key {code}"))?;
            let handle = app.clone();
            gs.on_shortcut(shortcut, move |_app, _sc, ev| {
                let _ = handle.emit("ptt", ev.state == ShortcutState::Pressed);
            })
            .map_err(|e| e.to_string())?;
            *current = Some(shortcut);
            Ok(())
        }
    }

    #[cfg(test)]
    mod tests {
        #[test]
        fn linux_fallback_parses_dom_keybinds_and_rejects_invalid() {
            assert!(super::supported("Ctrl+Shift+KeyV"));
            assert!(super::supported("KeyV"));
            assert!(super::supported("F8"));
            assert!(super::supported("Backquote"));
            assert!(!super::supported("NotARealKey"));
        }
    }
}

#[cfg(any(target_os = "windows", target_os = "macos"))]
pub use poll::{PttMonitor, supported};

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
pub use fallback::{PttMonitor, supported};
