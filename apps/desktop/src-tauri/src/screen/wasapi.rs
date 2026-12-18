//! Windows WASAPI Process Loopback capture that excludes Tiscord's own process tree
//! (`PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE`, Windows 10 2004+ / Windows 11).
//!
//! Emits little-endian mono 48 kHz `f32` PCM samples matching `quartz/mod.rs` and
//! `apps/ui/src/lib/nativeScreen.ts` (`[u32 LE byte_count][f32 PCM...][optional JPEG]`).

use std::{
    ffi::c_void,
    sync::{
        Arc, Condvar, Mutex,
        atomic::{AtomicBool, AtomicU32, Ordering},
    },
    thread::{self, JoinHandle},
    time::Duration,
};

use windows::{
    Win32::{
        Foundation::{E_NOINTERFACE, E_POINTER, S_OK},
        Media::Audio::{
            AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM,
            AUDCLNT_STREAMFLAGS_LOOPBACK, AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY,
            AUDIOCLIENT_ACTIVATION_PARAMS, AUDIOCLIENT_ACTIVATION_PARAMS_0,
            AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK, AUDIOCLIENT_PROCESS_LOOPBACK_PARAMS,
            ActivateAudioInterfaceAsync, IActivateAudioInterfaceCompletionHandler,
            IActivateAudioInterfaceCompletionHandler_Vtbl, IAudioCaptureClient, IAudioClient,
            PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE,
            VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK, WAVE_FORMAT_PCM, WAVEFORMATEX,
        },
        System::{
            Com::{
                COINIT_MULTITHREADED, CoInitializeEx, CoUninitialize,
                StructuredStorage::{PROPVARIANT, PROPVARIANT_0_0, PROPVARIANT_0_0_0},
            },
            Threading::GetCurrentProcessId,
            Variant::VT_BLOB,
        },
    },
    core::{GUID, HRESULT, IUnknown, IUnknown_Vtbl, Interface},
};

const TARGET_SAMPLE_RATE: u32 = 48_000;
const TARGET_CHANNELS: u16 = 2; // Stereo requested from Process Loopback, downmixed to mono f32.
const MAX_BUFFER_BYTES: usize = 96_000; // 24,000 mono f32 samples (0.5s at 48 kHz), matching macOS.
const MAX_BUFFER_SAMPLES: usize = MAX_BUFFER_BYTES / 4;

struct ComGuard(bool);
impl ComGuard {
    fn init() -> Self {
        unsafe { Self(CoInitializeEx(None, COINIT_MULTITHREADED).is_ok()) }
    }
}
impl Drop for ComGuard {
    fn drop(&mut self) {
        if self.0 {
            unsafe { CoUninitialize() };
        }
    }
}

// IAgileObject IID: {94EA2B94-E9CC-49E0-C0FF-EE64CA8F5B90}
const IID_IAGILE_OBJECT: GUID = GUID::from_u128(0x94ea_2b94_e9cc_49e0_c0ff_ee64_ca8f_5b90);

/// Minimal manual COM implementation of `IActivateAudioInterfaceCompletionHandler`
/// (avoids `#[implement]` proc-macro `windows-core` version mismatch with `Cargo.lock`).
#[repr(C)]
struct CompletionHandler {
    vtbl: *const IActivateAudioInterfaceCompletionHandler_Vtbl,
    refs: AtomicU32,
    done: Arc<(Mutex<bool>, Condvar)>,
}

const COMPLETION_VTBL: IActivateAudioInterfaceCompletionHandler_Vtbl =
    IActivateAudioInterfaceCompletionHandler_Vtbl {
        base__: IUnknown_Vtbl {
            QueryInterface: completion_query_interface,
            AddRef: completion_add_ref,
            Release: completion_release,
        },
        ActivateCompleted: completion_activate_completed,
    };

unsafe extern "system" fn completion_query_interface(
    this: *mut c_void,
    iid: *const GUID,
    ppv: *mut *mut c_void,
) -> HRESULT {
    if ppv.is_null() {
        return E_POINTER;
    }
    unsafe { *ppv = std::ptr::null_mut() };
    if iid.is_null() {
        return E_POINTER;
    }
    let requested = unsafe { *iid };
    if requested == IUnknown::IID
        || requested == IActivateAudioInterfaceCompletionHandler::IID
        || requested == IID_IAGILE_OBJECT
    {
        unsafe {
            *ppv = this;
            completion_add_ref(this);
        }
        S_OK
    } else {
        E_NOINTERFACE
    }
}

unsafe extern "system" fn completion_add_ref(this: *mut c_void) -> u32 {
    let handler = unsafe { &*(this as *const CompletionHandler) };
    handler.refs.fetch_add(1, Ordering::Relaxed) + 1
}

unsafe extern "system" fn completion_release(this: *mut c_void) -> u32 {
    let handler = unsafe { &*(this as *const CompletionHandler) };
    let prev = handler.refs.fetch_sub(1, Ordering::Release);
    if prev == 1 {
        std::sync::atomic::fence(Ordering::Acquire);
        unsafe {
            drop(Box::from_raw(this as *mut CompletionHandler));
        }
    }
    prev - 1
}

unsafe extern "system" fn completion_activate_completed(
    this: *mut c_void,
    _op: *mut c_void,
) -> HRESULT {
    let handler = unsafe { &*(this as *const CompletionHandler) };
    let (lock, cvar) = &*handler.done;
    let mut finished = lock.lock().unwrap_or_else(|e| e.into_inner());
    *finished = true;
    cvar.notify_all();
    S_OK
}

impl CompletionHandler {
    fn create(done: Arc<(Mutex<bool>, Condvar)>) -> IActivateAudioInterfaceCompletionHandler {
        let raw = Box::into_raw(Box::new(Self {
            vtbl: &COMPLETION_VTBL,
            refs: AtomicU32::new(1),
            done,
        }));
        unsafe { IActivateAudioInterfaceCompletionHandler::from_raw(raw.cast()) }
    }
}

/// Checks whether Windows Process Loopback audio capture is available on this system.
pub fn is_available() -> bool {
    super::dxgi::probe_wasapi_loopback().is_ok()
}

pub struct ProcessLoopback {
    stop: Arc<AtomicBool>,
    buffer: Arc<Mutex<Vec<f32>>>,
    worker: Option<JoinHandle<()>>,
}

impl ProcessLoopback {
    pub fn start() -> Result<Self, String> {
        let stop = Arc::new(AtomicBool::new(false));
        let buffer: Arc<Mutex<Vec<f32>>> = Arc::new(Mutex::new(Vec::with_capacity(8192)));
        let (init_tx, init_rx) = std::sync::mpsc::sync_channel::<Result<(), String>>(1);

        let stop_bg = stop.clone();
        let buf_bg = buffer.clone();
        let worker = thread::Builder::new()
            .name("wasapi-loopback".into())
            .spawn(move || capture_loop(stop_bg, buf_bg, init_tx))
            .map_err(|e| format!("Failed to spawn WASAPI audio thread: {e}"))?;

        match init_rx.recv_timeout(Duration::from_secs(5)) {
            Ok(Ok(())) => Ok(Self {
                stop,
                buffer,
                worker: Some(worker),
            }),
            Ok(Err(e)) => {
                stop.store(true, Ordering::SeqCst);
                let _ = worker.join();
                Err(e)
            }
            Err(_) => {
                stop.store(true, Ordering::SeqCst);
                Err("WASAPI Process Loopback initialization timed out".into())
            }
        }
    }

    /// Drains all captured mono 48 kHz `f32` samples as little-endian bytes.
    pub fn drain_le_bytes(&self) -> Vec<u8> {
        let mut guard = self.buffer.lock().unwrap_or_else(|e| e.into_inner());
        if guard.is_empty() {
            return Vec::new();
        }
        let mut bytes = Vec::with_capacity(guard.len() * 4);
        for sample in guard.drain(..) {
            bytes.extend_from_slice(&sample.to_le_bytes());
        }
        bytes
    }
}

impl Drop for ProcessLoopback {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
    }
}

/// Converts interleaved 16-bit PCM frames to mono `f32` samples in `[-1.0, 1.0]`.
pub fn i16_interleaved_to_mono_f32(raw: &[u8], channels: usize) -> Vec<f32> {
    if channels == 0 || raw.len() < channels * 2 {
        return Vec::new();
    }
    let frame_bytes = channels * 2;
    let frames = raw.len() / frame_bytes;
    let mut out = Vec::with_capacity(frames);
    for f in 0..frames {
        let mut sum = 0.0f32;
        for c in 0..channels {
            let off = f * frame_bytes + c * 2;
            let sample = i16::from_le_bytes([raw[off], raw[off + 1]]);
            sum += sample as f32 / 32_768.0;
        }
        out.push(sum / channels as f32);
    }
    out
}

/// Packs audio bytes and optional JPEG bytes using Tiscord's native IPC frame format:
/// `[u32 LE audio_byte_count][audio bytes][optional JPEG bytes]`.
pub fn pack_av_packet(audio: &[u8], jpeg: &[u8]) -> Vec<u8> {
    let mut packet = Vec::with_capacity(4 + audio.len() + jpeg.len());
    packet.extend_from_slice(&(audio.len() as u32).to_le_bytes());
    packet.extend_from_slice(audio);
    packet.extend_from_slice(jpeg);
    packet
}

unsafe fn activate_process_loopback_client() -> Result<IAudioClient, String> {
    let current_pid = unsafe { GetCurrentProcessId() };
    let mut params = AUDIOCLIENT_ACTIVATION_PARAMS {
        ActivationType: AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK,
        Anonymous: AUDIOCLIENT_ACTIVATION_PARAMS_0 {
            ProcessLoopbackParams: AUDIOCLIENT_PROCESS_LOOPBACK_PARAMS {
                TargetProcessId: current_pid,
                ProcessLoopbackMode: PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE,
            },
        },
    };

    let blob = windows::Win32::System::Com::BLOB {
        cbSize: std::mem::size_of::<AUDIOCLIENT_ACTIVATION_PARAMS>() as u32,
        pBlobData: (&mut params as *mut AUDIOCLIENT_ACTIVATION_PARAMS).cast(),
    };
    let mut prop = PROPVARIANT::default();
    let inner = std::mem::ManuallyDrop::new(PROPVARIANT_0_0 {
        vt: VT_BLOB,
        wReserved1: 0,
        wReserved2: 0,
        wReserved3: 0,
        Anonymous: PROPVARIANT_0_0_0 { blob },
    });
    prop.Anonymous.Anonymous = inner;

    let done = Arc::new((Mutex::new(false), Condvar::new()));
    let handler = CompletionHandler::create(done.clone());

    let op = unsafe {
        ActivateAudioInterfaceAsync(
            VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK,
            &IAudioClient::IID,
            Some(&prop),
            &handler,
        )
    }
    .map_err(|e| format!("ActivateAudioInterfaceAsync failed: {e}"))?;

    let (lock, cvar) = &*done;
    let guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    let (guard, timeout) = cvar
        .wait_timeout_while(guard, Duration::from_secs(4), |finished| !*finished)
        .unwrap_or_else(|e| e.into_inner());
    if timeout.timed_out() && !*guard {
        drop(op);
        return Err("Timed out waiting for WASAPI Process Loopback activation".into());
    }
    drop(guard);

    let mut hr = windows::core::HRESULT(0);
    let mut unk = None;
    let res = unsafe { op.GetActivateResult(&mut hr, &mut unk) };
    drop(op);
    res.map_err(|e| format!("GetActivateResult failed: {e}"))?;
    if hr.is_err() {
        return Err(format!("Process Loopback activation returned {hr:?}"));
    }
    let unk = unk.ok_or("Process Loopback returned null interface")?;
    unk.cast::<IAudioClient>()
        .map_err(|e| format!("IAudioClient cast failed: {e}"))
}

fn capture_loop(
    stop: Arc<AtomicBool>,
    buffer: Arc<Mutex<Vec<f32>>>,
    init_tx: std::sync::mpsc::SyncSender<Result<(), String>>,
) {
    let _com = ComGuard::init();

    let setup = unsafe {
        (|| -> Result<(IAudioClient, IAudioCaptureClient), String> {
            let client = activate_process_loopback_client()?;
            let block_align = TARGET_CHANNELS * 2; // 16-bit PCM
            let wfx = WAVEFORMATEX {
                wFormatTag: WAVE_FORMAT_PCM as u16,
                nChannels: TARGET_CHANNELS,
                nSamplesPerSec: TARGET_SAMPLE_RATE,
                nAvgBytesPerSec: TARGET_SAMPLE_RATE * block_align as u32,
                nBlockAlign: block_align,
                wBitsPerSample: 16,
                cbSize: 0,
            };
            let flags = AUDCLNT_STREAMFLAGS_LOOPBACK
                | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM
                | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY;
            client
                .Initialize(AUDCLNT_SHAREMODE_SHARED, flags, 200_000, 0, &wfx, None)
                .map_err(|e| format!("IAudioClient::Initialize failed: {e}"))?;
            let capture: IAudioCaptureClient = client
                .GetService()
                .map_err(|e| format!("GetService(IAudioCaptureClient) failed: {e}"))?;
            client
                .Start()
                .map_err(|e| format!("IAudioClient::Start failed: {e}"))?;
            Ok((client, capture))
        })()
    };

    let (client, capture) = match setup {
        Ok(pair) => {
            let _ = init_tx.send(Ok(()));
            pair
        }
        Err(err) => {
            let _ = init_tx.send(Err(err));
            return;
        }
    };

    let frame_bytes = (TARGET_CHANNELS as usize) * 2;
    while !stop.load(Ordering::Relaxed) {
        thread::sleep(Duration::from_millis(10));
        unsafe {
            while let Ok(pkt_frames) = capture.GetNextPacketSize() {
                if pkt_frames == 0 {
                    break;
                }
                let mut data_ptr = std::ptr::null_mut();
                let mut frames_read = 0u32;
                let mut flags = 0u32;
                if capture
                    .GetBuffer(&mut data_ptr, &mut frames_read, &mut flags, None, None)
                    .is_err()
                {
                    break;
                }
                let count = frames_read as usize;
                let samples = if count > 0 && !data_ptr.is_null() {
                    // AUDCLNT_BUFFERFLAGS_SILENT == 0x2
                    if (flags & 0x2) != 0 {
                        vec![0.0f32; count]
                    } else {
                        let raw = std::slice::from_raw_parts(data_ptr, count * frame_bytes);
                        i16_interleaved_to_mono_f32(raw, TARGET_CHANNELS as usize)
                    }
                } else {
                    Vec::new()
                };
                let _ = capture.ReleaseBuffer(frames_read);

                if !samples.is_empty() {
                    let mut guard = buffer.lock().unwrap_or_else(|e| e.into_inner());
                    if guard.len() + samples.len() > MAX_BUFFER_SAMPLES {
                        guard.clear();
                    }
                    guard.extend_from_slice(&samples);
                }
            }
        }
    }

    unsafe {
        let _ = client.Stop();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn converts_stereo_i16_pcm_to_mono_f32() {
        // Frame 0: L=16384 (+0.5), R=-16384 (-0.5) => mono 0.0
        // Frame 1: L=16384 (+0.5), R=16384 (+0.5) => mono +0.5
        let mut raw = Vec::new();
        for s in [16384i16, -16384, 16384, 16384] {
            raw.extend_from_slice(&s.to_le_bytes());
        }
        let mono = i16_interleaved_to_mono_f32(&raw, 2);
        assert_eq!(mono.len(), 2);
        assert!((mono[0] - 0.0).abs() < 1e-4);
        assert!((mono[1] - 0.5).abs() < 1e-4);
    }

    #[test]
    fn av_packet_uses_u32_le_audio_length_prefix() {
        let pkt = pack_av_packet(&[1, 2, 3, 4, 5, 6, 7, 8], &[0xFF, 0xD8]);
        assert_eq!(u32::from_le_bytes([pkt[0], pkt[1], pkt[2], pkt[3]]), 8);
        assert_eq!(&pkt[4..12], &[1, 2, 3, 4, 5, 6, 7, 8]);
        assert_eq!(&pkt[12..], &[0xFF, 0xD8]);
    }
}
