// Zero-asset synthesized notification, Poke, voice UI, and Soundboard sounds (Web Audio API) + desktop alerts.
import { soundUrl } from "./api";
import { tauri } from "./session";
import { getSettings, defaultDesktopAlerts, type AlertKind, type DesktopKind } from "./settings";

let ctx: AudioContext | null = null;
let dndActive = false;

export function setDndMode(dnd: boolean) {
  dndActive = dnd;
}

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

function tone(freq: number, start: number, duration: number, peak: number, type: OscillatorType = "sine") {
  const scale = getSettings().alertVolume / 100;
  if (scale > 0) rawTone(freq, start, duration, peak * scale, type);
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

function audible(kind: AlertKind) {
  const s = getSettings();
  return !dndActive && s.soundsEnabled && s.alertVolume > 0 && s.soundAlerts[kind] !== false;
}

export function playMessageSound(kind: AlertKind = "dm") {
  if (!audible(kind)) return;
  previewAlert("dm");
}

export function previewAlert(kind: "dm" | "join" | "leave") {
  if (kind === "join") {
    tone(523.25, 0, 0.08, 0.06);
    tone(659.25, 0.065, 0.08, 0.06);
    tone(783.99, 0.13, 0.13, 0.065);
  } else if (kind === "leave") {
    tone(659.25, 0, 0.08, 0.06);
    tone(440, 0.075, 0.13, 0.06);
  } else {
    tone(587.33, 0, 0.09, 0.07);
    tone(880, 0.07, 0.12, 0.06);
  }
}

export function playPokeSound() {
  if (!audible("poke")) return;
  // Classic TeamSpeak-inspired triple attention chime
  tone(783.99, 0, 0.09, 0.1, "triangle");
  tone(1046.5, 0.1, 0.09, 0.1, "triangle");
  tone(1318.5, 0.2, 0.18, 0.11, "triangle");
}

export function playStreamSound() {
  if (!audible("stream")) return;
  tone(659, 0, 0.11, 0.06);
  tone(988, 0.09, 0.16, 0.06);
}

export function playVoiceJoinSound(peer = false) {
  if (audible(peer ? "join" : "connection")) previewAlert("join");
}

export function playVoiceLeaveSound(peer = false) {
  if (audible(peer ? "leave" : "connection")) previewAlert("leave");
}

export function playMuteSound(muted: boolean) {
  if (!audible("mute")) return;
  if (muted) {
    tone(420, 0, 0.06, 0.05);
    tone(310, 0.05, 0.08, 0.05);
  } else {
    tone(420, 0, 0.06, 0.05);
    tone(560, 0.05, 0.08, 0.05);
  }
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
      tone(1046.5, 0, 0.35, g, "sine");
      tone(2093, 0, 0.22, g * 0.4, "sine");
      break;
    case "builtin:fanfare":
      tone(523.25, 0, 0.11, g, "triangle");
      tone(659.25, 0.11, 0.11, g, "triangle");
      tone(783.99, 0.22, 0.11, g, "triangle");
      tone(1046.5, 0.34, 0.38, g * 1.1, "triangle");
      break;
    case "builtin:trombone":
      tone(311.13, 0, 0.24, g, "sawtooth");
      tone(293.66, 0.25, 0.24, g, "sawtooth");
      tone(277.18, 0.5, 0.24, g, "sawtooth");
      tone(261.63, 0.75, 0.52, g * 0.9, "sawtooth");
      break;
    case "builtin:applause":
    default:
      tone(659.25, 0, 0.09, g * 0.8, "sine");
      tone(880, 0.06, 0.09, g * 0.8, "sine");
      tone(1174.66, 0.12, 0.12, g * 0.8, "sine");
      tone(1567.98, 0.19, 0.22, g * 0.85, "sine");
      break;
  }
}

let ringTimer: number | null = null;

export function startRingtone(kind: "incoming" | "outgoing") {
  stopRingtone();
  const pulse = () => {
    if (!audible("call")) return;
    if (kind === "incoming") {
      tone(659.25, 0, 0.14, 0.065);
      tone(783.99, 0.16, 0.14, 0.065);
      tone(987.77, 0.32, 0.22, 0.07);
    } else {
      tone(440, 0, 0.25, 0.045);
      tone(480, 0, 0.25, 0.035);
    }
  };
  pulse();
  ringTimer = window.setInterval(pulse, kind === "incoming" ? 2100 : 2600);
}

export function stopRingtone() {
  if (ringTimer !== null) {
    window.clearInterval(ringTimer);
    ringTimer = null;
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
