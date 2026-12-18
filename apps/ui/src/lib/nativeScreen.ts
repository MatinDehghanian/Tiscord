import { tauri } from "./session";
import type { StreamShareOptions } from "./streams";

export interface ShareDisplay {
  id: string;
  label: string;
  width: number;
  height: number;
  audio: boolean;
}

export async function shareDisplays(): Promise<ShareDisplay[]> {
  const bridge = tauri();
  if (!bridge || typeof createImageBitmap !== "function" ||
      typeof HTMLCanvasElement === "undefined" || !HTMLCanvasElement.prototype.captureStream) return [];
  // Older desktop shells and unsupported targets retain the standard picker.
  return bridge.core.invoke<ShareDisplay[]>("screen_displays").catch(() => []);
}

// Audio-enabled native packets carry a little-endian PCM byte count,
// mono 48 kHz float samples and an optional JPEG (static screen).
class SharedAudio {
  private readonly context = new AudioContext({ sampleRate: 48000 });
  private readonly output = this.context.createMediaStreamDestination();
  readonly track = this.output.stream.getAudioTracks()[0];
  private next = 0;

  start() { return this.context.resume(); }

  consume(packet: ArrayBuffer) {
    if (packet.byteLength < 4) {
      throw new Error("Invalid screen audio packet");
    }
    const count = new DataView(packet).getUint32(0, true);
    if (count % 4 || count > 96000 || count + 4 > packet.byteLength) {
      throw new Error("Invalid screen audio packet");
    }
    if (count > 0) {
      const { context } = this;
      // Avoid building an unbounded audio delay or leaking unstarted nodes when rendering stalls.
      if (this.next < context.currentTime + 0.5) {
        const buffer = context.createBuffer(1, count / 4, 48000);
        buffer.copyToChannel(new Float32Array(packet, 4, count / 4), 0);
        const source = context.createBufferSource();
        source.buffer = buffer;
        source.connect(this.output);
        this.next = Math.max(this.next, context.currentTime + 0.015);
        source.start(this.next);
        this.next += buffer.duration;
      }
    }
    return new Uint8Array(packet, 4 + count);
  }

  stop() {
    this.track.stop();
    void this.context.close().catch(() => {});
  }
}

// The native JPEG and PCM packets never leave the local WebView.
export class NativeScreen {
  private readonly session = crypto.randomUUID();
  private readonly bridge = tauri()?.core;
  private track?: MediaStreamTrack;
  private audio?: SharedAudio;
  private stopped = false;
  constructor(private onFailure: (message: string) => void) {}

  private readonly onExit = () => this.stop();

  stop() {
    if (this.stopped) return;
    this.stopped = true;
    window.removeEventListener("pagehide", this.onExit);
    this.track?.stop();
    this.audio?.stop();
    void this.bridge?.invoke("screen_stop", { session: this.session }).catch(() => {});
  }

  async capture(options: StreamShareOptions) {
    if (!this.bridge || !options.display) throw new Error("Choose an available display.");
    const { display, resolution, fps, audio } = options;
    const session = this.session;
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d", { alpha: false });
    if (!context) throw new Error("Screen capture is unavailable in this WebView.");
    const frame = async () => {
      const data = await this.bridge!.invoke<ArrayBuffer | number[]>("screen_frame", { session });
      // Tauri's WebView message fallback serializes raw responses as arrays.
      const packet = Array.isArray(data) ? Uint8Array.from(data).buffer : data;
      if (this.stopped || packet.byteLength === 0) return false;
      const bytes = this.audio ? this.audio.consume(packet) : packet;
      if (bytes.byteLength === 0) return false;
      const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/jpeg" }));
      try {
        if (this.stopped) return false;
        if (canvas.width !== bitmap.width || canvas.height !== bitmap.height) {
          canvas.width = bitmap.width;
          canvas.height = bitmap.height;
        }
        context.drawImage(bitmap, 0, 0);
        return true;
      } finally {
        bitmap.close();
      }
    };
    window.addEventListener("pagehide", this.onExit);
    try {
      if (audio) {
        this.audio = new SharedAudio();
        await this.audio.start();
        if (this.stopped) return;
      }
      await this.bridge.invoke("screen_start", { session, display, resolution, fps, audio });
      const deadline = performance.now() + 15000;
      // Do not announce a LIVE stream before capture succeeds.
      while (!this.stopped && !await frame()) {
        if (performance.now() > deadline) throw new Error("No display frame received.");
      }
      if (this.stopped) return;
      const [track] = canvas.captureStream(fps).getVideoTracks();
      if (!track) throw new Error("Cannot create screen video track.");
      this.track = track;
      track.contentHint = "detail";
      // A still desktop may not trigger a new Quartz callback. Redraw it
      // periodically so late subscribers and reconnects get a keyframe.
      const pump = async () => {
        let last = 0;
        while (!this.stopped && track.readyState === "live") {
          if (await frame()) last = performance.now();
          else if (!this.stopped && performance.now() - last >= 1000) {
            context.drawImage(canvas, 0, 0);
            last = performance.now();
          }
        }
        this.stop();
      };
      void pump().catch(error => {
        if (this.stopped) return;
        this.stop();
        this.onFailure(error instanceof Error ? error.message : String(error));
      });
      return { video: track, audio: this.audio?.track, width: canvas.width, height: canvas.height, stop: () => this.stop() };
    } catch (error) {
      if (this.stopped) return;
      this.stop();
      throw error instanceof Error ? error : new Error(String(error));
    }
  }
}
