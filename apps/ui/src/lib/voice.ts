// Voice engine: LiveKit room + mic chain + mute/deafen/PTT + server moderation
// + 200% Web Audio boost + Priority Speaker ducking + Whisper Lists + Soundboard + AFK + Stream Quality Picker.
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

import { api, nodeApi, type Channel, type VoiceToken } from "./api";
import { e2eeManager } from "./crypto/e2eeManager";
import { createLiveKitE2eeWorker, PqVoiceKeyProvider } from "./crypto/voiceE2ee";
import { onAnyNode, sendToNode } from "./events";
import { nodeManager } from "./nodes";
import { MicProcessor, chainFor, publishProcessedMicrophone } from "./noise";
import { getSettings, subscribeSettings } from "./settings";
import { SpeakingMonitor } from "./speaking";
import { Streams, startScreenShare, type StreamShareOptions } from "./streams";
export type { StreamShareOptions } from "./streams";
import { tauri } from "./session";
import { playMuteSound, playSoundboardClip, playVoiceJoinSound, playVoiceLeaveSound } from "./sound";

export interface Peer {
  identity: string;
  name: string;
  speaking: boolean;
  micMuted: boolean;
  isLocal: boolean;
  sharing: boolean;
  watching: boolean;
  cameraOn: boolean;
  screen?: Track;
  camera?: Track;
}

export interface SoundboardBanner {
  emoji: string;
  name: string;
  byUsername: string;
  at: number;
}

export interface IncomingWhisper {
  fromId: string;
  fromUsername: string;
  guildId: string;
}

export interface VoiceSnapshot {
  status: "idle" | "connecting" | "connected";
  channel: Channel | null;
  nodeId: string | null;
  e2eeActive: boolean;
  e2eeEpoch: number | null;
  e2eeCode: string | null;
  peers: Peer[];
  muted: boolean;
  deafened: boolean;
  serverMuted: boolean;
  serverDeafened: boolean;
  canSpeak: boolean;
  sharing: boolean;
  cameraOn: boolean;
  pttDown: boolean;
  whispering: boolean;
  whisperLabel: string | null;
  incomingWhisper: IncomingWhisper | null;
  lastSound: SoundboardBanner | null;
  error: string | null;
  notice: string | null;
}

const IDLE: VoiceSnapshot = {
  status: "idle",
  channel: null,
  nodeId: null,
  e2eeActive: false,
  e2eeEpoch: null,
  e2eeCode: null,
  peers: [],
  muted: false,
  deafened: false,
  serverMuted: false,
  serverDeafened: false,
  canSpeak: true,
  sharing: false,
  cameraOn: false,
  pttDown: false,
  whispering: false,
  whisperLabel: null,
  incomingWhisper: null,
  lastSound: null,
  error: null,
  notice: null,
};

interface SavedVoicePrefs {
  volumes: Record<string, number>;
  muted: string[];
  selfMuted?: boolean;
  deafened?: boolean;
}

const PREFS_KEY = "tiscord.voice.prefs";

function loadPrefs(): SavedVoicePrefs {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return { volumes: {}, muted: [] };
    const parsed = JSON.parse(raw) as Partial<SavedVoicePrefs>;
    return {
      volumes: parsed.volumes && typeof parsed.volumes === "object" ? parsed.volumes : {},
      selfMuted: parsed.selfMuted === true,
      deafened: parsed.deafened === true,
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
  private streams?: Streams;
  private selfMuted = false;
  private micQueue = Promise.resolve();
  private speaking = new SpeakingMonitor(() => this.refresh());
  getRoom = () => this.room;
  watch(identity: string | null) {
    const watching = this.streams?.watch(identity);
    if (identity && !watching) this.set({ notice: "This stream has ended" });
  }
  private e2eeKeyProvider: PqVoiceKeyProvider | null = null;
  private keyCheck?: number;
  private e2eeWorker: Worker | null = null;
  private e2eeEpochUnsub: (() => void) | null = null;
  private whisperSendRoom: Room | null = null;
  private whisperSendGuildId: string | null = null;
  private whisperRecvRoom: Room | null = null;
  private whisperHost: HTMLDivElement;
  private processor: MicProcessor | null = null;
  private audioHost: HTMLDivElement;
  private outCtx: AudioContext | null = null;
  private remoteNodes = new Map<string, RemoteAudioNode[]>();
  private priorityIds = new Set<string>();
  private locallyMuted: Set<string>;
  private userVolume: Map<string, number>;
  private appliedCapture = "";
  private soundBannerTimer: number | null = null;

  // AFK auto-move state
  private afkConfig: { guildId: string; channelId: string | null; timeoutSecs: number } | null = null;
  private lastSpokeAt = Date.now();
  private afkTimer: number | null = null;

  constructor() {
    const prefs = loadPrefs();
    this.selfMuted = Boolean(prefs.selfMuted);
    this.snap = { ...IDLE, muted: this.selfMuted || !!prefs.deafened, deafened: !!prefs.deafened };
    this.locallyMuted = new Set(prefs.muted);
    this.userVolume = new Map(Object.entries(prefs.volumes));

    this.audioHost = document.createElement("div");
    this.audioHost.style.display = "none";
    document.body.append(this.audioHost);

    this.whisperHost = document.createElement("div");
    this.whisperHost.style.display = "none";
    document.body.append(this.whisperHost);

    subscribeSettings(() => void this.applySettings());
    window.addEventListener("keydown", (e) => this.key(e, true));
    window.addEventListener("keyup", (e) => this.key(e, false));
    window.addEventListener("blur", () => this.setPtt(false));
    void tauri()?.event.listen("ptt", (e) => this.setPtt(Boolean(e.payload)));
    void tauri()?.event.listen("tray-toggle-mute", () => void this.toggleMute());
    void tauri()?.event.listen("tray-toggle-deafen", () => void this.toggleDeafen());

    // Re-announce voice presence after any WebSocket reconnect on the voice node.
    onAnyNode("open", (_d, nodeId: string) => {
      if (this.snap.status === "connected" && this.snap.channel && this.snap.nodeId === nodeId) {
        sendToNode(nodeId, "voice.join", {
          channel_id: this.snap.channel.id,
          camera_on: this.snap.cameraOn,
          sharing: this.snap.sharing,
          self_muted: this.snap.muted,
          self_deafened: this.snap.deafened,
        });
      }
    });

    // Server moderation enforcement
    onAnyNode("voice.enforced", (d: { guild_id: string; server_muted: boolean; server_deafened: boolean }, nodeId: string) => {
      if (this.snap.channel?.guild_id !== d.guild_id || (this.snap.nodeId && this.snap.nodeId !== nodeId)) return;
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

    onAnyNode("voice.kicked", (d: { guild_id: string }, nodeId: string) => {
      if (this.snap.channel?.guild_id === d.guild_id && this.snap.status !== "idle" && (!this.snap.nodeId || this.snap.nodeId === nodeId)) {
        this.set({ notice: "You were disconnected from the voice channel by a moderator" });
        void this.leave();
      }
    });

    onAnyNode("voice.moved", (d: { guild_id: string; channel_id: string; channel_name: string; afk?: boolean }, nodeId: string) => {
      if (this.snap.channel?.guild_id === d.guild_id && this.snap.status !== "idle" && (!this.snap.nodeId || this.snap.nodeId === nodeId)) {
        const dest: Channel = { id: d.channel_id, guild_id: d.guild_id, name: d.channel_name, kind: "voice" };
        if (d.afk) {
          this.selfMuted = true;
          this.savePrefs();
          this.set({ muted: true, notice: `Moved to ${d.channel_name} due to inactivity` });
        } else {
          this.set({ notice: `Moved to ${d.channel_name}` });
        }
        void this.join(dest, undefined, nodeId, this.snap.e2eeActive);
      }
    });

    // Server Soundboard broadcast
    onAnyNode(
      "voice.soundboard_play",
      (d: { channel_id: string; sound_id: string; name: string; emoji: string; builtin: boolean; by_username: string }, nodeId: string) => {
        if (this.snap.channel?.id !== d.channel_id || (this.snap.nodeId && this.snap.nodeId !== nodeId)) return;
        if (this.snap.deafened || this.snap.serverDeafened) return;
        playSoundboardClip(d.sound_id, d.builtin);
        this.set({ lastSound: { emoji: d.emoji, name: d.name, byUsername: d.by_username, at: Date.now() } });
        if (this.soundBannerTimer) window.clearTimeout(this.soundBannerTimer);
        this.soundBannerTimer = window.setTimeout(() => {
          this.set({ lastSound: null });
          this.soundBannerTimer = null;
        }, 4200);
      },
    );

    // Incoming TeamSpeak-style Whisper
    onAnyNode(
      "voice.whisper_start",
      (d: { guild_id: string; from_id: string; from_username: string; url: string; token: string }, nodeId: string) => {
        if (this.snap.nodeId && this.snap.nodeId !== nodeId) return;
        if (this.snap.deafened || this.snap.serverDeafened) return;
        if (this.snap.e2eeActive || e2eeManager.requiresEncryption(nodeId, d.guild_id)) return;
        void this.receiveWhisper(d);
      },
    );

    onAnyNode("voice.whisper_stop", (d: { from_id: string }) => {
      if (this.snap.incomingWhisper?.fromId === d.from_id) {
        void this.stopReceivingWhisper();
      }
    });
  }

  private voiceApi<T = unknown>(nodeId: string | null | undefined, path: string, method = "GET", body?: unknown): Promise<T> {
    return nodeId ? nodeApi<T>(nodeId, path, method, body) : api<T>(path, method, body);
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
        selfMuted: this.selfMuted,
        deafened: this.snap.deafened,
      };
      localStorage.setItem(PREFS_KEY, JSON.stringify(data));
    } catch {
      /* ignore */
    }
  }

  /** Configure server AFK auto-move for the active guild. */
  configureAfk(guildId: string, channelId: string | null, timeoutSecs: number) {
    this.afkConfig = { guildId, channelId, timeoutSecs };
    this.restartAfkTimer();
  }

  private restartAfkTimer() {
    if (this.afkTimer) {
      window.clearInterval(this.afkTimer);
      this.afkTimer = null;
    }
    const cfg = this.afkConfig;
    if (!cfg || !cfg.channelId || cfg.timeoutSecs <= 0) return;
    if (this.snap.status !== "connected" || !this.snap.channel) return;
    if (this.snap.channel.guild_id !== cfg.guildId || this.snap.channel.id === cfg.channelId) return;

    this.lastSpokeAt = Date.now();
    this.afkTimer = window.setInterval(() => {
      if (!this.afkConfig || !this.snap.channel || this.snap.status !== "connected") return;
      if (this.snap.channel.id === this.afkConfig.channelId) return;
      const elapsedSec = (Date.now() - this.lastSpokeAt) / 1000;
      if (elapsedSec >= this.afkConfig.timeoutSecs) {
        this.lastSpokeAt = Date.now();
        void this.voiceApi(this.snap.nodeId, `/guilds/${this.afkConfig.guildId}/voice/afk`, "POST").catch(() => {});
      }
    }, 5000);
  }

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
  async join(channel: Channel, password?: string, explicitNodeId?: string, encrypted = false) {
    const targetNodeId = explicitNodeId ?? nodeManager.getActiveNodeId();
    if (this.snap.channel?.id === channel.id && this.snap.nodeId === targetNodeId && this.snap.status !== "idle") return;
    encrypted ||= !!targetNodeId && e2eeManager.requiresEncryption(targetNodeId, channel.guild_id);
    await this.leave();
    this.set({
      ...IDLE,
      status: "connecting",
      channel,
      nodeId: targetNodeId,
      muted: this.snap.muted,
      deafened: this.snap.deafened,
      notice: this.snap.notice,
    });
    try {
      let deviceId: string | undefined;
      if (encrypted && targetNodeId) {
        if (await e2eeManager.requestGuildAdmission(targetNodeId, channel.guild_id) !== "admitted") throw new Error("Device awaiting admission");
        deviceId = (await e2eeManager.ensureIdentity(targetNodeId)).deviceId;
      }
      const t = await this.voiceApi<VoiceToken>(
        targetNodeId,
        `/channels/${channel.id}/voice-token`,
        "POST",
        { password, device_id: deviceId },
      );
      const s = getSettings();

      // Post-Quantum E2EE Voice/Video/Screen Share via LiveKit SFrame 256-bit AES-GCM!
      let e2eeActive = false;
      let e2eeEpoch: number | null = null;
      let e2eeCode: string | null = null;
      let keyProvider: PqVoiceKeyProvider | null = null;
      let worker: Worker | null = null;

      let derived: Awaited<ReturnType<typeof e2eeManager.deriveVoiceKeysForChannel>> = null;
      if (encrypted && !targetNodeId) throw new Error("Missing encrypted voice session");
      if (encrypted && targetNodeId) {
        if (e2eeManager.getDowngradeAlert(targetNodeId, channel.guild_id)) throw new Error("Encrypted voice policy changed");
        const selfId = nodeManager.getNode(targetNodeId)?.user?.id;
        derived = await e2eeManager.deriveVoiceKeysForChannel(
          targetNodeId,
          channel.id,
          channel.guild_id,
          selfId ? [selfId] : [],
        );
        if (!derived || !selfId || !derived.keys.has(selfId)) {
          throw new Error("Your device is awaiting E2EE key admission before joining encrypted voice");
        }
        worker = createLiveKitE2eeWorker();
        if (!worker) throw new Error("Encrypted media is unavailable on this device");
        worker.addEventListener("error", () => {
          if (worker === this.e2eeWorker) {
            void this.leave();
            this.set({ error: "Encrypted media worker stopped" });
          }
        });
        {
          keyProvider = new PqVoiceKeyProvider();
          this.e2eeKeyProvider = keyProvider;
          this.e2eeWorker = worker;
          e2eeActive = true;
          e2eeEpoch = derived.epoch;
          e2eeCode = derived.verificationCode;

          // Keep LiveKit SFrame keys synced live whenever the voice channel PQ epoch rotates!
          const voiceGroupId = `voice:${channel.id}`;
          const refreshKeys = async () => {
            try {
              const res = await e2eeManager.deriveVoiceKeysForChannel(targetNodeId, channel.id, channel.guild_id, [selfId]);
              if (this.e2eeKeyProvider !== keyProvider || !keyProvider) return;
              if (!res || !res.keys.has(selfId)) throw new Error("Device access revoked");
              if (res.epoch === this.snap.e2eeEpoch) return;
              await keyProvider.applyParticipantKeys(res.epoch, res.keys);
              this.set({ e2eeEpoch: res.epoch, e2eeCode: res.verificationCode });
            } catch {
              if (this.e2eeKeyProvider === keyProvider) {
                await this.leave();
                this.set({ error: "Could not verify encrypted voice membership" });
              }
            }
          };
          this.e2eeEpochUnsub = e2eeManager.onEpochChange((nid, gid) => {
            if (nid === targetNodeId && gid === voiceGroupId) void refreshKeys();
          });
          this.keyCheck = window.setInterval(() => void refreshKeys(), 15000);
        }
      }

      const room = new Room({
        adaptiveStream: true,
        dynacast: true,
        audioOutput: { deviceId: s.outputDeviceId },
        publishDefaults: {
          audioPreset: { maxBitrate: t.bitrate ?? 64000 },
        },
        ...(e2eeActive && keyProvider && worker ? { encryption: { keyProvider, worker } } : {}),
      });
      this.room = room;
      this.streams = new Streams(room, () => this.refresh(), () => this.snap.deafened || this.snap.serverDeafened);
      this.wire(room);

      if (encrypted) {
        if (!keyProvider || !worker || !derived) throw new Error("Encrypted media setup incomplete");
        await keyProvider.applyParticipantKeys(derived.epoch, derived.keys);
        await room.setE2EEEnabled(true);
        if (!room.localParticipant.isE2EEEnabled) throw new Error("Could not enable encrypted media");
        if (this.room !== room || this.e2eeWorker !== worker) throw new Error("Encrypted voice cancelled");
      }
      this.set({ canSpeak: t.can_speak !== false, serverMuted: !!t.server_muted, serverDeafened: !!t.server_deafened });
      await room.connect(t.url, t.token, { autoSubscribe: false });
      if (this.room !== room) return;
      this.streams.connected();
      if (encrypted) {
        for (let attempt = 0; !room.isE2EEEnabled && attempt < 50; attempt++) {
          await new Promise(resolve => window.setTimeout(resolve, 100));
        }
        if (!room.isE2EEEnabled || this.room !== room) throw new Error("Encrypted media worker unavailable");
      }

      this.set({
        status: "connected",
        e2eeActive,
        e2eeEpoch,
        e2eeCode,
      });
      this.lastSpokeAt = Date.now();
      this.restartAfkTimer();
      playVoiceJoinSound();
      sendToNode(targetNodeId, "voice.join", {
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
    window.clearInterval(this.keyCheck);
    await this.stopReceivingWhisper();
    if (this.afkTimer) {
      window.clearInterval(this.afkTimer);
      this.afkTimer = null;
    }
    if (this.snap.whispering) await this.stopWhisper();
    const wasConnected = this.snap.status === "connected";
    if (this.snap.channel) sendToNode(this.snap.nodeId, "voice.leave");
    const room = this.room;
    this.room = null;
    this.speaking.clear();
    this.streams = undefined;
    this.processor = null;
    this.e2eeEpochUnsub?.();
    this.e2eeEpochUnsub = null;
    this.e2eeKeyProvider = null;
    this.e2eeWorker?.terminate();
    this.e2eeWorker = null;
    for (const nodes of this.remoteNodes.values()) {
      for (const n of nodes) {
        try { n.src?.disconnect(); n.gain?.disconnect(); } catch { /* ignore */ }
      }
    }
    this.remoteNodes.clear();
    this.audioHost.replaceChildren();
    if (room) await room.disconnect().catch(() => {});
    this.set({
      ...IDLE,
      muted: this.snap.muted,
      deafened: this.snap.deafened,
      incomingWhisper: this.snap.incomingWhisper,
      error: this.snap.error,
      notice: this.snap.notice,
    });
    if (wasConnected) playVoiceLeaveSound();
    void this.syncGlobalPtt();
  }

  // ---- TeamSpeak-style Whisper Lists ----
  async startWhisper(guildId: string, label: string, targetUserIds: string[], targetChannelIds: string[]) {
    if (this.snap.e2eeActive || (this.snap.nodeId && e2eeManager.requiresEncryption(this.snap.nodeId, guildId))) {
      this.set({error: "Whispers are disabled in encrypted servers"});
      return;
    }
    if (this.snap.muted || this.snap.serverMuted || this.snap.serverDeafened || !this.snap.canSpeak) {
      this.set({ notice: "Unmute before whispering" });
      return;
    }
    if (this.snap.whispering) await this.stopWhisper();
    try {
      const res = await this.voiceApi<{ url: string; token: string; recipient_count: number }>(
        this.snap.nodeId,
        `/guilds/${guildId}/voice/whisper/start`,
        "POST",
        { target_user_ids: targetUserIds, target_channel_ids: targetChannelIds },
      );
      const wRoom = new Room({ adaptiveStream: false, dynacast: false });
      this.whisperSendRoom = wRoom;
      this.whisperSendGuildId = guildId;
      await wRoom.connect(res.url, res.token);
      if (this.snap.muted || this.snap.serverMuted || this.snap.serverDeafened || this.whisperSendRoom !== wRoom) {
        await this.stopWhisper();
        return;
      }
      await wRoom.localParticipant.setMicrophoneEnabled(true, this.captureOptions());
      this.set({ whispering: true, whisperLabel: `${label} (${res.recipient_count})` });
      // Mute main channel mic while whispering so you only transmit to whisper targets!
      await this.syncMic();
    } catch (e) {
      await this.stopWhisper();
      this.set({ error: e instanceof Error ? e.message : "Could not start whisper" });
    }
  }

  async stopWhisper() {
    const wRoom = this.whisperSendRoom;
    const gid = this.whisperSendGuildId;
    this.whisperSendRoom = null;
    this.whisperSendGuildId = null;
    if (wRoom) await wRoom.disconnect().catch(() => {});
    if (gid) void this.voiceApi(this.snap.nodeId, `/guilds/${gid}/voice/whisper/stop`, "POST").catch(() => {});
    this.set({ whispering: false, whisperLabel: null });
    await this.syncMic();
  }

  private async receiveWhisper(d: { guild_id: string; from_id: string; from_username: string; url: string; token: string }) {
    await this.stopReceivingWhisper();
    try {
      const s = getSettings();
      const r = new Room({ adaptiveStream: false, dynacast: false, audioOutput: { deviceId: s.outputDeviceId } });
      this.whisperRecvRoom = r;
      r.on(RoomEvent.TrackSubscribed, (track: RemoteTrack) => {
        if (track.kind === Track.Kind.Audio) {
          const el = track.attach();
          el.muted = this.snap.deafened || this.snap.serverDeafened;
          el.volume = Math.min(1, s.outputVolume / 100);
          this.whisperHost.append(el);
        }
      }).on(RoomEvent.Disconnected, () => {
        if (this.whisperRecvRoom === r) void this.stopReceivingWhisper();
      });
      await r.connect(d.url, d.token);
      this.set({ incomingWhisper: { fromId: d.from_id, fromUsername: d.from_username, guildId: d.guild_id } });
      this.applyAllOutputs();
    } catch {
      await this.stopReceivingWhisper();
    }
  }

  private async stopReceivingWhisper() {
    const r = this.whisperRecvRoom;
    this.whisperRecvRoom = null;
    this.whisperHost.replaceChildren();
    if (r) await r.disconnect().catch(() => {});
    if (this.snap.incomingWhisper) {
      this.set({ incomingWhisper: null });
      this.applyAllOutputs();
    }
  }

  private wire(room: Room) {
    const refresh = () => {
      if (this.room !== room) return;
      if (room.localParticipant.isSpeaking) {
        this.lastSpokeAt = Date.now();
      }
      this.refresh();
      this.applyAllOutputs();
    };
    room
      .on(RoomEvent.ActiveSpeakersChanged, refresh)
      .on(RoomEvent.AudioPlaybackStatusChanged, refresh)
      .on(RoomEvent.TrackMuted, refresh)
      .on(RoomEvent.TrackUnmuted, refresh)
      .on(RoomEvent.LocalTrackPublished, refresh)
      .on(RoomEvent.LocalTrackUnpublished, refresh)
      .on(RoomEvent.TrackSubscribed, (track: RemoteTrack, _pub: TrackPublication, p: Participant) => {
        if (room !== this.room) return;
        if (track.kind === Track.Kind.Audio) {
          const el = track.attach();
          el.dataset.identity = p.identity;
          const node: RemoteAudioNode = { el };
          const ctx = this.ensureOutCtx();
          if (ctx && track.mediaStream) {
            try {
              const src = ctx.createMediaStreamSource(track.mediaStream);
              const gain = ctx.createGain();
              src.connect(gain);
              gain.connect(ctx.destination);
              el.muted = true;
              node.src = src;
              node.gain = gain;
            } catch {
              /* fallback to <audio> volume */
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
    const speakers = this.speaking.sync(room, this.effectiveMicOn());
    const peers = all.map<Peer>((p) => ({
      identity: p.identity,
      name: p.name || p.identity,
      speaking: speakers.has(p),
      micMuted: !p.isMicrophoneEnabled,
      isLocal: p === room.localParticipant,
      sharing: p.isScreenShareEnabled,
      watching: !!this.streams?.watching(p),
      cameraOn: p.isCameraEnabled,
      screen: p.isLocal || this.streams?.watching(p) ? p.getTrackPublication(Track.Source.ScreenShare)?.track : undefined,
      camera: p.getTrackPublication(Track.Source.Camera)?.track,
    }));
    const sharing = room.localParticipant.isScreenShareEnabled;
    const cameraOn = room.localParticipant.isCameraEnabled;
    if (this.snap.status === "connected" && (sharing !== this.snap.sharing || cameraOn !== this.snap.cameraOn)) {
      sendToNode(this.snap.nodeId, "voice.self_state", { sharing, camera_on: cameraOn });
    }
    this.set({ peers, sharing, cameraOn });
  }

  // ---- mic state ----
  private effectiveMicOn() {
    const s = getSettings();
    const { muted, deafened, serverMuted, serverDeafened, canSpeak, pttDown, whispering } = this.snap;
    return !whispering && canSpeak && !serverMuted && !serverDeafened && !muted && !deafened && (!s.pttEnabled || pttDown);
  }
  private syncMic() {
    if (!this.effectiveMicOn() && this.snap.peers.some(p => p.isLocal && p.speaking)) this.refresh();
    if (this.whisperSendRoom && (this.snap.muted || this.snap.serverMuted || this.snap.serverDeafened)) {
      void this.stopWhisper();
    }
    const room = this.room;
    this.micQueue = this.micQueue.then(async () => {
      if (!room || room !== this.room || this.snap.status !== "connected") return;
      const lp = room.localParticipant;
      const on = this.effectiveMicOn();
      if (lp.isMicrophoneEnabled === on) return;
      if (on && !lp.getTrackPublication(Track.Source.Microphone)) {
        const s = getSettings();
        const capture = this.captureOptions();
        const processor = new MicProcessor(chainFor(s.noiseSuppression, s.inputVolume, s.sensitivity));
        this.processor = processor;
        this.appliedCapture = JSON.stringify(capture);
        try {
          await publishProcessedMicrophone(lp, capture, processor, () => this.room === room && this.effectiveMicOn());
        } finally {
          if (this.processor === processor && !lp.getTrackPublication(Track.Source.Microphone)) this.processor = null;
        }
      } else {
        await lp.setMicrophoneEnabled(on);
      }
      this.refresh();
    }).catch(e => {
      if (this.room === room) this.set({ error: e instanceof Error ? e.message : "Could not update microphone" });
    });
    return this.micQueue;
  }

  toggleMute() {
    return this.setAudioState(!this.snap.muted, false);
  }
  toggleDeafen() {
    return this.setAudioState(this.selfMuted, !this.snap.deafened);
  }
  private setAudioState(selfMuted: boolean, deafened: boolean) {
    const muted = selfMuted || deafened;
    playMuteSound(deafened !== this.snap.deafened ? deafened : muted);
    this.selfMuted = selfMuted;
    this.set({ muted, deafened });
    this.savePrefs();
    if (!muted) this.lastSpokeAt = Date.now();
    if (this.snap.status === "connected") {
      sendToNode(this.snap.nodeId, "voice.self_state", { self_muted: muted, self_deafened: deafened });
    }
    this.applyAllOutputs();
    return this.syncMic();
  }
  setPtt(down: boolean) {
    if (!getSettings().pttEnabled || this.snap.pttDown === down) return;
    if (down) this.lastSpokeAt = Date.now();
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

  // ---- personal output controls (0-200% boost + personal mute + Priority Speaker & Whisper ducking) ----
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
    // Keep priority ducking tied to LiveKit, independent of the visual indicator.
    for (const id of this.priorityIds) {
      if (this.room?.remoteParticipants.get(id)?.isSpeaking) return true;
    }
    return false;
  }

  private applyNodeOutput(identity: string, node: RemoteAudioNode) {
    const muted = this.snap.deafened || this.snap.serverDeafened || this.locallyMuted.has(identity);
    const userGain = (this.userVolume.get(identity) ?? 100) / 100;
    const master = getSettings().outputVolume / 100;
    const prioDuck = this.isPrioritySpeaking() && !this.priorityIds.has(identity) ? 0.25 : 1.0;
    const whisperDuck = this.snap.incomingWhisper ? 0.3 : 1.0;
    const targetGain = muted ? 0 : master * userGain * Math.min(prioDuck, whisperDuck);

    if (node.gain) {
      node.el.muted = true;
      node.gain.gain.value = targetGain;
    } else {
      node.el.muted = muted;
      node.el.volume = Math.min(1, targetGain);
    }
  }

  private applyAllOutputs() {
    this.whisperHost.querySelectorAll("audio").forEach(el => { el.muted = this.snap.deafened || this.snap.serverDeafened; });
    for (const [id, list] of this.remoteNodes.entries()) {
      for (const n of list) this.applyNodeOutput(id, n);
    }
  }

  // ---- sharing (with quality/FPS/system-audio picker) & camera ----
  async toggleShare(opts?: StreamShareOptions) {
    const lp = this.room?.localParticipant;
    if (!lp) return;
    try {
      if (lp.isScreenShareEnabled) {
        await lp.setScreenShareEnabled(false);
      } else {
        await startScreenShare(lp, opts);
      }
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
