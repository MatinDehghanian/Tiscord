// Synchronized client-side Music Player engine (Muse + JMusicBot + MusicBot architecture).
// Clock-syncs HTMLAudioElement to the server's authoritative `music.state` WebSocket broadcast,
// applies local per-user volume + mute, and supports Muse-style auto-ducking when peers speak.
import { useEffect, useSyncExternalStore } from "react";

import { api } from "./api";
import { on } from "./events";
import { getServer } from "./session";
import { useVoice, voice } from "./voice";

export type MusicSource = "youtube" | "ytmusic" | "soundcloud" | "spotify" | "url";
export type QueueMode = "linear" | "fair";
export type RepeatMode = "off" | "track" | "queue";
export type MusicRole = "admin" | "dj" | "member";

export interface MusicTrack {
  id: string;
  guild_id: string;
  position: number;
  title: string;
  artist: string;
  duration_ms: number;
  source: MusicSource;
  source_url: string;
  resolved_url?: string | null;
  resolved_query: string;
  thumbnail_url?: string | null;
  requested_by: string;
  requested_by_name: string;
  is_auto: number;
  status: "queued" | "resolving" | "ready" | "playing" | "error";
  error_message?: string | null;
  stream_url: string;
  created_at: number;
}

export interface ArtistProfile {
  id: string;
  name: string;
  subtitle: string;
  source: "ytmusic" | "soundcloud";
  thumbnail_url?: string | null;
}

export interface MusicTrackDraft {
  title: string;
  artist: string;
  duration_ms: number;
  source: MusicSource;
  source_url: string;
  resolved_query: string;
  thumbnail_url?: string | null;
}

export interface MusicPlaylistItem {
  id: string;
  playlist_id: string;
  position: number;
  title: string;
  artist: string;
  duration_ms: number;
  source: MusicSource;
  source_url: string;
  resolved_query: string;
  thumbnail_url?: string | null;
}

export interface MusicPlaylist {
  id: string;
  guild_id: string;
  name: string;
  description: string;
  source_url?: string | null;
  cover_url?: string | null;
  created_by: string;
  created_at: number;
  updated_at: number;
  item_count: number;
  items: MusicPlaylistItem[];
}

export interface MusicEngineStatus {
  engine: string;
  native_rust: boolean;
  youtube_innertube: boolean;
  youtube_cookie_configured?: boolean;
  soundcloud_v2: boolean;
  spotify_api_configured: boolean;
  invidious_fallbacks: number;
  piped_fallbacks: number;
  cache_dir: string;
  cache_limit_mb: number;
}

export interface MusicSettings {
  channel_id?: string | null;
  dj_role_id?: string | null;
  queue_mode: QueueMode;
  repeat_mode: RepeatMode;
  volume: number;
  max_queue_size: number;
  max_track_secs: number;
  vote_skip_ratio: number;
  auto_playlist_id?: string | null;
  auto_playlist_shuffle: boolean;
  auto_playlist_auto_skip: boolean;
}

export interface MusicPlayback {
  is_playing: boolean;
  position_ms: number;
  started_at_ms?: number | null;
  current_track_id?: string | null;
  current_track?: MusicTrack | null;
  vote_skips: string[];
  vote_skip_needed: number;
  listeners: number;
}

export interface MusicState {
  guild_id: string;
  server_time_ms: number;
  my_role?: MusicRole | null;
  settings: MusicSettings;
  playback: MusicPlayback;
  queue: MusicTrack[];
  playlists: MusicPlaylist[];
  engine: MusicEngineStatus;
}

export interface BuiltInApp {
  id: string;
  name: string;
  tagline: string;
  category: string;
  ui_mode: string;
  available: boolean;
  enabled: boolean;
  capabilities: string[];
  engine?: MusicEngineStatus;
}

export interface GuildBotCommand {
  id: string;
  name: string;
  description: string;
  options: unknown[];
}

export interface GuildBotInfo {
  id: string;
  username: string;
  bio?: string | null;
  avatar_updated_at?: number | null;
  commands: GuildBotCommand[];
}

export interface GuildAppsPayload {
  guild_id: string;
  is_encrypted: boolean;
  can_manage_server: boolean;
  can_manage_music: boolean;
  built_in_apps: BuiltInApp[];
  guild_bots: GuildBotInfo[];
}

export interface BotAccount {
  id: string;
  username: string;
  owner_id: string;
  avatar_updated_at?: number | null;
  bio?: string | null;
  created_at: number;
}

export const DUCK_THRESHOLD_MIN_DB = -60;
export const DUCK_THRESHOLD_MAX_DB = -15;
export const DUCK_THRESHOLD_DEFAULT_DB = -38;
const DUCK_HYSTERESIS_DB = 4;
const DUCK_ATTACK_MS = 280;
const DUCK_RELEASE_DELAY_MS = 3000;
const DUCK_FADE_MS = 500;
const DUCK_FADE_STEP_MS = 20;

export interface MusicClientSnapshot {
  guildId: string | null;
  state: MusicState | null;
  myRole: MusicRole;
  localVolume: number; // 0..100
  localMuted: boolean;
  autoDuck: boolean;
  duckThresholdDb: number; // -60..-15 dB
  ducking: boolean;
  listening: boolean;
  autoplayBlocked: boolean;
  currentPosMs: number;
  audioDurationMs: number;
  loading: boolean;
  error: string | null;
}

const PREF_KEY = "tiscord.music.local_prefs";

interface LocalMusicPrefs {
  localVolume: number;
  localMuted: boolean;
  autoDuck: boolean;
  duckThresholdDb: number;
  listening: boolean;
}

function clampDuckThresholdDb(db: number): number {
  return Math.max(DUCK_THRESHOLD_MIN_DB, Math.min(DUCK_THRESHOLD_MAX_DB, Math.round(db)));
}

function loadLocalPrefs(): LocalMusicPrefs {
  try {
    const raw = localStorage.getItem(PREF_KEY);
    if (raw) {
      const p = JSON.parse(raw) as Partial<LocalMusicPrefs>;
      return {
        localVolume: typeof p.localVolume === "number" ? Math.max(0, Math.min(100, p.localVolume)) : 75,
        localMuted: Boolean(p.localMuted),
        autoDuck: p.autoDuck !== false,
        duckThresholdDb:
          typeof p.duckThresholdDb === "number" && Number.isFinite(p.duckThresholdDb)
            ? clampDuckThresholdDb(p.duckThresholdDb)
            : DUCK_THRESHOLD_DEFAULT_DB,
        listening: p.listening !== false,
      };
    }
  } catch {
    /* ignore */
  }
  return {
    localVolume: 75,
    localMuted: false,
    autoDuck: true,
    duckThresholdDb: DUCK_THRESHOLD_DEFAULT_DB,
    listening: true,
  };
}

function saveLocalPrefs(p: LocalMusicPrefs) {
  try {
    localStorage.setItem(PREF_KEY, JSON.stringify({
      localVolume: p.localVolume,
      localMuted: p.localMuted,
      autoDuck: p.autoDuck,
      duckThresholdDb: p.duckThresholdDb,
      listening: p.listening,
    }));
  } catch {
    /* ignore */
  }
}

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0:00";
  const totalSec = Math.floor(ms / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function sourceLabel(source: MusicSource | string): string {
  switch (source) {
    case "ytmusic":
      return "YT Music";
    case "soundcloud":
      return "SoundCloud";
    case "spotify":
      return "Spotify → YT";
    case "url":
      return "Direct URL";
    default:
      return "YouTube";
  }
}

export function isLikelyUrl(q: string): boolean {
  const s = q.trim().toLowerCase();
  return s.startsWith("http://") || s.startsWith("https://") || s.startsWith("spotify:");
}

class MusicClient {
  private snap: MusicClientSnapshot;
  private listeners = new Set<() => void>();
  private audio: HTMLAudioElement | null = null;
  private unsubWs: (() => void) | null = null;
  private tickTimer: number | null = null;
  private duckAttackTimer: number | null = null;
  private duckReleaseTimer: number | null = null;
  private volumeFadeTimer: number | null = null;
  private activeTrackId: string | null = null;
  private serverOffsetMs = 0;

  constructor() {
    const prefs = loadLocalPrefs();
    this.snap = {
      guildId: null,
      state: null,
      myRole: "member",
      localVolume: prefs.localVolume,
      localMuted: prefs.localMuted,
      autoDuck: prefs.autoDuck,
      duckThresholdDb: prefs.duckThresholdDb,
      ducking: false,
      listening: prefs.listening,
      autoplayBlocked: false,
      currentPosMs: 0,
      audioDurationMs: 0,
      loading: false,
      error: null,
    };
  }

  private emit() {
    for (const fn of this.listeners) fn();
  }

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };

  getSnapshot = (): MusicClientSnapshot => this.snap;

  private ensureAudio(): HTMLAudioElement | null {
    if (typeof window === "undefined" || typeof Audio === "undefined") return null;
    if (!this.audio) {
      this.audio = new Audio();
      this.audio.preload = "auto";
      this.audio.crossOrigin = "anonymous";
      this.audio.addEventListener("ended", () => {
        const gid = this.snap.guildId;
        const tid = this.activeTrackId;
        if (!gid || !tid) return;
        if (this.snap.state?.playback.current_track_id !== tid) return;
        void api<MusicState>(`/guilds/${gid}/music/control`, "POST", {
          action: "ended",
          track_id: tid,
        })
          .then((st) => this.applyState(st))
          .catch(() => {});
      });
      const updateRealDur = () => {
        if (this.audio && Number.isFinite(this.audio.duration) && this.audio.duration > 0) {
          const ms = Math.round(this.audio.duration * 1000);
          if (Math.abs(ms - this.snap.audioDurationMs) > 500) {
            this.snap = { ...this.snap, audioDurationMs: ms };
            this.emit();
          }
        }
      };
      this.audio.addEventListener("loadedmetadata", updateRealDur);
      this.audio.addEventListener("durationchange", updateRealDur);
      this.audio.addEventListener("timeupdate", () => {
        if (this.audio && this.snap.state?.playback.is_playing && this.snap.state.playback.current_track?.status !== "error") {
          this.snap = { ...this.snap, currentPosMs: Math.round(this.audio.currentTime * 1000) };
          this.emit();
        }
      });
    }
    return this.audio;
  }

  private computeTargetVolume(): number {
    if (this.snap.localMuted || !this.snap.listening) return 0;
    const serverVol = (this.snap.state?.settings.volume ?? 80) / 100;
    const localVol = this.snap.localVolume / 100;
    const duckFactor = this.snap.ducking && this.snap.autoDuck ? 0.3 : 1;
    return Math.max(0, Math.min(1, serverVol * localVol * duckFactor));
  }

  private clearDuckAttackTimer() {
    if (this.duckAttackTimer !== null) {
      window.clearTimeout(this.duckAttackTimer);
      this.duckAttackTimer = null;
    }
  }

  private clearDuckReleaseTimer() {
    if (this.duckReleaseTimer !== null) {
      window.clearTimeout(this.duckReleaseTimer);
      this.duckReleaseTimer = null;
    }
  }

  private clearVolumeFadeTimer() {
    if (this.volumeFadeTimer !== null) {
      window.clearInterval(this.volumeFadeTimer);
      this.volumeFadeTimer = null;
    }
  }

  private applyVolume(fadeMs = 0) {
    if (!this.audio) return;
    const target = this.computeTargetVolume();
    this.clearVolumeFadeTimer();
    const start = this.audio.volume;
    if (fadeMs <= 0 || Math.abs(target - start) < 0.002) {
      this.audio.volume = target;
      return;
    }
    const startedAt = typeof performance !== "undefined" ? performance.now() : Date.now();
    this.volumeFadeTimer = window.setInterval(() => {
      if (!this.audio) {
        this.clearVolumeFadeTimer();
        return;
      }
      const nowMs = typeof performance !== "undefined" ? performance.now() : Date.now();
      const progress = Math.min(1, (nowMs - startedAt) / fadeMs);
      // Smoothstep easing avoids abrupt gain jumps at the start/end of the fade.
      const eased = progress * progress * (3 - 2 * progress);
      this.audio.volume = Math.max(0, Math.min(1, start + (target - start) * eased));
      if (progress >= 1) {
        this.audio.volume = target;
        this.clearVolumeFadeTimer();
      }
    }, DUCK_FADE_STEP_MS);
  }

  setSpeakingDuck(someoneSpeaking: boolean) {
    if (someoneSpeaking) {
      this.clearDuckReleaseTimer();
      if (this.snap.ducking) return;
      // Ignore very short sounds (clicks, coughs, brief bumps) under DUCK_ATTACK_MS.
      if (this.duckAttackTimer !== null) return;
      this.duckAttackTimer = window.setTimeout(() => {
        this.duckAttackTimer = null;
        if (this.snap.ducking) return;
        this.snap = { ...this.snap, ducking: true };
        this.applyVolume(DUCK_FADE_MS);
        this.emit();
      }, DUCK_ATTACK_MS);
      return;
    }
    this.clearDuckAttackTimer();
    if (!this.snap.ducking) {
      this.clearDuckReleaseTimer();
      return;
    }
    if (this.duckReleaseTimer !== null) return;
    this.duckReleaseTimer = window.setTimeout(() => {
      this.duckReleaseTimer = null;
      if (!this.snap.ducking) return;
      this.snap = { ...this.snap, ducking: false };
      this.applyVolume(DUCK_FADE_MS);
      this.emit();
    }, DUCK_RELEASE_DELAY_MS);
  }

  setDuckThresholdDb(db: number) {
    const next = clampDuckThresholdDb(db);
    if (this.snap.duckThresholdDb === next) return;
    this.snap = { ...this.snap, duckThresholdDb: next };
    saveLocalPrefs(this.snap);
    this.emit();
  }

  setLocalVolume(vol: number) {
    const v = Math.max(0, Math.min(100, Math.round(vol)));
    this.snap = { ...this.snap, localVolume: v, localMuted: v === 0 ? true : this.snap.localMuted };
    saveLocalPrefs(this.snap);
    this.applyVolume();
    this.emit();
  }

  toggleLocalMute() {
    this.snap = { ...this.snap, localMuted: !this.snap.localMuted };
    saveLocalPrefs(this.snap);
    this.applyVolume();
    this.emit();
  }

  toggleAutoDuck() {
    this.snap = { ...this.snap, autoDuck: !this.snap.autoDuck };
    saveLocalPrefs(this.snap);
    this.applyVolume(DUCK_FADE_MS);
    this.emit();
  }

  setListening(enabled: boolean) {
    this.snap = { ...this.snap, listening: enabled, autoplayBlocked: false };
    saveLocalPrefs(this.snap);
    if (!enabled) {
      this.audio?.pause();
    } else {
      this.syncAudioElement();
    }
    this.applyVolume();
    this.emit();
  }

  retryAutoplay() {
    this.snap = { ...this.snap, autoplayBlocked: false, listening: true };
    saveLocalPrefs(this.snap);
    this.syncAudioElement(true);
    this.emit();
  }

  attachGuild(guildId: string | null) {
    if (this.snap.guildId === guildId) return;
    if (this.unsubWs) {
      this.unsubWs();
      this.unsubWs = null;
    }
    if (this.tickTimer !== null) {
      window.clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
    this.clearVolumeFadeTimer();
    this.activeTrackId = null;
    if (this.audio) {
      this.audio.pause();
      this.audio.src = "";
    }
    this.snap = {
      ...this.snap,
      guildId,
      state: null,
      myRole: "member",
      currentPosMs: 0,
      error: null,
      loading: Boolean(guildId),
    };
    this.emit();
    if (!guildId) return;

    this.unsubWs = on("music.state", (data: MusicState) => {
      if (data && data.guild_id === guildId) {
        this.applyState(data);
      }
    });

    this.tickTimer = window.setInterval(() => {
      const st = this.snap.state;
      const track = st?.playback.current_track;
      // Never advance timer for missing, errored, or still-loading tracks.
      if (!st || !track || !st.playback.is_playing || !st.playback.started_at_ms || track.status === "error" || track.status === "resolving") return;
      const estimated = Math.max(0, Date.now() + this.serverOffsetMs - st.playback.started_at_ms);
      const dur = track.duration_ms > 0 ? track.duration_ms : this.snap.audioDurationMs;
      const clamped = dur > 0 ? Math.min(dur, estimated) : estimated;
      if (!this.audio || this.audio.paused) {
        this.snap = { ...this.snap, currentPosMs: Math.round(clamped) };
        this.emit();
      }
    }, 500);

    void this.refresh();
  }

  async refresh() {
    const gid = this.snap.guildId;
    if (!gid) return;
    this.snap = { ...this.snap, loading: true, error: null };
    this.emit();
    try {
      const st = await api<MusicState>(`/guilds/${gid}/music/state`);
      this.applyState(st);
      this.snap = { ...this.snap, loading: false };
      this.emit();
    } catch (e) {
      this.snap = {
        ...this.snap,
        loading: false,
        error: e instanceof Error ? e.message : "Could not load Music Player",
      };
      this.emit();
    }
  }

  applyState(next: MusicState) {
    if (next.guild_id !== this.snap.guildId) return;
    if (typeof next.server_time_ms === "number") {
      this.serverOffsetMs = next.server_time_ms - Date.now();
    }
    const myRole = next.my_role ?? this.snap.myRole;
    const prevTid = this.snap.state?.playback.current_track_id ?? null;
    const nextTrack = next.playback.current_track ?? null;
    const isErr = nextTrack?.status === "error";
    const trackChanged = prevTid !== (next.playback.current_track_id ?? null);
    this.snap = {
      ...this.snap,
      state: next,
      myRole,
      currentPosMs: isErr ? 0 : next.playback.position_ms ?? 0,
      audioDurationMs: trackChanged ? 0 : this.snap.audioDurationMs,
      error: null,
    };
    this.syncAudioElement();
    this.emit();
  }

  private syncAudioElement(forcePlay = false) {
    const st = this.snap.state;
    const track = st?.playback.current_track;
    const audio = this.ensureAudio();
    if (!audio) return;

    if (!track || !st?.playback.is_playing || !this.snap.listening || track.status === "error") {
      if (!audio.paused) audio.pause();
      if (!track || track.status === "error") {
        this.activeTrackId = null;
        audio.removeAttribute("src");
      }
      return;
    }

    const absUrl = track.stream_url.startsWith("http")
      ? track.stream_url
      : getServer() + track.stream_url;
    if (this.activeTrackId !== track.id) {
      this.activeTrackId = track.id;
      audio.src = absUrl;
      audio.load();
    }

    this.applyVolume();
    const expectedSec =
      (st.playback.started_at_ms
        ? Math.max(0, Date.now() + this.serverOffsetMs - st.playback.started_at_ms)
        : st.playback.position_ms) / 1000;

    if (Number.isFinite(audio.duration) && audio.duration > 0) {
      const clamped = Math.min(expectedSec, Math.max(0, audio.duration - 0.5));
      if (Math.abs(audio.currentTime - clamped) > 1.8) {
        try {
          audio.currentTime = clamped;
        } catch {
          /* ignore seek before metadata */
        }
      }
    }

    if (audio.paused || forcePlay) {
      void audio
        .play()
        .then(() => {
          if (this.snap.autoplayBlocked) {
            this.snap = { ...this.snap, autoplayBlocked: false };
            this.emit();
          }
        })
        .catch(() => {
          if (!this.snap.autoplayBlocked) {
            this.snap = { ...this.snap, autoplayBlocked: true };
            this.emit();
          }
        });
    }
  }
}

export const musicClient = new MusicClient();

export function useMusic(): MusicClientSnapshot {
  return useSyncExternalStore(musicClient.subscribe, musicClient.getSnapshot, musicClient.getSnapshot);
}

/** Hooks voice audio levels + speaking state into smart auto-ducking (attack debounce, dB threshold, 3s hold, 0.5s fade). */
export function useMusicDuckingSync() {
  const v = useVoice();
  const fallbackSpeaking = v.status === "connected" && v.peers.some((p) => !p.isLocal && p.speaking);
  const connected = v.status === "connected";
  useEffect(() => {
    if (!connected) {
      musicClient.setSpeakingDuck(false);
      return;
    }
    const evaluate = () => {
      const snap = musicClient.getSnapshot();
      const db = voice.getRemoteSpeechDb();
      if (db !== null) {
        const threshold = snap.ducking ? snap.duckThresholdDb - DUCK_HYSTERESIS_DB : snap.duckThresholdDb;
        musicClient.setSpeakingDuck(db >= threshold);
      } else {
        musicClient.setSpeakingDuck(fallbackSpeaking);
      }
    };
    evaluate();
    const id = window.setInterval(evaluate, 60);
    return () => window.clearInterval(id);
  }, [connected, fallbackSpeaking]);
}
