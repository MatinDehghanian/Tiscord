# V04 — Windows Screen Capture (DXGI Desktop Duplication, WGC, WASAPI & GDI Fallback)

## 1. Architecture & Capture Path Selection

Tiscord's Windows desktop shell (`apps/desktop/src-tauri/src/screen/`) uses a layered capture strategy designed to maximize FPS, minimize CPU usage, and remain resilient across exclusive-fullscreen games, UAC prompts, RDP sessions, and display-mode changes:

1. **Primary Native Display Path — DXGI Desktop Duplication (`screen/dxgi.rs`)**:
   - Uses `IDXGIFactory1` → `IDXGIAdapter1` → `IDXGIOutput1::DuplicateOutput(&D3D11Device)` to read composited frames directly from the GPU Desktop Window Manager (DWM) swap chain.
   - **Zero-copy idle skipping**: When the desktop has not changed, `AcquireNextFrame(16ms)` returns `DXGI_ERROR_WAIT_TIMEOUT`, returning an empty frame (`Ok(Vec::new())`) with **0% CPU pixel readback and 0% JPEG encode work**.
   - **Fullscreen DirectX / Vulkan games**: Captures hardware-presented fullscreen and borderless-fullscreen game output where GDI `BitBlt` either produces black frames or severe frame pacing jitter.
2. **Automatic Fallback Path — Win32 GDI (`screen/gdi.rs`)**:
   - `screen::platform::Capturer` attempts `DxgiCapturer::new` first and transparently falls back to `GdiCapturer::new` (`CreateDCW` + `BitBlt`/`StretchBlt` + `GetDIBits`) if DXGI initialization fails (e.g., RDP / headless virtual display, legacy GPU driver without WDDM 1.2+, or `E_ACCESSDENIED` on secure desktop).
   - **Mid-session recovery**: If `DxgiCapturer::frame()` returns `DXGI_ERROR_ACCESS_LOST` or surface dimensions/format change (for example during a UAC secure desktop transition, HDR surface switch, display resolution change, or fullscreen Alt+Tab), `Capturer::frame()` attempts immediate DXGI re-creation, falls back to `GdiCapturer`, tolerates brief secure-desktop transitions without killing the session, and periodically retries DXGI re-acquisition.
3. **Single-Window Capture Path — Windows.Graphics.Capture (WGC) via WebView2**:
   - When the user shares an individual application window (rather than a full monitor), Chromium/WebView2's `navigator.mediaDevices.getDisplayMedia({ video: { displaySurface: "window" }, audio: true })` invokes **Windows.Graphics.Capture (WGC)** directly with hardware Media Foundation encoding (NVENC/QuickSync/AMF) and zero Rust-to-WebView IPC hop.
4. **System Audio Loopback Probe — WASAPI (`screen/dxgi.rs::probe_wasapi_loopback`)**:
   - Probes `MMDeviceEnumerator` → `GetDefaultAudioEndpoint(eRender, eConsole)` → `IAudioClient::Initialize(AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_LOOPBACK)` on an isolated MTA thread with RAII `CoUninitialize`.
   - **Current limitation**: `probe_wasapi_loopback` is currently a runtime capability probe only — native Rust display capture (`screen_displays` / `screen_start`) still reports `audio: false` and does not yet stream WASAPI PCM/Opus audio. Per-application audio isolation requires Windows 10 2004+ WASAPI Process Loopback (`AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK`), while browser/WebView2 tab/window audio uses Chromium's built-in loopback.

## 2. Measured Windows Host Microbenchmark (`release` profile)

Executed on Windows x86_64 via:
```powershell
cargo test --release --manifest-path apps/desktop/Cargo.toml --locked -p tiscord-desktop windows_dxgi_vs_gdi_capture_and_ipc_benchmark -- --nocapture
```

> **Benchmark caveats**: The 1080p JPEG encode timing below was measured on a uniform synthetic BGRA buffer (real desktop/game frames with high entropy compress slower and produce larger JPEGs), and the binary transfer number measures in-memory `Vec<u8>` cloning rather than an end-to-end WebView2 IPC round-trip. Interactive fullscreen DirectX/Vulkan game capture measurements remain to be recorded on a live desktop session.

| Metric | Measurement (Release Build) | Notes |
|---|---|---|
| **Host Display Detection (DXGI)** | `2048×1152` → `1920×1080` target | Enumerated via `IDXGIFactory1::EnumAdapters1` / `EnumOutputs` |
| **WASAPI System Audio Loopback** | **Available (`48,000 Hz`, `2 ch`)** | Live `IAudioClient::Initialize(..., AUDCLNT_STREAMFLAGS_LOOPBACK)` succeeded |
| **1080p BGRA → JPEG Encode (`q=85`)** | **14.88 ms/frame wall** (`67.2 fps` cap), **14.06 ms/frame CPU** | ~42% of 1 CPU core at 30 fps; ~84% at 60 fps during continuous motion |
| **DXGI Idle Frame (`DXGI_ERROR_WAIT_TIMEOUT`)** | **0 ms encode / 0 B readback** | Skips staging `CopyResource`, `Map`, and `jpeg-encoder` completely when static |
| **GDI Static Frame Overhead** | Full `BitBlt`/`StretchBlt` + `GetDIBits` + 8.3 MB `memcmp` every tick | Still pays full GPU→CPU readback even when desktop is unchanged |
| **Tauri IPC Frame Transfer (`120 KB` JPEG)** | JSON array: **1.007 ms/frame** vs Binary `ipc::Response`: **<0.001 ms/frame** | `screen_frame` already uses `tauri::ipc::Response::new(bytes)` (raw binary) |
| **Secure Desktop / Locked Session Guard** | DXGI `0x80070005` (`E_ACCESSDENIED`) → clean fallback/error | Verified non-panicking behavior when window station denies desktop duplication |

## 3. Comparison Summary & Fallback Rules

| Capability | DXGI Desktop Duplication | Windows.Graphics.Capture (WGC / WebView2) | GDI (`BitBlt` / `GetDIBits`) |
|---|---|---|---|
| **Full Monitor Capture** | Primary (native Rust) | Supported (WebView2 `getDisplayMedia`) | Automatic fallback |
| **Single Window Capture** | Monitor-scoped | **Primary** (per-HWND occlusion-safe) | Window-only via `PrintWindow` (fragile on GPU apps) |
| **Fullscreen DirectX / Vulkan Games** | **Supported** (GPU swap chain) | **Supported** (WGC compositor) | Often black/stuttering |
| **Static Screen CPU Cost** | **~0% CPU** (`WAIT_TIMEOUT`) | **~0% CPU** (frame-arrived event) | High (continuous `BitBlt` + `GetDIBits`) |
| **RDP / Legacy / Headless Fallback** | Returns `E_ACCESSDENIED` / `UNSUPPORTED` | Requires Win10 1903+ | **Works as safe fallback** |
