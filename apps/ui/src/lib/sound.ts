// Authentic Stoat (AGPL-3.0) audio assets for notifications, Poke, calls, voice UI, and screen sharing,
// plus custom/built-in Soundboard playback and desktop alerts.
import { soundUrl } from "./api";
import { tauri } from "./session";
import { getSettings, defaultDesktopAlerts, type AlertKind, type DesktopKind } from "./settings";

export type StoatSoundName =
  | "message"
  | "inbound"
  | "outbound"
  | "call_join"
  | "call_leave"
  | "user_join_voice"
  | "user_leave_voice"
  | "mute"
  | "unmute"
  | "deafen"
  | "undeafen"
  | "stream_start"
  | "stream_end";

const MP3_AVAILABLE = new Set<StoatSoundName>([
  "message",
  "inbound",
  "outbound",
  "call_join",
  "call_leave",
]);

let oggSupported: boolean | null = null;
function supportsOggVorbis(): boolean {
  if (oggSupported !== null) return oggSupported;
  if (typeof Audio === "undefined") return true;
  try {
    const probe = new Audio();
    const result = probe.canPlayType?.('audio/ogg; codecs="vorbis"') ?? "";
    oggSupported = result === "probably" || result === "maybe";
  } catch {
    oggSupported = true;
  }
  return oggSupported;
}

export function stoatSoundUrl(name: StoatSoundName): string {
  const ext = !supportsOggVorbis() && MP3_AVAILABLE.has(name) ? "mp3" : "ogg";
  return `/sounds/${name}.${ext}`;
}

let dndActive = false;

export function setDndMode(dnd: boolean) {
  dndActive = dnd;
}

function audible(kind: AlertKind) {
  const s = getSettings();
  return !dndActive && s.soundsEnabled && s.alertVolume > 0 && s.soundAlerts[kind] !== false;
}

const audioCache = new Map<string, HTMLAudioElement>();

function playAsset(name: StoatSoundName, volumeGain = 1): HTMLAudioElement | null {
  if (typeof Audio === "undefined") return null;
  const scale = Math.min(1, Math.max(0, (getSettings().alertVolume / 100) * volumeGain));
  if (scale <= 0) return null;
  const url = stoatSoundUrl(name);
  try {
    let base = audioCache.get(url);
    if (!base) {
      base = new Audio(url);
      base.preload = "auto";
      audioCache.set(url, base);
    }
    const el = typeof base.cloneNode === "function" ? (base.cloneNode(true) as HTMLAudioElement) : new Audio(url);
    el.src = url;
    el.volume = scale;
    const p = el.play();
    if (p && typeof p.catch === "function") void p.catch(() => {});
    return el;
  } catch {
    return null;
  }
}

export function playMessageSound(kind: AlertKind = "dm") {
  if (!audible(kind)) return;
  playAsset("message");
}

export function previewAlert(kind: "dm" | "join" | "leave" | "mute" | "deafen" | "stream") {
  switch (kind) {
    case "join":
      playAsset("call_join");
      break;
    case "leave":
      playAsset("call_leave");
      break;
    case "mute":
      playAsset("mute");
      break;
    case "deafen":
      playAsset("deafen");
      break;
    case "stream":
      playAsset("stream_start");
      break;
    case "dm":
    default:
      playAsset("message");
      break;
  }
}

export function playPokeSound() {
  if (!audible("poke")) return;
  playAsset("inbound", 1);
}

export function playStreamSound(kind: "start" | "end" = "start") {
  if (!audible("stream")) return;
  playAsset(kind === "end" ? "stream_end" : "stream_start");
}

export function playStreamViewerSound(kind: "join" | "leave") {
  if (!audible("stream")) return;
  // Subtle Stoat join/leave cue when someone enters or exits your stream (Discord-style).
  playAsset(kind === "join" ? "user_join_voice" : "user_leave_voice", kind === "join" ? 0.68 : 0.62);
}

export function playVoiceJoinSound(peer = false) {
  if (!audible(peer ? "join" : "connection")) return;
  playAsset(peer ? "user_join_voice" : "call_join");
}

export function playVoiceLeaveSound(peer = false) {
  if (!audible(peer ? "leave" : "connection")) return;
  playAsset(peer ? "user_leave_voice" : "call_leave");
}

export function playMuteSound(muted: boolean) {
  if (!audible("mute")) return;
  playAsset(muted ? "mute" : "unmute");
}

export function playDeafenSound(deafened: boolean) {
  if (!audible("mute")) return;
  playAsset(deafened ? "deafen" : "undeafen");
}

// ---------- Soundboard (custom uploaded clips + fallback built-in pads) ----------

let ctx: AudioContext | null = null;
function audio(): AudioContext | null {
  if (typeof window === "undefined") return null;
  try {
    if (!ctx) {
      const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return null;
      ctx = new Ctor();
    }
    if (ctx.state === "suspended") void ctx.resume();
    return ctx;
  } catch {
    return null;
  }
}

function rawTone(freq: number, startOffset: number, duration: number, gainPeak = 0.08, type: OscillatorType = "sine") {
  const c = audio();
  if (!c) return;
  const now = c.currentTime + startOffset;
  const osc = c.createOscillator();
  const gain = c.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, now);
  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.exponentialRampToValueAtTime(gainPeak, now + 0.012);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
  osc.connect(gain);
  gain.connect(c.destination);
  osc.start(now);
  osc.stop(now + duration + 0.02);
}

export function playSoundboardClip(soundId: string, builtin: boolean) {
  const vol = Math.min(1, Math.max(0.05, getSettings().outputVolume / 100));
  if (!builtin) {
    try {
      const a = new Audio(soundUrl(soundId));
      a.volume = vol;
      void a.play().catch(() => {});
    } catch {
      /* ignore */
    }
    return;
  }
  const tone = rawTone; // Soundboard uses voice output volume.
  const g = 0.12 * vol;
  switch (soundId) {
    case "builtin:airhorn":
      for (const off of [0, 0.13, 0.26]) {
        tone(466.16, off, 0.11, g, "sawtooth");
        tone(587.33, off, 0.11, g * 0.8, "sawtooth");
      }
      tone(466.16, 0.4, 0.42, g, "sawtooth");
      tone(587.33, 0.4, 0.42, g * 0.85, "sawtooth");
      break;
    case "builtin:rimshot":
      tone(190, 0, 0.07, g, "triangle");
      tone(145, 0.11, 0.08, g, "triangle");
      tone(1180, 0.22, 0.24, g * 0.55, "square");
      break;
    case "builtin:ding":
      playAsset("message", vol);
      break;
    case "builtin:fanfare":
      playAsset("stream_start", vol);
      break;
    case "builtin:trombone":
      playAsset("stream_end", vol);
      break;
    case "builtin:applause":
    default:
      playAsset("call_join", vol);
      break;
  }
}

let ringTimer: number | null = null;
let ringAudio: HTMLAudioElement | null = null;

export function startRingtone(kind: "incoming" | "outgoing") {
  stopRingtone();
  const asset: StoatSoundName = kind === "incoming" ? "inbound" : "outbound";
  const pulse = () => {
    if (!audible("call")) return;
    if (ringAudio) {
      try {
        ringAudio.pause();
        ringAudio.currentTime = 0;
      } catch {
        /* ignore */
      }
    }
    ringAudio = playAsset(asset);
  };
  pulse();
  ringTimer = window.setInterval(pulse, kind === "incoming" ? 2400 : 2800);
}

export function stopRingtone() {
  if (ringTimer !== null) {
    window.clearInterval(ringTimer);
    ringTimer = null;
  }
  if (ringAudio) {
    try {
      ringAudio.pause();
      ringAudio.currentTime = 0;
    } catch {
      /* ignore */
    }
    ringAudio = null;
  }
}

export async function requestNotificationPermission(): Promise<boolean> {
  const bridge = tauri();
  if (bridge) {
    try {
      return await bridge.core.invoke<boolean>("plugin:notification|is_permission_granted") ||
        await bridge.core.invoke<string>("plugin:notification|request_permission") === "granted";
    } catch { return false; }
  }
  if (typeof Notification === "undefined") return false;
  if (Notification.permission === "granted") return true;
  if (Notification.permission === "denied") return false;
  try {
    return (await Notification.requestPermission()) === "granted";
  } catch {
    return false;
  }
}

export function notifyDesktop(title: string, body: string, onClick?: () => void, kind: DesktopKind = "dm", scopeEnabled = false) {
  const s = getSettings();
  if (!scopeEnabled && (s.desktopAlerts[kind] ?? defaultDesktopAlerts[kind]) === false) return;
  if (s.hidePreviews) {
    title = "Tiscord";
    body = "New notification";
  }
  if (dndActive || !s.desktopNotifications || (!document.hidden && document.hasFocus())) return;
  void showNotification(title, body, onClick).catch(() => {});
  const bridge = tauri();
  if (bridge) {
    void bridge.core.invoke("window_request_attention", { critical: kind === "call" || kind === "mention" }).catch(() => {});
  }
}

export function syncUnreadTitleAndBadge(totalUnread: number) {
  const count = Math.max(0, Math.floor(totalUnread));
  if (typeof document !== "undefined") {
    document.title = count > 0 ? `(${count}) Tiscord` : "Tiscord";
  }
  const bridge = tauri();
  if (bridge) {
    void bridge.core.invoke("window_set_badge_count", { count }).catch(() => {});
  }
}

export async function showNotification(title: string, body: string, onClick?: () => void) {
  const options = { title: title.slice(0, 100), body: body.slice(0, 140), silent: true };
  const bridge = tauri();
  if (bridge) return bridge.core.invoke<void>("plugin:notification|notify", { options });
  if (typeof Notification === "undefined" || Notification.permission !== "granted") {
    throw new Error("Allow notifications in your browser settings first");
  }
  const n = new Notification(options.title, options);
  n.onclick = () => {
    window.focus();
    onClick?.();
    n.close();
  };
}
