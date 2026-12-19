// Voice engine: LiveKit room + mic chain + mute/deafen/PTT + server moderation
// + 200% Web Audio boost + Priority Speaker ducking + Whisper Lists + Soundboard + AFK + Stream Quality Picker.
import {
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
import { applyMicSettings, micSettingsChanged, preloadMicProcessing, publishProcessedMicrophone, type MicPlayback } from "./noise";
import { chord, matchesPtt, mouseCode } from "./keybinds";
import { getSettings, subscribeSettings, updateSettings, type Settings } from "./settings";
import { SpeakingMonitor } from "./speaking";
import { screenTicket } from "./rustdesk";
import { Streams, classifyScreenShareError, type StreamShareOptions } from "./streams";
import { cameraConfigFromSettings, classifyCameraError, disableCallCamera, enableCallCamera, type ActiveCallCamera } from "./camera";
import { streamWatch } from "./streamWatch";
export type { StreamShareOptions } from "./streams";
import { tauri, wsUrl } from "./session";
import { notifyDesktop, playDeafenSound, playMuteSound, playSoundboardClip, playVoiceJoinSound, playVoiceLeaveSound } from "./sound";
import { isWebRtcSupported, notifyWebRtcUnavailable } from "./webrtc";

export interface StreamViewer {
  identity: string;
  name: string;
}

export interface Peer {
  identity: string;
  name: string;
  speaking: boolean;
  micMuted: boolean;
  isLocal: boolean;
  sharing: boolean;
  watching: boolean;
  viewers: StreamViewer[];
  cameraOn: boolean;
  screen?: MediaStreamTrack;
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
  audioOnly: boolean;
  region?: string;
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
  audioOnly: false,
  region: undefined,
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
  private activeCamera: ActiveCallCamera | null = null;
  private selfMuted = false;
  private testRestoreDeafen: boolean | undefined;
  private micQueue = Promise.resolve();
  private speaking = new SpeakingMonitor(() => this.refresh());
  getRoom = () => this.room;
  watch(identity: string | null, joining = false) {
    if (!identity) void streamWatch.closeAll();
    const watching = this.streams?.watch(identity, joining);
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
  private whisperOutputs = new Map<RemoteTrack, RemoteAudioNode>();
  private audioHost: HTMLDivElement;
  private playback: MicPlayback | null = null;
  private remoteNodes = new Map<string, RemoteAudioNode[]>();
  private priorityIds = new Set<string>();
  private locallyMuted: Set<string>;
  private userVolume: Map<string, number>;
  private soundBannerTimer: number | null = null;

  // AFK auto-move state
  private afkConfig: { guildId: string; channelId: string | null; timeoutSecs: number } | null = null;
  private lastActivityAt = Date.now();
  private afkTimer: number | null = null;

  constructor() {
    preloadMicProcessing(getSettings());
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

    subscribeSettings(previous => void this.applySettings(previous).catch(e =>
      this.set({ error: e instanceof Error ? e.message : "Could not apply voice settings" })));
    window.addEventListener("keydown", (e) => this.key(e, true));
    window.addEventListener("keyup", (e) => this.key(e, false));
    window.addEventListener("mousedown", e => this.key(e, true));
    window.addEventListener("mouseup", e => this.key(e, false));
    window.addEventListener("blur", () => this.setPtt(false));
    window.addEventListener("pagehide", () => {
      if (this.volumeTimer) this.savePrefs();
    });
    const markActive = () => { this.lastActivityAt = Date.now(); };
    for (const event of ["pointermove", "pointerdown", "keydown", "wheel"]) {
      window.addEventListener(event, markActive, { passive: true });
    }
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
        if (this.snap.channel?.guild_id !== d.guild_id || this.snap.nodeId !== nodeId) return;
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
        deafened: this.testRestoreDeafen ?? this.snap.deafened,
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

    this.lastActivityAt = Date.now();
    this.afkTimer = window.setInterval(async () => {
      if (!this.afkConfig || !this.snap.channel || this.snap.status !== "connected") return;
      if (this.snap.channel.id === this.afkConfig.channelId) return;
      const elapsedSec = (Date.now() - this.lastActivityAt) / 1000;
      if (elapsedSec >= this.afkConfig.timeoutSecs) {
        const channel = this.snap.channel;
        const idle = await tauri()?.core.invoke<number | null>("system_idle_ms").catch(() => null);
        if (this.afkConfig !== cfg || this.snap.channel !== channel || this.snap.status !== "connected") return;
        if (Math.min(idle ?? Infinity, Date.now() - this.lastActivityAt) < cfg.timeoutSecs * 1000) return;
        this.lastActivityAt = Date.now();
        void this.voiceApi(this.snap.nodeId, `/guilds/${this.afkConfig.guildId}/voice/afk`, "POST").catch(() => {});
      }
    }, 5000);
  }

  setPriorityUsers(ids: Iterable<string>) {
    this.priorityIds = new Set(ids);
    this.applyAllOutputs();
  }

  getMicPlayback(): MicPlayback | null {
    try {
      if (!this.playback) {
        const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!Ctor) return null;
        const context = new Ctor({ sampleRate: 48000, latencyHint: "interactive" });
        const mix = context.createGain();
        mix.connect(context.destination);
        this.playback = { context, mix };
        void this.routeOutput(getSettings().outputDeviceId);
      }
      const { context } = this.playback;
      if (context.state === "suspended") void context.resume().catch(() => {});
      return this.playback;
    } catch {
      return null;
    }
  }

  private async routeOutput(deviceId: string) {
    const ctx = this.playback?.context as (AudioContext & { setSinkId?: (id: string) => Promise<void> }) | undefined;
    if (ctx?.setSinkId) {
      try { await ctx.setSinkId(deviceId === "default" ? "" : deviceId); }
      catch { this.set({ error: "Could not switch audio output" }); }
    }
  }

  // A cancelled token request must never replace a newer room or restart the mic.
  private connectionId = 0;
  private closing?: Promise<void>;
  private disconnectOnce() {
    this.closing ??= this.disconnect().finally(() => { this.closing = undefined; });
    return this.closing;
  }

  // ---- connection ----
  async join(channel: Channel, password?: string, explicitNodeId?: string, encrypted = false, backendId?: string) {
    const targetNodeId = explicitNodeId ?? nodeManager.getActiveNodeId();
    if (!isWebRtcSupported()) {
      notifyWebRtcUnavailable(targetNodeId);
      return;
    }
    if (!this.closing && this.snap.channel?.id === channel.id && this.snap.nodeId === targetNodeId && this.snap.status !== "idle") return;
    preloadMicProcessing(getSettings());
    encrypted ||= !!targetNodeId && e2eeManager.requiresEncryption(targetNodeId, channel.guild_id);
    const request = ++this.connectionId;
    await this.disconnectOnce();
    if (request !== this.connectionId) return;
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
      if (request !== this.connectionId) return;
      const t = await this.voiceApi<VoiceToken>(
        targetNodeId,
        `/channels/${channel.id}/voice-token`,
        "POST",
        { password, device_id: deviceId, media_registry: 1, backend_id: backendId },
      );
      if (request !== this.connectionId) return;
      const s = getSettings();

      // Voice and camera use SFrame. RustDesk binds its session keys to this epoch too.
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
        if (request !== this.connectionId) return;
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
              this.streams?.rotateKeys(res.keys);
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
      this.streams = new Streams(room, () => this.refresh(), () => this.snap.deafened || this.snap.serverDeafened,
        t.screen_ticket ? {
          url: wsUrl(targetNodeId) + "/screen",
          ticket: screenTicket(t.screen_ticket, body => this.voiceApi<string>(targetNodeId, "/screen/renew", "POST", body)),
          keys: derived?.keys,
          report: error => { if (this.room === room) this.set({ error }); },
        } : undefined);
      this.wire(room);

      if (encrypted) {
        if (!keyProvider || !worker || !derived) throw new Error("Encrypted media setup incomplete");
        await keyProvider.applyParticipantKeys(derived.epoch, derived.keys);
        if (request !== this.connectionId) return;
        await room.setE2EEEnabled(true);
        if (request !== this.connectionId) return;
        if (!room.localParticipant.isE2EEEnabled) throw new Error("Could not enable encrypted media");
        if (this.room !== room || this.e2eeWorker !== worker) throw new Error("Encrypted voice cancelled");
      }
      this.set({ canSpeak: t.can_speak !== false, serverMuted: !!t.server_muted, serverDeafened: !!t.server_deafened });
      await room.connect(t.url, t.token, { autoSubscribe: false });
      if (request !== this.connectionId || this.room !== room) return;
      this.streams.connected();
      if (encrypted) {
        for (let attempt = 0; !room.isE2EEEnabled && attempt < 50; attempt++) {
          await new Promise(resolve => window.setTimeout(resolve, 100));
          if (request !== this.connectionId) return;
        }
        if (!room.isE2EEEnabled || this.room !== room) throw new Error("Encrypted media worker unavailable");
      }

      this.set({
        status: "connected",
        region: t.region,
        audioOnly: !!t.audio_only,
        e2eeActive,
        e2eeEpoch,
        e2eeCode,
      });
      this.lastActivityAt = Date.now();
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
      if (request !== this.connectionId) return;
      await this.disconnectOnce();
      if (request === this.connectionId) this.set({ error: e instanceof Error ? e.message : "Could not join voice" });
    }
  }

  leave() {
    this.connectionId++;
    return this.disconnectOnce();
  }

  private async disconnect() {
    this.activeCamera?.detachEnded?.();
    this.activeCamera?.pipeline?.stop();
    this.activeCamera = null;
    void streamWatch.closeAll();
    this.streams?.dispose();
    window.clearInterval(this.keyCheck);
    await this.stopReceivingWhisper();
    if (this.afkTimer) {
      window.clearInterval(this.afkTimer);
      this.afkTimer = null;
    }
    if (this.whisperSendRoom || this.snap.whispering) await this.stopWhisper(false);
    const wasConnected = this.snap.status === "connected";
    if (this.snap.channel) sendToNode(this.snap.nodeId, "voice.leave");
    const room = this.room;
    this.room = null;
    this.speaking.clear();
    this.streams = undefined;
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
    if (this.snap.status !== "connected" || this.snap.channel?.guild_id !== guildId || this.closing) return;
    if (this.snap.e2eeActive || (this.snap.nodeId && e2eeManager.requiresEncryption(this.snap.nodeId, guildId))) {
      this.set({error: "Whispers are disabled in encrypted servers"});
      return;
    }
    if (this.snap.muted || this.snap.serverMuted || this.snap.serverDeafened || !this.snap.canSpeak) {
      this.set({ notice: "Unmute before whispering" });
      return;
    }
    const request = this.connectionId;
    if (this.snap.whispering) await this.stopWhisper();
    try {
      const res = await this.voiceApi<{ url: string; token: string; recipient_count: number }>(
        this.snap.nodeId,
        `/guilds/${guildId}/voice/whisper/start`,
        "POST",
        { target_user_ids: targetUserIds, target_channel_ids: targetChannelIds },
      );
      if (request !== this.connectionId || this.snap.status !== "connected") return;
      const wRoom = new Room({ adaptiveStream: false, dynacast: false });
      this.whisperSendRoom = wRoom;
      this.whisperSendGuildId = guildId;
      await wRoom.connect(res.url, res.token);
      if (this.whisperSendRoom !== wRoom || request !== this.connectionId) return;
      if (this.snap.muted || this.snap.serverMuted || this.snap.serverDeafened) {
        await this.stopWhisper();
        return;
      }
      this.set({ whispering: true, whisperLabel: `${label} (${res.recipient_count})` });
      // Silence the main room before enabling the whisper microphone.
      await this.syncMic();
      if (this.whisperSendRoom !== wRoom || request !== this.connectionId) return;
      if (this.room?.localParticipant.isMicrophoneEnabled) throw new Error("Could not mute channel microphone");
      const shouldPublish = () => this.whisperSendRoom === wRoom && request === this.connectionId &&
        this.snap.whispering && !this.snap.muted && !this.snap.serverMuted && !this.snap.serverDeafened;
      const publishing = this.micQueue.then(async () => {
        if (shouldPublish()) {
          await publishProcessedMicrophone(wRoom.localParticipant, getSettings(), shouldPublish, this.getMicPlayback());
        }
      });
      this.micQueue = publishing.catch(() => {});
      await publishing;
    } catch (e) {
      if (request !== this.connectionId) return;
      await this.stopWhisper();
      this.set({ error: e instanceof Error ? e.message : "Could not start whisper" });
    }
  }

  async stopWhisper(resumeMic = true) {
    const wRoom = this.whisperSendRoom;
    const gid = this.whisperSendGuildId;
    this.whisperSendRoom = null;
    this.whisperSendGuildId = null;
    if (wRoom) await wRoom.disconnect().catch(() => {});
    if (gid) void this.voiceApi(this.snap.nodeId, `/guilds/${gid}/voice/whisper/stop`, "POST").catch(() => {});
    this.set({ whispering: false, whisperLabel: null });
    if (resumeMic) await this.syncMic();
  }

  private async receiveWhisper(d: { guild_id: string; from_id: string; from_username: string; url: string; token: string }) {
    const request = this.connectionId;
    await this.stopReceivingWhisper();
    if (request !== this.connectionId || this.closing) return;
    let pending: Room | undefined;
    try {
      const r = new Room({ adaptiveStream: false, dynacast: false, audioOutput: { deviceId: getSettings().outputDeviceId } });
      pending = r;
      this.whisperRecvRoom = r;
      r.on(RoomEvent.TrackSubscribed, (track: RemoteTrack) => {
        if (this.whisperRecvRoom === r && track.kind === Track.Kind.Audio) {
          this.removeWhisperOutput(track);
          const node = this.createOutput(track, d.from_id);
          this.whisperOutputs.set(track, node);
          this.applyNodeOutput(d.from_id, node, true);
          this.whisperHost.append(node.el);
        }
      }).on(RoomEvent.TrackUnsubscribed, (track: RemoteTrack) => {
        if (this.whisperRecvRoom === r) this.removeWhisperOutput(track);
      }).on(RoomEvent.Disconnected, () => {
        if (this.whisperRecvRoom === r) void this.stopReceivingWhisper();
      });
      await r.connect(d.url, d.token);
      if (this.whisperRecvRoom !== r) return;
      this.set({ incomingWhisper: { fromId: d.from_id, fromUsername: d.from_username, guildId: d.guild_id } });
      this.applyAllOutputs();
    } catch {
      if (this.whisperRecvRoom === pending) await this.stopReceivingWhisper();
      if (request === this.connectionId) this.set({ notice: "Could not receive whisper" });
    }
  }

  private async stopReceivingWhisper() {
    const r = this.whisperRecvRoom;
    this.whisperRecvRoom = null;
    for (const track of this.whisperOutputs.keys()) this.removeWhisperOutput(track);
    if (this.snap.incomingWhisper) {
      this.set({ incomingWhisper: null });
      this.applyAllOutputs();
    }
    if (r) await r.disconnect().catch(() => {});
  }

  private removeWhisperOutput(track: RemoteTrack) {
    const node = this.whisperOutputs.get(track);
    if (!node) return;
    track.detach(node.el);
    node.el.remove();
    node.src?.disconnect();
    node.gain?.disconnect();
    this.whisperOutputs.delete(track);
  }

  createOutput(track: RemoteTrack, identity: string): RemoteAudioNode {
    const el = track.attach();
    el.dataset.identity = identity;
    const node: RemoteAudioNode = { el };
    const playback = this.getMicPlayback();
    if (playback) {
      try {
        const src = playback.context.createMediaStreamSource(new MediaStream([track.mediaStreamTrack]));
        const gain = playback.context.createGain();
        gain.gain.value = 0;
        src.connect(gain);
        gain.connect(playback.mix);
        el.muted = true;
        node.src = src;
        node.gain = gain;
      } catch {
        // Fall back to the attached audio element.
      }
    }
    return node;
  }

  private wire(room: Room) {
    const refresh = () => {
      if (this.room !== room) return;
      if (room.localParticipant.isSpeaking) {
        this.lastActivityAt = Date.now();
      }
      this.refresh();
      this.applyAllOutputs();
    };
    // Only live changes in the active room, never the initial roster or a reconnect.
    const membership = (p: Participant, joined: boolean) => {
      if (this.room !== room || this.snap.status !== "connected" || room.state !== "connected" ||
          p.isLocal || this.snap.deafened || this.snap.serverDeafened) return;
      if (joined) playVoiceJoinSound(true);
      else playVoiceLeaveSound(true);
      notifyDesktop(p.name || p.identity, joined ? "Joined your voice channel" : "Left your voice channel",
        undefined, joined ? "join" : "leave");
    };
    room
      .on(RoomEvent.ParticipantConnected, p => membership(p, true))
      .on(RoomEvent.ParticipantDisconnected, p => membership(p, false))
      .on(RoomEvent.ActiveSpeakersChanged, refresh)
      .on(RoomEvent.AudioPlaybackStatusChanged, refresh)
      .on(RoomEvent.TrackMuted, refresh)
      .on(RoomEvent.TrackUnmuted, refresh)
      .on(RoomEvent.LocalTrackPublished, refresh)
      .on(RoomEvent.LocalTrackUnpublished, refresh)
      .on(RoomEvent.TrackSubscribed, (track: RemoteTrack, _pub: TrackPublication, p: Participant) => {
        if (room !== this.room) return;
        if (track.kind === Track.Kind.Audio) {
          const node = this.createOutput(track, p.identity);
          this.audioHost.append(node.el);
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
    const nameById = new Map<string, string>(all.map((p) => [p.identity, p.name || p.identity]));
    const speakers = this.speaking.sync(room, this.effectiveMicOn());
    const peers = all.map<Peer>((p) => ({
      identity: p.identity,
      name: p.name || p.identity,
      speaking: speakers.has(p),
      micMuted: !p.isMicrophoneEnabled,
      isLocal: p === room.localParticipant,
      sharing: !!this.streams?.sharing(p),
      watching: !!this.streams?.watching(p),
      viewers: (this.streams?.viewers(p) ?? []).map((id) => ({
        identity: id,
        name: nameById.get(id) ?? id,
      })),
      cameraOn: p.isCameraEnabled,
      screen: this.streams?.screen(p),
      camera: p.isCameraEnabled ? p.getTrackPublication(Track.Source.Camera)?.track : undefined,
    }));
    const sharing = !!this.streams?.sharing(room.localParticipant);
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
        await publishProcessedMicrophone(lp, getSettings(), () => this.room === room && this.effectiveMicOn(), this.getMicPlayback());
      } else {
        await lp.setMicrophoneEnabled(on);
      }
      this.refresh();
    }).catch(e => {
      if (this.room === room) this.set({ error: e instanceof Error ? e.message : "Could not update microphone" });
    });
    return this.micQueue;
  }

  // Temporary local override. Keep the saved mute/deafen preferences intact,
  // even when a volume change writes preferences during the test.
  beginMicTest() {
    if (this.testRestoreDeafen !== undefined) throw new Error("Microphone test already running");
    this.testRestoreDeafen = this.snap.deafened;
    const whisper = this.whisperSendRoom ? this.stopWhisper(false) : Promise.resolve();
    const ready = Promise.all([whisper, this.applyAudioState(true)]).then(() => {
      if (this.room?.localParticipant.isMicrophoneEnabled) throw new Error("Could not mute channel microphone");
    });
    let stopped = false;
    return { ready, stop: () => {
      if (stopped) return;
      stopped = true;
      const previous = this.testRestoreDeafen!;
      this.testRestoreDeafen = undefined;
      void this.applyAudioState(previous);
    } };
  }

  toggleMute() {
    if (this.testRestoreDeafen !== undefined) return Promise.resolve();
    return this.setAudioState(!this.snap.muted, false);
  }
  toggleDeafen() {
    if (this.testRestoreDeafen !== undefined) return Promise.resolve();
    return this.setAudioState(this.selfMuted, !this.snap.deafened);
  }
  private setAudioState(selfMuted: boolean, deafened: boolean) {
    const muted = selfMuted || deafened;
    if (deafened !== this.snap.deafened) playDeafenSound(deafened);
    else if (muted !== this.snap.muted) playMuteSound(muted);
    this.selfMuted = selfMuted;
    const syncing = this.applyAudioState(deafened);
    this.savePrefs();
    return syncing;
  }
  private applyAudioState(deafened: boolean) {
    const muted = this.selfMuted || deafened;
    this.set({ muted, deafened });
    if (!muted) this.lastActivityAt = Date.now();
    if (this.snap.status === "connected") {
      sendToNode(this.snap.nodeId, "voice.self_state", { self_muted: muted, self_deafened: deafened });
    }
    this.applyAllOutputs();
    return this.syncMic();
  }
  private recordingBinding = false;
  setRecordingBinding(active: boolean) {
    this.recordingBinding = active;
    if (active) this.setPtt(false);
    if (getSettings().pttEnabled) void this.syncGlobalPtt();
  }

  setPtt(down: boolean) {
    if (down && this.recordingBinding) return;
    if (!getSettings().pttEnabled || this.snap.pttDown === down) return;
    if (down) this.lastActivityAt = Date.now();
    this.set({ pttDown: down });
    void this.syncMic();
  }
  private key(e: KeyboardEvent | MouseEvent, down: boolean) {
    const s = getSettings();
    if (!s.pttEnabled || this.recordingBinding || tauri()) return;
    const code = "code" in e ? e.code : mouseCode(e.button);
    if (!code) return;
    if (!down) {
      const keys = s.pttKey.split("+");
      if (keys.at(-1) === code || keys.includes(code.replace(/(Left|Right)$/, "").replace("Control", "Ctrl"))) this.setPtt(false);
      return;
    }
    if (("repeat" in e && e.repeat) || !matchesPtt(s.pttKey, chord(e, code))) return;
    if (e.target instanceof HTMLElement && e.target.closest("input,textarea,select,[contenteditable=true]")) return;
    if (code.startsWith("Mouse")) e.preventDefault();
    this.setPtt(true);
  }
  private directCall = false;
  setDirectCall(active: boolean) {
    this.directCall = active;
    if (!active && this.snap.pttDown) this.set({ pttDown: false });
    void this.syncGlobalPtt();
  }
  async syncGlobalPtt() {
    const t = tauri();
    if (!t) return;
    const s = getSettings();
    const active = !this.recordingBinding && s.pttEnabled && (this.directCall || this.snap.status !== "idle");
    try {
      await t.core.invoke("ptt_set", { code: active ? s.pttKey : null });
    } catch (e) {
      this.set({ error: typeof e === "string" ? e : e instanceof Error ? e.message : "Could not bind push-to-talk key" });
    }
  }

  // ---- devices / processing ----
  async applySettings(previous: Settings) {
    const s = getSettings();
    const ptt = previous.pttKey !== s.pttKey || previous.pttEnabled !== s.pttEnabled;
    if (ptt) {
      if (this.snap.pttDown) this.set({ pttDown: false });
      void this.syncGlobalPtt();
    }
    if (previous.outputVolume !== s.outputVolume) this.applyAllOutputs();
    if (previous.outputDeviceId !== s.outputDeviceId) {
      void this.routeOutput(s.outputDeviceId);
      await Promise.all([this.room, this.whisperRecvRoom].map(room => room?.switchActiveDevice("audiooutput", s.outputDeviceId)));
    }
    const room = this.room;
    if (!room) return;
    if (ptt) void this.syncMic();
    if (!micSettingsChanged(s, previous)) return;
    await this.micQueue;
    if (room !== this.room) return;
    const whisperRoom = this.whisperSendRoom;
    await Promise.all([
      applyMicSettings(room.localParticipant, getSettings()),
      whisperRoom && applyMicSettings(whisperRoom.localParticipant, getSettings()),
    ]);
  }

  // ---- personal output controls (0-200% boost + personal mute + Priority Speaker & Whisper ducking) ----
  setUserMuted(identity: string, muted: boolean) {
    if (muted) this.locallyMuted.add(identity);
    else this.locallyMuted.delete(identity);
    this.savePrefs();
    this.applyPeerOutputs(identity);
    this.set({});
  }
  isUserMuted = (identity: string) => this.locallyMuted.has(identity);
  setUserVolume(identity: string, pct: number) {
    const clamped = Math.min(200, Math.max(0, Math.round(pct)));
    if (clamped === this.getUserVolume(identity)) return;
    if (clamped === 100) this.userVolume.delete(identity);
    else this.userVolume.set(identity, clamped);
    this.applyPeerOutputs(identity);
    this.listeners.forEach(l => l());
    clearTimeout(this.volumeTimer);
    this.volumeTimer = setTimeout(() => { this.volumeTimer = undefined; this.savePrefs(); }, 180);
  }
  private volumeTimer?: ReturnType<typeof setTimeout>;
  getUserVolume = (identity: string) => this.userVolume.get(identity) ?? 100;

  private applyPeerOutputs(identity: string) {
    this.remoteNodes.get(identity)?.forEach(node => this.applyNodeOutput(identity, node));
    if (this.snap.incomingWhisper?.fromId === identity) {
      for (const node of this.whisperOutputs.values()) this.applyNodeOutput(identity, node, true);
    }
  }

  /** Loudest active remote microphone level in dB (-100..0), or null when no Web Audio meter is active. */
  getRemoteSpeechDb(): number | null {
    return this.room ? this.speaking.maxRemoteDb(this.room) : null;
  }

  private isPrioritySpeaking(): boolean {
    // Keep priority ducking tied to LiveKit, independent of the visual indicator.
    for (const id of this.priorityIds) {
      if (this.room?.remoteParticipants.get(id)?.isSpeaking) return true;
    }
    return false;
  }

  applyNodeOutput(identity: string, node: RemoteAudioNode, whisper = false) {
    const muted = this.snap.deafened || this.snap.serverDeafened || this.locallyMuted.has(identity);
    const userGain = (this.userVolume.get(identity) ?? 100) / 100;
    const master = getSettings().outputVolume / 100;
    const prioDuck = this.isPrioritySpeaking() && !this.priorityIds.has(identity) ? 0.25 : 1.0;
    const whisperDuck = this.snap.incomingWhisper ? 0.3 : 1.0;
    const targetGain = muted ? 0 : master * userGain * (whisper ? 1 : Math.min(prioDuck, whisperDuck));

    if (node.gain) {
      node.el.muted = true;
      node.gain.gain.value = targetGain;
    } else {
      node.el.muted = muted;
      node.el.volume = Math.min(1, targetGain);
    }
  }

  private applyAllOutputs() {
    for (const node of this.whisperOutputs.values()) this.applyNodeOutput(node.el.dataset.identity ?? "", node, true);
    for (const [id, list] of this.remoteNodes.entries()) {
      for (const n of list) this.applyNodeOutput(id, n);
    }
  }

  // ---- sharing (with quality/FPS/system-audio picker) & camera ----
  async toggleShare(opts?: StreamShareOptions) {
    const streams = this.streams;
    if (!streams || this.snap.audioOnly || this.snap.status !== "connected") return;
    if (!this.snap.sharing && (!this.snap.canSpeak || (opts?.display && this.snap.e2eeActive))) return;
    const report = (error: string) => {
      if (this.streams === streams) this.set({ error });
    };
    try {
      await streams.toggleShare(opts, report);
    } catch (e) {
      const info = classifyScreenShareError(e);
      if (!info.cancelled) report(info.message);
    }
    this.refresh();
  }

  getShareOptions(): StreamShareOptions | null {
    return this.streams?.getShareOptions() ?? null;
  }

  async updateShareOptions(patch: Partial<Pick<StreamShareOptions, "resolution" | "fps">>) {
    const streams = this.streams;
    if (!streams || !this.snap.sharing) return;
    try {
      await streams.updateShareOptions(patch);
      const saved = streams.getShareOptions();
      if (saved) {
        try { localStorage.setItem("tiscord.stream.prefs.v1", JSON.stringify(saved)); } catch { /* ignore */ }
      }
    } catch (e) {
      this.set({ error: classifyScreenShareError(e).message });
    }
    this.refresh();
  }

  async applyCameraSettings(
    patch: Partial<Pick<Settings, "cameraDeviceId" | "cameraQuality" | "cameraFps" | "cameraBackground" | "cameraBackgroundColor">>,
  ) {
    const prev = getSettings();
    updateSettings(patch);
    const room = this.room;
    const lp = room?.localParticipant;
    if (!room || !lp || (!lp.isCameraEnabled && !this.activeCamera)) return;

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
      const cur = this.activeCamera;
      this.activeCamera = null;
      await disableCallCamera(lp, cur);
      const cfg = cameraConfigFromSettings(getSettings());
      const cam = await enableCallCamera(lp, cfg, (info) => {
        if (this.activeCamera === cam) this.activeCamera = null;
        if (this.room === room) {
          this.set({ error: info.message });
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
      if (this.room === room) this.set({ error: classifyCameraError(e).message });
    }
    this.refresh();
  }

  async toggleCamera() {
    if (this.snap.audioOnly) return;
    const room = this.room;
    const lp = room?.localParticipant;
    if (!room || !lp) return;
    try {
      if (lp.isCameraEnabled || this.activeCamera) {
        const cur = this.activeCamera;
        this.activeCamera = null;
        await disableCallCamera(lp, cur);
      } else {
        const cfg = cameraConfigFromSettings(getSettings());
        const cam = await enableCallCamera(lp, cfg, (info) => {
          if (this.activeCamera === cam) this.activeCamera = null;
          if (this.room === room) {
            this.set({ error: info.message });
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
      if (this.room === room) this.set({ error: classifyCameraError(e).message });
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
export const useUserVolume = (id: string) => useSyncExternalStore(voice.subscribe, () => voice.getUserVolume(id));
export const useVoice = () => useSyncExternalStore(voice.subscribe, voice.getSnapshot);
