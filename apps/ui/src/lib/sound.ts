// Zero-asset synthesized notification & voice UI sounds (Web Audio API) + desktop alerts.
import { getSettings } from "./settings";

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

function tone(freq: number, startOffset: number, duration: number, gainPeak = 0.08, type: OscillatorType = "sine") {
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

export function playMessageSound() {
  if (!getSettings().soundsEnabled) return;
  tone(587.33, 0, 0.09, 0.07);
  tone(880, 0.07, 0.12, 0.06);
}

export function playVoiceJoinSound() {
  if (!getSettings().soundsEnabled) return;
  tone(523.25, 0, 0.08, 0.06);
  tone(659.25, 0.065, 0.08, 0.06);
  tone(783.99, 0.13, 0.13, 0.065);
}

export function playVoiceLeaveSound() {
  if (!getSettings().soundsEnabled) return;
  tone(659.25, 0, 0.08, 0.06);
  tone(440, 0.075, 0.13, 0.06);
}

export function playMuteSound(muted: boolean) {
  if (!getSettings().soundsEnabled) return;
  if (muted) {
    tone(420, 0, 0.06, 0.05);
    tone(310, 0.05, 0.08, 0.05);
  } else {
    tone(420, 0, 0.06, 0.05);
    tone(560, 0.05, 0.08, 0.05);
  }
}

let ringTimer: number | null = null;

export function startRingtone(kind: "incoming" | "outgoing") {
  stopRingtone();
  const pulse = () => {
    if (!getSettings().soundsEnabled) return;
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
  if (typeof Notification === "undefined") return false;
  if (Notification.permission === "granted") return true;
  if (Notification.permission === "denied") return false;
  try {
    return (await Notification.requestPermission()) === "granted";
  } catch {
    return false;
  }
}

export function notifyDesktop(title: string, body: string, onClick?: () => void) {
  if (!getSettings().desktopNotifications) return;
  if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
  if (!document.hidden && document.hasFocus()) return;
  try {
    const n = new Notification(title, { body: body.slice(0, 140), silent: true });
    n.onclick = () => {
      window.focus();
      onClick?.();
      n.close();
    };
  } catch {
    /* ignore */
  }
}
