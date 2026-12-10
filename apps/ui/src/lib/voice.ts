// Voice engine: LiveKit room + mic chain + mute/deafen/PTT + server moderation + 200% Web Audio per-user boost + Priority Speaker ducking.
import {
  type LocalAudioTrack,
  type Participant,
  type RemoteTrack,
  Room,
  RoomEvent,
  Track,
  type TrackPublication,
} from "livekit-client";
import { useSyncExternalStore } from "react";

import { api, type Channel, type VoiceToken } from "./api";
import { on, send } from "./events";
import { MicProcessor, chainFor } from "./noise";
import { getSettings, subscribeSettings } from "./settings";
import { tauri } from "./session";
import { playMuteSound, playVoiceJoinSound, playVoiceLeaveSound } from "./sound";

export interface Peer {
  identity: string;
  name: string;
  speaking: boolean;
  micMuted: boolean;
  isLocal: boolean;
  screen?: Track;
  camera?: Track;
}

export interface VoiceSnapshot {
  status: "idle" | "connecting" | "connected";
  channel: Channel | null;
  peers: Peer[];
  muted: boolean;
  deafened: boolean;
  serverMuted: boolean;
  serverDeafened: boolean;
  canSpeak: boolean;
  sharing: boolean;
  cameraOn: boolean;
  pttDown: boolean;
  error: string | null;
  notice: string | null;
}

const IDLE: VoiceSnapshot = {
  status: "idle",
  channel: null,
  peers: [],
  muted: false,
  deafened: false,
  serverMuted: false,
  serverDeafened: false,
  canSpeak: true,
  sharing: false,
  cameraOn: false,
  pttDown: false,
  error: null,
  notice: null,
};

interface SavedVoicePrefs {
  volumes: Record<string, number>;
  muted: string[];
}

const PREFS_KEY = "tiscord.voice.prefs";

function loadPrefs(): SavedVoicePrefs {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return { volumes: {}, muted: [] };
    const parsed = JSON.parse(raw) as Partial<SavedVoicePrefs>;
    return {
      volumes: parsed.volumes && typeof parsed.volumes === "object" ? parsed.volumes : {},
      muted: Array.isArray(parsed.muted) ? parsed.muted : [],
    };
  } catch {
    return { volumes: {}, muted: [] };
  }
}

interface RemoteAudioNode {
  el: HTMLMediaElement;
  gain?: GainNode;
  src?: MediaStreamAudioSourceNode;
}

class VoiceEngine {
  private snap: VoiceSnapshot = IDLE;
  private listeners = new Set<() => void>();
  private room: Room | null = null;
  private processor: MicProcessor | null = null;
  private audioHost: HTMLDivElement;
  private outCtx: AudioContext | null = null;
  private remoteNodes = new Map<string, RemoteAudioNode[]>();
  private priorityIds = new Set<string>();
  private locallyMuted: Set<string>;
  private userVolume: Map<string, number>;
  private appliedCapture = "";

  constructor() {
    const prefs = loadPrefs();
    this.locallyMuted = new Set(prefs.muted);
    this.userVolume = new Map(Object.entries(prefs.volumes));

    this.audioHost = document.createElement("div");
    this.audioHost.style.display = "none";
    document.body.append(this.audioHost);

    subscribeSettings(() => void this.applySettings());
    window.addEventListener("keydown", (e) => this.key(e, true));
    window.addEventListener("keyup", (e) => this.key(e, false));
    window.addEventListener("blur", () => this.setPtt(false));
    void tauri()?.event.listen("ptt", (e) => this.setPtt(Boolean(e.payload)));
    void tauri()?.event.listen("tray-toggle-mute", () => void this.toggleMute());
    void tauri()?.event.listen("tray-toggle-deafen", () => void this.toggleDeafen());

    // Re-announce voice presence after any WebSocket reconnect so sidebar stays accurate.
    on("open", () => {
      if (this.snap.status === "connected" && this.snap.channel) {
        send("voice.join", {
          channel_id: this.snap.channel.id,
          self_muted: this.snap.muted,
          self_deafened: this.snap.deafened,
        });
      }
    });

    // Server moderation enforcement (Server Mute / Server Deafen / Voice Kick / Voice Move)
    on("voice.enforced", (d: { guild_id: string; server_muted: boolean; server_deafened: boolean }) => {
      if (this.snap.channel?.guild_id !== d.guild_id) return;
      const msg =
        d.server_deafened && !this.snap.serverDeafened
          ? "You were server deafened by a moderator"
          : d.server_muted && !this.snap.serverMuted
            ? "You were server muted by a moderator"
            : !d.server_muted && this.snap.serverMuted && !d.server_deafened
              ? "Your server mute was removed"
              : !d.server_deafened && this.snap.serverDeafened
                ? "Your server deafen was removed"
                : null;
      this.set({ serverMuted: d.server_muted, serverDeafened: d.server_deafened, notice: msg ?? this.snap.notice });
      this.applyAllOutputs();
      void this.syncMic();
    });

    on("voice.kicked", (d: { guild_id: string }) => {
      if (this.snap.channel?.guild_id === d.guild_id && this.snap.status !== "idle") {
        this.set({ notice: "You were disconnected from the voice channel by a moderator" });
        void this.leave();
      }
    });

    on("voice.moved", (d: { guild_id: string; channel_id: string; channel_name: string }) => {
      if (this.snap.channel?.guild_id === d.guild_id && this.snap.status !== "idle") {
        const dest: Channel = { id: d.channel_id, guild_id: d.guild_id, name: d.channel_name, kind: "voice" };
        this.set({ notice: `Moved to ${d.channel_name}` });
        void this.join(dest);
      }
    });
  }

  subscribe = (l: () => void) => (this.listeners.add(l), () => this.listeners.delete(l));
  getSnapshot = () => this.snap;
  private set(patch: Partial<VoiceSnapshot>) {
    this.snap = { ...this.snap, ...patch };
    this.listeners.forEach((l) => l());
  }

  private savePrefs() {
    try {
      const data: SavedVoicePrefs = {
        volumes: Object.fromEntries(this.userVolume.entries()),
        muted: [...this.locallyMuted],
      };
      localStorage.setItem(PREFS_KEY, JSON.stringify(data));
    } catch {
      /* ignore */
    }
  }

  /** Sync which user IDs currently hold Priority Speaker in the active guild (for ducking). */
  setPriorityUsers(ids: Iterable<string>) {
    this.priorityIds = new Set(ids);
    this.applyAllOutputs();
  }

  private ensureOutCtx(): AudioContext | null {
    try {
      if (!this.outCtx) {
        const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!Ctor) return null;
        this.outCtx = new Ctor();
      }
      if (this.outCtx.state === "suspended") void this.outCtx.resume();
      return this.outCtx;
    } catch {
      return null;
    }
  }

  // ---- connection ----
  async join(channel: Channel) {
    if (this.snap.channel?.id === channel.id && this.snap.status !== "idle") return;
    const preserveMuted = this.snap.muted;
    const preserveDeafened = this.snap.deafened;
    const preserveNotice = this.snap.notice;
    await this.leave();
    this.set({
      ...IDLE,
      status: "connecting",
      channel,
      muted: preserveMuted,
      deafened: preserveDeafened,
      notice: preserveNotice,
    });
    try {
      const t = await api<VoiceToken>(`/channels/${channel.id}/voice-token`, "POST");
      const s = getSettings();
      const room = new Room({
        adaptiveStream: true,
        dynacast: true,
        audioOutput: { deviceId: s.outputDeviceId },
      });
      this.room = room;
      this.wire(room);
      await room.connect(t.url, t.token);

      const canSpeak = t.can_speak !== false;
      const serverMuted = Boolean(t.server_muted);
      const serverDeafened = Boolean(t.server_deafened);

      if (canSpeak) {
        const processor = new MicProcessor(chainFor(s.noiseSuppression, s.inputVolume, s.sensitivity));
        this.processor = processor;
        this.appliedCapture = JSON.stringify(this.captureOptions());
        const pub = await room.localParticipant.setMicrophoneEnabled(true, this.captureOptions());
        if (pub?.track) await (pub.track as LocalAudioTrack).setProcessor(processor);
      }

      this.set({
        status: "connected",
        canSpeak,
        serverMuted,
        serverDeafened,
      });
      playVoiceJoinSound();
      send("voice.join", {
        channel_id: channel.id,
        self_muted: this.snap.muted,
        self_deafened: this.snap.deafened,
      });
      void this.syncGlobalPtt();
      this.refresh();
      this.applyAllOutputs();
      await this.syncMic();
    } catch (e) {
      await this.leave();
      this.set({ error: e instanceof Error ? e.message : "Could not join voice" });
    }
  }

  async leave() {
    const wasConnected = this.snap.status === "connected";
    if (this.snap.channel) send("voice.leave");
    const room = this.room;
    this.room = null;
    this.processor = null;
    for (const nodes of this.remoteNodes.values()) {
      for (const n of nodes) {
        try { n.src?.disconnect(); n.gain?.disconnect(); } catch { /* ignore */ }
      }
    }
    this.remoteNodes.clear();
    this.audioHost.replaceChildren();
    if (room) await room.disconnect().catch(() => {});
    this.set({ ...IDLE, error: this.snap.error, notice: this.snap.notice });
    if (wasConnected) playVoiceLeaveSound();
    void this.syncGlobalPtt();
  }

  private wire(room: Room) {
    const refresh = () => {
      this.refresh();
      this.applyAllOutputs();
    };
    room
      .on(RoomEvent.ParticipantConnected, refresh)
      .on(RoomEvent.ParticipantDisconnected, refresh)
      .on(RoomEvent.ActiveSpeakersChanged, refresh)
      .on(RoomEvent.TrackMuted, refresh)
      .on(RoomEvent.TrackUnmuted, refresh)
      .on(RoomEvent.LocalTrackPublished, refresh)
      .on(RoomEvent.LocalTrackUnpublished, refresh)
      .on(RoomEvent.TrackSubscribed, (track: RemoteTrack, _pub: TrackPublication, p: Participant) => {
        if (track.kind === Track.Kind.Audio) {
          const el = track.attach();
          el.dataset.identity = p.identity;
          const node: RemoteAudioNode = { el };
          // Route remote audio through Web Audio GainNode so per-user volume can boost up to 200%!
          const ctx = this.ensureOutCtx();
          if (ctx && track.mediaStream) {
            try {
              const src = ctx.createMediaStreamSource(track.mediaStream);
              const gain = ctx.createGain();
              src.connect(gain);
              gain.connect(ctx.destination);
              el.muted = true; // audio comes from GainNode (supports 0..2.0 gain!)
              node.src = src;
              node.gain = gain;
            } catch {
              /* fall back to direct <audio> element volume */
            }
          }
          this.audioHost.append(el);
          const list = this.remoteNodes.get(p.identity) ?? [];
          list.push(node);
          this.remoteNodes.set(p.identity, list);
          this.applyNodeOutput(p.identity, node);
        }
        refresh();
      })
      .on(RoomEvent.TrackUnsubscribed, (track: RemoteTrack, _pub: TrackPublication, p: Participant) => {
        const detached = new Set(track.detach());
        detached.forEach((el) => el.remove());
        const list = this.remoteNodes.get(p.identity);
        if (list) {
          const remaining = list.filter((n) => {
            if (detached.has(n.el)) {
              try { n.src?.disconnect(); n.gain?.disconnect(); } catch { /* ignore */ }
              return false;
            }
            return true;
          });
          if (remaining.length) this.remoteNodes.set(p.identity, remaining);
          else this.remoteNodes.delete(p.identity);
        }
        refresh();
      })
      .on(RoomEvent.Disconnected, () => {
        if (this.room === room) void this.leave();
      });
  }

  private refresh() {
    const room = this.room;
    if (!room) return;
    const all: Participant[] = [room.localParticipant, ...room.remoteParticipants.values()];
    const peers = all.map<Peer>((p) => ({
      identity: p.identity,
      name: p.name || p.identity,
      speaking: p.isSpeaking,
      micMuted: !p.isMicrophoneEnabled,
      isLocal: p === room.localParticipant,
      screen: p.getTrackPublication(Track.Source.ScreenShare)?.track,
      camera: p.getTrackPublication(Track.Source.Camera)?.track,
    }));
    this.set({
      peers,
      sharing: room.localParticipant.isScreenShareEnabled,
      cameraOn: room.localParticipant.isCameraEnabled,
    });
  }

  // ---- mic state ----
  private effectiveMicOn() {
    const s = getSettings();
    const { muted, deafened, serverMuted, serverDeafened, canSpeak, pttDown } = this.snap;
    return canSpeak && !serverMuted && !serverDeafened && !muted && !deafened && (!s.pttEnabled || pttDown);
  }
  private async syncMic() {
    const lp = this.room?.localParticipant;
    if (!lp) return;
    const on = this.effectiveMicOn();
    if (lp.isMicrophoneEnabled !== on) await lp.setMicrophoneEnabled(on, this.captureOptions()).catch(() => {});
    this.refresh();
  }
  async toggleMute() {
    if (this.snap.serverMuted || this.snap.serverDeafened) {
      this.set({ notice: "You are muted by a server moderator" });
      return;
    }
    const unmuting = this.snap.muted || this.snap.deafened;
    const nextMuted = !unmuting;
    const nextDeafened = unmuting ? false : this.snap.deafened;
    this.set({ muted: nextMuted, deafened: nextDeafened });
    playMuteSound(nextMuted);
    if (this.snap.status === "connected") {
      send("voice.self_state", { self_muted: nextMuted, self_deafened: nextDeafened });
    }
    this.applyAllOutputs();
    await this.syncMic();
  }
  async toggleDeafen() {
    if (this.snap.serverDeafened) {
      this.set({ notice: "You are deafened by a server moderator" });
      return;
    }
    const deafened = !this.snap.deafened;
    this.set({ deafened, muted: deafened });
    playMuteSound(deafened);
    if (this.snap.status === "connected") {
      send("voice.self_state", { self_muted: deafened, self_deafened: deafened });
    }
    this.applyAllOutputs();
    await this.syncMic();
  }
  setPtt(down: boolean) {
    if (!getSettings().pttEnabled || this.snap.pttDown === down) return;
    this.set({ pttDown: down });
    void this.syncMic();
  }
  private key(e: KeyboardEvent, down: boolean) {
    const s = getSettings();
    if (!s.pttEnabled || e.code !== s.pttKey || tauri()) return;
    const t = e.target as HTMLElement | null;
    if (down && t && /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) return;
    this.setPtt(down);
  }
  async syncGlobalPtt() {
    const t = tauri();
    if (!t) return;
    const s = getSettings();
    const active = s.pttEnabled && this.snap.status !== "idle";
    try {
      await t.core.invoke("ptt_set", { code: active ? s.pttKey : null });
    } catch (e) {
      this.set({ error: typeof e === "string" ? e : e instanceof Error ? e.message : "Could not bind push-to-talk key" });
    }
  }

  // ---- devices / processing ----
  private captureOptions() {
    const s = getSettings();
    return {
      deviceId: s.inputDeviceId,
      echoCancellation: s.echoCancellation,
      autoGainControl: s.autoGainControl,
      noiseSuppression: s.noiseSuppression === "standard",
      channelCount: 1,
    };
  }
  async applySettings() {
    const s = getSettings();
    void this.syncGlobalPtt();
    this.applyAllOutputs();
    if (!this.room) return;
    if (s.pttEnabled === false && this.snap.pttDown) this.set({ pttDown: false });
    await this.processor?.configure(chainFor(s.noiseSuppression, s.inputVolume, s.sensitivity));
    const pub = this.room.localParticipant.getTrackPublication(Track.Source.Microphone);
    const track = pub?.track as LocalAudioTrack | undefined;
    const capture = JSON.stringify(this.captureOptions());
    if (track && capture !== this.appliedCapture) {
      this.appliedCapture = capture;
      await track.restartTrack(this.captureOptions()).catch(() => {});
    }
    if (s.outputDeviceId) await this.room.switchActiveDevice("audiooutput", s.outputDeviceId).catch(() => {});
    await this.syncMic();
  }

  // ---- personal output controls (0-200% boost + personal mute + Priority Speaker ducking) ----
  setUserMuted(identity: string, muted: boolean) {
    if (muted) this.locallyMuted.add(identity);
    else this.locallyMuted.delete(identity);
    this.savePrefs();
    this.applyAllOutputs();
    this.listeners.forEach((l) => l());
  }
  isUserMuted = (identity: string) => this.locallyMuted.has(identity);
  setUserVolume(identity: string, pct: number) {
    const clamped = Math.min(200, Math.max(0, Math.round(pct)));
    if (clamped === 100) this.userVolume.delete(identity);
    else this.userVolume.set(identity, clamped);
    this.savePrefs();
    this.applyAllOutputs();
    this.listeners.forEach((l) => l());
  }
  getUserVolume = (identity: string) => this.userVolume.get(identity) ?? 100;

  private isPrioritySpeaking(): boolean {
    return this.snap.peers.some((p) => !p.isLocal && p.speaking && this.priorityIds.has(p.identity));
  }

  private applyNodeOutput(identity: string, node: RemoteAudioNode) {
    const muted = this.snap.deafened || this.snap.serverDeafened || this.locallyMuted.has(identity);
    const userGain = (this.userVolume.get(identity) ?? 100) / 100; // 0..2.0
    const master = getSettings().outputVolume / 100; // 0..1.0
    const duck = this.isPrioritySpeaking() && !this.priorityIds.has(identity) ? 0.25 : 1.0;
    const targetGain = muted ? 0 : master * userGain * duck;

    if (node.gain) {
      node.el.muted = true;
      node.gain.gain.value = targetGain;
    } else {
      node.el.muted = muted;
      node.el.volume = Math.min(1, targetGain);
    }
  }

  private applyAllOutputs() {
    for (const [id, list] of this.remoteNodes.entries()) {
      for (const n of list) this.applyNodeOutput(id, n);
    }
  }

  // ---- sharing & camera ----
  async toggleShare() {
    const lp = this.room?.localParticipant;
    if (!lp) return;
    try {
      await lp.setScreenShareEnabled(!lp.isScreenShareEnabled, { audio: true, resolution: { width: 1920, height: 1080, frameRate: 30 } });
    } catch (e) {
      this.set({ error: e instanceof Error ? e.message : "Screen share failed" });
    }
    this.refresh();
  }
  async toggleCamera() {
    const lp = this.room?.localParticipant;
    if (!lp) return;
    try {
      await lp.setCameraEnabled(!lp.isCameraEnabled);
    } catch (e) {
      this.set({ error: e instanceof Error ? e.message : "Camera failed" });
    }
    this.refresh();
  }
  clearError() {
    this.set({ error: null });
  }
  clearNotice() {
    this.set({ notice: null });
  }
}

export const voice = new VoiceEngine();
export const useVoice = () => useSyncExternalStore(voice.subscribe, voice.getSnapshot);
