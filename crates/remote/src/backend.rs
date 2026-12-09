use std::collections::HashSet;

use enigo::{Axis, Button as EButton, Coordinate, Direction, Enigo, Key, Keyboard, Mouse, Settings};

use crate::{Button, InputEvent, RemoteError};

pub trait InputBackend {
    fn apply(&mut self, ev: &InputEvent) -> Result<(), RemoteError>;
    /// Release every key/button this backend pressed (called when control ends).
    fn release_all(&mut self);
}

pub struct EnigoBackend {
    enigo: Enigo,
    keys_down: HashSet<String>,
    buttons_down: HashSet<u8>,
}

impl EnigoBackend {
    pub fn new() -> Result<Self, RemoteError> {
        let enigo = Enigo::new(&Settings::default()).map_err(|e| RemoteError::Backend(e.to_string()))?;
        Ok(Self { enigo, keys_down: HashSet::new(), buttons_down: HashSet::new() })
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
        s if s.chars().count() == 1 => Key::Unicode(s.chars().next()?),
        _ => return None,
    })
}

impl InputBackend for EnigoBackend {
    fn apply(&mut self, ev: &InputEvent) -> Result<(), RemoteError> {
        match ev {
            InputEvent::MouseMove { x, y } => {
                let (w, h) = self.enigo.main_display().map_err(be)?;
                let px = (x * (w - 1).max(0) as f64).round() as i32;
                let py = (y * (h - 1).max(0) as f64).round() as i32;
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
                self.enigo.button(b, if *down { Direction::Press } else { Direction::Release }).map_err(be)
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
            InputEvent::Key { key, down } => {
                let Some(k) = map_key(key) else { return Ok(()) }; // unknown keys are ignored
                if let Key::Unicode(_) = k {
                    // Printable characters are sent as one click on key-down and nothing on key-up.
                    // When the character has no virtual key in the host's keyboard layout, enigo
                    // falls back to typing it as text for *both* Press and Release, which typed
                    // every character twice on Windows. Modifiers (Ctrl/Alt/Shift) are separate
                    // press/release events, so shortcuts like Ctrl+C still work.
                    return if *down { self.enigo.key(k, Direction::Click).map_err(be) } else { Ok(()) };
                }
                if *down {
                    self.keys_down.insert(key.clone());
                } else {
                    self.keys_down.remove(key);
                }
                self.enigo.key(k, if *down { Direction::Press } else { Direction::Release }).map_err(be)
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
