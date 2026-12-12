// Server-driven game catalog + desktop process detection & rich presence updates.
import { useSyncExternalStore } from "react";

import { api, type GameActivity, type GameInfo } from "./api";
import { broadcastAllNodes, onAnyNode, sendToNode } from "./events";
import { isDesktop, tauri } from "./session";
import { getSettings, subscribeSettings } from "./settings";

export interface ActivitySnapshot {
  catalog: GameInfo[];
  detected: GameInfo | null;
  current: GameActivity | null;
}

class ActivityTracker {
  private snap: ActivitySnapshot = { catalog: [], detected: null, current: null };
  private listeners = new Set<() => void>();
  private exeMap = new Map<string, GameInfo>();
  private lastSentGameId: string | null | undefined = undefined;
  private pollTimer: number | null = null;
  private running = false;
  private revision = 0;

  constructor() {
    subscribeSettings(previous => {
      const current = getSettings();
      if (previous.gameDetectionEnabled !== current.gameDetectionEnabled || previous.manualGameId !== current.manualGameId) {
        void this.syncNow();
      }
    });
    onAnyNode("open", (_d, nodeId) => {
      if (this.running && this.lastSentGameId !== undefined) {
        sendToNode(nodeId, "activity.update", { game_id: this.lastSentGameId });
      }
    });
  }

  subscribe = (l: () => void) => (this.listeners.add(l), () => this.listeners.delete(l));
  getSnapshot = () => this.snap;
  private set(patch: Partial<ActivitySnapshot>) {
    this.snap = { ...this.snap, ...patch };
    this.listeners.forEach((l) => l());
  }

  async start() {
    if (this.running) return;
    this.running = true;
    const revision = ++this.revision;
    try {
      const catalog = await api<GameInfo[]>("/games");
      if (!this.running || revision !== this.revision) return;
      this.exeMap.clear();
      for (const g of catalog) {
        for (const exe of g.exe_names) {
          this.exeMap.set(exe.toLowerCase(), g);
        }
      }
      this.set({ catalog });
    } catch {
      /* server might not support /games yet */
    }
    if (!this.running || revision !== this.revision) return;
    await this.syncNow();
    if (!this.running) return;
    if (isDesktop && this.pollTimer === null) {
      this.pollTimer = window.setInterval(() => void this.syncNow(), 8000);
    }
  }

  stop() {
    this.running = false;
    this.revision++;
    if (this.pollTimer !== null) {
      window.clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    this.lastSentGameId = undefined;
    this.set({ detected: null, current: null });
  }

  async syncNow() {
    if (!this.running) return;
    const revision = this.revision;
    const s = getSettings();
    let detected: GameInfo | null = null;

    if (s.gameDetectionEnabled && isDesktop && this.exeMap.size > 0) {
      try {
        const procs = await tauri()?.core.invoke<string[]>("list_running_processes");
        if (procs) {
          // Prefer actual games over dev tools (e.g. VS Code) when both are open.
          let devFallback: GameInfo | null = null;
          for (const p of procs) {
            const match = this.exeMap.get(p.toLowerCase());
            if (!match) continue;
            if (match.category === "Dev") {
              devFallback = match;
            } else {
              detected = match;
              break;
            }
          }
          if (!detected && devFallback) detected = devFallback;
        }
      } catch {
        /* ignore */
      }
    }

    const latest = getSettings();
    if (revision !== this.revision || latest.gameDetectionEnabled !== s.gameDetectionEnabled ||
        latest.manualGameId !== s.manualGameId) return;
    const manual = s.manualGameId ? this.snap.catalog.find((g) => g.id === s.manualGameId) ?? null : null;
    const chosen = s.gameDetectionEnabled ? (detected ?? manual) : null;
    const nextId = chosen?.id ?? null;

    const current: GameActivity | null = chosen
      ? this.snap.current?.game_id === chosen.id
        ? this.snap.current
        : { game_id: chosen.id, name: chosen.name, started_at: Math.floor(Date.now() / 1000) }
      : null;

    this.set({ detected, current });

    if (nextId !== this.lastSentGameId) {
      this.lastSentGameId = nextId;
      broadcastAllNodes("activity.update", { game_id: nextId });
    }
  }
}

export const activityTracker = new ActivityTracker();
export const useActivity = () => useSyncExternalStore(activityTracker.subscribe, activityTracker.getSnapshot);

export function formatElapsed(startedAtSec: number, nowMs = Date.now()): string {
  const total = Math.max(0, Math.floor(nowMs / 1000) - startedAtSec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}
