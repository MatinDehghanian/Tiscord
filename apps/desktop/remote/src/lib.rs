//! Host-side input injection for "Ask to Remote Desktop".
//!
//! Safety model: nothing is injected unless a [`Grant`] in `control` mode is active, and the grant
//! is only ever created by the desktop shell after the host has confirmed in a native dialog.
//! Events are validated (finite, clamped coordinates; bounded key names) before they reach the OS.
use std::sync::Mutex;

use serde::Deserialize;

mod backend;
pub use backend::{EnigoBackend, InputBackend};

#[derive(Debug, thiserror::Error)]
pub enum RemoteError {
    #[error("no active remote control grant")]
    NotGranted,
    #[error("invalid input event: {0}")]
    Invalid(&'static str),
    #[error("input backend error: {0}")]
    Backend(String),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    View,
    Control,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Button {
    Left,
    Middle,
    Right,
}

/// Input events sent by the controller over the LiveKit data channel.
/// Coordinates are normalised to the shared screen: 0.0..=1.0 on both axes.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum InputEvent {
    MouseMove {
        x: f64,
        y: f64,
    },
    MouseButton {
        button: Button,
        down: bool,
    },
    Scroll {
        dx: i32,
        dy: i32,
    },
    /// `key` follows DOM `KeyboardEvent.key` (e.g. "a", "Enter", "Control").
    /// `code` optionally carries `KeyboardEvent.code` (e.g. "KeyC") so modifier shortcuts
    /// still work when the controller is using a non-Latin keyboard layout.
    Key {
        key: String,
        #[serde(default)]
        code: Option<String>,
        down: bool,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
pub struct DisplayRect {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Grant {
    pub session_id: String,
    pub mode: Mode,
}

/// Holds the current grant and applies events through a backend only while control is granted.
pub struct RemoteGate<B: InputBackend> {
    grant: Mutex<Option<Grant>>,
    backend: Mutex<B>,
}

impl<B: InputBackend> RemoteGate<B> {
    pub fn new(backend: B) -> Self {
        Self {
            grant: Mutex::new(None),
            backend: Mutex::new(backend),
        }
    }

    pub fn grant(&self, g: Grant) {
        // Release any leftover input from a previous session before installing a new grant.
        if let Ok(mut b) = self.backend.lock() {
            b.release_all();
            b.set_display(None);
        }
        *self.grant.lock().unwrap() = Some(g);
    }

    /// Target a specific display rectangle (e.g. a secondary monitor) for normalized mouse moves.
    pub fn set_display(&self, rect: Option<DisplayRect>) {
        if let Ok(mut b) = self.backend.lock() {
            b.set_display(rect);
        }
    }

    /// Revoking also releases anything the controller left pressed.
    pub fn revoke(&self) {
        *self.grant.lock().unwrap() = None;
        if let Ok(mut b) = self.backend.lock() {
            b.release_all();
            b.set_display(None);
        }
    }

    pub fn current(&self) -> Option<Grant> {
        self.grant.lock().unwrap().clone()
    }

    pub fn apply(&self, ev: InputEvent) -> Result<(), RemoteError> {
        match self.current() {
            Some(Grant {
                mode: Mode::Control,
                ..
            }) => {}
            _ => return Err(RemoteError::NotGranted),
        }
        let ev = validate(ev)?;
        self.backend.lock().unwrap().apply(&ev)
    }

    /// Apply input only if an active `Control` grant matches `session_id`.
    pub fn apply_for(&self, session_id: &str, ev: InputEvent) -> Result<(), RemoteError> {
        match self.current() {
            Some(Grant {
                mode: Mode::Control,
                session_id: ref granted,
            }) if granted == session_id => {}
            _ => return Err(RemoteError::NotGranted),
        }
        let ev = validate(ev)?;
        self.backend.lock().unwrap().apply(&ev)
    }
}

fn validate(ev: InputEvent) -> Result<InputEvent, RemoteError> {
    Ok(match ev {
        InputEvent::MouseMove { x, y } => {
            if !x.is_finite() || !y.is_finite() {
                return Err(RemoteError::Invalid("non-finite coordinate"));
            }
            InputEvent::MouseMove {
                x: x.clamp(0.0, 1.0),
                y: y.clamp(0.0, 1.0),
            }
        }
        InputEvent::Scroll { dx, dy } => InputEvent::Scroll {
            dx: dx.clamp(-50, 50),
            dy: dy.clamp(-50, 50),
        },
        InputEvent::Key {
            ref key, ref code, ..
        } => {
            if key.is_empty() || key.chars().count() > 24 {
                return Err(RemoteError::Invalid("bad key name"));
            }
            if let Some(c) = code
                && (c.is_empty() || c.chars().count() > 24)
            {
                return Err(RemoteError::Invalid("bad key code"));
            }
            ev
        }
        other => other,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Default)]
    struct Mock {
        events: Vec<InputEvent>,
        released: bool,
    }
    impl InputBackend for Mock {
        fn apply(&mut self, ev: &InputEvent) -> Result<(), RemoteError> {
            self.events.push(ev.clone());
            Ok(())
        }
        fn release_all(&mut self) {
            self.released = true;
        }
    }

    fn gate() -> RemoteGate<Mock> {
        RemoteGate::new(Mock::default())
    }

    #[test]
    fn nothing_injected_without_grant() {
        let g = gate();
        assert!(matches!(
            g.apply(InputEvent::Scroll { dx: 0, dy: 1 }),
            Err(RemoteError::NotGranted)
        ));
        assert!(g.backend.lock().unwrap().events.is_empty());
    }

    #[test]
    fn view_mode_never_injects() {
        let g = gate();
        g.grant(Grant {
            session_id: "s".into(),
            mode: Mode::View,
        });
        assert!(matches!(
            g.apply(InputEvent::MouseMove { x: 0.5, y: 0.5 }),
            Err(RemoteError::NotGranted)
        ));
    }

    #[test]
    fn control_mode_injects_clamped_events_until_revoked() {
        let g = gate();
        g.grant(Grant {
            session_id: "s".into(),
            mode: Mode::Control,
        });
        g.apply(InputEvent::MouseMove { x: 3.0, y: -1.0 }).unwrap();
        assert_eq!(
            g.backend.lock().unwrap().events[0],
            InputEvent::MouseMove { x: 1.0, y: 0.0 }
        );
        g.revoke();
        assert!(g.backend.lock().unwrap().released);
        assert!(matches!(
            g.apply(InputEvent::Scroll { dx: 0, dy: 1 }),
            Err(RemoteError::NotGranted)
        ));
    }

    #[test]
    fn rejects_garbage() {
        let g = gate();
        g.grant(Grant {
            session_id: "s".into(),
            mode: Mode::Control,
        });
        assert!(
            g.apply(InputEvent::MouseMove {
                x: f64::NAN,
                y: 0.0
            })
            .is_err()
        );
        assert!(
            g.apply(InputEvent::Key {
                key: String::new(),
                code: None,
                down: true
            })
            .is_err()
        );
        assert!(
            g.apply(InputEvent::Key {
                key: "x".repeat(40),
                code: None,
                down: true
            })
            .is_err()
        );
        assert!(
            g.apply(InputEvent::Key {
                key: "a".into(),
                code: Some("x".repeat(40)),
                down: true
            })
            .is_err()
        );
    }

    #[test]
    fn rejects_mismatched_session_id() {
        let g = gate();
        g.grant(Grant {
            session_id: "sess-1".into(),
            mode: Mode::Control,
        });
        assert!(matches!(
            g.apply_for("sess-2", InputEvent::Scroll { dx: 0, dy: 1 }),
            Err(RemoteError::NotGranted)
        ));
        assert!(g.backend.lock().unwrap().events.is_empty());
        g.apply_for("sess-1", InputEvent::Scroll { dx: 0, dy: 1 })
            .unwrap();
        assert_eq!(g.backend.lock().unwrap().events.len(), 1);
    }

    #[test]
    fn parses_wire_format() {
        let ev: InputEvent =
            serde_json_like(r#"{"type":"mouse_button","button":"left","down":true}"#);
        assert_eq!(
            ev,
            InputEvent::MouseButton {
                button: Button::Left,
                down: true
            }
        );
        let kev: InputEvent =
            serde_json_like(r#"{"type":"key","key":"ز","code":"KeyC","down":true}"#);
        assert_eq!(
            kev,
            InputEvent::Key {
                key: "ز".into(),
                code: Some("KeyC".into()),
                down: true
            }
        );
    }

    // serde_json is a dev-dependency only
    fn serde_json_like(s: &str) -> InputEvent {
        serde_json::from_str(s).unwrap()
    }
}
