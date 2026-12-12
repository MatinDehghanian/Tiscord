// Reconnecting WebSocket facade backed by per-node independent WebSockets in NodeManager.
import { nodeManager } from "./nodes";

type Handler = (data: any) => void;
type AnyNodeHandler = (data: any, nodeId: string) => void;

/** Subscribe to events from the currently active node. */
export function on(type: string, h: Handler): () => void {
  return nodeManager.onActive(type, h);
}

/** Subscribe to events from ALL connected nodes (receives `(data, nodeId)`). */
export function onAnyNode(type: string, h: AnyNodeHandler): () => void {
  return nodeManager.onAny(type, h);
}

export const onStatus = (fn: () => void) => nodeManager.subscribeStatus(fn);
export const connectionStatus = () => nodeManager.activeConnectionStatus();

export function connect(token: string, nodeId?: string) {
  const target = nodeId ?? nodeManager.getActiveNodeId();
  if (!target) return;
  const existing = nodeManager.getNode(target);
  if (existing && existing.token !== token) {
    nodeManager.setNodeAuth(target, token, existing.user);
  } else {
    nodeManager.connectSocket(target);
  }
}

export function disconnect(nodeId?: string) {
  if (nodeId) nodeManager.disconnectSocket(nodeId);
  else nodeManager.disconnectAll();
}

export function send(type: string, data?: unknown) {
  nodeManager.sendTo(nodeManager.getActiveNodeId(), type, data);
}

export function sendToNode(nodeId: string | null | undefined, type: string, data?: unknown) {
  nodeManager.sendTo(nodeId, type, data);
}

export function broadcastAllNodes(type: string, data?: unknown) {
  nodeManager.broadcastOnline(type, data);
}
