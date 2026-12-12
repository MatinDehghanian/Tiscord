// "Ask to Remote Desktop" client. The server enforces Close Friends + consent + token scope;
// this file drives the sessions (LiveKit room, screen share, input channel).
import { Room, RoomEvent, Track } from "livekit-client";
import { useSyncExternalStore } from "react";

import { api, nodeApi, type RemoteToken } from "./api";
import { onAnyNode } from "./events";
import { nodeManager } from "./nodes";
import { tauri } from "./session";

export interface Incoming { id: string; from: string; from_id: string; nodeId?: string }
export interface Active {
  id: string;
  role: "host" | "controller";
  mode: "view" | "control";
  peerName: string;
  peerId: string;
  nodeId?: string;
  video?: Track;
}
export interface RemoteSnapshot {
  incoming: Incoming | null;
  outgoing: { id: string; name: string; nodeId?: string } | null;
  active: Active | null;
  notice: string | null;
}

class RemoteEngine {
  private snap: RemoteSnapshot = { incoming: null, outgoing: null, active: null, notice: null };
  private incomingQueue: Incoming[] = [];
  private listeners = new Set<() => void>();
  private room: Room | null = null;

  constructor() {
    onAnyNode("remote.request", (d: Incoming, nodeId: string) => {
      const inc: Incoming = { ...d, nodeId };
      if (!this.snap.incoming) {
        this.set({ incoming: inc });
      } else if (this.snap.incoming.id !== inc.id && !this.incomingQueue.some((q) => q.id === inc.id)) {
        this.incomingQueue.push(inc);
      }
    });
    onAnyNode("remote.accepted", (d: { id: string; mode: "view" | "control" }, nodeId: string) => {
      const out = this.snap.outgoing;
      if (out?.id === d.id) void this.start(d.id, "controller", out.name, "", out.nodeId ?? nodeId);
    });
    onAnyNode("remote.denied", () => this.set({ outgoing: null, notice: "Your remote request was declined" }));
    onAnyNode("remote.ended", (d: { id: string }) => {
      this.incomingQueue = this.incomingQueue.filter((q) => q.id !== d.id);
      if (this.snap.incoming?.id === d.id) {
        this.set({ incoming: this.incomingQueue.shift() ?? null });
      }
      if (this.snap.active?.id === d.id || this.snap.outgoing?.id === d.id) void this.teardown("The remote session ended");
    });
    // Panic hotkey from the desktop shell
    void tauri()?.event.listen("remote-revoked", () => void this.end());
  }

  private remoteApi<T = unknown>(nodeId: string | undefined, path: string, method = "GET", body?: unknown): Promise<T> {
    return nodeId ? nodeApi<T>(nodeId, path, method, body) : api<T>(path, method, body);
  }

  subscribe = (l: () => void) => (this.listeners.add(l), () => this.listeners.delete(l));
  getSnapshot = () => this.snap;
  private set(p: Partial<RemoteSnapshot>) {
    this.snap = { ...this.snap, ...p };
    this.listeners.forEach((l) => l());
  }
  dismissNotice() {
    this.set({ notice: null });
  }

  async request(hostId: string, name: string, nodeId?: string) {
    const targetNodeId = nodeId ?? nodeManager.getActiveNodeId() ?? undefined;
    try {
      const r = await this.remoteApi<{ id: string }>(targetNodeId, "/remote/request", "POST", { host_id: hostId });
      this.set({ outgoing: { id: r.id, name, nodeId: targetNodeId }, notice: null });
    } catch (e) {
      this.set({ notice: e instanceof Error ? e.message : "Request failed" });
    }
  }
  async dismissNode(nodeId: string) {
    this.incomingQueue = this.incomingQueue.filter((inc) => inc.nodeId !== nodeId);
    if (this.snap.incoming?.nodeId === nodeId) await this.respond(false);
  }

  async cancelOutgoing() {
    const o = this.snap.outgoing;
    if (!o) return;
    this.set({ outgoing: null });
    await this.remoteApi(o.nodeId, `/remote/${o.id}/end`, "POST").catch(() => {});
  }

  /** Host answers a request. Control needs a second, native confirmation in the desktop app. */
  async respond(accept: boolean, mode: "view" | "control" = "view") {
    const inc = this.snap.incoming;
    if (!inc) return;
    this.set({ incoming: this.incomingQueue.shift() ?? null });
    let granted = false;
    try {
      if (accept && mode === "control") {
        const ok = await tauri()?.core.invoke<boolean>("remote_grant", { sessionId: inc.id, controller: inc.from, mode });
        if (!ok) accept = false;
        else granted = true;
      }
      await this.remoteApi(inc.nodeId, `/remote/${inc.id}/respond`, "POST", accept ? { accept: true, mode } : { accept: false });
      if (accept) await this.start(inc.id, "host", inc.from, inc.from_id, inc.nodeId);
    } catch (e) {
      // Never leave the native input gate armed if the server call failed.
      if (granted) void tauri()?.core.invoke("remote_revoke");
      this.set({ notice: e instanceof Error ? e.message : "Could not answer the request" });
    }
  }

  private async start(id: string, role: "host" | "controller", peerName: string, peerId: string, nodeId?: string) {
    try {
      const t = await this.remoteApi<RemoteToken>(nodeId, `/remote/${id}/token`, "POST");
      const room = new Room();
      this.room = room;
      const active: Active = { id, role, mode: t.mode, peerName, peerId, nodeId };
      this.set({ outgoing: null, active });
      if (role === "host" && t.mode === "control") {
        room.on(RoomEvent.DataReceived, (payload, participant, _k, topic) => {
          // Only the session peer's input on the input topic ever reaches the OS, bound to sessionId.
          if (topic !== "input" || (this.snap.active?.peerId && participant?.identity !== this.snap.active.peerId)) return;
          try {
            void tauri()?.core.invoke("remote_input", {
              sessionId: id,
              event: JSON.parse(new TextDecoder().decode(payload)),
            });
          } catch { /* ignore */ }
        });
      }
      room.on(RoomEvent.ParticipantConnected, (p) => {
        if (role === "host" && this.snap.active && !this.snap.active.peerId) {
          this.set({ active: { ...this.snap.active, peerId: p.identity } });
        }
      });
      room.on(RoomEvent.TrackSubscribed, (track) => {
        if (track.kind === Track.Kind.Video && this.snap.active) this.set({ active: { ...this.snap.active, video: track } });
      });
      if (role === "host") {
        // If the host stops screen sharing via the OS/browser native banner, end the session & disarm control.
        room.on(RoomEvent.LocalTrackUnpublished, (pub) => {
          if (pub.source === Track.Source.ScreenShare && this.snap.active?.id === id) {
            void this.end();
          }
        });
      }
      room.on(RoomEvent.Disconnected, () => {
        if (this.room === room) void this.teardown();
      });
      await room.connect(t.url, t.token);
      if (role === "host") {
        if (this.snap.active && !this.snap.active.peerId) {
          const peer = [...room.remoteParticipants.values()][0];
          if (peer) this.set({ active: { ...this.snap.active, peerId: peer.identity } });
        }
        const pub = await room.localParticipant.setScreenShareEnabled(true);
        const settings = pub?.track?.mediaStreamTrack.getSettings() as
          | { displaySurface?: string; width?: number; height?: number }
          | undefined;
        if (t.mode === "control") {
          if (settings?.width && settings?.height) {
            void tauri()?.core.invoke("remote_set_display", { width: settings.width, height: settings.height });
          }
          if (settings?.displaySurface && settings.displaySurface !== "monitor") {
            this.set({ notice: "Tip: share an entire monitor for accurate remote mouse clicks." });
          }
        }
      }
    } catch (e) {
      // Notify server/peer if startup failed (e.g. host cancelled screen picker) so peer doesn't hang.
      await this.remoteApi(nodeId, `/remote/${id}/end`, "POST").catch(() => {});
      await this.teardown(e instanceof Error ? e.message : "Could not start the remote session");
    }
  }

  sendInput(ev: Record<string, unknown>, lossy: boolean) {
    const a = this.snap.active;
    if (!this.room || a?.role !== "controller" || a.mode !== "control") return;
    void this.room.localParticipant.publishData(new TextEncoder().encode(JSON.stringify(ev)), { reliable: !lossy, topic: "input" }).catch(() => {});
  }

  async end() {
    const a = this.snap.active;
    const notify = a ? this.remoteApi(a.nodeId, `/remote/${a.id}/end`, "POST").catch(() => {}) : undefined;
    await this.teardown();
    await notify;
  }

  private async teardown(notice?: string) {
    const room = this.room;
    this.room = null;
    void tauri()?.core.invoke("remote_revoke");
    this.set({ active: null, outgoing: null, notice: notice ?? this.snap.notice });
    await room?.disconnect().catch(() => {});
  }
}

export const remote = new RemoteEngine();
export const useRemote = () => useSyncExternalStore(remote.subscribe, remote.getSnapshot);

/** Controller: forward local mouse/keyboard on the shared video to the host over the data channel. */
export function captureInput(video: HTMLVideoElement): () => void {
  video.tabIndex = 0;
  video.focus();
  const send = (ev: Record<string, unknown>, lossy = false) => remote.sendInput(ev, lossy);
  const norm = (e: MouseEvent) => {
    const r = video.getBoundingClientRect();
    const ar = video.videoWidth / video.videoHeight || r.width / r.height;
    let w = r.width, h = r.height;
    if (w / h > ar) w = h * ar; else h = w / ar;
    const ox = r.left + (r.width - w) / 2, oy = r.top + (r.height - h) / 2;
    return { x: Math.min(1, Math.max(0, (e.clientX - ox) / w)), y: Math.min(1, Math.max(0, (e.clientY - oy) / h)) };
  };
  const btn = (b: number) => (["left", "middle", "right"] as const)[b] ?? "left";
  let last = 0;
  const h = {
    mousemove: (e: MouseEvent) => { const n = performance.now(); if (n - last < 16) return; last = n; send({ type: "mouse_move", ...norm(e) }, true); },
    mousedown: (e: MouseEvent) => { video.focus(); send({ type: "mouse_move", ...norm(e) }); send({ type: "mouse_button", button: btn(e.button), down: true }); e.preventDefault(); },
    mouseup: (e: MouseEvent) => { send({ type: "mouse_button", button: btn(e.button), down: false }); e.preventDefault(); },
    contextmenu: (e: Event) => e.preventDefault(),
    wheel: (e: WheelEvent) => { send({ type: "scroll", dx: Math.sign(e.deltaX), dy: -Math.sign(e.deltaY) }); e.preventDefault(); },
    keydown: (e: KeyboardEvent) => {
      if (e.repeat && (e.key === "Control" || e.key === "Shift" || e.key === "Alt" || e.key === "Meta")) {
        e.preventDefault();
        return;
      }
      send({ type: "key", key: e.key, code: e.code, down: true });
      e.preventDefault();
    },
    keyup: (e: KeyboardEvent) => { send({ type: "key", key: e.key, code: e.code, down: false }); e.preventDefault(); },
  };
  const opts = { passive: false } as const;
  for (const [k, f] of Object.entries(h)) video.addEventListener(k, f as EventListener, opts);
  return () => { for (const [k, f] of Object.entries(h)) video.removeEventListener(k, f as EventListener); };
}
