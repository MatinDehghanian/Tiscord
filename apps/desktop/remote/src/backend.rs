use std::collections::HashSet;

use enigo::{
    Axis, Button as EButton, Coordinate, Direction, Enigo, Key, Keyboard, Mouse, Settings,
};

use crate::{Button, DisplayRect, InputEvent, RemoteError};

pub trait InputBackend {
    fn apply(&mut self, ev: &InputEvent) -> Result<(), RemoteError>;
    /// Release every key/button this backend pressed (called when control ends).
    fn release_all(&mut self);
    /// Optionally map normalized mouse coordinates onto a specific monitor rectangle.
    fn set_display(&mut self, _rect: Option<DisplayRect>) {}
}

pub struct EnigoBackend {
    enigo: Enigo,
    keys_down: HashSet<String>,
    buttons_down: HashSet<u8>,
    display: Option<DisplayRect>,
}

impl EnigoBackend {
    pub fn new() -> Result<Self, RemoteError> {
        let enigo =
            Enigo::new(&Settings::default()).map_err(|e| RemoteError::Backend(e.to_string()))?;
        Ok(Self {
            enigo,
            keys_down: HashSet::new(),
            buttons_down: HashSet::new(),
            display: None,
        })
    }
}

fn be<E: std::fmt::Display>(e: E) -> RemoteError {
    RemoteError::Backend(e.to_string())
}

fn map_key(name: &str) -> Option<Key> {
    Some(match name {
        "Enter" => Key::Return,
        "Backspace" => Key::Backspace,
        "Tab" => Key::Tab,
        "Escape" => Key::Escape,
        "Delete" => Key::Delete,
        "CapsLock" => Key::CapsLock,
        "ArrowUp" => Key::UpArrow,
        "ArrowDown" => Key::DownArrow,
        "ArrowLeft" => Key::LeftArrow,
        "ArrowRight" => Key::RightArrow,
        "Home" => Key::Home,
        "End" => Key::End,
        "PageUp" => Key::PageUp,
        "PageDown" => Key::PageDown,
        "Shift" => Key::Shift,
        "Control" => Key::Control,
        "Alt" => Key::Alt,
        "Meta" => Key::Meta,
        " " => Key::Space,
        "F1" => Key::F1,
        "F2" => Key::F2,
        "F3" => Key::F3,
        "F4" => Key::F4,
        "F5" => Key::F5,
        "F6" => Key::F6,
        "F7" => Key::F7,
        "F8" => Key::F8,
        "F9" => Key::F9,
        "F10" => Key::F10,
        "F11" => Key::F11,
        "F12" => Key::F12,
        "AudioVolumeUp" => Key::VolumeUp,
        "AudioVolumeDown" => Key::VolumeDown,
        "AudioVolumeMute" => Key::VolumeMute,
        "MediaPlayPause" => Key::MediaPlayPause,
        "MediaTrackNext" => Key::MediaNextTrack,
        "MediaTrackPrevious" => Key::MediaPrevTrack,
        #[cfg(any(target_os = "windows", all(unix, not(target_os = "macos"))))]
        "Insert" => Key::Insert,
        #[cfg(any(target_os = "windows", all(unix, not(target_os = "macos"))))]
        "PrintScreen" => Key::PrintScr,
        #[cfg(any(target_os = "windows", all(unix, not(target_os = "macos"))))]
        "Pause" => Key::Pause,
        #[cfg(any(target_os = "windows", all(unix, not(target_os = "macos"))))]
        "NumLock" => Key::Numlock,
        s if s.chars().count() == 1 => Key::Unicode(s.chars().next()?),
        _ => return None,
    })
}

/// When a shortcut modifier (Ctrl/Alt/Meta) is held, map physical DOM `code` ("KeyC", "Digit1")
/// to its Latin character so shortcuts work even if the controller uses a non-Latin keyboard layout.
fn shortcut_char_from_code(code: &str) -> Option<char> {
    if let Some(rest) = code.strip_prefix("Key") {
        let ch = rest.chars().next()?;
        if rest.len() == 1 && ch.is_ascii_alphabetic() {
            return Some(ch.to_ascii_lowercase());
        }
    }
    if let Some(rest) = code.strip_prefix("Digit") {
        let ch = rest.chars().next()?;
        if rest.len() == 1 && ch.is_ascii_digit() {
            return Some(ch);
        }
    }
    None
}

fn is_modifier(name: &str) -> bool {
    matches!(name, "Shift" | "Control" | "Alt" | "Meta")
}

impl InputBackend for EnigoBackend {
    fn set_display(&mut self, rect: Option<DisplayRect>) {
        self.display = rect.filter(|r| r.width > 0 && r.height > 0);
    }

    fn apply(&mut self, ev: &InputEvent) -> Result<(), RemoteError> {
        match ev {
            InputEvent::MouseMove { x, y } => {
                let (ox, oy, w, h) = match self.display {
                    Some(d) => (d.x, d.y, d.width, d.height),
                    None => {
                        let (w, h) = self.enigo.main_display().map_err(be)?;
                        (0, 0, w, h)
                    }
                };
                let px = ox + (x * (w - 1).max(0) as f64).round() as i32;
                let py = oy + (y * (h - 1).max(0) as f64).round() as i32;
                self.enigo.move_mouse(px, py, Coordinate::Abs).map_err(be)
            }
            InputEvent::MouseButton { button, down } => {
                let (b, id) = match button {
                    Button::Left => (EButton::Left, 0u8),
                    Button::Middle => (EButton::Middle, 1),
                    Button::Right => (EButton::Right, 2),
                };
                if *down {
                    self.buttons_down.insert(id);
                } else {
                    self.buttons_down.remove(&id);
                }
                self.enigo
                    .button(
                        b,
                        if *down {
                            Direction::Press
                        } else {
                            Direction::Release
                        },
                    )
                    .map_err(be)
            }
            InputEvent::Scroll { dx, dy } => {
                if *dy != 0 {
                    self.enigo.scroll(*dy, Axis::Vertical).map_err(be)?;
                }
                if *dx != 0 {
                    self.enigo.scroll(*dx, Axis::Horizontal).map_err(be)?;
                }
                Ok(())
            }
            InputEvent::Key { key, code, down } => {
                let has_shortcut_mod = self.keys_down.contains("Control")
                    || self.keys_down.contains("Alt")
                    || self.keys_down.contains("Meta");
                let resolved = if has_shortcut_mod {
                    code.as_deref()
                        .and_then(shortcut_char_from_code)
                        .map(Key::Unicode)
                        .or_else(|| map_key(key))
                } else {
                    map_key(key)
                };
                let Some(k) = resolved else { return Ok(()) }; // unknown keys are ignored
                if let Key::Unicode(_) = k {
                    // Printable characters are sent as one click on key-down and nothing on key-up.
                    // When the character has no virtual key in the host's keyboard layout, enigo
                    // falls back to typing it as text for *both* Press and Release, which typed
                    // every character twice on Windows. Modifiers (Ctrl/Alt/Shift) are separate
                    // press/release events, so shortcuts like Ctrl+C still work.
                    return if *down {
                        self.enigo.key(k, Direction::Click).map_err(be)
                    } else {
                        Ok(())
                    };
                }
                if *down {
                    // Avoid redundant Press events when a modifier key auto-repeats.
                    if is_modifier(key) && self.keys_down.contains(key) {
                        return Ok(());
                    }
                    self.keys_down.insert(key.clone());
                } else {
                    self.keys_down.remove(key);
                }
                self.enigo
                    .key(
                        k,
                        if *down {
                            Direction::Press
                        } else {
                            Direction::Release
                        },
                    )
                    .map_err(be)
            }
        }
    }

    fn release_all(&mut self) {
        for k in std::mem::take(&mut self.keys_down) {
            if let Some(k) = map_key(&k) {
                let _ = self.enigo.key(k, Direction::Release);
            }
        }
        for id in std::mem::take(&mut self.buttons_down) {
            let b = match id {
                0 => EButton::Left,
                1 => EButton::Middle,
                _ => EButton::Right,
            };
            let _ = self.enigo.button(b, Direction::Release);
        }
    }
}
