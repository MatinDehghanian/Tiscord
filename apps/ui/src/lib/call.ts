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
import { notificationMode } from "./notificationPreferences";
import { pushEnabled } from "./pwa";
import { applyMicSettings, micSettingsChanged, preloadMicProcessing, publishProcessedMicrophone } from "./noise";
import { getSettings, subscribeSettings, updateSettings, type Settings } from "./settings";
import { SpeakingMonitor } from "./speaking";
import { wsUrl } from "./session";
import { screenTicket } from "./rustdesk";
import { Streams, classifyScreenShareError, type StreamShareOptions } from "./streams";
import { cameraConfigFromSettings, classifyCameraError, disableCallCamera, enableCallCamera, type ActiveCallCamera } from "./camera";
import { streamWatch } from "./streamWatch";
import { notifyDesktop, playVoiceJoinSound, playVoiceLeaveSound, startRingtone, stopRingtone } from "./sound";
import { voice } from "./voice";
import { isWebRtcSupported, notifyWebRtcUnavailable } from "./webrtc";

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
  remoteScreen?: MediaStreamTrack;
  remoteSharing: boolean;
  watching: boolean;
  myViewers: string[];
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
  private activeCamera: ActiveCallCamera | null = null;
  private micQueue = Promise.resolve();
  private outputs = new Map<RemoteTrack, ReturnType<typeof voice.createOutput>>();
  private speaking = new SpeakingMonitor(() => this.refresh());
  private connected = false;
  private connectingId?: string;
  getRoom = () => this.room;
  watch(enabled: boolean) {
    this.streams?.watch(enabled ? this.snap.active?.peerId ?? null : null);
  }

  constructor() {
    this.audioHost = document.createElement("div");
    this.audioHost.style.display = "none";
    document.body.append(this.audioHost);

    let pttDown = voice.getSnapshot().pttDown;
    voice.subscribe(() => {
      const active = this.snap.active;
      const snapshot = voice.getSnapshot();
      const pttChanged = pttDown !== snapshot.pttDown;
      pttDown = snapshot.pttDown;
      if (!active) return;
      this.updateOutputs();
      const { muted, deafened } = snapshot;
      if (!pttChanged && active.muted === muted && active.deafened === deafened) return;
      this.set({ active: { ...active, muted, deafened, localSpeaking: !muted && active.localSpeaking } });
      void this.syncMic();
    });
    subscribeSettings(previous => void this.applySettings(previous).catch(e =>
      this.set({ notice: e instanceof Error ? e.message : "Could not apply call settings" })));

    onAnyNode("call.incoming", (d: IncomingCall, nodeId: string) => {
      if (!this.showIncoming(d, nodeId) || notificationMode(nodeId, "dm", d.from_id) === "mute") return;
      if (!pushEnabled(nodeId, nodeManager.getNode(nodeId)?.user?.id ?? "")) {
        notifyDesktop(
          `${d.from} is calling…`,
          d.video ? "Incoming video call on Tiscord" : "Incoming voice call on Tiscord", undefined, "call",
        );
      }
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
      if (this.connectingId === d.id || this.snap.outgoing?.id === d.id || this.snap.active?.id === d.id) {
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

  private showIncoming(call: IncomingCall, nodeId: string) {
    if (this.snap.active || this.snap.incoming?.id === call.id) return false;
    this.set({ incoming: { ...call, nodeId } });
    if (notificationMode(nodeId, "dm", call.from_id) !== "mute") startRingtone("incoming");
    window.setTimeout(() => {
      if (this.snap.incoming?.id !== call.id) return;
      stopRingtone();
      this.set({ incoming: null });
    }, 45_000);
    return true;
  }

  async openIncoming(nodeId: string, callId: string): Promise<boolean> {
    const call = await this.callApi<IncomingCall | null>(nodeId, `/calls/${encodeURIComponent(callId)}/incoming`);
    if (!call || call.id !== callId) return false;
    this.showIncoming(call, nodeId);
    return true;
  }

  async start(peerId: string, peerName: string, peerAvatarUpdatedAt?: number | null, video = false, nodeId?: string) {
    if (this.snap.active || this.snap.outgoing) return;
    const targetNodeId = nodeId ?? nodeManager.getActiveNodeId() ?? undefined;
    if (!isWebRtcSupported()) {
      notifyWebRtcUnavailable(targetNodeId);
      return;
    }
    try {
      const r = await this.callApi<{ id: string }>(targetNodeId, "/calls", "POST", { peer_id: peerId, video });
      this.set({ outgoing: { id: r.id, peerId, peerName, peerAvatarUpdatedAt, video, nodeId: targetNodeId }, notice: null });
      startRingtone("outgoing");
      window.setTimeout(() => {
        if (this.snap.outgoing?.id !== r.id || this.connectingId === r.id) return;
        this.set({ notice: "No answer" });
        void this.cancelOutgoing();
      }, 45_000);
    } catch (e) {
      this.set({ notice: e instanceof Error ? e.message : "Could not start call" });
    }
  }

  async cancelOutgoing() {
    const out = this.snap.outgoing;
    if (!out) return;
    this.connectingId = undefined;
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
    if (!isWebRtcSupported()) {
      notifyWebRtcUnavailable(nodeId);
      return;
    }
    this.connectingId = id;
    preloadMicProcessing(getSettings());
    try {
      // Leave guild voice channel first so mics don't collide.
      if (voice.getSnapshot().status !== "idle") await voice.leave();

      if (this.connectingId !== id) return;
      const t = await this.callApi<CallToken>(nodeId, `/calls/${id}/token`, "POST");
      if (this.connectingId !== id) return;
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
        myViewers: [],
        cameraOn: false,
        sharing: false,
        minimized: false,
        remoteSpeaking: false,
        localSpeaking: false,
      };
      this.set({ outgoing: null, active });
      voice.setDirectCall(true);

      const refresh = () => this.refresh();
      this.streams = new Streams(room, refresh, () => voice.getSnapshot().deafened,
        t.screen_ticket ? {
          url: wsUrl(nodeId) + "/screen",
          ticket: screenTicket(t.screen_ticket, body => this.callApi<string>(nodeId, "/screen/renew", "POST", body)),
          report: notice => { if (this.room === room) this.set({ notice }); },
        } : undefined);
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
            this.removeOutput(track);
            const node = voice.createOutput(track, p.identity);
            this.outputs.set(track, node);
            voice.applyNodeOutput(p.identity, node);
            this.audioHost.append(node.el);
          }
          refresh();
        })
        .on(RoomEvent.TrackUnsubscribed, (track: RemoteTrack) => {
          this.removeOutput(track);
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
      if (this.room !== room) return;
      if (startVideo) {
        const cfg = cameraConfigFromSettings(getSettings());
        const cam = await enableCallCamera(room.localParticipant, cfg, (info) => {
          if (this.activeCamera === cam) this.activeCamera = null;
          if (this.room === room) {
            this.set({ notice: info.message });
            this.refresh();
          }
        }).catch(e => {
          if (this.room === room) this.set({ notice: classifyCameraError(e).message });
          return null;
        });
        if (cam && this.room !== room) {
          await disableCallCamera(room.localParticipant, cam).catch(() => {});
          return;
        }
        this.activeCamera = cam;
      }
      if (this.room !== room) return;
      playVoiceJoinSound();
      this.refresh();
    } catch (e) {
      if (this.connectingId !== id) return;
      void this.callApi(nodeId, `/calls/${id}/end`, "POST").catch(() => {});
      await this.teardown(e instanceof Error ? e.message : "Could not connect call");
    } finally {
      if (this.connectingId === id) this.connectingId = undefined;
    }
  }

  private removeOutput(track: RemoteTrack) {
    const node = this.outputs.get(track);
    if (!node) return;
    this.outputs.delete(track);
    node.src?.disconnect();
    node.gain?.disconnect();
    track.detach(node.el);
    node.el.remove();
  }
  private updateOutputs() {
    for (const node of this.outputs.values()) voice.applyNodeOutput(node.el.dataset.identity ?? "", node);
  }

  private async applySettings(previous: Settings) {
    const room = this.room;
    if (!room) return;
    const s = getSettings();
    if (s.outputVolume !== previous.outputVolume) this.updateOutputs();
    if (s.pttEnabled !== previous.pttEnabled || s.pttKey !== previous.pttKey) void this.syncMic();
    if (s.outputDeviceId !== previous.outputDeviceId) await room.switchActiveDevice("audiooutput", s.outputDeviceId);
    if (!micSettingsChanged(s, previous)) return;
    await this.micQueue;
    if (room === this.room) await applyMicSettings(room.localParticipant, getSettings());
  }

  private micEnabled() {
    const active = this.snap.active;
    return !!active && !active.muted && !active.deafened && (!getSettings().pttEnabled || voice.getSnapshot().pttDown);
  }

  private refresh() {
    const room = this.room;
    const cur = this.snap.active;
    if (!room || !cur) return;
    const lp = room.localParticipant;
    const rp = [...room.remoteParticipants.values()][0];
    const speakers = this.speaking.sync(room, this.micEnabled());
    this.set({
      active: {
        ...cur,
        cameraOn: lp.isCameraEnabled,
        sharing: !!this.streams?.sharing(lp),
        localSpeaking: speakers.has(lp),
        remoteSpeaking: speakers.has(rp),
        localVideo: lp.isCameraEnabled ? lp.getTrackPublication(Track.Source.Camera)?.track : undefined,
        remoteVideo: rp?.isCameraEnabled ? rp.getTrackPublication(Track.Source.Camera)?.track : undefined,
        remoteSharing: !!rp && !!this.streams?.sharing(rp),
        watching: !!rp && !!this.streams?.watching(rp),
        myViewers: (this.streams?.viewers(lp) ?? []).map(id => (rp?.identity === id ? rp.name || id : id)),
        remoteScreen: rp && this.streams?.screen(rp),
      },
    });
  }

  private syncMic() {
    const room = this.room;
    this.micQueue = this.micQueue.then(async () => {
      if (!room || room !== this.room || !this.connected || !this.snap.active) return;
      const lp = room.localParticipant;
      const on = this.micEnabled();
      if (lp.isMicrophoneEnabled === on) return;
      if (on && !lp.getTrackPublication(Track.Source.Microphone)) {
        await publishProcessedMicrophone(lp, getSettings(), () => this.room === room && this.micEnabled(), voice.getMicPlayback());
      } else {
        await lp.setMicrophoneEnabled(on);
      }
      this.refresh();
    }).catch(e => {
      if (this.room === room) this.set({ notice: e instanceof Error ? e.message : "Could not update microphone" });
    });
    return this.micQueue;
  }

  async waitForMicMute() {
    await this.micQueue;
    if (this.room?.localParticipant.isMicrophoneEnabled) throw new Error("Could not mute call microphone");
  }

  toggleMute() { return voice.toggleMute(); }
  toggleDeafen() { return voice.toggleDeafen(); }

  getShareOptions(): StreamShareOptions | null {
    return this.streams?.getShareOptions() ?? null;
  }

  async updateShareOptions(patch: Partial<Pick<StreamShareOptions, "resolution" | "fps">>) {
    const streams = this.streams;
    if (!streams || !this.snap.active?.sharing) return;
    try {
      await streams.updateShareOptions(patch);
      const saved = streams.getShareOptions();
      if (saved) {
        try { localStorage.setItem("tiscord.stream.prefs.v1", JSON.stringify(saved)); } catch { /* ignore */ }
      }
    } catch (e) {
      this.set({ notice: classifyScreenShareError(e).message });
    }
    this.refresh();
  }

  async applyCameraSettings(
    patch: Partial<Pick<Settings, "cameraDeviceId" | "cameraQuality" | "cameraFps" | "cameraBackground" | "cameraBackgroundColor">>,
  ) {
    const prev = getSettings();
    updateSettings(patch);
    const cur = this.snap.active;
    const room = this.room;
    const lp = room?.localParticipant;
    if (!cur || !room || !lp || (!cur.cameraOn && !this.activeCamera)) return;

    const onlyBg =
      patch.cameraDeviceId === undefined &&
      patch.cameraQuality === undefined &&
      patch.cameraFps === undefined &&
      (patch.cameraBackground !== undefined || patch.cameraBackgroundColor !== undefined);

    if (onlyBg && this.activeCamera?.pipeline) {
      const next = getSettings();
      const goingNone = next.cameraBackground === "none";
      const wasNone = prev.cameraBackground === "none";
      if (!goingNone && !wasNone) {
        this.activeCamera.pipeline.updateBackground(next.cameraBackground, next.cameraBackgroundColor);
        return;
      }
    }

    try {
      const active = this.activeCamera;
      this.activeCamera = null;
      await disableCallCamera(lp, active);
      const cfg = cameraConfigFromSettings(getSettings());
      const cam = await enableCallCamera(lp, cfg, (info) => {
        if (this.activeCamera === cam) this.activeCamera = null;
        if (this.room === room) {
          this.set({ notice: info.message });
          this.refresh();
        }
      });
      if (this.room !== room) {
        await disableCallCamera(lp, cam).catch(() => {});
        return;
      }
      this.activeCamera = cam;
    } catch (e) {
      this.activeCamera = null;
      this.set({ notice: classifyCameraError(e).message });
    }
    this.refresh();
  }

  async toggleCamera() {
    const cur = this.snap.active;
    if (!cur || !this.room) return;
    const lp = this.room.localParticipant;
    const room = this.room;
    try {
      if (cur.cameraOn || this.activeCamera) {
        const active = this.activeCamera;
        this.activeCamera = null;
        await disableCallCamera(lp, active);
      } else {
        const cfg = cameraConfigFromSettings(getSettings());
        const cam = await enableCallCamera(lp, cfg, (info) => {
          if (this.activeCamera === cam) this.activeCamera = null;
          if (this.room === room) {
            this.set({ notice: info.message });
            this.refresh();
          }
        });
        if (this.room !== room) {
          await disableCallCamera(lp, cam).catch(() => {});
          return;
        }
        this.activeCamera = cam;
      }
    } catch (e) {
      this.activeCamera = null;
      this.set({ notice: classifyCameraError(e).message });
    }
    this.refresh();
  }

  async toggleShare(opts?: StreamShareOptions) {
    const streams = this.streams;
    if (!this.snap.active || !streams) return;
    const report = (notice: string) => {
      if (this.streams === streams) this.set({ notice });
    };
    await streams.toggleShare(opts, report).catch((e) => {
      const info = classifyScreenShareError(e);
      report(info.message);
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
    this.connectingId = undefined;
    stopRingtone();
    const hadActive = Boolean(this.snap.active);
    const room = this.room;
    this.room = null;
    this.speaking.clear();
    this.activeCamera?.detachEnded?.();
    this.activeCamera?.pipeline?.stop();
    this.activeCamera = null;
    void streamWatch.closeAll();
    this.streams?.dispose();
    this.streams = undefined;
    this.connected = false;
    for (const track of this.outputs.keys()) this.removeOutput(track);
    this.audioHost.replaceChildren();
    this.set({ active: null, outgoing: null, notice: notice ?? this.snap.notice });
    if (hadActive) {
      voice.setDirectCall(false);
      playVoiceLeaveSound();
    }
    await room?.disconnect().catch(() => {});
  }
}

export const callEngine = new CallEngine();
export const useCall = () => useSyncExternalStore(callEngine.subscribe, callEngine.getSnapshot);
