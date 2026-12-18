// Adapted from RustDesk libs/scrap/src/dxgi/gdi.rs. See NOTICE.md.
use super::{Display, Format};
use std::ptr::{null, null_mut};
use windows_sys::Win32::Graphics::Gdi::*;

pub fn displays(app: &tauri::AppHandle) -> Result<Vec<Display>, String> {
    Ok(app
        .available_monitors()
        .map_err(|e| e.to_string())?
        .into_iter()
        .filter_map(|m| {
            let id = m.name()?.to_string();
            if id.is_empty() {
                return None;
            }
            let size = m.size();
            Some(Display {
                label: id.trim_start_matches(r"\\.\").into(),
                id,
                width: size.width,
                height: size.height,
                audio: false,
            })
        })
        .collect())
}

pub struct GdiCapturer {
    screen_dc: HDC,
    dc: HDC,
    bmp: HBITMAP,
    width: i32,
    height: i32,
    caps_w: i32,
    caps_h: i32,
    format: Format,
    pixels: Vec<u8>,
    prev: Vec<u8>,
}

impl GdiCapturer {
    pub fn new(display: &Display, format: Format) -> Result<Self, String> {
        let name: Vec<u16> = display.id.encode_utf16().chain(Some(0)).collect();
        unsafe {
            let screen_dc = CreateDCW(name.as_ptr(), null(), null(), null());
            if screen_dc.is_null() {
                return Err("Cannot open this display".into());
            }
            let dc = CreateCompatibleDC(screen_dc);
            if dc.is_null() {
                DeleteDC(screen_dc);
                return Err("Cannot create capture context".into());
            }
            let bmp = CreateCompatibleBitmap(screen_dc, format.width.into(), format.height.into());
            if bmp.is_null() {
                DeleteDC(dc);
                DeleteDC(screen_dc);
                return Err("Cannot allocate capture bitmap".into());
            }
            SetStretchBltMode(dc, HALFTONE);
            SetBrushOrgEx(dc, 0, 0, null_mut());
            let caps_w = GetDeviceCaps(screen_dc, DESKTOPHORZRES as i32);
            let caps_h = GetDeviceCaps(screen_dc, DESKTOPVERTRES as i32);
            Ok(Self {
                screen_dc,
                dc,
                bmp,
                width: display.width as i32,
                height: display.height as i32,
                caps_w,
                caps_h,
                format,
                pixels: vec![0; format.width as usize * format.height as usize * 4],
                prev: Vec::new(),
            })
        }
    }

    pub fn frame(&mut self) -> Result<Vec<u8>, String> {
        let w = self.format.width as i32;
        let h = self.format.height as i32;
        unsafe {
            if self.caps_w > 0
                && self.caps_h > 0
                && (GetDeviceCaps(self.screen_dc, DESKTOPHORZRES as i32) != self.caps_w
                    || GetDeviceCaps(self.screen_dc, DESKTOPVERTRES as i32) != self.caps_h)
            {
                return Err("Display configuration changed".into());
            }
            let previous = SelectObject(self.dc, self.bmp);
            if previous.is_null() || previous as isize == -1 {
                return Err("Cannot select capture bitmap".into());
            }
            let ok = if w == self.width && h == self.height {
                BitBlt(
                    self.dc,
                    0,
                    0,
                    w,
                    h,
                    self.screen_dc,
                    0,
                    0,
                    SRCCOPY | CAPTUREBLT,
                )
            } else {
                StretchBlt(
                    self.dc,
                    0,
                    0,
                    w,
                    h,
                    self.screen_dc,
                    0,
                    0,
                    self.width,
                    self.height,
                    SRCCOPY | CAPTUREBLT,
                )
            };
            // GetDIBits requires a deselected bitmap. Negative height requests
            // top-down BGRA so no mirror/rotate pass or libyuv is needed.
            SelectObject(self.dc, previous);
            if ok == 0 {
                return Err("Display capture failed".into());
            }
            let mut bmi = BITMAPINFO {
                bmiHeader: BITMAPINFOHEADER {
                    biSize: size_of::<BITMAPINFOHEADER>() as u32,
                    biWidth: w,
                    biHeight: -h,
                    biPlanes: 1,
                    biBitCount: 32,
                    biCompression: BI_RGB,
                    ..Default::default()
                },
                ..Default::default()
            };
            if GetDIBits(
                self.dc,
                self.bmp,
                0,
                h as u32,
                self.pixels.as_mut_ptr().cast(),
                &mut bmi,
                DIB_RGB_COLORS,
            ) != h
            {
                return Err("Incomplete display frame".into());
            }
        }
        if self.pixels == self.prev {
            return Ok(Vec::new());
        }
        std::mem::swap(&mut self.pixels, &mut self.prev);
        self.pixels.resize(self.prev.len(), 0);
        self.format.encode(&self.prev)
    }

    #[cfg(test)]
    pub fn reset_dedup_for_bench(&mut self) {
        self.prev.clear();
    }
}

impl Drop for GdiCapturer {
    fn drop(&mut self) {
        unsafe {
            DeleteDC(self.dc);
            DeleteDC(self.screen_dc);
            DeleteObject(self.bmp);
        }
    }
}

/// Windows capturer that prefers DXGI Desktop Duplication (hardware compositor, supports
/// fullscreen DirectX/Vulkan games and zero-copy idle skip), falls back to GDI (`GdiCapturer`)
/// during UAC/RDP/mode switches, and periodically attempts to re-acquire DXGI once available.
pub enum Capturer {
    Dxgi {
        dxgi: super::dxgi::DxgiCapturer,
        display: Display,
        format: Format,
    },
    Gdi {
        gdi: GdiCapturer,
        display: Display,
        format: Format,
        retry_dxgi_at: std::time::Instant,
        transient_failures: u8,
    },
}

impl Capturer {
    pub fn new(display: &Display, format: Format) -> Result<Self, String> {
        match super::dxgi::DxgiCapturer::new(display, format) {
            Ok(dxgi) => Ok(Self::Dxgi {
                dxgi,
                display: display.clone(),
                format,
            }),
            Err(_) => Ok(Self::Gdi {
                gdi: GdiCapturer::new(display, format)?,
                display: display.clone(),
                format,
                retry_dxgi_at: std::time::Instant::now() + std::time::Duration::from_secs(3),
                transient_failures: 0,
            }),
        }
    }

    pub fn frame(&mut self) -> Result<Vec<u8>, String> {
        match self {
            Self::Dxgi {
                dxgi,
                display,
                format,
            } => match dxgi.frame() {
                Ok(bytes) => Ok(bytes),
                Err(_) => {
                    let disp = display.clone();
                    let fmt = *format;
                    // First attempt immediate DXGI re-creation (handles fast mode switches).
                    if let Ok(new_dxgi) = super::dxgi::DxgiCapturer::new(&disp, fmt) {
                        *dxgi = new_dxgi;
                        return Ok(Vec::new());
                    }
                    // Otherwise fall back to GDI and retry DXGI after 3s.
                    let mut gdi = GdiCapturer::new(&disp, fmt)?;
                    let first = gdi.frame().or_else(|_| Ok(Vec::new()));
                    *self = Self::Gdi {
                        gdi,
                        display: disp,
                        format: fmt,
                        retry_dxgi_at: std::time::Instant::now()
                            + std::time::Duration::from_secs(3),
                        transient_failures: 0,
                    };
                    first
                }
            },
            Self::Gdi {
                gdi,
                display,
                format,
                retry_dxgi_at,
                transient_failures,
            } => {
                if std::time::Instant::now() >= *retry_dxgi_at {
                    let disp = display.clone();
                    let fmt = *format;
                    if let Ok(new_dxgi) = super::dxgi::DxgiCapturer::new(&disp, fmt) {
                        *self = Self::Dxgi {
                            dxgi: new_dxgi,
                            display: disp,
                            format: fmt,
                        };
                        return Ok(Vec::new());
                    }
                    *retry_dxgi_at = std::time::Instant::now() + std::time::Duration::from_secs(5);
                }
                match gdi.frame() {
                    Ok(bytes) => {
                        *transient_failures = 0;
                        Ok(bytes)
                    }
                    Err(e) if *transient_failures < 45 && !e.contains("configuration changed") => {
                        // Tolerate brief secure-desktop (UAC) transitions without killing the session.
                        *transient_failures += 1;
                        Ok(Vec::new())
                    }
                    Err(e) => Err(e),
                }
            }
        }
    }
}
