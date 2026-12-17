// Desktop signed auto-updater bridge (Tauri 2 `tauri-plugin-updater`).
import { useSyncExternalStore } from "react";

import { isDesktop, tauri } from "./session";
import { getSettings } from "./settings";
import { toast } from "./toast";

export interface UpdateInfo {
  version: string;
  current_version: string;
  body: string | null;
  date: string | null;
}

export type UpdaterStatus = "idle" | "checking" | "available" | "up-to-date" | "downloading" | "error";

export interface UpdaterSnapshot {
  currentVersion: string | null;
  status: UpdaterStatus;
  available: UpdateInfo | null;
  downloaded: number;
  total: number | null;
  error: string | null;
  dismissed: boolean;
}

class DesktopUpdater {
  private snap: UpdaterSnapshot = {
    currentVersion: null,
    status: "idle",
    available: null,
    downloaded: 0,
    total: null,
    error: null,
    dismissed: false,
  };
  private listeners = new Set<() => void>();
  private started = false;

  subscribe = (l: () => void) => (this.listeners.add(l), () => this.listeners.delete(l));
  getSnapshot = () => this.snap;
  private set(patch: Partial<UpdaterSnapshot>) {
    this.snap = { ...this.snap, ...patch };
    this.listeners.forEach((l) => l());
  }

  start() {
    if (!isDesktop || this.started) return;
    this.started = true;
    const bridge = tauri();
    if (!bridge) return;

    void bridge.core
      .invoke<string>("updater_current_version")
      .then((v) => this.set({ currentVersion: v }))
      .catch(() => {});

    void bridge.event.listen("updater-progress", (e) => {
      const p = e.payload as { downloaded?: number; total?: number | null } | null;
      if (!p) return;
      this.set({ downloaded: p.downloaded ?? 0, total: p.total ?? null });
    });

    void bridge.event.listen("tray-check-updates", () => {
      void this.check(true);
    });

    if (getSettings().autoCheckUpdates) {
      window.setTimeout(() => void this.check(false), 4000);
    }
  }

  dismiss() {
    this.set({ dismissed: true });
  }

  resetChannel() {
    if (this.snap.status !== "checking" && this.snap.status !== "downloading") {
      this.set({ status: "idle", available: null, error: null });
    }
  }

  async check(interactive = true) {
    const bridge = tauri();
    if (!bridge) return;
    if (this.snap.status === "checking" || this.snap.status === "downloading") return;
    this.set({ status: "checking", error: null });
    try {
      const includePrerelease = getSettings().updateIncludePrerelease;
      const info = await bridge.core.invoke<UpdateInfo | null>("updater_check", {
        includePrerelease,
      });
      if (includePrerelease !== getSettings().updateIncludePrerelease) {
        this.set({ status: "idle", available: null });
        return;
      }
      if (info) {
        this.set({ status: "available", available: info, dismissed: false, error: null });
        if (interactive) toast(`Update available: v${info.version}`, "info");
      } else {
        this.set({ status: "up-to-date", available: null, error: null });
        if (interactive) toast("Tiscord is up to date", "info");
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      this.set({ status: "error", error: msg });
      if (interactive) toast(`Update check failed: ${msg}`, "error");
    }
  }

  async install() {
    const bridge = tauri();
    if (!bridge || this.snap.status !== "available" || !this.snap.available) return;
    this.set({ status: "downloading", downloaded: 0, total: null, error: null, dismissed: false });
    try {
      await bridge.core.invoke("updater_install");
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      this.set({ status: "error", error: msg });
      toast(`Update install failed: ${msg}`, "error");
    }
  }
}

export const desktopUpdater = new DesktopUpdater();
export const useUpdater = () => useSyncExternalStore(desktopUpdater.subscribe, desktopUpdater.getSnapshot);
