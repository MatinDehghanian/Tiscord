import { useSyncExternalStore } from "react";

export type NoiseMode = "off" | "standard" | "strong";
export type ThemeMode = "dark" | "light";

export interface Settings {
  theme: ThemeMode;
  inputDeviceId: string;
  outputDeviceId: string;
  inputVolume: number; // 0..200 (%)
  outputVolume: number; // 0..100 (%)
  noiseSuppression: NoiseMode; // standard = browser DSP, strong = RNNoise
  echoCancellation: boolean;
  autoGainControl: boolean;
  /** Voice gate: mic is silent below this level. 0 = off. */
  sensitivity: number; // 0..100
  pttEnabled: boolean;
  pttKey: string; // KeyboardEvent.code
  soundsEnabled: boolean;
  desktopNotifications: boolean;
  gameDetectionEnabled: boolean;
  manualGameId: string | null;
  autoCheckUpdates: boolean;
  updateIncludePrerelease: boolean;
}

const DEFAULTS: Settings = {
  theme: "dark",
  inputDeviceId: "default",
  outputDeviceId: "default",
  inputVolume: 100,
  outputVolume: 100,
  noiseSuppression: "strong",
  echoCancellation: true,
  autoGainControl: true,
  sensitivity: 0,
  pttEnabled: false,
  pttKey: "KeyV",
  soundsEnabled: true,
  desktopNotifications: false,
  gameDetectionEnabled: true,
  manualGameId: null,
  autoCheckUpdates: true,
  updateIncludePrerelease: true,
};

const KEY = "tiscord.settings";
let current: Settings = { ...DEFAULTS, ...safeParse(localStorage.getItem(KEY)) };
type Listener = (previous: Settings) => void;
const listeners = new Set<Listener>();
let pendingSave: ReturnType<typeof setTimeout> | undefined;
function save() {
  clearTimeout(pendingSave);
  pendingSave = undefined;
  try { localStorage.setItem(KEY, JSON.stringify(current)); } catch { /* storage unavailable */ }
}
window.addEventListener("pagehide", () => { if (pendingSave) save(); });

function safeParse(s: string | null): Partial<Settings> {
  try { return s ? JSON.parse(s) : {}; } catch { return {}; }
}

export const getSettings = () => current;
export function updateSettings(patch: Partial<Settings>) {
  const keys = Object.keys(patch) as (keyof Settings)[];
  const previous = current;
  if (!keys.some(key => previous[key] !== patch[key])) return;
  current = { ...previous, ...patch };
  if (keys.every(key => key === "inputVolume" || key === "outputVolume" || key === "sensitivity")) {
    clearTimeout(pendingSave);
    pendingSave = setTimeout(save, 180);
  } else save();
  listeners.forEach(l => l(previous));
}
export const subscribeSettings = (l: Listener) => (listeners.add(l), () => listeners.delete(l));
export const useTheme = () => useSyncExternalStore(subscribeSettings, () => current.theme);
export const useSettings = () => useSyncExternalStore(subscribeSettings, getSettings);
