import { defaults, type Bindings } from "./keybinds";
import { defaultPalette, type ThemeFont, type ThemePalette } from "./appearance";
import { useSyncExternalStore } from "react";

export type NoiseMode = "off" | "standard" | "strong" | "sonora";
export type GainMode = "off" | "built-in" | "sonora";
export type ThemeMode = "dark" | "light" | "custom";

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
  inputVolume: number; // 0..200 (%)
  outputVolume: number; // 0..100 (%)
  noiseSuppression: NoiseMode;
  echoCancellation: boolean;
  autoGainControl: GainMode;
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
  inputVolume: 100,
  outputVolume: 100,
  noiseSuppression: "strong",
  echoCancellation: true,
  autoGainControl: "built-in",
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
  try {
    if (!s) return {};
    const { autoGainControl, ...rest }: Partial<Omit<Settings, "autoGainControl">> & {
      autoGainControl?: GainMode | boolean;
    } = JSON.parse(s);
    if (typeof autoGainControl === "boolean") {
      return { ...rest, autoGainControl: autoGainControl ? "built-in" : "off" };
    }
    if (autoGainControl === "off" || autoGainControl === "built-in" || autoGainControl === "sonora") {
      return { ...rest, autoGainControl };
    }
    return rest;
  } catch { return {}; }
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
