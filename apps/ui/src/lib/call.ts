// 1-on-1 Direct Message voice & video call engine powered by LiveKit.
import {
  type Participant,
  type RemoteTrack,
  Room,
  RoomEvent,
  Track,
  type TrackPublication,
} from "livekit-client";
import { useSyncExternalStore } from "react";

import { api, nodeApi, type CallToken } from "./api";
import { onAnyNode } from "./events";
import { nodeManager } from "./nodes";
import { MicProcessor, chainFor, publishProcessedMicrophone } from "./noise";
import { getSettings } from "./settings";
import { SpeakingMonitor } from "./speaking";
import { Streams, startScreenShare, type StreamShareOptions } from "./streams";
import { notifyDesktop, playVoiceJoinSound, playVoiceLeaveSound, startRingtone, stopRingtone } from "./sound";
import { voice } from "./voice";

export interface IncomingCall {
  id: string;
  from_id: string;
  from: string;
  from_avatar_updated_at?: number | null;
  video: boolean;
  nodeId?: string;
}

export interface OutgoingCall {
  id: string;
  peerId: string;
  peerName: string;
  peerAvatarUpdatedAt?: number | null;
  video: boolean;
  nodeId?: string;
}

export interface ActiveCall {
  id: string;
  peerId: string;
  peerName: string;
  peerAvatarUpdatedAt?: number | null;
  nodeId?: string;
  startedAt: number;
  muted: boolean;
  deafened: boolean;
  cameraOn: boolean;
  sharing: boolean;
  minimized: boolean;
  localVideo?: Track;
  remoteVideo?: Track;
  remoteScreen?: Track;
  remoteSharing: boolean;
  watching: boolean;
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
  private streams?: Streams;
  private micQueue = Promise.resolve();
  private speaking = new SpeakingMonitor(() => this.refresh());
  private connected = false;
  getRoom = () => this.room;
  watch(enabled: boolean) {
    this.streams?.watch(enabled ? this.snap.active?.peerId ?? null : null);
  }

  constructor() {
    this.audioHost = document.createElement("div");
    this.audioHost.style.display = "none";
    document.body.append(this.audioHost);

    voice.subscribe(() => {
      const active = this.snap.active;
      const { muted, deafened } = voice.getSnapshot();
      if (!active || (active.muted === muted && active.deafened === deafened)) return;
      this.set({ active: { ...active, muted, deafened, localSpeaking: !muted && active.localSpeaking } });
      this.audioHost.querySelectorAll("audio").forEach(el => { el.muted = deafened; });
      void this.syncMic();
    });

    onAnyNode("call.incoming", (d: IncomingCall, nodeId: string) => {
      if (this.snap.active) return; // busy in another call
      this.set({ incoming: { ...d, nodeId } });
      startRingtone("incoming");
      notifyDesktop(
        `${d.from} is calling…`,
        d.video ? "Incoming video call on Tiscord" : "Incoming voice call on Tiscord",
      );
    });

    onAnyNode("call.accepted", (d: { id: string; video?: boolean }, nodeId: string) => {
      const out = this.snap.outgoing;
      if (out?.id === d.id) {
        stopRingtone();
        void this.connect(
          d.id,
          out.peerId,
          out.peerName,
          out.peerAvatarUpdatedAt,
          Boolean(d.video ?? out.video),
          out.nodeId ?? nodeId,
        );
      }
    });

    onAnyNode("call.declined", (d: { id: string }) => {
      if (this.snap.outgoing?.id === d.id) {
        stopRingtone();
        this.set({ outgoing: null, notice: `${this.snap.outgoing.peerName} declined the call` });
      }
    });

    onAnyNode("call.ended", (d: { id: string }) => {
      if (this.snap.incoming?.id === d.id) {
        stopRingtone();
        this.set({ incoming: null });
      }
      if (this.snap.outgoing?.id === d.id || this.snap.active?.id === d.id) {
        void this.teardown("Call ended");
      }
    });
  }

  private callApi<T = unknown>(nodeId: string | undefined, path: string, method = "GET", body?: unknown): Promise<T> {
    return nodeId ? nodeApi<T>(nodeId, path, method, body) : api<T>(path, method, body);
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

  async start(peerId: string, peerName: string, peerAvatarUpdatedAt?: number | null, video = false, nodeId?: string) {
    if (this.snap.active || this.snap.outgoing) return;
    const targetNodeId = nodeId ?? nodeManager.getActiveNodeId() ?? undefined;
    try {
      const r = await this.callApi<{ id: string }>(targetNodeId, "/calls", "POST", { peer_id: peerId, video });
      this.set({ outgoing: { id: r.id, peerId, peerName, peerAvatarUpdatedAt, video, nodeId: targetNodeId }, notice: null });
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
    await this.callApi(out.nodeId, `/calls/${out.id}/end`, "POST").catch(() => {});
  }

  async respond(accept: boolean) {
    const inc = this.snap.incoming;
    if (!inc) return;
    stopRingtone();
    this.set({ incoming: null });
    try {
      await this.callApi(inc.nodeId, `/calls/${inc.id}/respond`, "POST", { accept });
      if (accept) {
        await this.connect(inc.id, inc.from_id, inc.from, inc.from_avatar_updated_at, inc.video, inc.nodeId);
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
    nodeId?: string,
  ) {
    try {
      // Leave guild voice channel first so mics don't collide.
      if (voice.getSnapshot().status !== "idle") await voice.leave();

      const t = await this.callApi<CallToken>(nodeId, `/calls/${id}/token`, "POST");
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
        nodeId,
        startedAt: Math.floor(Date.now() / 1000),
        muted: voice.getSnapshot().muted,
        deafened: voice.getSnapshot().deafened,
        remoteSharing: false,
        watching: false,
        cameraOn: false,
        sharing: false,
        minimized: false,
        remoteSpeaking: false,
        localSpeaking: false,
      };
      this.set({ outgoing: null, active });

      const refresh = () => this.refresh();
      this.streams = new Streams(room, refresh, () => voice.getSnapshot().deafened);
      room
        .on(RoomEvent.ParticipantDisconnected, () => {
          if (this.room === room && room.remoteParticipants.size === 0) void this.end();
        })
        .on(RoomEvent.ActiveSpeakersChanged, refresh)
        .on(RoomEvent.AudioPlaybackStatusChanged, refresh)
        .on(RoomEvent.TrackMuted, refresh)
        .on(RoomEvent.TrackUnmuted, refresh)
        .on(RoomEvent.LocalTrackPublished, refresh)
        .on(RoomEvent.LocalTrackUnpublished, refresh)
        .on(RoomEvent.TrackSubscribed, (track: RemoteTrack, _pub: TrackPublication, p: Participant) => {
          if (this.room !== room) return;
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

      await room.connect(t.url, t.token, { autoSubscribe: false });
      if (this.room !== room) return;
      this.connected = true;
      this.streams.connected();
      await this.syncMic();
      if (startVideo) {
        await room.localParticipant.setCameraEnabled(true).catch(() => {});
      }
      playVoiceJoinSound();
      this.refresh();
    } catch (e) {
      await this.callApi(nodeId, `/calls/${id}/end`, "POST").catch(() => {});
      await this.teardown(e instanceof Error ? e.message : "Could not connect call");
    }
  }

  private refresh() {
    const room = this.room;
    const cur = this.snap.active;
    if (!room || !cur) return;
    const lp = room.localParticipant;
    const rp = [...room.remoteParticipants.values()][0];
    const speakers = this.speaking.sync(room, !cur.muted && !cur.deafened);
    this.set({
      active: {
        ...cur,
        cameraOn: lp.isCameraEnabled,
        sharing: lp.isScreenShareEnabled,
        localSpeaking: speakers.has(lp),
        remoteSpeaking: speakers.has(rp),
        localVideo: lp.getTrackPublication(Track.Source.Camera)?.track,
        remoteVideo: rp?.getTrackPublication(Track.Source.Camera)?.track,
        remoteSharing: !!rp?.isScreenShareEnabled,
        watching: !!rp && !!this.streams?.watching(rp),
        remoteScreen: rp && this.streams?.watching(rp) ? rp.getTrackPublication(Track.Source.ScreenShare)?.track : undefined,
      },
    });
  }

  private syncMic() {
    const room = this.room;
    this.micQueue = this.micQueue.then(async () => {
      if (!room || room !== this.room || !this.connected || !this.snap.active) return;
      const lp = room.localParticipant;
      const on = !this.snap.active.muted;
      if (lp.isMicrophoneEnabled === on) return;
      if (on && !lp.getTrackPublication(Track.Source.Microphone)) {
        const s = getSettings();
        const processor = new MicProcessor(chainFor(s.noiseSuppression, s.inputVolume, s.sensitivity));
        await publishProcessedMicrophone(lp, {
          deviceId: s.inputDeviceId,
          echoCancellation: s.echoCancellation,
          autoGainControl: s.autoGainControl,
          noiseSuppression: s.noiseSuppression === "standard",
          channelCount: 1,
        }, processor, () => this.room === room && this.snap.active?.muted === false);
      } else {
        await lp.setMicrophoneEnabled(on);
      }
      this.refresh();
    }).catch(e => {
      if (this.room === room) this.set({ notice: e instanceof Error ? e.message : "Could not update microphone" });
    });
    return this.micQueue;
  }

  toggleMute() { return voice.toggleMute(); }
  toggleDeafen() { return voice.toggleDeafen(); }

  async toggleCamera() {
    const cur = this.snap.active;
    if (!cur || !this.room) return;
    await this.room.localParticipant.setCameraEnabled(!cur.cameraOn).catch((e) => {
      this.set({ notice: e instanceof Error ? e.message : "Camera unavailable" });
    });
    this.refresh();
  }

  async toggleShare(opts?: StreamShareOptions) {
    const cur = this.snap.active;
    if (!cur || !this.room) return;
    const lp = this.room.localParticipant;
    await (cur.sharing ? lp.setScreenShareEnabled(false) : startScreenShare(lp, opts)).catch((e) => {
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
    const notify = a ? this.callApi(a.nodeId, `/calls/${a.id}/end`, "POST").catch(() => {}) : undefined;
    await this.teardown();
    await notify;
  }

  private async teardown(notice?: string) {
    stopRingtone();
    const hadActive = Boolean(this.snap.active);
    const room = this.room;
    this.room = null;
    this.speaking.clear();
    this.streams = undefined;
    this.connected = false;
    this.audioHost.replaceChildren();
    this.set({ active: null, outgoing: null, notice: notice ?? this.snap.notice });
    if (hadActive) playVoiceLeaveSound();
    await room?.disconnect().catch(() => {});
  }
}

export const callEngine = new CallEngine();
export const useCall = () => useSyncExternalStore(callEngine.subscribe, callEngine.getSnapshot);
