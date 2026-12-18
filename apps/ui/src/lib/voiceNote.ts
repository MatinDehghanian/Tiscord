// C07: Voice note metadata persistence and waveform playback sync at 1x, 1.5x, and 2x.

export type VoicePlaybackSpeed = 1 | 1.5 | 2;

export interface VoiceNoteMeta {
  id: string;
  durationSec: number;
  peaks: number[];
}

const STORAGE_KEY = "tiscord.voicenotes.v1";

export function saveVoiceNoteMeta(meta: VoiceNoteMeta): void {
  if (typeof localStorage === "undefined") return;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const map = raw ? (JSON.parse(raw) as Record<string, VoiceNoteMeta>) : {};
    map[meta.id] = meta;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
  } catch { /* ignore */ }
}

export function loadVoiceNoteMeta(id: string): VoiceNoteMeta | null {
  if (typeof localStorage === "undefined") return null;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const map = JSON.parse(raw) as Record<string, VoiceNoteMeta>;
    return map[id] ?? null;
  } catch {
    return null;
  }
}

export function waveformProgress(currentTimeSec: number, durationSec: number, speed: VoicePlaybackSpeed): {
  ratio: number;
  remainingWallSec: number;
} {
  if (durationSec <= 0) return { ratio: 0, remainingWallSec: 0 };
  const clamped = Math.max(0, Math.min(durationSec, currentTimeSec));
  return {
    ratio: clamped / durationSec,
    remainingWallSec: (durationSec - clamped) / speed,
  };
}
