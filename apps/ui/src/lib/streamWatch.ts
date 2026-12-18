/**
 * V07: Stream Watch Lifecycle (Pre-Watch Thumbnails, Voice Channel Status, Popout, and PiP).
 * Ensures Popout windows and Picture-in-Picture sessions always close when the stream or call ends.
 */
import { api, nodeApi } from "./api";

export interface StreamThumbnailEntry {
  data_url: string;
  updated_at: number;
}

export interface VoiceChannelStatusSnapshot {
  channel_id: string;
  status: string | null;
  updated_by: string | null;
  updated_at: number | null;
  thumbnails: Record<string, StreamThumbnailEntry>;
}

const SAFE_THUMBNAIL_RE = /^data:image\/(?:jpeg|webp);base64,[A-Za-z0-9+/=]+$/;

export function isSafeThumbnailDataUrl(url: string | null | undefined): url is string {
  return typeof url === "string" && url.length <= 65_536 && SAFE_THUMBNAIL_RE.test(url);
}

export async function fetchVoiceChannelStatus(
  channelId: string,
  nodeId?: string | null,
): Promise<VoiceChannelStatusSnapshot | null> {
  try {
    const path = `/channels/${encodeURIComponent(channelId)}/voice-status`;
    return nodeId
      ? await nodeApi<VoiceChannelStatusSnapshot>(nodeId, path)
      : await api<VoiceChannelStatusSnapshot>(path);
  } catch {
    return null;
  }
}

export async function updateVoiceChannelStatus(
  channelId: string,
  body: { status?: string; thumbnail?: string; clear_thumbnail?: boolean },
  nodeId?: string | null,
): Promise<VoiceChannelStatusSnapshot> {
  const path = `/channels/${encodeURIComponent(channelId)}/voice-status`;
  return nodeId
    ? await nodeApi<VoiceChannelStatusSnapshot>(nodeId, path, "PUT", body)
    : await api<VoiceChannelStatusSnapshot>(path, "PUT", body);
}

/**
 * Captures a compact JPEG preview thumbnail (`<= 64 KiB`) from a video element before Watch.
 */
export function captureVideoThumbnail(
  video: HTMLVideoElement,
  maxWidth = 320,
  quality = 0.6,
): string | null {
  if (typeof document === "undefined" || !video.videoWidth || !video.videoHeight) return null;
  const scale = Math.min(1, maxWidth / video.videoWidth);
  const w = Math.max(1, Math.round(video.videoWidth * scale));
  const h = Math.max(1, Math.round(video.videoHeight * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.drawImage(video, 0, 0, w, h);
  try {
    const url = canvas.toDataURL("image/jpeg", quality);
    if (!isSafeThumbnailDataUrl(url)) return null;
    return url;
  } catch {
    return null;
  }
}

export interface PopoutWindowLike {
  closed: boolean;
  close: () => void;
  document?: Document;
  addEventListener?: (event: string, listener: () => void) => void;
}

export interface PiPDocumentLike {
  pictureInPictureEnabled?: boolean;
  pictureInPictureElement?: Element | null;
  exitPictureInPicture?: () => Promise<void>;
}

export interface PiPVideoLike {
  requestPictureInPicture?: () => Promise<unknown>;
  srcObject?: MediaProvider | null;
  addEventListener?: (event: string, listener: () => void, options?: { once?: boolean }) => void;
  removeEventListener?: (event: string, listener: () => void) => void;
}

export class StreamWatchController {
  private popout: PopoutWindowLike | null = null;
  private pipActive = false;
  private pipVideo: PiPVideoLike | null = null;
  private onLeavePiP: (() => void) | null = null;
  private doc: PiPDocumentLike | null;

  constructor(doc?: PiPDocumentLike | null) {
    this.doc = doc !== undefined ? doc : (typeof document !== "undefined" ? (document as unknown as PiPDocumentLike) : null);
    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      window.addEventListener("beforeunload", () => {
        this.closePopout();
      });
    }
  }

  hasPopout(): boolean {
    return Boolean(this.popout && !this.popout.closed);
  }

  isPiPActive(): boolean {
    if (this.doc && "pictureInPictureElement" in this.doc) {
      return Boolean(this.doc.pictureInPictureElement) || this.pipActive;
    }
    return this.pipActive;
  }

  openPopout(
    title: string,
    stream: MediaStream | null,
    openWindow: (url: string, target: string, features: string) => PopoutWindowLike | null = (u, t, f) =>
      typeof window !== "undefined" ? window.open(u, t, f) : null,
  ): boolean {
    this.closePopout();
    const win = openWindow("", "tiscord-stream-popout", "width=960,height=540,menubar=no,toolbar=no,location=no");
    if (!win) return false;
    this.popout = win;
    try {
      if (win.document) {
        win.document.title = title;
        win.document.body.style.margin = "0";
        win.document.body.style.background = "#090b10";
        win.document.body.style.display = "flex";
        win.document.body.style.alignItems = "center";
        win.document.body.style.justifyContent = "center";
        win.document.body.style.height = "100vh";
        const video = win.document.createElement("video");
        video.autoplay = true;
        video.playsInline = true;
        video.muted = true;
        video.style.width = "100%";
        video.style.height = "100%";
        video.style.objectFit = "contain";
        if (stream) video.srcObject = stream;
        win.document.body.replaceChildren(video);
        void video.play?.().catch(() => {});
      }
      win.addEventListener?.("beforeunload", () => {
        if (this.popout === win) this.popout = null;
      });
    } catch {
      /* cross-origin or minimal test window stub */
    }
    return true;
  }

  closePopout() {
    const win = this.popout;
    this.popout = null;
    if (win && !win.closed) {
      try { win.close(); } catch { /* ignore */ }
    }
  }

  private detachPiPListener() {
    if (this.pipVideo && this.onLeavePiP) {
      this.pipVideo.removeEventListener?.("leavepictureinpicture", this.onLeavePiP);
    }
    this.pipVideo = null;
    this.onLeavePiP = null;
  }

  async togglePiP(video: PiPVideoLike | null): Promise<boolean> {
    if (!this.doc) return false;
    if (this.doc.pictureInPictureElement || this.pipActive) {
      await this.exitPiP();
      return false;
    }
    if (!video?.requestPictureInPicture || this.doc.pictureInPictureEnabled === false) {
      return false;
    }
    await video.requestPictureInPicture();
    this.detachPiPListener();
    this.pipActive = true;
    this.pipVideo = video;
    this.onLeavePiP = () => {
      this.pipActive = false;
      this.detachPiPListener();
    };
    video.addEventListener?.("leavepictureinpicture", this.onLeavePiP, { once: true });
    return true;
  }

  async exitPiP(): Promise<void> {
    const wasActive = this.pipActive || Boolean(this.doc?.pictureInPictureElement);
    this.pipActive = false;
    this.detachPiPListener();
    if (wasActive && this.doc?.exitPictureInPicture) {
      try {
        await this.doc.exitPictureInPicture();
      } catch {
        /* ignore if PiP already exited */
      }
    }
  }

  /** Closes any open Popout window AND exits Picture-in-Picture immediately. */
  async closeAll(): Promise<void> {
    this.closePopout();
    await this.exitPiP();
  }
}

export const streamWatch = new StreamWatchController();
