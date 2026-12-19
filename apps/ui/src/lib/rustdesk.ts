// RustDesk hbb_common/message.proto. This endpoint accepts only a single
// encoded video frame per Message. No input, clipboard, file or login messages.
import { BinaryReader, BinaryWriter } from "@bufbuild/protobuf";
import { x25519 } from "@noble/curves/ed25519.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import nacl from "tweetnacl";

export const AVC = "avc1.42E02A";
export const AVC_HIGH = "avc1.42E033";
export type Codec = typeof AVC | typeof AVC_HIGH | "vp8";
export const isAvc = (codec: string): codec is typeof AVC | typeof AVC_HIGH => codec === AVC || codec === AVC_HIGH;
const field = (codec: Codec) => isAvc(codec) ? 10 : 12;
const maxFrame = 4 * 1024 * 1024;

export function pack(codec: Codec, chunk: EncodedVideoChunk) {
  const data = new Uint8Array(chunk.byteLength);
  chunk.copyTo(data);
  return new BinaryWriter()
    .tag(6, 2).fork().tag(field(codec), 2).fork().tag(1, 2).fork()
    .tag(1, 2).bytes(data).tag(2, 0).bool(chunk.type === "key")
    .tag(3, 0).int64(Math.floor(chunk.timestamp / 1000))
    .join().join().join().finish();
}

export function unpack(codec: Codec, bytes: Uint8Array): EncodedVideoChunkInit {
  let r = new BinaryReader(bytes);
  for (const id of [6, field(codec), 1]) {
    if (r.uint32() !== id * 8 + 2) throw Error("Unexpected RustDesk frame");
    const inner = r.bytes();
    if (r.pos !== r.len) throw Error("Unexpected trailing frame");
    r = new BinaryReader(inner);
  }
  let data: Uint8Array | undefined, key = false, pts = 0;
  while (r.pos < r.len) {
    switch (r.uint32()) {
      case 10: data = r.bytes(); break;
      case 16: key = r.bool(); break;
      case 24: pts = Number(r.int64()); break;
      default: throw Error("Unknown encoded frame field");
    }
  }
  if (!data?.length || !Number.isSafeInteger(pts * 1000) || pts < 0) throw Error("Invalid encoded frame");
  return { type: key ? "key" : "delta", timestamp: pts * 1000, data: new Uint8Array(data) };
}

export function ephemeral() {
  const secret = x25519.utils.randomSecretKey();
  return { secret, pub: btoa(String.fromCharCode(...x25519.getPublicKey(secret))) };
}

// Both sides create a new keypair for every Watch, even for replayed requests.
// In encrypted channels also require the host's current voice epoch secret.
export function frameCipher(secret: Uint8Array, peer: string, stream: string, pair: string, epoch?: Uint8Array) {
  const shared = x25519.getSharedSecret(secret, Uint8Array.from(atob(peer), c => c.charCodeAt(0)));
  const key = hkdf(sha256, shared, epoch, new TextEncoder().encode("tiscord/rustdesk/v1/" + stream + "/" + pair), 32);
  shared.fill(0);
  // Same one-based, little endian 64-bit sequence as hbb_common/src/tcp.rs.
  let seq = 0n;
  const nonce = new Uint8Array(24);
  function next() {
    new DataView(nonce.buffer).setBigUint64(0, ++seq, true);
    return nonce;
  }
  return {
    seal: (plain: Uint8Array) => nacl.secretbox(plain, next(), key),
    open: (boxed: Uint8Array) => nacl.secretbox.open(boxed, next(), key),
    clear: () => key.fill(0),
  };
}

export interface ScreenRoute {
  url: string;
  ticket: (sid: string) => Promise<string>;
  report: (message: string) => void;
  keys?: Map<string, Uint8Array>;
}

// Do not wake an idle room to renew credentials. Concurrent watchers share
// one authenticated renewal on the next connection near or after expiry.
export function screenTicket(initial: string, renew: (body: { ticket: string; sid: string }) => Promise<string>) {
  let current = initial;
  let received = Date.now();
  let pending: Promise<string> | undefined;
  return async (sid: string) => {
    if (Date.now() - received < 50 * 60_000) return current;
    pending ??= renew({ ticket: current, sid }).then(ticket => {
      received = Date.now();
      return current = ticket;
    }).finally(() => { pending = undefined; });
    return pending;
  };
}

export class RelayLeg {
  private socket: WebSocket;
  private ready = false;
  private needsKey = true;
  private timer: number;

  constructor(route: ScreenRoute, sid: string, peer: string, readonly pair: string,
              private cipher: ReturnType<typeof frameCipher>, fail: () => void, readonly publicKey: string,
              receive?: (plain: Uint8Array) => void) {
    const socket = this.socket = new WebSocket(route.url);
    socket.binaryType = "arraybuffer";
    this.timer = window.setTimeout(fail, 18000);
    socket.onopen = () => {
      void route.ticket(sid).then(ticket => {
        if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ ticket, sid, peer, pair, sender: !receive }));
      }).catch(fail);
    };
    socket.onclose = fail;
    socket.onmessage = ({ data }) => {
      if (!this.ready && data === "ready") {
        this.ready = true;
        if (!receive) clearTimeout(this.timer);
        return;
      }
      try {
        if (!this.ready || !receive || !(data instanceof ArrayBuffer) || data.byteLength > maxFrame) return fail();
        const plain = cipher.open(new Uint8Array(data));
        if (!plain) return fail();
        receive(plain);
        clearTimeout(this.timer);
        this.timer = window.setTimeout(fail, 15000);
      } catch {
        fail();
      }
    };
  }

  get awaitingKey() { return this.ready && this.needsKey && this.socket.bufferedAmount <= 512 * 1024; }
  requestKey() { this.needsKey = true; }

  send(frame: Uint8Array, key: boolean) {
    if (!this.ready || this.socket.readyState !== WebSocket.OPEN) return;
    if (this.socket.bufferedAmount > 512 * 1024 || frame.length + 16 > maxFrame) {
      this.needsKey = true;
      return;
    }
    if (this.needsKey && !key) return;
    this.needsKey = false;
    this.socket.send(new Uint8Array(this.cipher.seal(frame)));
  }

  stop() {
    clearTimeout(this.timer);
    this.socket.onclose = this.socket.onopen = this.socket.onmessage = null;
    this.socket.close();
    this.cipher.clear();
  }
}

export async function videoConfig(
  video: MediaStreamTrack,
  fps: number,
  bitrate: number,
  size?: { width?: number; height?: number },
) {
  if (typeof VideoEncoder === "undefined") throw Error("RustDesk requires WebCodecs video encoding.");
  const settings = video.getSettings();
  const rawW = (settings.width && settings.width > 1 ? settings.width : size?.width) || 1280;
  const rawH = (settings.height && settings.height > 1 ? settings.height : size?.height) || 720;
  const width = Math.max(2, rawW & ~1);
  const height = Math.max(2, rawH & ~1);
  const avcProfile: Codec = width * height > 1920 * 1080 ? AVC_HIGH : AVC;
  const candidates: Codec[] = avcProfile === AVC_HIGH ? [AVC_HIGH, AVC, "vp8"] : [AVC, "vp8"];
  for (const codec of candidates) {
    const config: VideoEncoderConfig = {
      codec, width, height, framerate: fps, bitrate,
      latencyMode: "realtime", ...(isAvc(codec) ? { avc: { format: "annexb" as const } } : {}),
    };
    if ((await VideoEncoder.isConfigSupported(config)).supported) return { codec, config };
  }
  throw Error("No compatible RustDesk screen codec.");
}

// One encoder per display, with a separate encrypted hbbr leg for each watcher.
export class ScreenEncoder {
  readonly viewers = new Map<string, RelayLeg>();
  private video = document.createElement("video");
  private encoder: VideoEncoder;
  private timer?: number;
  private worker?: Worker;
  private workerUrl?: string;
  private tickFn: () => void;

  constructor(track: MediaStreamTrack, codec: Codec, config: VideoEncoderConfig, fail: () => void) {
    const el = this.video;
    el.muted = el.playsInline = true;
    el.srcObject = new MediaStream([track]);
    const encoder = this.encoder = new VideoEncoder({
      output: chunk => {
        const data = pack(codec, chunk);
        for (const leg of this.viewers.values()) leg.send(data, chunk.type === "key");
      },
      error: fail,
    });
    encoder.configure(config);
    void el.play().catch(() => { if (el.srcObject) fail(); });
    let lastKey = -Infinity;
    this.tickFn = () => {
      if (!this.viewers.size || encoder.encodeQueueSize > 1 || el.readyState < 2) return;
      const now = performance.now();
      const keyFrame = now - lastKey >= 1000 || [...this.viewers.values()].some(leg => leg.awaitingKey);
      try {
        const frame = new VideoFrame(el, { timestamp: Math.round(now * 1000) });
        try { encoder.encode(frame, { keyFrame }); } finally { frame.close(); }
        if (keyFrame) lastKey = now;
      } catch { fail(); }
    };
    this.startLoop(config.framerate ?? 30);
  }

  private startLoop(fps: number) {
    const intervalMs = Math.max(16, Math.ceil(1000 / Math.max(1, fps)));
    // Background tabs clamp window.setInterval to >=1000ms (1 FPS). Use a Web Worker
    // timer where available so screen sharing stays smooth when the tab is occluded.
    if (typeof Worker !== "undefined" && typeof Blob !== "undefined" && typeof URL?.createObjectURL === "function") {
      try {
        const url = URL.createObjectURL(new Blob([`setInterval(()=>postMessage(0),${intervalMs});`], { type: "text/javascript" }));
        const worker = new Worker(url);
        worker.onmessage = this.tickFn;
        this.worker = worker;
        this.workerUrl = url;
        return;
      } catch {
        /* fall back to setInterval */
      }
    }
    this.timer = window.setInterval(this.tickFn, intervalMs);
  }

  private stopLoop() {
    if (this.timer !== undefined) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
    if (this.worker) {
      this.worker.terminate();
      this.worker = undefined;
    }
    if (this.workerUrl) {
      URL.revokeObjectURL(this.workerUrl);
      this.workerUrl = undefined;
    }
  }

  reconfigure(config: VideoEncoderConfig) {
    if (this.encoder.state === "closed") return;
    this.stopLoop();
    this.encoder.configure(config);
    for (const leg of this.viewers.values()) leg.requestKey();
    this.startLoop(config.framerate ?? 30);
  }

  remove(peer: string) {
    this.viewers.get(peer)?.stop();
    this.viewers.delete(peer);
  }

  stop() {
    this.stopLoop();
    for (const leg of this.viewers.values()) leg.stop();
    this.viewers.clear();
    if (this.encoder.state !== "closed") this.encoder.close();
    this.video.srcObject = null;
  }
}

export function screenDecoder(codec: Codec, show: (track: MediaStreamTrack) => void, fail: () => void) {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { alpha: false })!;
  let track: MediaStreamTrack | undefined;
  const decoder = new VideoDecoder({
    output(frame) {
      try {
        if (frame.displayWidth * frame.displayHeight > 16777216) return fail();
        if (canvas.width !== frame.displayWidth || canvas.height !== frame.displayHeight) {
          canvas.width = frame.displayWidth;
          canvas.height = frame.displayHeight;
        }
        ctx.drawImage(frame, 0, 0);
        if (!track) {
          [track] = canvas.captureStream().getVideoTracks();
          show(track);
        }
      } catch { fail(); } finally { frame.close(); }
    },
    error: fail,
  });
  decoder.configure({ codec, optimizeForLatency: true });
  let needsKey = true;
  return {
    receive(bytes: Uint8Array) {
      const chunk = unpack(codec, bytes);
      if (decoder.decodeQueueSize > 5) needsKey = true;
      if (needsKey && chunk.type !== "key") return;
      needsKey = false;
      decoder.decode(new EncodedVideoChunk(chunk));
    },
    stop() {
      if (decoder.state !== "closed") decoder.close();
      track?.stop();
    },
  };
}
