// Session & active-node helpers backed by Sovereign Multi-Node NodeManager.
import { isDesktop, nodeManager, normalizeNodeUrl } from "./nodes";

export { isDesktop };

export function getServer(nodeId?: string | null): string {
  const node = nodeId ? nodeManager.getNode(nodeId) : nodeManager.getActiveNode();
  if (node?.activeUrl) return node.activeUrl.replace(/\/+$/, "");
  if (node?.url) return node.url.replace(/\/+$/, "");
  return isDesktop ? "" : location.origin;
}

export function setServer(url: string) {
  nodeManager.setPrimaryServerUrl(url);
}

export function needsServer(): boolean {
  return isDesktop && nodeManager.getSnapshot().nodes.length === 0;
}

export function normalizeServer(raw: string): string {
  return normalizeNodeUrl(raw);
}

export function getToken(nodeId?: string | null): string | null {
  const node = nodeId ? nodeManager.getNode(nodeId) : nodeManager.getActiveNode();
  return node?.token ?? null;
}

export function setToken(t: string | null, nodeId?: string | null) {
  const target = nodeId ? nodeManager.getNode(nodeId) : nodeManager.getActiveNode();
  if (!target) return;
  nodeManager.setNodeAuth(target.id, t, t ? target.user : null);
}

export function wsUrl(nodeId?: string | null): string {
  const u = new URL(getServer(nodeId) || location.origin);
  return `${u.protocol === "https:" ? "wss" : "ws"}://${u.host}/ws`;
}

// Tauri bridge (withGlobalTauri). Absent in the browser.
type TauriGlobal = {
  core: { invoke: <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T> };
  event: { listen: (name: string, cb: (e: { payload: unknown }) => void) => Promise<() => void> };
};
export const tauri = (): TauriGlobal | null =>
  isDesktop ? (window as unknown as { __TAURI__: TauriGlobal }).__TAURI__ : null;
