// One reconnecting WebSocket per login; components subscribe by event name.
import { wsUrl } from "./session";

type Handler = (data: any) => void;
const handlers = new Map<string, Set<Handler>>();
let ws: WebSocket | null = null;
let timer: number | undefined;
let wantToken: string | null = null;
let status: "idle" | "open" | "connecting" = "idle";
const statusListeners = new Set<() => void>();

export function on(type: string, h: Handler): () => void {
  if (!handlers.has(type)) handlers.set(type, new Set());
  handlers.get(type)!.add(h);
  return () => handlers.get(type)?.delete(h);
}
export const onStatus = (fn: () => void) => (statusListeners.add(fn), () => statusListeners.delete(fn));
export const connectionStatus = () => status;
const setStatus = (s: typeof status) => ((status = s), statusListeners.forEach((f) => f()));

export function connect(token: string) {
  wantToken = token;
  open();
}
export function disconnect() {
  wantToken = null;
  window.clearTimeout(timer);
  ws?.close();
  ws = null;
  setStatus("idle");
}
export function send(type: string, data?: unknown) {
  if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t: type, d: data }));
}

function open() {
  if (!wantToken) return;
  setStatus("connecting");
  const sock = new WebSocket(wsUrl());
  ws = sock;
  sock.onopen = () => {
    if (ws !== sock || !wantToken) return;
    // Authenticate via the first WebSocket message so the JWT never appears in URLs or access logs.
    sock.send(JSON.stringify({ t: "auth", d: { token: wantToken } }));
  };
  sock.onmessage = (e) => {
    try {
      const { t, d } = JSON.parse(e.data);
      if (t === "ready") {
        setStatus("open");
        handlers.get("open")?.forEach((h) => h(d));
        return;
      }
      handlers.get(t)?.forEach((h) => h(d));
    } catch {}
  };
  sock.onclose = (ev) => {
    if (ws !== sock) return;
    if (ev.code === 4001) {
      wantToken = null;
      setStatus("idle");
      return;
    }
    setStatus(wantToken ? "connecting" : "idle");
    window.clearTimeout(timer);
    if (wantToken) timer = window.setTimeout(open, 2000);
  };
}
