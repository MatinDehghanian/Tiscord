// RustDesk scrap Quartz capturer, adapted for bounded pull-based IPC. See NOTICE.md.
mod ffi;
use super::{Display, Format};
use block2::RcBlock;
use ffi::*;
use std::{
    ptr,
    sync::{Arc, Mutex},
};

pub fn displays(_: &tauri::AppHandle) -> Result<Vec<Display>, String> {
    let version = unsafe { tiscord_screen_version() };
    if version == 0 {
        return Ok(Vec::new());
    }
    let mut ids = [0; 32];
    let mut count = 0;
    let mut result = Vec::new();
    unsafe {
        if CGGetActiveDisplayList(ids.len() as u32, ids.as_mut_ptr(), &mut count) != 0 {
            return Err("Cannot list displays".into());
        }
        for (i, &id) in ids.iter().take(count as usize).enumerate() {
            let mode = CGDisplayCopyDisplayMode(id);
            if mode.is_null() {
                continue;
            }
            let raw_width = CGDisplayModeGetPixelWidth(mode) as u32;
            let raw_height = CGDisplayModeGetPixelHeight(mode) as u32;
            CFRelease(mode);
            let logical_w = CGDisplayPixelsWide(id);
            let logical_h = CGDisplayPixelsHigh(id);
            let (width, height) = if (logical_w < logical_h) != (raw_width < raw_height) {
                (raw_height, raw_width)
            } else {
                (raw_width, raw_height)
            };
            let label = if CGDisplayIsMain(id) != 0 {
                "Main display".into()
            } else {
                format!("Display {}", i + 1)
            };
            result.push(Display {
                id: id.to_string(),
                label,
                width,
                height,
                audio: version >= 2,
            });
        }
    }
    Ok(result)
}

pub fn request_permission() -> Result<(), String> {
    if unsafe { CGPreflightScreenCaptureAccess() || CGRequestScreenCaptureAccess() } {
        Ok(())
    } else {
        Err("Allow Screen Recording for Tiscord in System Settings and restart the app.".into())
    }
}

#[derive(Default)]
struct Latest {
    pixels: Vec<u8>,
    changed: bool,
    ended: bool,
    audio: Vec<u8>,
}

impl Latest {
    // The stream owns the surface for the duration of this callback. Copy only
    // visible BGRA bytes while locked, never padding or a borrowed pointer.
    fn update(&mut self, surface: Ref, format: Format) {
        let w = format.width as usize;
        let h = format.height as usize;
        const READ_ONLY: u32 = 1;
        unsafe {
            if surface.is_null()
                || IOSurfaceGetWidth(surface) != w
                || IOSurfaceGetHeight(surface) != h
                || IOSurfaceLock(surface, READ_ONLY, ptr::null_mut()) != 0
            {
                self.ended = true;
                return;
            }
            let stride = IOSurfaceGetBytesPerRow(surface);
            let data = IOSurfaceGetBaseAddress(surface);
            if !data.is_null() && stride >= w * 4 && stride <= IOSurfaceGetAllocSize(surface) / h {
                self.pixels.resize(w * h * 4, 0);
                for (row, dst) in self.pixels.chunks_exact_mut(w * 4).enumerate() {
                    ptr::copy_nonoverlapping(data.add(row * stride), dst.as_mut_ptr(), w * 4);
                }
                self.changed = true;
            } else {
                self.ended = true;
            }
            IOSurfaceUnlock(surface, READ_ONLY, ptr::null_mut());
        }
    }
}

pub struct Capturer {
    stream: Ref,
    latest: Arc<Mutex<Latest>>,
    format: Format,
    pixels: Vec<u8>,
}

impl Capturer {
    pub fn new(display: &Display, format: Format) -> Result<Self, String> {
        let id = display.id.parse().map_err(|_| "Invalid display")?;
        let latest = Arc::new(Mutex::new(Latest::default()));
        let target = latest.clone();
        let handler = RcBlock::new(move |surface: Ref| {
            if let Ok(mut frame) = target.lock() {
                frame.update(surface, format);
            }
        });
        let sink = latest.clone();
        let audio = RcBlock::new(move |samples: *const f32, count: usize| {
            if count > 24000 || samples.is_null() {
                return;
            }
            if let Ok(mut frame) = sink.lock() {
                // ScreenCaptureKit supplies mono 48 kHz float PCM. Limit the
                // backlog to half a second, even if the WebView stalls.
                if frame.audio.len() + count * 4 > 96000 {
                    frame.audio.clear();
                }
                let bytes = unsafe { std::slice::from_raw_parts(samples.cast::<u8>(), count * 4) };
                frame.audio.extend_from_slice(bytes);
            }
        });
        unsafe {
            let stream = tiscord_screen_open(
                id,
                format.width,
                format.height,
                format.fps,
                RcBlock::as_ptr(&handler).cast(),
                if format.audio {
                    RcBlock::as_ptr(&audio).cast()
                } else {
                    ptr::null_mut()
                },
            );
            if stream.is_null() {
                return Err("Cannot start screen capture".into());
            }
            Ok(Self {
                stream,
                latest,
                format,
                pixels: Vec::new(),
            })
        }
    }

    pub fn frame(&mut self) -> Result<Vec<u8>, String> {
        let mut latest = self.latest.lock().map_err(|_| "Capture failed")?;
        if latest.ended {
            return Err("Display stream ended".into());
        }
        let changed = latest.changed;
        if changed {
            std::mem::swap(&mut self.pixels, &mut latest.pixels);
            latest.changed = false;
        }
        let mut packet = Vec::new();
        if self.format.audio {
            // Audio-enabled IPC packet: u32 LE byte count, f32 PCM, optional JPEG.
            packet.extend_from_slice(&(latest.audio.len() as u32).to_le_bytes());
            packet.append(&mut latest.audio);
        }
        drop(latest);
        if changed {
            let video = self.format.encode(&self.pixels)?;
            if !self.format.audio {
                return Ok(video);
            }
            packet.extend_from_slice(&video);
        }
        Ok(packet)
    }
}

impl Drop for Capturer {
    fn drop(&mut self) {
        unsafe {
            tiscord_screen_close(self.stream);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn audio_packet_is_little_endian_and_idle_frames_do_not_repeat_video() {
        let latest = Latest {
            pixels: vec![0x88; 16 * 16 * 4],
            changed: true,
            audio: 0.5f32.to_le_bytes().to_vec(),
            ..Default::default()
        };
        let mut capture = Capturer {
            stream: ptr::null_mut(),
            latest: Arc::new(Mutex::new(latest)),
            format: Format {
                width: 16,
                height: 16,
                fps: 5,
                audio: true,
            },
            pixels: Vec::new(),
        };
        let frame = capture.frame().unwrap();
        assert_eq!(&frame[..4], &4_u32.to_le_bytes());
        assert_eq!(&frame[4..8], &0.5f32.to_le_bytes());
        assert_eq!(&frame[8..10], &[0xff, 0xd8]);
        assert_eq!(&frame[frame.len() - 2..], &[0xff, 0xd9]);
        assert_eq!(capture.frame().unwrap(), vec![0; 4]);
        capture.format.audio = false;
        assert!(capture.frame().unwrap().is_empty());
        capture.latest.lock().unwrap().ended = true;
        assert!(capture.frame().is_err());
    }
}
