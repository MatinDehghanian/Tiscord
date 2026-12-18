// U07: Account-scoped UI state persistence (drafts, collapsed categories, last channel per guild, scroll positions).
// Keyed strictly by `userId` so switching accounts never exposes another account's state.

export interface PersistedUserViewState {
  drafts: Record<string, string>;
  collapsedCategories: Record<string, boolean>;
  lastChannelByGuild: Record<string, string>;
  scrollByView: Record<string, number>;
}

const EMPTY: PersistedUserViewState = {
  drafts: {},
  collapsedCategories: {},
  lastChannelByGuild: {},
  scrollByView: {},
};

function keyFor(userId: string): string {
  return `tiscord.viewstate.v1:${userId}`;
}

export function loadUserViewState(userId: string | null | undefined): PersistedUserViewState {
  if (!userId || typeof localStorage === "undefined") {
    return { drafts: {}, collapsedCategories: {}, lastChannelByGuild: {}, scrollByView: {} };
  }
  try {
    const raw = localStorage.getItem(keyFor(userId));
    if (!raw) return { drafts: {}, collapsedCategories: {}, lastChannelByGuild: {}, scrollByView: {} };
    const parsed = JSON.parse(raw) as Partial<PersistedUserViewState>;
    return {
      drafts: parsed.drafts && typeof parsed.drafts === "object" ? { ...parsed.drafts } : {},
      collapsedCategories:
        parsed.collapsedCategories && typeof parsed.collapsedCategories === "object"
          ? { ...parsed.collapsedCategories }
          : {},
      lastChannelByGuild:
        parsed.lastChannelByGuild && typeof parsed.lastChannelByGuild === "object"
          ? { ...parsed.lastChannelByGuild }
          : {},
      scrollByView:
        parsed.scrollByView && typeof parsed.scrollByView === "object" ? { ...parsed.scrollByView } : {},
    };
  } catch {
    return { ...EMPTY };
  }
}

export function saveUserViewState(userId: string | null | undefined, state: PersistedUserViewState): void {
  if (!userId || typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(keyFor(userId), JSON.stringify(state));
  } catch {
    /* ignore quota errors */
  }
}

export function setDraft(userId: string | null | undefined, viewKey: string, text: string): void {
  if (!userId) return;
  const st = loadUserViewState(userId);
  if (text.trim()) st.drafts[viewKey] = text;
  else delete st.drafts[viewKey];
  saveUserViewState(userId, st);
}

export function getDraft(userId: string | null | undefined, viewKey: string): string {
  return loadUserViewState(userId).drafts[viewKey] ?? "";
}

export function setLastGuildChannel(userId: string | null | undefined, guildId: string, channelId: string): void {
  if (!userId) return;
  const st = loadUserViewState(userId);
  st.lastChannelByGuild[guildId] = channelId;
  saveUserViewState(userId, st);
}

export function getLastGuildChannel(userId: string | null | undefined, guildId: string): string | null {
  return loadUserViewState(userId).lastChannelByGuild[guildId] ?? null;
}

export function setCategoryCollapsed(userId: string | null | undefined, categoryId: string, collapsed: boolean): void {
  if (!userId) return;
  const st = loadUserViewState(userId);
  if (collapsed) st.collapsedCategories[categoryId] = true;
  else delete st.collapsedCategories[categoryId];
  saveUserViewState(userId, st);
}

export function setScrollPosition(userId: string | null | undefined, viewKey: string, scrollTop: number): void {
  if (!userId) return;
  const st = loadUserViewState(userId);
  st.scrollByView[viewKey] = Math.max(0, Math.round(scrollTop));
  saveUserViewState(userId, st);
}
