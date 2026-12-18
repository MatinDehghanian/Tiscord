// C05: Unread NEW divider index & Jump-to-Unread target resolution (works across virtualized history).

export interface UnreadAnchor {
  firstUnreadId: string | null;
  firstUnreadIndex: number; // -1 if all read or unloaded
  needsHistoryFetch: boolean;
}

export function resolveUnreadBoundary(
  messages: { id: string; created_at: number }[],
  lastReadMessageId: string | null,
  lastReadAt: number | null,
): UnreadAnchor {
  if (!lastReadMessageId && !lastReadAt) {
    return { firstUnreadId: null, firstUnreadIndex: -1, needsHistoryFetch: false };
  }
  if (lastReadMessageId) {
    const idx = messages.findIndex((m) => m.id === lastReadMessageId);
    if (idx !== -1) {
      const next = messages[idx + 1];
      return next
        ? { firstUnreadId: next.id, firstUnreadIndex: idx + 1, needsHistoryFetch: false }
        : { firstUnreadId: null, firstUnreadIndex: -1, needsHistoryFetch: false };
    }
  }
  if (lastReadAt !== null && messages.length > 0) {
    if (messages[0].created_at > lastReadAt) {
      return { firstUnreadId: messages[0].id, firstUnreadIndex: 0, needsHistoryFetch: true };
    }
    const idx = messages.findIndex((m) => m.created_at > lastReadAt);
    if (idx !== -1) {
      return { firstUnreadId: messages[idx].id, firstUnreadIndex: idx, needsHistoryFetch: false };
    }
  }
  return { firstUnreadId: null, firstUnreadIndex: -1, needsHistoryFetch: false };
}
