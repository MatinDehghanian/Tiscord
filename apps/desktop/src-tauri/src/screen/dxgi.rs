//! V04: Windows DXGI Desktop Duplication (`IDXGIOutputDuplication`) capture backend with
//! dirty-frame skipping, nearest-neighbor downscale, and WASAPI system-audio loopback probing.
//! Falls back transparently to GDI (`gdi.rs`) when DXGI is unavailable (e.g. RDP, secure desktop,
//! HDR/non-BGRA surface, legacy GPU, or display-mode switch).
use super::{Display, Format};
use windows::{
    Win32::{
        Foundation::{S_FALSE, S_OK},
        Graphics::{
            Direct3D::{D3D_DRIVER_TYPE_UNKNOWN, D3D_FEATURE_LEVEL_11_0},
            Direct3D11::{
                D3D11_CPU_ACCESS_READ, D3D11_CREATE_DEVICE_BGRA_SUPPORT, D3D11_MAP_READ,
                D3D11_MAPPED_SUBRESOURCE, D3D11_SDK_VERSION, D3D11_TEXTURE2D_DESC,
                D3D11_USAGE_STAGING, D3D11CreateDevice, ID3D11Device, ID3D11DeviceContext,
                ID3D11Texture2D,
            },
            Dxgi::{
                Common::{DXGI_FORMAT_B8G8R8A8_UNORM, DXGI_SAMPLE_DESC},
                CreateDXGIFactory1, DXGI_ERROR_ACCESS_LOST, DXGI_ERROR_WAIT_TIMEOUT,
                DXGI_OUTDUPL_FRAME_INFO, IDXGIFactory1, IDXGIOutput1, IDXGIOutputDuplication,
                IDXGIResource,
            },
        },
        Media::Audio::{
            AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_LOOPBACK, IAudioClient,
            IMMDeviceEnumerator, MMDeviceEnumerator, eConsole, eRender,
        },
        System::Com::{
            CLSCTX_ALL, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx, CoUninitialize,
        },
    },
    core::Interface,
};

struct ComGuard(bool);
impl Drop for ComGuard {
    fn drop(&mut self) {
        if self.0 {
            unsafe {
                CoUninitialize();
            }
        }
    }
}

struct StagingMapGuard<'a> {
    context: &'a ID3D11DeviceContext,
    staging: &'a ID3D11Texture2D,
}

impl Drop for StagingMapGuard<'_> {
    fn drop(&mut self) {
        unsafe {
            self.context.Unmap(self.staging, 0);
        }
    }
}

pub(super) struct DxgiCapturer {
    device: ID3D11Device,
    context: ID3D11DeviceContext,
    duplication: IDXGIOutputDuplication,
    staging: ID3D11Texture2D,
    src_w: u32,
    src_h: u32,
    format: Format,
    pixels: Vec<u8>,
    have_frame: bool,
}

impl DxgiCapturer {
    pub(super) fn new(display: &Display, format: Format) -> Result<Self, String> {
        unsafe {
            let factory: IDXGIFactory1 =
                CreateDXGIFactory1().map_err(|e| format!("DXGI factory failed: {e}"))?;

            let mut adapter_idx = 0u32;
            let mut chosen = None;
            while let Ok(adapter) = factory.EnumAdapters1(adapter_idx) {
                let mut out_idx = 0u32;
                while let Ok(output) = adapter.EnumOutputs(out_idx) {
                    if let Ok(desc) = output.GetDesc() {
                        if !desc.AttachedToDesktop.as_bool() {
                            out_idx += 1;
                            continue;
                        }
                        let len = desc
                            .DeviceName
                            .iter()
                            .position(|&c| c == 0)
                            .unwrap_or(desc.DeviceName.len());
                        let name = String::from_utf16_lossy(&desc.DeviceName[..len]);
                        if name.eq_ignore_ascii_case(&display.id)
                            || (chosen.is_none() && display.id.is_empty())
                        {
                            chosen = Some((adapter.clone(), output, desc));
                            break;
                        }
                    }
                    out_idx += 1;
                }
                if chosen.is_some() {
                    break;
                }
                adapter_idx += 1;
            }

            let (adapter, output, desc) =
                chosen.ok_or_else(|| format!("DXGI output {} not found", display.id))?;
            let src_w =
                (desc.DesktopCoordinates.right - desc.DesktopCoordinates.left).max(2) as u32;
            let src_h =
                (desc.DesktopCoordinates.bottom - desc.DesktopCoordinates.top).max(2) as u32;

            let feature_levels = [D3D_FEATURE_LEVEL_11_0];
            let mut device: Option<ID3D11Device> = None;
            let mut context: Option<ID3D11DeviceContext> = None;
            D3D11CreateDevice(
                &adapter,
                D3D_DRIVER_TYPE_UNKNOWN,
                Default::default(),
                D3D11_CREATE_DEVICE_BGRA_SUPPORT,
                Some(&feature_levels),
                D3D11_SDK_VERSION,
                Some(&mut device),
                None,
                Some(&mut context),
            )
            .map_err(|e| format!("D3D11CreateDevice failed: {e}"))?;
            let device = device.ok_or("D3D11 device missing")?;
            let context = context.ok_or("D3D11 context missing")?;

            let output1: IDXGIOutput1 = output
                .cast()
                .map_err(|e| format!("IDXGIOutput1 cast failed: {e}"))?;
            let duplication = output1
                .DuplicateOutput(&device)
                .map_err(|e| format!("DuplicateOutput failed: {e}"))?;

            let tex_desc = D3D11_TEXTURE2D_DESC {
                Width: src_w,
                Height: src_h,
                MipLevels: 1,
                ArraySize: 1,
                Format: DXGI_FORMAT_B8G8R8A8_UNORM,
                SampleDesc: DXGI_SAMPLE_DESC {
                    Count: 1,
                    Quality: 0,
                },
                Usage: D3D11_USAGE_STAGING,
                BindFlags: 0,
                CPUAccessFlags: D3D11_CPU_ACCESS_READ.0 as u32,
                MiscFlags: 0,
            };
            let mut staging: Option<ID3D11Texture2D> = None;
            device
                .CreateTexture2D(&tex_desc, None, Some(&mut staging))
                .map_err(|e| format!("CreateTexture2D staging failed: {e}"))?;
            let staging = staging.ok_or("staging texture missing")?;

            Ok(Self {
                device,
                context,
                duplication,
                staging,
                src_w,
                src_h,
                format,
                pixels: vec![0u8; format.width as usize * format.height as usize * 4],
                have_frame: false,
            })
        }
    }

    /// Acquires the next desktop frame from DXGI.
    /// Returns `Ok(Vec::new())` on `DXGI_ERROR_WAIT_TIMEOUT` (screen unchanged -> zero CPU copy/encode).
    pub fn frame(&mut self) -> Result<Vec<u8>, String> {
        let _ = &self.device;
        let timeout_ms = if self.have_frame { 16 } else { 150 };
        let mut info = DXGI_OUTDUPL_FRAME_INFO::default();
        let mut resource: Option<IDXGIResource> = None;

        let hr = unsafe {
            self.duplication
                .AcquireNextFrame(timeout_ms, &mut info, &mut resource)
        };
        if let Err(e) = hr {
            if e.code() == DXGI_ERROR_WAIT_TIMEOUT {
                return Ok(Vec::new());
            }
            if e.code() == DXGI_ERROR_ACCESS_LOST {
                return Err("DXGI access lost".into());
            }
            return Err(format!("DXGI AcquireNextFrame failed: {e}"));
        }

        let encode_res = (|| -> Result<Vec<u8>, String> {
            // Mouse-only wakeups do not update desktop pixels; skip copy/encode once we have a frame.
            if info.LastPresentTime == 0 && self.have_frame {
                return Ok(Vec::new());
            }
            let res = resource.ok_or("DXGI resource missing")?;
            let tex: ID3D11Texture2D = res
                .cast()
                .map_err(|e| format!("DXGI texture cast failed: {e}"))?;
            let mut acquired_desc = D3D11_TEXTURE2D_DESC::default();
            unsafe {
                tex.GetDesc(&mut acquired_desc);
            }
            if acquired_desc.Format != DXGI_FORMAT_B8G8R8A8_UNORM {
                return Err(format!(
                    "Unsupported DXGI surface format: {:?}",
                    acquired_desc.Format
                ));
            }
            if acquired_desc.Width != self.src_w || acquired_desc.Height != self.src_h {
                return Err("DXGI output dimensions changed".into());
            }
            unsafe {
                self.context.CopyResource(&self.staging, &tex);
                let mut mapped = D3D11_MAPPED_SUBRESOURCE::default();
                self.context
                    .Map(&self.staging, 0, D3D11_MAP_READ, 0, Some(&mut mapped))
                    .map_err(|e| format!("D3D11 Map failed: {e}"))?;
                let _unmap_guard = StagingMapGuard {
                    context: &self.context,
                    staging: &self.staging,
                };
                let src_pitch = mapped.RowPitch as usize;
                let src_ptr = mapped.pData as *const u8;
                let sw = self.src_w as usize;
                let sh = self.src_h as usize;
                if src_ptr.is_null() || src_pitch < sw * 4 {
                    return Err("Invalid DXGI mapped buffer stride".into());
                }
                let dst_w = self.format.width as usize;
                let dst_h = self.format.height as usize;

                if dst_w == sw && dst_h == sh {
                    let row_bytes = dst_w * 4;
                    for y in 0..dst_h {
                        let src_row =
                            std::slice::from_raw_parts(src_ptr.add(y * src_pitch), row_bytes);
                        self.pixels[y * row_bytes..(y + 1) * row_bytes].copy_from_slice(src_row);
                    }
                } else {
                    // Fast nearest-neighbor scaling from GPU staging surface into target BGRA buffer.
                    for dy in 0..dst_h {
                        let sy = (dy * sh) / dst_h;
                        let src_row =
                            std::slice::from_raw_parts(src_ptr.add(sy * src_pitch), sw * 4);
                        let dst_row = &mut self.pixels[dy * dst_w * 4..(dy + 1) * dst_w * 4];
                        for dx in 0..dst_w {
                            let sx = (dx * sw) / dst_w;
                            dst_row[dx * 4..dx * 4 + 4]
                                .copy_from_slice(&src_row[sx * 4..sx * 4 + 4]);
                        }
                    }
                }
            }
            self.have_frame = true;
            self.format.encode(&self.pixels)
        })();

        unsafe {
            let _ = self.duplication.ReleaseFrame();
        }
        encode_res
    }
}

/// Probes Windows WASAPI shared-mode system audio loopback (`AUDCLNT_STREAMFLAGS_LOOPBACK`).
/// Runs on an isolated MTA thread with RAII `CoUninitialize` so it never leaks COM refs or
/// conflicts with the caller's STA apartment.
/// Returns `(available, sample_rate_hz, channels)`.
pub fn probe_wasapi_loopback() -> Result<(bool, u32, u16), String> {
    std::thread::spawn(|| unsafe {
        let hr = CoInitializeEx(None, COINIT_MULTITHREADED);
        let _com_guard = ComGuard(hr == S_OK || hr == S_FALSE);
        if hr.is_err() && hr != S_FALSE {
            return Err(format!("CoInitializeEx failed: {hr:?}"));
        }
        let enumerator: IMMDeviceEnumerator =
            CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)
                .map_err(|e| format!("MMDeviceEnumerator failed: {e}"))?;
        let device = enumerator
            .GetDefaultAudioEndpoint(eRender, eConsole)
            .map_err(|e| format!("No default render audio endpoint: {e}"))?;
        let client: IAudioClient = device
            .Activate(CLSCTX_ALL, None)
            .map_err(|e| format!("IAudioClient activate failed: {e}"))?;
        let mix_ptr = client
            .GetMixFormat()
            .map_err(|e| format!("GetMixFormat failed: {e}"))?;
        let sample_rate = (*mix_ptr).nSamplesPerSec;
        let channels = (*mix_ptr).nChannels;
        let init_res = client.Initialize(
            AUDCLNT_SHAREMODE_SHARED,
            AUDCLNT_STREAMFLAGS_LOOPBACK,
            200_000, // 20 ms buffer
            0,
            mix_ptr,
            None,
        );
        windows::Win32::System::Com::CoTaskMemFree(Some(mix_ptr.cast()));
        init_res.map_err(|e| format!("WASAPI loopback Initialize failed: {e}"))?;
        Ok((true, sample_rate, channels))
    })
    .join()
    .map_err(|_| "WASAPI probe thread panicked".to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::screen::platform::GdiCapturer;
    use std::time::Instant;
    use windows::Win32::{
        Foundation::FILETIME,
        System::Threading::{GetCurrentProcess, GetProcessTimes},
    };

    fn process_cpu_ms() -> f64 {
        unsafe {
            let mut creation = FILETIME::default();
            let mut exit = FILETIME::default();
            let mut kernel = FILETIME::default();
            let mut user = FILETIME::default();
            let _ = GetProcessTimes(
                GetCurrentProcess(),
                &mut creation,
                &mut exit,
                &mut kernel,
                &mut user,
            );
            let k = ((kernel.dwHighDateTime as u64) << 32) | (kernel.dwLowDateTime as u64);
            let u = ((user.dwHighDateTime as u64) << 32) | (user.dwLowDateTime as u64);
            (k + u) as f64 / 10_000.0
        }
    }

    fn primary_display() -> Option<Display> {
        unsafe {
            let factory: IDXGIFactory1 = CreateDXGIFactory1().ok()?;
            let adapter = factory.EnumAdapters1(0).ok()?;
            let output = adapter.EnumOutputs(0).ok()?;
            let desc = output.GetDesc().ok()?;
            let len = desc
                .DeviceName
                .iter()
                .position(|&c| c == 0)
                .unwrap_or(desc.DeviceName.len());
            let id = String::from_utf16_lossy(&desc.DeviceName[..len]);
            let w = (desc.DesktopCoordinates.right - desc.DesktopCoordinates.left).max(2) as u32;
            let h = (desc.DesktopCoordinates.bottom - desc.DesktopCoordinates.top).max(2) as u32;
            Some(Display {
                label: id.trim_start_matches(r"\\.\").into(),
                id,
                width: w,
                height: h,
                audio: true,
            })
        }
    }

    #[test]
    fn windows_dxgi_vs_gdi_capture_and_ipc_benchmark() {
        let Some(display) = primary_display() else {
            eprintln!("No DXGI display available in this session; skipping live capture benchmark");
            return;
        };
        let format = Format::fit(&display, "1080p", 30).unwrap();

        // 1. Measure GDI BitBlt + JPEG baseline (10 frames)
        let mut gdi_bytes = 0usize;
        let gdi_report = match GdiCapturer::new(&display, format) {
            Ok(mut gdi) => {
                let gdi_cpu0 = process_cpu_ms();
                let gdi_t0 = Instant::now();
                let mut ok_frames = 0usize;
                let mut err_msg = None;
                for _ in 0..10 {
                    gdi.reset_dedup_for_bench();
                    match gdi.frame() {
                        Ok(buf) if !buf.is_empty() => {
                            ok_frames += 1;
                            gdi_bytes = buf.len();
                        }
                        Ok(_) => {}
                        Err(e) => {
                            let gle = unsafe { windows::Win32::Foundation::GetLastError().0 };
                            err_msg = Some(format!("{e} (GetLastError={gle})"));
                            break;
                        }
                    }
                }
                let wall_ms = gdi_t0.elapsed().as_secs_f64() * 1000.0;
                let cpu_ms = process_cpu_ms() - gdi_cpu0;
                match err_msg {
                    Some(msg) => format!("GDI failed after {ok_frames}f: {msg}"),
                    None => format!(
                        "GDI {ok_frames}f: wall={wall_ms:.1}ms ({:.2}ms/f, {:.1}fps), cpu={cpu_ms:.1}ms, jpeg={gdi_bytes}B",
                        wall_ms / ok_frames.max(1) as f64,
                        (ok_frames as f64 * 1000.0) / wall_ms.max(0.1),
                    ),
                }
            }
            Err(e) => format!("GDI init failed: {e}"),
        };

        // 2. Measure DXGI Desktop Duplication (if desktop session allows it; gracefully handle RDP/headless)
        let dxgi_report = match DxgiCapturer::new(&display, format) {
            Ok(mut dxgi) => {
                let cpu0 = process_cpu_ms();
                let t0 = Instant::now();
                let mut acquired = 0usize;
                let mut idle_skips = 0usize;
                let mut last_bytes = 0usize;
                for _ in 0..15 {
                    match dxgi.frame() {
                        Ok(buf) if !buf.is_empty() => {
                            acquired += 1;
                            last_bytes = buf.len();
                        }
                        Ok(_) => idle_skips += 1,
                        Err(e) => {
                            eprintln!("DXGI frame error: {e}");
                            break;
                        }
                    }
                }
                let wall_ms = t0.elapsed().as_secs_f64() * 1000.0;
                let cpu_ms = process_cpu_ms() - cpu0;
                if gdi_bytes == 0 {
                    gdi_bytes = last_bytes;
                }
                format!(
                    "DXGI ok: acquired={acquired}, idle_skips={idle_skips}, last_jpeg={last_bytes}B, wall={wall_ms:.1}ms, cpu={cpu_ms:.1}ms ({:.2}ms/call)",
                    wall_ms / 15.0
                )
            }
            Err(e) => format!("DXGI unavailable (fallback to GDI verified): {e}"),
        };

        // 3. Measure Windows V05 IPC serialization overhead (JSON array vs raw binary Response)
        let jpeg_sample = vec![0xABu8; gdi_bytes.max(120_000)];
        let json_t0 = Instant::now();
        for _ in 0..20 {
            let s = serde_json::to_string(&jpeg_sample).unwrap();
            std::hint::black_box(s.len());
        }
        let json_ms = json_t0.elapsed().as_secs_f64() * 1000.0 / 20.0;

        let bin_t0 = Instant::now();
        for _ in 0..20 {
            let b = jpeg_sample.clone();
            std::hint::black_box(b.len());
        }
        let bin_ms = bin_t0.elapsed().as_secs_f64() * 1000.0 / 20.0;

        // 4. Probe WASAPI system-audio loopback availability
        let wasapi_report = match probe_wasapi_loopback() {
            Ok((avail, sr, ch)) => format!("WASAPI loopback ok: available={avail}, {sr}Hz, {ch}ch"),
            Err(e) => format!("WASAPI loopback unavailable: {e}"),
        };

        // 5. Measure deterministic 1080p BGRA -> JPEG encode cost on this host (always runs even if desktop is locked)
        let synthetic_bgra = vec![0x5Au8; format.width as usize * format.height as usize * 4];
        let enc_cpu0 = process_cpu_ms();
        let enc_t0 = Instant::now();
        let mut enc_bytes = 0usize;
        for _ in 0..10 {
            let out = format
                .encode(&synthetic_bgra)
                .expect("JPEG encode should succeed");
            enc_bytes = out.len();
        }
        let enc_wall_ms = enc_t0.elapsed().as_secs_f64() * 1000.0 / 10.0;
        let enc_cpu_ms = (process_cpu_ms() - enc_cpu0) / 10.0;

        eprintln!(
            "V04_BENCH display={}x{} target={}x{} | {} | {} | {} | ENCODE_1080P: wall={:.2}ms/f ({:.1}fps cap), cpu={:.2}ms/f, jpeg={}B | V05_IPC({}B): json={:.3}ms/f vs binary={:.4}ms/f",
            display.width,
            display.height,
            format.width,
            format.height,
            gdi_report,
            dxgi_report,
            wasapi_report,
            enc_wall_ms,
            1000.0 / enc_wall_ms.max(0.01),
            enc_cpu_ms,
            enc_bytes,
            jpeg_sample.len(),
            json_ms,
            bin_ms,
        );
    }
}
