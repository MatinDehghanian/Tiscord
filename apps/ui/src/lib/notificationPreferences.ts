import { useSyncExternalStore } from "react";

import { nodeApi } from "./api";
import { nodeManager } from "./nodes";

export type NotificationScope = "guild" | "channel" | "dm" | "group";
export type NotificationMode = "inherit" | "all" | "mentions" | "mute";
export interface NotificationPreference {
  scope: NotificationScope;
  target_id: string;
  mode: NotificationMode;
}

type NodePreferences = { userId: string; values: Record<string, NotificationMode> };
const prefs = new Map<string, NodePreferences>();
const revisions = new Map<string, number>();
const listeners = new Set<() => void>();
const keyOf = (scope: NotificationScope, target: string) => `${scope}:${target}`;
const current = (nodeId: string) => {
  const entry = prefs.get(nodeId);
  return entry?.userId === nodeManager.getNode(nodeId)?.user?.id ? entry : undefined;
};
const publish = () => listeners.forEach(listener => listener());
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

export async function loadNotificationPreferences(nodeId: string) {
  const userId = nodeManager.getNode(nodeId)?.user?.id;
  if (!userId) return;
  const revision = (revisions.get(nodeId) ?? 0) + 1;
  revisions.set(nodeId, revision);
  const rows = await nodeApi<NotificationPreference[]>(nodeId, "/me/notifications");
  if (revision !== revisions.get(nodeId) || userId !== nodeManager.getNode(nodeId)?.user?.id) return;
  prefs.set(nodeId, { userId, values: Object.fromEntries(rows.map(row => [keyOf(row.scope, row.target_id), row.mode])) });
  publish();
}

export function updateNotificationPreference(nodeId: string, preference: NotificationPreference) {
  const userId = nodeManager.getNode(nodeId)?.user?.id;
  if (!userId) return;
  const entry = current(nodeId);
  if (entry) revisions.set(nodeId, (revisions.get(nodeId) ?? 0) + 1);
  const values = { ...entry?.values, [keyOf(preference.scope, preference.target_id)]: preference.mode };
  prefs.set(nodeId, { userId, values });
  publish();
  if (!entry) void loadNotificationPreferences(nodeId).catch(() => {});
}

export function notificationMode(nodeId: string, scope: NotificationScope, target: string, guildId?: string): NotificationMode {
  const values = current(nodeId)?.values;
  const mode = values?.[keyOf(scope, target)] ?? "inherit";
  if (mode === "inherit" && guildId) return values?.[keyOf("guild", guildId)] ?? "inherit";
  return mode;
}

export function useNotificationMode(nodeId: string, scope: NotificationScope, target: string) {
  return useSyncExternalStore(subscribe, () => notificationMode(nodeId, scope, target));
}

export async function saveNotificationMode(nodeId: string, scope: NotificationScope, target: string, mode: NotificationMode) {
  const userId = nodeManager.getNode(nodeId)?.user?.id;
  const before = revisions.get(nodeId);
  const data = await nodeApi<NotificationPreference>(nodeId, `/me/notifications/${scope}/${encodeURIComponent(target)}`, "PUT", { mode });
  if (userId === nodeManager.getNode(nodeId)?.user?.id && before === revisions.get(nodeId)) updateNotificationPreference(nodeId, data);
}
