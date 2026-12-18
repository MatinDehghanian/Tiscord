/**
 * V06: Shared Camera Acquisition, Quality Presets, Background Effects (Blur / Virtual),
 * and Recoverable Disconnect Handling — used identically in Settings preview and live calls.
 */
import { Track, type LocalParticipant, type LocalTrackPublication } from "livekit-client";
import type { ImageSegmenter } from "@mediapipe/tasks-vision";
import type { CameraBackgroundMode, CameraQuality, Settings } from "./settings";
import { loadPersonSegmenter, PersonMasker } from "./personSegmentation";

export interface CameraConfig {
  deviceId: string;
  quality: CameraQuality;
  fps: 15 | 30;
  background: CameraBackgroundMode;
  backgroundColor: string;
}

export interface CameraErrorInfo {
  code: "disconnected" | "not-found" | "permission" | "busy" | "unknown";
  recoverable: boolean;
  message: string;
}

export const CAMERA_PRESETS: Record<CameraQuality, { width: number; height: number; label: string }> = {
  "480p": { width: 854, height: 480, label: "480p (SD)" },
  "720p": { width: 1280, height: 720, label: "720p (HD)" },
  "1080p": { width: 1920, height: 1080, label: "1080p (Full HD)" },
};

export function cameraConfigFromSettings(s: Pick<
  Settings,
  "cameraDeviceId" | "cameraQuality" | "cameraFps" | "cameraBackground" | "cameraBackgroundColor"
>): CameraConfig {
  return {
    deviceId: s.cameraDeviceId || "default",
    quality: s.cameraQuality || "720p",
    fps: s.cameraFps === 15 ? 15 : 30,
    background: s.cameraBackground || "none",
    backgroundColor: s.cameraBackgroundColor || "#1e293b",
  };
}

export function buildCameraConstraints(cfg: CameraConfig): MediaTrackConstraints {
  const preset = CAMERA_PRESETS[cfg.quality] ?? CAMERA_PRESETS["720p"];
  return {
    width: { ideal: preset.width },
    height: { ideal: preset.height },
    frameRate: { ideal: cfg.fps, max: cfg.fps },
    ...(cfg.deviceId && cfg.deviceId !== "default" ? { deviceId: { exact: cfg.deviceId } } : {}),
  };
}

export function classifyCameraError(err: unknown): CameraErrorInfo {
  const name = err && typeof err === "object" && "name" in err ? String((err as { name?: unknown }).name) : "";
  const msg = err instanceof Error ? err.message : String(err ?? "");
  if (name === "NotFoundError" || name === "OverconstrainedError" || /not found|device.*removed/i.test(msg)) {
    return {
      code: "not-found",
      recoverable: true,
      message: "Selected camera was not found. Connect a camera or choose another device and retry.",
    };
  }
  if (name === "NotAllowedError" || name === "SecurityError" || /permission|denied/i.test(msg)) {
    return {
      code: "permission",
      recoverable: true,
      message: "Camera permission was denied. Allow camera access in browser/OS settings and retry.",
    };
  }
  if (name === "NotReadableError" || name === "TrackStartError" || /in use|busy|could not start/i.test(msg)) {
    return {
      code: "busy",
      recoverable: true,
      message: "Camera is in use by another application. Close the other app or select a different camera.",
    };
  }
  if (name === "CameraDisconnectedError" || /disconnect|ended|unplug/i.test(msg)) {
    return {
      code: "disconnected",
      recoverable: true,
      message: "Camera was disconnected. Reconnect it or choose another camera and retry.",
    };
  }
  return {
    code: "unknown",
    recoverable: true,
    message: msg || "Camera unavailable. Check your device and retry.",
  };
}

export async function listVideoInputs(): Promise<MediaDeviceInfo[]> {
  if (typeof navigator === "undefined" || !navigator.mediaDevices?.enumerateDevices) return [];
  try {
    const all = await navigator.mediaDevices.enumerateDevices();
    return all.filter((d) => d.kind === "videoinput");
  } catch {
    return [];
  }
}

/**
 * Shared video processing pipeline so preview and live call render identical device,
 * resolution, blur, or virtual-background output and recover identically on unplug.
 */
export class CameraPipeline {
  private rawStream: MediaStream | null = null;
  private rawTrack: MediaStreamTrack | null = null;
  private outputTrack: MediaStreamTrack | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private video: HTMLVideoElement | null = null;
  private timer: number | null = null;
  private config: CameraConfig;
  private stopped = false;
  private onDisconnected?: (info: CameraErrorInfo) => void;
  private onDeviceChangeBound: (() => void) | null = null;
  private masker: PersonMasker | null = null;
  private segmenter: ImageSegmenter | null = null;

  constructor(config: CameraConfig, onDisconnected?: (info: CameraErrorInfo) => void) {
    this.config = { ...config };
    this.onDisconnected = onDisconnected;
  }

  getConfig(): CameraConfig {
    return { ...this.config };
  }

  async start(): Promise<MediaStreamTrack> {
    this.stopped = false;
    const constraints = buildCameraConstraints(this.config);
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: constraints, audio: false });
    } catch (e) {
      // If a previously saved exact deviceId was unplugged, fall back cleanly only on explicit retry;
      // surface a structured recoverable error first so the user sees what happened.
      throw Object.assign(new Error(classifyCameraError(e).message), {
        name: e && typeof e === "object" && "name" in e ? String((e as { name?: unknown }).name) : "CameraError",
        cameraInfo: classifyCameraError(e),
      });
    }
    if (this.stopped) {
      stream.getTracks().forEach((t) => t.stop());
      throw Object.assign(new Error("Camera start cancelled."), { name: "AbortError" });
    }
    const [track] = stream.getVideoTracks();
    if (!track) {
      stream.getTracks().forEach((t) => t.stop());
      throw Object.assign(new Error("Camera returned no video track."), { name: "NotFoundError" });
    }
    this.rawStream = stream;
    this.rawTrack = track;

    const handleDisconnect = () => {
      if (this.stopped) return;
      this.stop();
      this.onDisconnected?.({
        code: "disconnected",
        recoverable: true,
        message: "Camera was disconnected. Reconnect it or choose another camera and retry.",
      });
    };
    track.addEventListener("ended", handleDisconnect, { once: true });

    if (navigator.mediaDevices?.addEventListener) {
      const activeDeviceId = track.getSettings?.().deviceId;
      this.onDeviceChangeBound = () => {
        if (this.stopped || !activeDeviceId) return;
        void listVideoInputs().then((devices) => {
          if (this.stopped) return;
          if (!devices.some((d) => d.deviceId === activeDeviceId)) {
            handleDisconnect();
          }
        });
      };
      navigator.mediaDevices.addEventListener("devicechange", this.onDeviceChangeBound);
    }

    if (this.config.background === "none" || typeof document === "undefined") {
      this.outputTrack = track;
      return track;
    }

    const processed = this.createProcessedTrack(stream);
    this.outputTrack = processed ?? track;
    return this.outputTrack;
  }

  private createProcessedTrack(stream: MediaStream): MediaStreamTrack | null {
    const preset = CAMERA_PRESETS[this.config.quality] ?? CAMERA_PRESETS["720p"];
    const canvas = document.createElement("canvas");
    canvas.width = preset.width;
    canvas.height = preset.height;
    const ctx = canvas.getContext("2d");
    if (!ctx || typeof canvas.captureStream !== "function") return null;

    const video = document.createElement("video");
    video.srcObject = stream;
    video.muted = true;
    video.playsInline = true;
    void video.play().catch(() => {});

    this.canvas = canvas;
    this.video = video;

    // Person layer: the camera frame masked down to just the user (from ML segmentation).
    const personCanvas = document.createElement("canvas");
    personCanvas.width = preset.width;
    personCanvas.height = preset.height;
    const pctx = personCanvas.getContext("2d");
    this.masker = pctx ? PersonMasker.create(preset.width / preset.height) : null;
    if (this.masker) {
      void loadPersonSegmenter().then((seg) => {
        if (!this.stopped) this.segmenter = seg;
      });
    }

    const drawCover = (target: CanvasRenderingContext2D, cw: number, ch: number) => {
      if (!this.video) return;
      const vw = this.video.videoWidth;
      const vh = this.video.videoHeight;
      if (!vw || !vh) return;
      const scale = Math.max(cw / vw, ch / vh);
      const sw = cw / scale;
      const sh = ch / scale;
      const sx = (vw - sw) / 2;
      const sy = (vh - sh) / 2;
      target.drawImage(this.video, sx, sy, sw, sh, 0, 0, cw, ch);
    };

    const drawBackdrop = (w: number, h: number, mode: CameraBackgroundMode) => {
      if (mode === "blur") {
        ctx.filter = `blur(${Math.max(8, Math.round(w / 80))}px)`;
        drawCover(ctx, w, h);
        ctx.filter = "none";
      } else {
        const grad = ctx.createLinearGradient(0, 0, w, h);
        grad.addColorStop(0, this.config.backgroundColor || "#1e293b");
        grad.addColorStop(1, "#0f172a");
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, w, h);
      }
    };

    const renderFrame = () => {
      if (this.stopped || !this.canvas || !this.video) return;
      if (this.video.readyState < 2 || !this.video.videoWidth || !this.video.videoHeight) return;
      const w = this.canvas.width;
      const h = this.canvas.height;
      const mode = this.config.background;
      ctx.save();
      ctx.clearRect(0, 0, w, h);

      if (mode === "blur" || mode === "virtual") {
        const mask =
          this.segmenter && this.masker && pctx ? this.masker.update(this.segmenter, drawCover) : null;
        drawBackdrop(w, h, mode);
        if (mask && pctx) {
          // Real person segmentation: keep only the user sharp/visible on top of the backdrop.
          pctx.save();
          pctx.globalCompositeOperation = "source-over";
          pctx.clearRect(0, 0, w, h);
          drawCover(pctx, w, h);
          pctx.globalCompositeOperation = "destination-in";
          pctx.imageSmoothingEnabled = true;
          pctx.imageSmoothingQuality = "high";
          pctx.filter = `blur(${Math.max(2, Math.round(w / 480))}px)`; // feather mask edges
          pctx.drawImage(mask, 0, 0, w, h);
          pctx.restore();
          ctx.drawImage(personCanvas, 0, 0);
        } else {
          // Fallback while the model loads (or if ML is unsupported): centered oval portrait.
          ctx.beginPath();
          ctx.ellipse(w / 2, h * 0.52, w * 0.34, h * 0.46, 0, 0, Math.PI * 2);
          ctx.clip();
          drawCover(ctx, w, h);
        }
      } else {
        drawCover(ctx, w, h);
      }
      ctx.restore();
    };

    const intervalMs = Math.max(16, Math.round(1000 / this.config.fps));
    this.timer = window.setInterval(renderFrame, intervalMs);
    renderFrame();

    const outStream = canvas.captureStream(this.config.fps);
    return outStream.getVideoTracks()[0] ?? null;
  }

  updateBackground(background: CameraBackgroundMode, backgroundColor?: string) {
    this.config.background = background;
    if (backgroundColor !== undefined) this.config.backgroundColor = backgroundColor;
  }

  stop() {
    this.stopped = true;
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.onDeviceChangeBound && typeof navigator !== "undefined" && navigator.mediaDevices?.removeEventListener) {
      navigator.mediaDevices.removeEventListener("devicechange", this.onDeviceChangeBound);
      this.onDeviceChangeBound = null;
    }
    if (this.outputTrack && this.outputTrack !== this.rawTrack) {
      try { this.outputTrack.stop(); } catch { /* ignore */ }
    }
    if (this.rawStream) {
      this.rawStream.getTracks().forEach((t) => {
        try { t.stop(); } catch { /* ignore */ }
      });
    }
    if (this.video) {
      this.video.srcObject = null;
      this.video = null;
    }
    this.canvas = null;
    this.masker = null;
    this.segmenter = null;
    this.rawStream = null;
    this.rawTrack = null;
    this.outputTrack = null;
  }
}

export interface ActiveCallCamera {
  pipeline: CameraPipeline | null;
  publication?: LocalTrackPublication;
  detachEnded?: () => void;
}

/**
 * Publishes the local camera track to a LiveKit LocalParticipant using the exact same
 * device, resolution, FPS, and background settings as Settings preview.
 */
export async function enableCallCamera(
  lp: LocalParticipant,
  cfg: CameraConfig,
  onDisconnected: (info: CameraErrorInfo) => void,
): Promise<ActiveCallCamera> {
  const preset = CAMERA_PRESETS[cfg.quality] ?? CAMERA_PRESETS["720p"];
  if (cfg.background === "none") {
    const pub = await lp.setCameraEnabled(true, {
      ...(cfg.deviceId && cfg.deviceId !== "default" ? { deviceId: cfg.deviceId } : {}),
      resolution: { width: preset.width, height: preset.height, frameRate: cfg.fps },
    });
    const mediaTrack = pub?.track?.mediaStreamTrack;
    let detachEnded: (() => void) | undefined;
    if (mediaTrack && typeof mediaTrack.addEventListener === "function") {
      const onEnded = () => {
        onDisconnected({
          code: "disconnected",
          recoverable: true,
          message: "Camera was disconnected. Reconnect it or choose another camera and retry.",
        });
      };
      mediaTrack.addEventListener("ended", onEnded, { once: true });
      detachEnded = () => mediaTrack.removeEventListener("ended", onEnded);
    }
    return { pipeline: null, publication: pub ?? undefined, detachEnded };
  }

  let published: LocalTrackPublication | undefined;
  const pipeline = new CameraPipeline(cfg, (info) => {
    const pub = published ?? lp.getTrackPublication(Track.Source.Camera);
    if (pub?.track && typeof lp.unpublishTrack === "function") {
      void lp.unpublishTrack(pub.track, true).catch(() => {});
    } else {
      void lp.setCameraEnabled(false).catch(() => {});
    }
    onDisconnected(info);
  });
  const processedTrack = await pipeline.start();
  try {
    published = await lp.publishTrack(processedTrack, { source: Track.Source.Camera });
    return { pipeline, publication: published };
  } catch (e) {
    pipeline.stop();
    throw e;
  }
}

export async function disableCallCamera(lp: LocalParticipant, active: ActiveCallCamera | null) {
  active?.detachEnded?.();
  if (active?.pipeline) {
    const pub = active.publication ?? lp.getTrackPublication(Track.Source.Camera);
    if (pub?.track && typeof lp.unpublishTrack === "function") {
      await lp.unpublishTrack(pub.track, true).catch(() => {});
    } else {
      await lp.setCameraEnabled(false).catch(() => {});
    }
    active.pipeline.stop();
  } else {
    await lp.setCameraEnabled(false);
  }
}
