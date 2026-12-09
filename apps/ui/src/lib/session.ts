// Where the client talks to, and who it is. Persisted so the app opens straight into your account.
export const isDesktop = typeof window !== "undefined" && "__TAURI__" in window;

const SERVER_KEY = "tiscord.server";
const TOKEN_KEY = "tiscord.token";

export function getServer(): string {
  const s = localStorage.getItem(SERVER_KEY);
  if (s) return s.replace(/\/+$/, "");
  return isDesktop ? "" : location.origin; // web build is served by the server itself
}
export function setServer(url: string) {
  localStorage.setItem(SERVER_KEY, normalizeServer(url));
}
export function needsServer(): boolean {
  return isDesktop && !localStorage.getItem(SERVER_KEY);
}
export function normalizeServer(raw: string): string {
  let u = raw.trim();
  if (!u) return "";
  if (!/^https?:\/\//i.test(u)) u = (/^(localhost|127\.|192\.168\.|10\.)/.test(u) ? "http://" : "https://") + u;
  return u.replace(/\/+$/, "");
}
export const getToken = () => localStorage.getItem(TOKEN_KEY);
export const setToken = (t: string | null) => (t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY));

export function wsUrl(token: string): string {
  const u = new URL(getServer() || location.origin);
  return `${u.protocol === "https:" ? "wss" : "ws"}://${u.host}/ws?token=${encodeURIComponent(token)}`;
}

// Tauri bridge (withGlobalTauri). Absent in the browser.
type TauriGlobal = {
  core: { invoke: <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T> };
  event: { listen: (name: string, cb: (e: { payload: unknown }) => void) => Promise<() => void> };
};
export const tauri = (): TauriGlobal | null => (isDesktop ? (window as unknown as { __TAURI__: TauriGlobal }).__TAURI__ : null);
