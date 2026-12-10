// Voice engine: LiveKit room + mic chain + mute/deafen/PTT, exposed as a tiny external store.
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
  sharing: boolean;
  cameraOn: boolean;
  pttDown: boolean;
  error: string | null;
}

const IDLE: VoiceSnapshot = { status: "idle", channel: null, peers: [], muted: false, deafened: false, sharing: false, cameraOn: false, pttDown: false, error: null };

class VoiceEngine {
  private snap: VoiceSnapshot = IDLE;
  private listeners = new Set<() => void>();
  private room: Room | null = null;
  private processor: MicProcessor | null = null;
  private audioHost: HTMLDivElement;
  private locallyMuted = new Set<string>();
  private userVolume = new Map<string, number>();
  private appliedCapture = "";

  constructor() {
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
        send("voice.join", { channel_id: this.snap.channel.id });
      }
    });
  }

  subscribe = (l: () => void) => (this.listeners.add(l), () => this.listeners.delete(l));
  getSnapshot = () => this.snap;
  private set(patch: Partial<VoiceSnapshot>) {
    this.snap = { ...this.snap, ...patch };
    this.listeners.forEach((l) => l());
  }

  // ---- connection ----
  async join(channel: Channel) {
    if (this.snap.channel?.id === channel.id && this.snap.status !== "idle") return;
    await this.leave();
    this.set({ ...IDLE, status: "connecting", channel });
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
      const processor = new MicProcessor(chainFor(s.noiseSuppression, s.inputVolume, s.sensitivity));
      this.processor = processor;
      this.appliedCapture = JSON.stringify(this.captureOptions());
      const pub = await room.localParticipant.setMicrophoneEnabled(true, this.captureOptions());
      if (pub?.track) await (pub.track as LocalAudioTrack).setProcessor(processor);
      this.set({ status: "connected" });
      playVoiceJoinSound();
      send("voice.join", { channel_id: channel.id });
      void this.syncGlobalPtt();
      this.refresh();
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
    this.audioHost.replaceChildren();
    if (room) await room.disconnect().catch(() => {});
    this.set({ ...IDLE, error: this.snap.error });
    if (wasConnected) playVoiceLeaveSound();
    void this.syncGlobalPtt();
  }

  private wire(room: Room) {
    const refresh = () => this.refresh();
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
          this.audioHost.append(el);
          this.applyOutput(el);
        }
        refresh();
      })
      .on(RoomEvent.TrackUnsubscribed, (track: RemoteTrack) => {
        track.detach().forEach((el) => el.remove());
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
    const { muted, deafened, pttDown } = this.snap;
    return !muted && !deafened && (!s.pttEnabled || pttDown);
  }
  private async syncMic() {
    const lp = this.room?.localParticipant;
    if (!lp) return;
    const on = this.effectiveMicOn();
    if (lp.isMicrophoneEnabled !== on) await lp.setMicrophoneEnabled(on, this.captureOptions()).catch(() => {});
    this.refresh();
  }
  async toggleMute() {
    // un-deafening is implied when you unmute, like Discord
    const unmuting = this.snap.muted || this.snap.deafened;
    this.set({ muted: !unmuting, deafened: unmuting ? false : this.snap.deafened });
    playMuteSound(!unmuting);
    this.applyAllOutputs();
    await this.syncMic();
  }
  async toggleDeafen() {
    const deafened = !this.snap.deafened;
    this.set({ deafened, muted: deafened });
    playMuteSound(deafened);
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
    if (!s.pttEnabled || e.code !== s.pttKey || tauri()) return; // desktop uses the global hotkey
    const t = e.target as HTMLElement | null;
    if (down && t && /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) return;
    this.setPtt(down);
  }
  /** Desktop: monitor the push-to-talk key only while PTT is enabled and connected to voice. */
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
    // Re-open the mic only when a capture option changed. Volume/sensitivity/RNNoise are
    // applied inside the processor; restarting the device on every slider tick made the
    // mic drop out (and overlapping restarts could leave it silent).
    const capture = JSON.stringify(this.captureOptions());
    if (track && capture !== this.appliedCapture) {
      this.appliedCapture = capture;
      await track.restartTrack(this.captureOptions()).catch(() => {});
    }
    if (s.outputDeviceId) await this.room.switchActiveDevice("audiooutput", s.outputDeviceId).catch(() => {});
    await this.syncMic();
  }

  // ---- output ----
  setUserMuted(identity: string, muted: boolean) {
    muted ? this.locallyMuted.add(identity) : this.locallyMuted.delete(identity);
    this.applyAllOutputs();
    this.listeners.forEach((l) => l());
  }
  isUserMuted = (identity: string) => this.locallyMuted.has(identity);
  setUserVolume(identity: string, pct: number) {
    this.userVolume.set(identity, pct);
    this.applyAllOutputs();
    this.listeners.forEach((l) => l());
  }
  getUserVolume = (identity: string) => this.userVolume.get(identity) ?? 100;
  private applyOutput(el: HTMLMediaElement) {
    const id = el.dataset.identity ?? "";
    el.muted = this.snap.deafened || this.locallyMuted.has(id);
    el.volume = Math.min(1, (getSettings().outputVolume / 100) * ((this.userVolume.get(id) ?? 100) / 100));
  }
  private applyAllOutputs() {
    this.audioHost.querySelectorAll("audio").forEach((el) => this.applyOutput(el));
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
}

export const voice = new VoiceEngine();
export const useVoice = () => useSyncExternalStore(voice.subscribe, voice.getSnapshot);
