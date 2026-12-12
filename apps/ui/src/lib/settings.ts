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
const listeners = new Set<() => void>();

function safeParse(s: string | null): Partial<Settings> {
  try { return s ? JSON.parse(s) : {}; } catch { return {}; }
}

export const getSettings = () => current;
export function updateSettings(patch: Partial<Settings>) {
  current = { ...current, ...patch };
  localStorage.setItem(KEY, JSON.stringify(current));
  listeners.forEach((l) => l());
}
export const subscribeSettings = (l: () => void) => (listeners.add(l), () => listeners.delete(l));
export const useSettings = () => useSyncExternalStore(subscribeSettings, getSettings);
