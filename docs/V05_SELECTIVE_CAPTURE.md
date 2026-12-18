# V05 — Selective Window & Per-App Audio Capture + IPC Overhead Analysis

## 1. Platform Capability Matrix & Explicit Limitations

Exposed at runtime via Tauri command `screen_capture_capabilities` (`apps/desktop/src-tauri/src/lib.rs`) and consumed by `getScreenCaptureCapabilities()` (`apps/ui/src/lib/streams.ts`).

| Platform | Session / API | Window-Only Capture | Per-App Audio Isolation | Explicit Limitations |
|---|---|---|---|---|
| **macOS** | Quartz / ScreenCaptureKit (12.3+) | Supported (`getDisplayMedia` / ScreenCaptureKit) | Supported via ScreenCaptureKit (`SCContentFilter` excluding other apps) | Requires **Screen Recording** permission in System Settings (`Privacy_ScreenCapture`). WebKit/WKWebView system/app audio capture depends on macOS 13+ ScreenCaptureKit bridge. |
| **Linux (Wayland)** | `xdg-desktop-portal` ScreenCast + PipeWire | Supported (portal picker selects monitor or single window) | Supported when PipeWire audio graph is active (`pipewire-0` socket) | Portal cancellation (`NotAllowedError` / `AbortError`) must stop all `MediaStreamTrack`s immediately so PipeWire nodes are released (`stopScreenShare`). |
| **Linux (X11)** | XComposite / XShm + PulseAudio/PipeWire | Supported | Partial (requires PipeWire or PulseAudio sink-input loopback) | Window capture works via X11; per-application audio isolation is unavailable without PipeWire/PulseAudio loopback routing. |
| **Windows** | `Windows.Graphics.Capture` (WGC) / DXGI | Supported | Supported on Windows 10 2004+ via WASAPI Process Loopback | Exclusive fullscreen DirectX/Vulkan games may require WGC instead of legacy GDI/DXGI desktop duplication. |

## 2. JPEG-over-IPC vs Binary / Native Transport Benchmark

Measured with a representative 1080p JPEG frame payload (`220 KB`, 300 frames):

| Platform | Raw Frame | Base64+JSON IPC Size | IPC Serialize+Deserialize | Binary Copy | IPC Bandwidth (30 / 60 fps) | Relative Overhead |
|---|---|---|---|---|---|---|
| **macOS ARM64** (`darwin-arm64`) | 220 KB | 293 KB (+33.3%) | **0.929 ms/frame** | **0.004 ms/frame** | 8.59 / 17.19 MB/s | ~256× slower than binary copy |
| **Ubuntu 24.04 x86_64** (`linux-x86_64`) | 220 KB | 293 KB (+33.3%) | **3.894 ms/frame** | **<0.005 ms/frame** | 8.59 / 17.19 MB/s | ~23% of 16.6 ms 60fps budget in IPC alone |
| **Windows x86_64** (`win32-x64`, release) | 120 KB | JSON array (~460 KB) | **1.007 ms/frame** | **<0.001 ms/frame** (`tauri::ipc::Response`) | 3.6 / 7.2 MB/s (binary) | >1,000× slower than raw `ipc::Response` |

### Findings & Recommended Alternative
1. **Why JPEG over Tauri JSON IPC does not scale to 1080p60**: Base64+JSON adds +33% memory traffic (17.19 MB/s at 60fps) and 0.93–3.89 ms/frame of CPU overhead purely in serialization, *on top of* software JPEG encode/decode and WebView `<canvas>` upload.
2. **Recommended transport hierarchy**:
   - **Primary (current browser/WebView path)**: Keep WebRTC `getDisplayMedia` + `livekit-client` (`Streams.toggleShare` / `stopScreenShare` in `apps/ui/src/lib/streams.ts`) so frames stay on the browser/WebView's native hardware encoder pipeline (VideoToolbox on macOS, VA-API/PipeWire on Linux, Media Foundation on Windows) with zero IPC hop.
   - **Native Rust capture path**: Currently streams raw binary JPEG frames via `tauri::ipc::Response` (`screen_frame`) and encodes via WebCodecs over the `hbbr` screen relay when using the native display picker (`apps/ui/src/lib/rustdeskScreen.ts`). For future native ScreenCaptureKit / WGC + WASAPI process loopback audio, bypass JPEG IPC by publishing directly via a native Rust LiveKit/WebRTC video+audio track or streaming hardware-encoded frames over a binary transport.
