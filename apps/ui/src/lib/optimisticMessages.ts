// U06: Optimistic message send/edit/delete state machine with retry and WS echo deduplication.

export type OptimisticStatus = "pending" | "failed" | "confirmed";

export interface OptimisticMessage {
  id: string;
  clientNonce?: string;
  content: string;
  status: OptimisticStatus;
  error?: string;
  deleted?: boolean;
}

export function enqueueOptimisticSend(
  list: OptimisticMessage[],
  clientNonce: string,
  content: string,
): OptimisticMessage[] {
  return [
    ...list,
    { id: `local:${clientNonce}`, clientNonce, content, status: "pending" },
  ];
}

export function markOptimisticFailed(
  list: OptimisticMessage[],
  clientNonce: string,
  error: string,
): OptimisticMessage[] {
  return list.map((m) =>
    m.clientNonce === clientNonce ? { ...m, status: "failed", error } : m,
  );
}

/** Reconciles an incoming WS or HTTP confirmed message without duplicating optimistic entries. */
export function reconcileIncomingMessage(
  list: OptimisticMessage[],
  confirmed: { id: string; content: string; clientNonce?: string },
): OptimisticMessage[] {
  // Already confirmed with the same server ID (e.g. HTTP + WS echo).
  if (list.some((m) => m.id === confirmed.id)) {
    return list.map((m) =>
      m.id === confirmed.id ? { ...m, content: confirmed.content, status: "confirmed", error: undefined } : m,
    );
  }
  // Matches a pending/failed local optimistic send by nonce.
  if (confirmed.clientNonce && list.some((m) => m.clientNonce === confirmed.clientNonce)) {
    return list.map((m) =>
      m.clientNonce === confirmed.clientNonce
        ? { id: confirmed.id, clientNonce: confirmed.clientNonce, content: confirmed.content, status: "confirmed" }
        : m,
    );
  }
  return [...list, { id: confirmed.id, content: confirmed.content, status: "confirmed" }];
}
