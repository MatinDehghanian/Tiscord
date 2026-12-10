// 1-on-1 Direct Message voice & video call engine powered by LiveKit.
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

import { api, type CallToken } from "./api";
import { on } from "./events";
import { MicProcessor, chainFor } from "./noise";
import { getSettings } from "./settings";
import { notifyDesktop, playMuteSound, playVoiceJoinSound, playVoiceLeaveSound, startRingtone, stopRingtone } from "./sound";
import { voice } from "./voice";

export interface IncomingCall {
  id: string;
  from_id: string;
  from: string;
  from_avatar_updated_at?: number | null;
  video: boolean;
}

export interface OutgoingCall {
  id: string;
  peerId: string;
  peerName: string;
  peerAvatarUpdatedAt?: number | null;
  video: boolean;
}

export interface ActiveCall {
  id: string;
  peerId: string;
  peerName: string;
  peerAvatarUpdatedAt?: number | null;
  startedAt: number;
  muted: boolean;
  deafened: boolean;
  cameraOn: boolean;
  sharing: boolean;
  minimized: boolean;
  localVideo?: Track;
  remoteVideo?: Track;
  remoteScreen?: Track;
  remoteSpeaking: boolean;
  localSpeaking: boolean;
}

export interface CallSnapshot {
  incoming: IncomingCall | null;
  outgoing: OutgoingCall | null;
  active: ActiveCall | null;
  notice: string | null;
}

class CallEngine {
  private snap: CallSnapshot = { incoming: null, outgoing: null, active: null, notice: null };
  private listeners = new Set<() => void>();
  private room: Room | null = null;
  private audioHost: HTMLDivElement;

  constructor() {
    this.audioHost = document.createElement("div");
    this.audioHost.style.display = "none";
    document.body.append(this.audioHost);

    on("call.incoming", (d: IncomingCall) => {
      if (this.snap.active) return; // busy in another call
      this.set({ incoming: d });
      startRingtone("incoming");
      notifyDesktop(
        `${d.from} is calling…`,
        d.video ? "Incoming video call on Tiscord" : "Incoming voice call on Tiscord",
      );
    });

    on("call.accepted", (d: { id: string; video?: boolean }) => {
      const out = this.snap.outgoing;
      if (out?.id === d.id) {
        stopRingtone();
        void this.connect(d.id, out.peerId, out.peerName, out.peerAvatarUpdatedAt, Boolean(d.video ?? out.video));
      }
    });

    on("call.declined", (d: { id: string }) => {
      if (this.snap.outgoing?.id === d.id) {
        stopRingtone();
        this.set({ outgoing: null, notice: `${this.snap.outgoing.peerName} declined the call` });
      }
    });

    on("call.ended", (d: { id: string }) => {
      if (this.snap.incoming?.id === d.id) {
        stopRingtone();
        this.set({ incoming: null });
      }
      if (this.snap.outgoing?.id === d.id || this.snap.active?.id === d.id) {
        void this.teardown("Call ended");
      }
    });
  }

  subscribe = (l: () => void) => (this.listeners.add(l), () => this.listeners.delete(l));
  getSnapshot = () => this.snap;
  private set(patch: Partial<CallSnapshot>) {
    this.snap = { ...this.snap, ...patch };
    this.listeners.forEach((l) => l());
  }
  dismissNotice() {
    this.set({ notice: null });
  }

  async start(peerId: string, peerName: string, peerAvatarUpdatedAt?: number | null, video = false) {
    if (this.snap.active || this.snap.outgoing) return;
    try {
      const r = await api<{ id: string }>("/calls", "POST", { peer_id: peerId, video });
      this.set({ outgoing: { id: r.id, peerId, peerName, peerAvatarUpdatedAt, video }, notice: null });
      startRingtone("outgoing");
    } catch (e) {
      this.set({ notice: e instanceof Error ? e.message : "Could not start call" });
    }
  }

  async cancelOutgoing() {
    const out = this.snap.outgoing;
    if (!out) return;
    stopRingtone();
    this.set({ outgoing: null });
    await api(`/calls/${out.id}/end`, "POST").catch(() => {});
  }

  async respond(accept: boolean) {
    const inc = this.snap.incoming;
    if (!inc) return;
    stopRingtone();
    this.set({ incoming: null });
    try {
      await api(`/calls/${inc.id}/respond`, "POST", { accept });
      if (accept) {
        await this.connect(inc.id, inc.from_id, inc.from, inc.from_avatar_updated_at, inc.video);
      }
    } catch (e) {
      this.set({ notice: e instanceof Error ? e.message : "Could not answer call" });
    }
  }

  private async connect(
    id: string,
    peerId: string,
    peerName: string,
    peerAvatarUpdatedAt: number | null | undefined,
    startVideo: boolean,
  ) {
    try {
      // Leave guild voice channel first so mics don't collide.
      if (voice.getSnapshot().status !== "idle") await voice.leave();

      const t = await api<CallToken>(`/calls/${id}/token`, "POST");
      const s = getSettings();
      const room = new Room({
        adaptiveStream: true,
        dynacast: true,
        audioOutput: { deviceId: s.outputDeviceId },
      });
      this.room = room;

      const active: ActiveCall = {
        id,
        peerId,
        peerName,
        peerAvatarUpdatedAt,
        startedAt: Math.floor(Date.now() / 1000),
        muted: false,
        deafened: false,
        cameraOn: false,
        sharing: false,
        minimized: false,
        remoteSpeaking: false,
        localSpeaking: false,
      };
      this.set({ outgoing: null, active });

      const refresh = () => this.refresh();
      room
        .on(RoomEvent.ParticipantConnected, refresh)
        .on(RoomEvent.ParticipantDisconnected, () => {
          if (this.room === room && room.remoteParticipants.size === 0) void this.end();
        })
        .on(RoomEvent.ActiveSpeakersChanged, refresh)
        .on(RoomEvent.LocalTrackPublished, refresh)
        .on(RoomEvent.LocalTrackUnpublished, refresh)
        .on(RoomEvent.TrackSubscribed, (track: RemoteTrack, _pub: TrackPublication, p: Participant) => {
          if (track.kind === Track.Kind.Audio) {
            const el = track.attach();
            el.dataset.identity = p.identity;
            el.muted = Boolean(this.snap.active?.deafened);
            el.volume = getSettings().outputVolume / 100;
            this.audioHost.append(el);
          }
          refresh();
        })
        .on(RoomEvent.TrackUnsubscribed, (track: RemoteTrack) => {
          track.detach().forEach((el) => el.remove());
          refresh();
        })
        .on(RoomEvent.Disconnected, () => {
          if (this.room === room) void this.teardown();
        });

      await room.connect(t.url, t.token);
      const processor = new MicProcessor(chainFor(s.noiseSuppression, s.inputVolume, s.sensitivity));
      const pub = await room.localParticipant.setMicrophoneEnabled(true, {
        deviceId: s.inputDeviceId,
        echoCancellation: s.echoCancellation,
        autoGainControl: s.autoGainControl,
        noiseSuppression: s.noiseSuppression === "standard",
        channelCount: 1,
      });
      if (pub?.track) await (pub.track as LocalAudioTrack).setProcessor(processor);
      if (startVideo) {
        await room.localParticipant.setCameraEnabled(true).catch(() => {});
      }
      playVoiceJoinSound();
      this.refresh();
    } catch (e) {
      await api(`/calls/${id}/end`, "POST").catch(() => {});
      await this.teardown(e instanceof Error ? e.message : "Could not connect call");
    }
  }

  private refresh() {
    const room = this.room;
    const cur = this.snap.active;
    if (!room || !cur) return;
    const lp = room.localParticipant;
    const rp = [...room.remoteParticipants.values()][0];
    this.set({
      active: {
        ...cur,
        cameraOn: lp.isCameraEnabled,
        sharing: lp.isScreenShareEnabled,
        localSpeaking: lp.isSpeaking,
        remoteSpeaking: Boolean(rp?.isSpeaking),
        localVideo: lp.getTrackPublication(Track.Source.Camera)?.track,
        remoteVideo: rp?.getTrackPublication(Track.Source.Camera)?.track,
        remoteScreen: rp?.getTrackPublication(Track.Source.ScreenShare)?.track,
      },
    });
  }

  async toggleMute() {
    const cur = this.snap.active;
    if (!cur || !this.room) return;
    const muted = !cur.muted;
    this.set({ active: { ...cur, muted, deafened: muted ? cur.deafened : false } });
    playMuteSound(muted);
    await this.room.localParticipant.setMicrophoneEnabled(!muted).catch(() => {});
    this.refresh();
  }

  async toggleDeafen() {
    const cur = this.snap.active;
    if (!cur || !this.room) return;
    const deafened = !cur.deafened;
    this.set({ active: { ...cur, deafened, muted: deafened } });
    playMuteSound(deafened);
    this.audioHost.querySelectorAll<HTMLMediaElement>("audio").forEach((el) => { el.muted = deafened; });
    await this.room.localParticipant.setMicrophoneEnabled(!deafened).catch(() => {});
    this.refresh();
  }

  async toggleCamera() {
    const cur = this.snap.active;
    if (!cur || !this.room) return;
    await this.room.localParticipant.setCameraEnabled(!cur.cameraOn).catch((e) => {
      this.set({ notice: e instanceof Error ? e.message : "Camera unavailable" });
    });
    this.refresh();
  }

  async toggleShare() {
    const cur = this.snap.active;
    if (!cur || !this.room) return;
    await this.room.localParticipant.setScreenShareEnabled(!cur.sharing).catch((e) => {
      this.set({ notice: e instanceof Error ? e.message : "Screen share cancelled" });
    });
    this.refresh();
  }

  setMinimized(minimized: boolean) {
    if (!this.snap.active) return;
    this.set({ active: { ...this.snap.active, minimized } });
  }

  async end() {
    const a = this.snap.active;
    if (a) await api(`/calls/${a.id}/end`, "POST").catch(() => {});
    await this.teardown();
  }

  private async teardown(notice?: string) {
    stopRingtone();
    const hadActive = Boolean(this.snap.active);
    const room = this.room;
    this.room = null;
    this.audioHost.replaceChildren();
    this.set({ active: null, outgoing: null, notice: notice ?? this.snap.notice });
    if (hadActive) playVoiceLeaveSound();
    await room?.disconnect().catch(() => {});
  }
}

export const callEngine = new CallEngine();
export const useCall = () => useSyncExternalStore(callEngine.subscribe, callEngine.getSnapshot);
