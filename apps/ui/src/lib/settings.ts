import { defaults, type Bindings } from "./keybinds";
import { defaultPalette, type ThemeFont, type ThemePalette } from "./appearance";
import { useSyncExternalStore } from "react";

export type NoiseMode = "off" | "standard" | "strong" | "sonora";
export type AudioEffectMode = "off" | "built-in" | "sonora";
export type ThemeMode = "dark" | "light" | "custom";
export type CameraQuality = "480p" | "720p" | "1080p";
export type CameraBackgroundMode = "none" | "blur" | "virtual";

export const alertLabels = {
  dm: "Direct messages", group: "Group messages", mention: "Mentions",
  channel: "Channel messages", friend: "Friend requests", call: "Calls", poke: "Pokes",
  join: "Someone joins voice", leave: "Someone leaves voice", stream: "Screen shares",
  connection: "Your voice connection", mute: "Mute and unmute",
};
export type AlertKind = keyof typeof alertLabels;
export type DesktopKind = Exclude<AlertKind, "connection" | "mute">;
export const defaultDesktopAlerts: Partial<Record<DesktopKind, boolean>> = {
  channel: false, join: false, leave: false, stream: false,
};

export interface Settings {
  theme: ThemeMode;
  palette: ThemePalette;
  font: ThemeFont;
  avatarRadius: number;
  inputDeviceId: string;
  outputDeviceId: string;
  cameraDeviceId: string;
  cameraQuality: CameraQuality;
  cameraFps: 15 | 30;
  cameraBackground: CameraBackgroundMode;
  cameraBackgroundColor: string;
  inputVolume: number; // 0..200 (%)
  outputVolume: number; // 0..100 (%)
  noiseSuppression: NoiseMode;
  echoCancellation: AudioEffectMode;
  autoGainControl: AudioEffectMode;
  /** Voice gate: mic is silent below this level. 0 = off. */
  sensitivity: number; // 0..100
  pttEnabled: boolean;
  pttKey: string;
  hotkeys: Bindings;
  soundsEnabled: boolean;
  alertVolume: number;
  soundAlerts: Partial<Record<AlertKind, boolean>>;
  desktopAlerts: Partial<Record<DesktopKind, boolean>>;
  hidePreviews: boolean;
  desktopNotifications: boolean;
  gameDetectionEnabled: boolean;
  manualGameId: string | null;
  autoCheckUpdates: boolean;
  updateIncludePrerelease: boolean;
}

const DEFAULTS: Settings = {
  theme: "dark",
  palette: defaultPalette,
  font: "default",
  avatarRadius: 50,
  inputDeviceId: "default",
  outputDeviceId: "default",
  cameraDeviceId: "default",
  cameraQuality: "720p",
  cameraFps: 30,
  cameraBackground: "none",
  cameraBackgroundColor: "#1e293b",
  inputVolume: 100,
  outputVolume: 100,
  noiseSuppression: "strong",
  echoCancellation: "built-in",
  autoGainControl: "sonora",
  sensitivity: 0,
  pttEnabled: false,
  pttKey: "KeyV",
  hotkeys: defaults,
  soundsEnabled: true,
  alertVolume: 100,
  soundAlerts: {},
  desktopAlerts: defaultDesktopAlerts,
  hidePreviews: false,
  desktopNotifications: false,
  gameDetectionEnabled: true,
  manualGameId: null,
  autoCheckUpdates: true,
  updateIncludePrerelease: false,
};

const KEY = "tiscord.settings";
let current: Settings = { ...DEFAULTS, ...safeParse(localStorage.getItem(KEY)) };
type Listener = (previous: Settings) => void;
const listeners = new Set<Listener>();
let pendingSave: ReturnType<typeof setTimeout> | undefined;
function save() {
  clearTimeout(pendingSave);
  pendingSave = undefined;
  try { localStorage.setItem(KEY, JSON.stringify({ ...current, devUpdatesConfirmed: current.updateIncludePrerelease })); } catch { /* storage unavailable */ }
}
window.addEventListener("pagehide", () => { if (pendingSave) save(); });

function safeParse(s: string | null): Partial<Settings> {
  try {
    if (!s) return {};
    const { autoGainControl, echoCancellation, devUpdatesConfirmed, ...rest } = JSON.parse(s);
    return {
      ...rest,
      // Older versions saved true by default, without an explicit opt-in.
      updateIncludePrerelease: devUpdatesConfirmed === true && rest.updateIncludePrerelease === true,
      autoGainControl: audioEffectMode(autoGainControl) ?? DEFAULTS.autoGainControl,
      echoCancellation: audioEffectMode(echoCancellation) ?? DEFAULTS.echoCancellation,
    };
  } catch { return {}; }
}

function audioEffectMode(value: unknown): AudioEffectMode | undefined {
  if (typeof value === "boolean") return value ? "built-in" : "off";
  if (value === "off" || value === "built-in" || value === "sonora") return value;
}

export const getSettings = () => current;
export function updateSettings(patch: Partial<Settings>) {
  const keys = Object.keys(patch) as (keyof Settings)[];
  const previous = current;
  if (!keys.some(key => previous[key] !== patch[key])) return;
  current = { ...previous, ...patch };
  if (keys.every(key => key === "alertVolume" || key === "inputVolume" || key === "outputVolume" || key === "sensitivity")) {
    clearTimeout(pendingSave);
    pendingSave = setTimeout(save, 180);
  } else save();
  listeners.forEach(l => l(previous));
}
export const subscribeSettings = (l: Listener) => (listeners.add(l), () => listeners.delete(l));
export const useHotkeys = () => useSyncExternalStore(subscribeSettings, () => current.hotkeys);
export const useTheme = () => useSyncExternalStore(subscribeSettings, () => current.theme);
export const useSettings = () => useSyncExternalStore(subscribeSettings, getSettings);
