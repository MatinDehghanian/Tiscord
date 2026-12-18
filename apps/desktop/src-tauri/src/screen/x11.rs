// Adapt RustDesk scrap's root-window rectangle capture to safe x11rb replies.
// Avoid persistent shared-memory segments and XWayland's incomplete desktop.
use super::{Display, Format};
use x11rb::{
    connection::Connection,
    protocol::{
        randr::{ConnectionExt as _, MonitorInfo},
        xproto::{ConnectionExt as _, ImageFormat, ImageOrder, Window},
    },
    rust_connection::RustConnection,
};

fn connect() -> Result<(RustConnection, Window), String> {
    let (connection, index) = x11rb::connect(None).map_err(|e| e.to_string())?;
    let setup = connection.setup();
    let screen = &setup.roots[index];
    let bgra = setup.image_byte_order == ImageOrder::LSB_FIRST
        && setup
            .pixmap_formats
            .iter()
            .any(|f| f.depth == screen.root_depth && f.bits_per_pixel == 32)
        && screen
            .allowed_depths
            .iter()
            .flat_map(|d| &d.visuals)
            .any(|v| {
                v.visual_id == screen.root_visual
                    && (v.red_mask, v.green_mask, v.blue_mask) == (0xff0000, 0xff00, 0xff)
            });
    if !bgra {
        return Err("Unsupported X11 pixel format".into());
    }
    let root = screen.root;
    Ok((connection, root))
}

fn monitors(conn: &RustConnection, root: Window) -> Result<Vec<MonitorInfo>, String> {
    let reply = conn
        .randr_get_monitors(root, true)
        .map_err(|e| e.to_string())?
        .reply()
        .map_err(|e| e.to_string())?;
    Ok(reply
        .monitors
        .into_iter()
        .filter(|m| {
            m.width > 0 && m.height > 0 && u32::from(m.width) * u32::from(m.height) <= 8192 * 4320
        })
        .collect())
}

fn display(root: Window, m: &MonitorInfo, i: usize) -> Display {
    Display {
        id: format!(
            "{}:{}:{}:{}:{}:{}",
            root, m.name, m.x, m.y, m.width, m.height
        ),
        label: if m.primary {
            "Main display".into()
        } else {
            format!("Display {}", i + 1)
        },
        width: m.width.into(),
        height: m.height.into(),
        audio: false,
    }
}

pub fn displays() -> Result<Vec<Display>, String> {
    if std::env::var_os("WAYLAND_DISPLAY").is_some()
        || std::env::var("XDG_SESSION_TYPE").is_ok_and(|s| s.eq_ignore_ascii_case("wayland"))
        || !std::env::var("DISPLAY").is_ok_and(|s| s.starts_with(':') || s.starts_with("unix:"))
    {
        return Ok(vec![]);
    }
    let (conn, root) = connect()?;
    Ok(monitors(&conn, root)?
        .iter()
        .enumerate()
        .map(|(i, m)| display(root, m, i))
        .collect())
}

pub struct Capturer {
    conn: RustConnection,
    root: Window,
    monitor: MonitorInfo,
    format: Format,
    pixels: Vec<u8>,
    prev: Vec<u8>,
    x_map: Vec<usize>,
}

impl Capturer {
    pub fn new(selected: &Display, format: Format) -> Result<Self, String> {
        let (conn, root) = connect()?;
        let monitor = monitors(&conn, root)?
            .into_iter()
            .enumerate()
            .find(|(i, m)| &display(root, m, *i) == selected)
            .ok_or("Display is no longer connected")?
            .1;
        let w = monitor.width as usize;
        let width = format.width as usize;
        let x_map = if w == width {
            Vec::new()
        } else {
            (0..width).map(|x| (x * w / width) * 4).collect()
        };
        Ok(Self {
            conn,
            root,
            monitor,
            format,
            pixels: Vec::new(),
            prev: Vec::new(),
            x_map,
        })
    }

    pub fn frame(&mut self) -> Result<Vec<u8>, String> {
        let m = &self.monitor;
        let reply = self
            .conn
            .get_image(
                ImageFormat::Z_PIXMAP,
                self.root,
                m.x,
                m.y,
                m.width,
                m.height,
                u32::MAX,
            )
            .map_err(|e| e.to_string())?
            .reply()
            .map_err(|e| e.to_string())?;
        let (w, h) = (m.width as usize, m.height as usize);
        let unchanged = monitors(&self.conn, self.root)?.iter().any(|current| {
            current.name == m.name
                && current.outputs == m.outputs
                && (current.x, current.y, current.width, current.height)
                    == (m.x, m.y, m.width, m.height)
        });
        if reply.data.len() != w * h * 4 || !unchanged {
            return Err("X11 display changed".into());
        }
        let (width, height) = (self.format.width as usize, self.format.height as usize);
        if w == width && h == height {
            if reply.data == self.prev {
                return Ok(Vec::new());
            }
            self.prev = reply.data;
            return self.format.encode(&self.prev);
        }
        self.pixels.resize(width * height * 4, 0);
        for y in 0..height {
            let row_src = (y * h / height) * w * 4;
            let row_dst = y * width * 4;
            for (x, &x_off) in self.x_map.iter().enumerate() {
                let src = row_src + x_off;
                let dst = row_dst + x * 4;
                self.pixels[dst..dst + 4].copy_from_slice(&reply.data[src..src + 4]);
            }
        }
        if self.pixels == self.prev {
            return Ok(Vec::new());
        }
        std::mem::swap(&mut self.pixels, &mut self.prev);
        self.format.encode(&self.prev)
    }
}
