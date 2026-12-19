import { Room, RoomEvent, Track, type LocalParticipant, type Participant, type RemoteParticipant } from "livekit-client";
import { tauri } from "./session";
import { notifyDesktop, playStreamSound, playStreamViewerSound } from "./sound";
import { NativeScreen } from "./nativeScreen";
import {
  ephemeral, frameCipher, isAvc, RelayLeg, screenDecoder, ScreenEncoder, videoConfig,
  type Codec, type ScreenRoute,
} from "./rustdesk";

export type CaptureSurface = "monitor" | "window" | "browser";

export interface StreamShareOptions {
  resolution: "720p" | "1080p" | "source";
  fps: 5 | 15 | 30 | 60;
  audio: boolean;
  display?: string;
  /** V05: Request window-only vs full monitor capture when supported by the picker/portal. */
  displaySurface?: CaptureSurface;
  /** V05: Request application-scoped audio without capturing local playback echo. */
  suppressLocalAudioPlayback?: boolean;
}

export interface ScreenCaptureCapabilities {
  platform: string;
  session_type: "wayland" | "x11" | "quartz" | "win32" | "web";
  portal_available: boolean;
  pipewire_available: boolean;
  window_capture_supported: boolean;
  app_audio_capture_supported: boolean;
  limitations: string[];
}

export async function getScreenCaptureCapabilities(): Promise<ScreenCaptureCapabilities> {
  const bridge = tauri();
  if (bridge) {
    try {
      return await bridge.core.invoke<ScreenCaptureCapabilities>("screen_capture_capabilities");
    } catch {
      /* fall through to web defaults */
    }
  }
  return {
    platform: "web",
    session_type: "web",
    portal_available: false,
    pipewire_available: false,
    window_capture_supported: true,
    app_audio_capture_supported: false,
    limitations: [
      "Browser getDisplayMedia controls surface and audio options; per-application audio depends on the host browser and OS.",
    ],
  };
}

export function buildScreenCaptureOptions(
  { resolution, fps, audio, displaySurface, suppressLocalAudioPlayback }: StreamShareOptions = {
    resolution: "1080p",
    fps: 30,
    audio: true,
  },
) {
  const [width, height] = resolution === "720p" ? [1280, 720] : resolution === "1080p" ? [1920, 1080] : [2560, 1440];
  return {
    audio,
    resolution: { width, height, frameRate: fps },
    ...(displaySurface ? { surfaceSwitching: "include" as const, preferCurrentTab: displaySurface === "browser" } : {}),
    ...(audio && suppressLocalAudioPlayback ? { suppressLocalAudioPlayback: true } : {}),
  };
}

export function classifyScreenShareError(err: unknown): { cancelled: boolean; message: string } {
  const name = err && typeof err === "object" && "name" in err ? String((err as { name?: unknown }).name) : "";
  const msg = err instanceof Error ? err.message : String(err ?? "");
  if (
    name === "NotAllowedError" ||
    name === "AbortError" ||
    /cancel|dismiss|denied by user|portal.*cancel/i.test(msg)
  ) {
    return { cancelled: true, message: "Screen share selection cancelled." };
  }
  return { cancelled: false, message: msg || "Failed to start screen share." };
}

/**
 * V03/V05: Stop all local screen-share video/audio tracks explicitly so Wayland xdg-desktop-portal
 * PipeWire streams, X11 capture handles, and macOS ScreenCaptureKit sessions release immediately.
 */
export async function stopScreenShare(participant: LocalParticipant) {
  const pubs = [
    participant.getTrackPublication(Track.Source.ScreenShare),
    participant.getTrackPublication(Track.Source.ScreenShareAudio),
  ];
  try {
    await participant.setScreenShareEnabled(false);
  } finally {
    for (const pub of pubs) {
      try {
        pub?.track?.mediaStreamTrack?.stop();
      } catch {
        /* ignore already stopped tracks */
      }
    }
  }
}

export async function captureBrowser(opts: StreamShareOptions) {
  const { resolution, fps, audio, displaySurface, suppressLocalAudioPlayback } = opts;
  const size = resolution === "720p" ? [1280, 720] : resolution === "1080p" ? [1920, 1080] : [2560, 1440];
  const videoConstraints: MediaTrackConstraints & { displaySurface?: CaptureSurface } = {
    width: { max: size[0] },
    height: { max: size[1] },
    frameRate: { max: fps },
    ...(displaySurface ? { displaySurface } : {}),
  };
  const suppressEcho = suppressLocalAudioPlayback !== false;
  type ExtendedDisplayOpts = DisplayMediaStreamOptions & {
    suppressLocalAudioPlayback?: boolean;
    selfBrowserSurface?: "include" | "exclude";
    systemAudio?: "include" | "exclude";
    monitorTypeSurfaces?: "include" | "exclude";
  };
  type ExtendedAudioConstraints = MediaTrackConstraints & {
    suppressLocalAudioPlayback?: boolean;
    restrictOwnAudio?: boolean;
  };
  const audioConstraints: ExtendedAudioConstraints | false = audio
    ? {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        ...(suppressEcho ? { suppressLocalAudioPlayback: true, restrictOwnAudio: true } : {}),
      }
    : false;
  const displayOpts: ExtendedDisplayOpts = {
    video: videoConstraints,
    audio: audioConstraints,
    ...(suppressEcho ? { selfBrowserSurface: "exclude" } : {}),
    ...(audio
      ? {
          systemAudio: "include",
          ...(suppressEcho ? { suppressLocalAudioPlayback: true } : {}),
        }
      : {}),
  };

  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia(displayOpts);
  } catch (err) {
    // Older browsers/WebViews reject newer W3C keys (restrictOwnAudio / selfBrowserSurface)
    // with TypeError or OverconstrainedError; retry with minimal options so sharing still works.
    const name = err && typeof err === "object" && "name" in err ? String((err as { name?: unknown }).name) : "";
    if (name !== "TypeError" && name !== "OverconstrainedError") {
      throw err;
    }
    const fallbackOpts: ExtendedDisplayOpts = {
      video: videoConstraints,
      audio,
      ...(audio && suppressEcho ? { suppressLocalAudioPlayback: true } : {}),
    };
    try {
      stream = await navigator.mediaDevices.getDisplayMedia(fallbackOpts);
    } catch (fallbackErr) {
      const fbName = fallbackErr && typeof fallbackErr === "object" && "name" in fallbackErr
        ? String((fallbackErr as { name?: unknown }).name)
        : "";
      if (fbName !== "TypeError" && fbName !== "OverconstrainedError") {
        throw fallbackErr;
      }
      stream = await navigator.mediaDevices.getDisplayMedia({ video: videoConstraints, audio });
    }
  }
  const stop = () => stream.getTracks().forEach(track => track.stop());
  const [video] = stream.getVideoTracks();
  if (!video) { stop(); throw Error("No display selected."); }
  return { video, audio: audio ? stream.getAudioTracks()[0] : undefined, stop };
}

const topic = "tiscord.rustdesk.v1";
type Live = { id: string; codec: Codec };
type Signal = { type: "hello" } | ({ type: "live"; existing?: boolean } & Live) |
  { type: "end"; id: string } | { type: "leave"; id: string; pair: string } |
  { type: "viewers"; id: string; peers: string[] } |
  { type: "watch" | "offer"; id: string; pair: string; pub: string };
type Capture = { video: MediaStreamTrack; audio?: MediaStreamTrack; width?: number; height?: number; stop: () => void };
type Host = Live & { encoder: ScreenEncoder; capture: Capture; opts: StreamShareOptions };
type Selection = Live & {
  peer: string;
  pair: string;
  secret: Uint8Array;
  timer: number;
  retry: number;
  leg?: RelayLeg;
  decoder?: ReturnType<typeof screenDecoder>;
  track?: MediaStreamTrack;
};

export class Streams {
  private live = new Map<string, Live>();
  private viewerMap = new Map<string, string[]>();
  private selected?: Selection;
  private host?: Host;
  private waiting?: { peer: string; timer: number };
  private pending?: { stop?: () => void };
  private watchCooldown = new Map<string, number>();
  private ready = false;

  constructor(private room: Room, private refresh: () => void, private deafened: () => boolean,
              private route?: ScreenRoute) {
    const update = () => this.sync();
    room.on(RoomEvent.TrackPublished, update)
      .on(RoomEvent.TrackUnpublished, update)
      .on(RoomEvent.Disconnected, () => this.dispose())
      .on(RoomEvent.ParticipantPermissionsChanged, (_, peer) => {
        if (peer === room.localParticipant && !this.canPublish()) void this.stopShare();
        if (peer.permissions?.canSubscribe === false && peer === room.localParticipant) this.watch(null);
        if (peer.permissions?.canPublish === false) this.forget(peer.identity);
      })
      .on(RoomEvent.ParticipantConnected, peer => this.announce(true, peer.identity))
      .on(RoomEvent.ParticipantDisconnected, peer => {
        if (this.host?.encoder.viewers.has(peer.identity)) {
          this.host.encoder.remove(peer.identity);
          this.syncHostViewers("leave");
        }
        this.forget(peer.identity);
      })
      .on(RoomEvent.Reconnected, () => {
        this.live.clear();
        this.viewerMap.clear();
        this.watch(null);
        this.connected();
        this.announce(true);
      })
      .on(RoomEvent.DataReceived, (data, peer, _, channel) => {
        if (!this.route || !this.ready || channel !== topic || !peer || data.length > 1024 ||
            room.remoteParticipants.get(peer.identity) !== peer) return;
        try { this.signal(peer, JSON.parse(new TextDecoder().decode(data))); }
        catch { /* malformed or stale peer messages have no effect */ }
      })
      .on(RoomEvent.TrackSubscribed, (track, pub, peer) => {
        if (pub.source === Track.Source.ScreenShareAudio) track.mediaStreamTrack.enabled = this.watching(peer) && pub.trackName === this.selected?.id;
      });
  }

  private send(message: Signal, to?: string) {
    return this.room.localParticipant.publishData(new TextEncoder().encode(JSON.stringify(message)), {
      topic, reliable: true, destinationIdentities: to ? [to] : undefined,
    });
  }

  private announce(existing: boolean, to?: string) {
    if (!this.host) return;
    const { id, codec } = this.host;
    void this.send({ type: "live", id, codec, existing }, to).catch(() => {});
    const peers = [...this.host.encoder.viewers.keys()];
    if (peers.length) {
      void this.send({ type: "viewers", id, peers }, to).catch(() => {});
    }
  }

  private syncHostViewers(change?: "join" | "leave") {
    const host = this.host;
    if (!host) return;
    const peers = [...host.encoder.viewers.keys()];
    const selfId = this.room.localParticipant.identity;
    if (peers.length) this.viewerMap.set(selfId, peers);
    else this.viewerMap.delete(selfId);
    if (this.ready) {
      void this.send({ type: "viewers", id: host.id, peers }).catch(() => {});
    }
    if (change && !this.deafened()) {
      playStreamViewerSound(change);
    }
    this.sync();
  }

  viewers(peer: Participant | string): string[] {
    const id = typeof peer === "string" ? peer : peer.identity;
    if (id === this.room.localParticipant.identity && this.host) {
      return [...this.host.encoder.viewers.keys()];
    }
    return this.viewerMap.get(id) ?? [];
  }

  connected() {
    this.ready = true;
    this.sync();
    if (this.route) void this.send({ type: "hello" }).catch(() => {});
  }

  rotateKeys(keys: Map<string, Uint8Array>) {
    if (!this.route) return;
    this.route.keys = keys;
    this.watch(null);
    void this.stopShare();
  }

  dispose() {
    this.ready = false;
    this.clearSelection();
    this.live.clear();
    this.viewerMap.clear();
    void this.stopShare();
  }

  private canPublish() {
    const p = this.room.localParticipant.permissions;
    // LiveKit's SCREEN_SHARE_AUDIO is source 4. Microphone-only routes cannot send.
    return !!p?.canPublish && !!p.canPublishData && (!p.canPublishSources.length || p.canPublishSources.includes(4));
  }

  private epoch(host: string) {
    const key = this.route?.keys?.get(host);
    if (!key && (this.route?.keys || this.room.isE2EEEnabled || this.room.localParticipant.isE2EEEnabled)) {
      throw Error("Missing encrypted screen key.");
    }
    return key;
  }

  private async stopShare() {
    this.pending?.stop?.();
    this.pending = undefined;
    const host = this.host;
    if (!host) return;
    this.host = undefined;
    this.viewerMap.delete(this.room.localParticipant.identity);
    host.encoder.stop();
    host.capture.stop();
    if (this.ready) {
      this.sync();
      void this.send({ type: "end", id: host.id }).catch(() => {});
      if (!this.deafened()) playStreamSound("end");
    }
    if (host.capture.audio) await this.room.localParticipant.unpublishTrack(host.capture.audio).catch(() => {});
  }

  async toggleShare(options: StreamShareOptions | undefined, report: (message: string) => void) {
    if (!this.ready) return;
    if (this.host || this.pending) {
      if (!this.pending || !options) await this.stopShare();
      return;
    }
    if (!this.route || !this.canPublish()) throw Error("RustDesk screen sharing is unavailable in this room.");
    const lp = this.room.localParticipant;
    this.epoch(lp.identity);
    const opts = options ?? { resolution: "1080p", fps: 30, audio: true };
    if (opts.display && (this.room.isE2EEEnabled || lp.isE2EEEnabled)) throw Error("Use the system picker in encrypted rooms.");
    const id = crypto.randomUUID();
    const pending: { stop?: () => void } = this.pending = {};
    const failure = (message: string) => {
      if (this.host?.id !== id && this.pending !== pending) return;
      void this.stopShare();
      report(message);
    };
    let capture: Capture | undefined;
    try {
      if (opts.display !== undefined) {
        const native = new NativeScreen(failure);
        pending.stop = () => native.stop();
        capture = await native.capture(opts);
      } else {
        capture = await captureBrowser(opts);
      }
      if (!capture || this.pending !== pending) { capture?.stop(); return; }
      pending.stop = capture.stop;
      capture.video.addEventListener("ended", () => {
        if (this.host?.id === id || this.pending === pending) void this.stopShare();
      }, { once: true });
      const { codec, config } = await videoConfig(
        capture.video,
        opts.fps,
        { "720p": 2_500_000, "1080p": 5_000_000, source: 8_000_000 }[opts.resolution],
        { width: capture.width, height: capture.height },
      );
      if (this.pending !== pending) return;
      if (capture.audio) {
        await lp.publishTrack(capture.audio, { source: Track.Source.ScreenShareAudio, name: id });
        if (this.pending !== pending) { await lp.unpublishTrack(capture.audio); return; }
      }
      const encoder = new ScreenEncoder(capture.video, codec, config, () => failure("RustDesk encoding failed."));
      this.host = { id, codec, encoder, capture, opts };
      this.pending = undefined;
      await this.send({ type: "live", id, codec });
      if (this.host?.id !== id) return;
      if (!this.deafened()) playStreamSound();
      this.sync();
    } catch (error) {
      if (this.host?.id === id) await this.stopShare();
      else if (this.pending === pending) {
        this.pending = undefined;
        pending.stop?.();
        if (capture?.audio) await lp.unpublishTrack(capture.audio).catch(() => {});
      }
      throw error;
    } finally {
      if (this.pending === pending) this.pending = undefined;
    }
  }

  getShareOptions(): StreamShareOptions | null {
    return this.host ? { ...this.host.opts } : null;
  }

  async updateShareOptions(patch: Partial<Pick<StreamShareOptions, "resolution" | "fps">>) {
    const host = this.host;
    if (!host) return;
    const next: StreamShareOptions = { ...host.opts, ...patch };
    const bitrate = { "720p": 2_500_000, "1080p": 5_000_000, source: 8_000_000 }[next.resolution];
    const { config } = await videoConfig(host.capture.video, next.fps, bitrate, {
      width: host.capture.width,
      height: host.capture.height,
    });
    if (this.host !== host) return;
    host.opts = next;
    host.encoder.reconfigure(config);
    if (!host.opts.display && typeof host.capture.video.applyConstraints === "function") {
      const size = next.resolution === "720p" ? [1280, 720] : next.resolution === "1080p" ? [1920, 1080] : [2560, 1440];
      void host.capture.video
        .applyConstraints({
          width: { max: size[0] },
          height: { max: size[1] },
          frameRate: { max: next.fps },
        })
        .catch(() => {});
    }
    this.sync();
  }

  sharing(peer: Participant) {
    return peer === this.room.localParticipant ? !!this.host : this.live.has(peer.identity);
  }

  screen(peer: Participant) {
    if (peer === this.room.localParticipant) return this.host?.capture.video;
    return this.watching(peer) ? this.selected?.track : undefined;
  }

  watching(peer: Participant) {
    return !!this.selected && this.selected.peer === peer.identity;
  }

  private forget(peer: string) {
    this.live.delete(peer);
    this.viewerMap.delete(peer);
    if (this.selected?.peer === peer || this.waiting?.peer === peer) this.clearSelection();
    this.sync();
  }

  private clearSelection() {
    clearTimeout(this.waiting?.timer);
    this.waiting = undefined;
    const selection = this.selected;
    if (!selection) return;
    this.selected = undefined;
    clearTimeout(selection.timer);
    clearInterval(selection.retry);
    selection.leg?.stop();
    selection.decoder?.stop();
    selection.secret.fill(0);
    if (this.ready) void this.send({ type: "leave", id: selection.id, pair: selection.pair }, selection.peer).catch(() => {});
  }

  private failed(pair: string) {
    if (this.selected?.pair !== pair) return;
    this.watch(null);
    this.route?.report("RustDesk screen connection failed. Try Watch again.");
  }

  watch(identity: string | null, joining = false) {
    this.clearSelection();
    const live = identity && this.live.get(identity);
    // A user can press Watch in the channel list before the room has delivered LIVE.
    if (joining && identity && !live && this.route && this.ready) {
      this.waiting = { peer: identity, timer: window.setTimeout(() => {
        this.waiting = undefined;
        this.route?.report("This stream has ended.");
      }, 5000) };
      void this.send({ type: "hello" }, identity).catch(() => {});
      return true;
    }
    if (identity && live && this.route && this.ready) {
      const pair = crypto.randomUUID();
      const { pub, secret } = ephemeral();
      // LiveKit can deliver a reliable packet before it resolves the sender's
      // participant. Retry the same request until the host acknowledges it.
      const request = () => {
        if (this.selected?.pair !== pair || this.selected.leg) return;
        void this.send({ type: "watch", pair, pub, id: live.id }, identity).catch(() => this.failed(pair));
      };
      this.selected = { ...live, peer: identity, pair, secret,
        timer: window.setTimeout(() => this.failed(pair), 20000), retry: window.setInterval(request, 1500) };
      request();
    }
    this.sync();
    return !!this.selected;
  }

  private signal(peer: RemoteParticipant, msg: Signal) {
    const route = this.route!;
    const who = peer.identity;
    if (msg.type === "hello") return this.announce(true, who);
    if (typeof msg.id !== "string" || msg.id.length !== 36) return;
    if (msg.type === "live") {
      if (peer.permissions?.canPublish === false || (!isAvc(msg.codec) && msg.codec !== "vp8") ||
          this.live.get(who)?.id === msg.id) return;
      if (this.selected?.peer === who) this.clearSelection();
      this.live.set(who, { id: msg.id, codec: msg.codec });
      if (this.waiting?.peer === who) { this.watch(who); return; }
      if (!msg.existing && !this.deafened()) {
        playStreamSound();
        notifyDesktop(peer.name || who, "Started sharing their screen", undefined, "stream");
      }
      return this.sync();
    }
    if (msg.type === "end") {
      if (this.live.get(who)?.id === msg.id) {
        if (!this.deafened()) playStreamSound("end");
        this.forget(who);
      }
      return;
    }
    if (msg.type === "viewers") {
      if (this.live.get(who)?.id !== msg.id || !Array.isArray(msg.peers)) return;
      const clean = msg.peers
        .filter((p): p is string => typeof p === "string" && p.length > 0 && p.length <= 128)
        .slice(0, 100);
      if (clean.length) this.viewerMap.set(who, clean);
      else this.viewerMap.delete(who);
      this.sync();
      return;
    }
    const host = this.host;
    if (msg.type === "leave") {
      if (host && host.id === msg.id && host.encoder.viewers.get(who)?.pair === msg.pair) {
        host.encoder.remove(who);
        this.syncHostViewers("leave");
      }
      return;
    }
    if (typeof msg.pair !== "string" || msg.pair.length !== 36 || typeof msg.pub !== "string" || msg.pub.length !== 44) return;
    const lp = this.room.localParticipant;
    if (msg.type === "watch" && host?.id === msg.id && this.canPublish()) {
      const existing = host.encoder.viewers.get(who);
      if (existing?.pair === msg.pair) {
        void this.send({ type: "offer", id: msg.id, pair: msg.pair, pub: existing.publicKey }, who).catch(() => {});
        return;
      }
      const nowMs = Date.now();
      const lastWatch = this.watchCooldown.get(who) ?? 0;
      if (nowMs - lastWatch < 1000) return;
      this.watchCooldown.set(who, nowMs);
      const { pub, secret } = ephemeral();
      const cipher = frameCipher(secret, msg.pub, msg.id, msg.pair, this.epoch(lp.identity));
      secret.fill(0);
      const alreadyWatching = host.encoder.viewers.has(who);
      host.encoder.remove(who);
      const fail = () => {
        if (host.encoder.viewers.get(who)?.pair !== msg.pair) return;
        host.encoder.remove(who);
        this.syncHostViewers("leave");
      };
      host.encoder.viewers.set(who, new RelayLeg(route, lp.sid, who, msg.pair, cipher, fail, pub));
      this.syncHostViewers(alreadyWatching ? undefined : "join");
      void this.send({ type: "offer", id: msg.id, pair: msg.pair, pub }, who).catch(fail);
    }
    const s = this.selected;
    if (msg.type === "offer" && s && s.peer === who && s.id === msg.id && s.pair === msg.pair && !s.leg) {
      clearInterval(s.retry);
      const fail = () => this.failed(s.pair);
      try {
        const cipher = frameCipher(s.secret, msg.pub, s.id, s.pair, this.epoch(who));
        s.secret.fill(0);
        s.decoder = screenDecoder(s.codec, track => {
          if (this.selected !== s) return;
          clearTimeout(s.timer);
          s.track = track;
          this.sync();
        }, fail);
        s.leg = new RelayLeg(route, lp.sid, who, s.pair, cipher, fail, msg.pub, s.decoder.receive);
      } catch { fail(); }
    }
  }

  private sync() {
    for (const peer of this.room.remoteParticipants.values()) {
      for (const pub of peer.trackPublications.values()) {
        const audio = pub.source === Track.Source.ScreenShareAudio;
        const want = audio ? this.watching(peer) && pub.trackName === this.selected?.id :
          pub.source === Track.Source.Camera || pub.source === Track.Source.Microphone;
        if (pub.isDesired !== want) pub.setSubscribed(want);
        if (audio && pub.track) pub.track.mediaStreamTrack.enabled = want;
      }
    }
    this.refresh();
  }
}
