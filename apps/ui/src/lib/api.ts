import { getServer, getToken } from "./session";

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

let onUnauthorized: () => void = () => {};
export const setUnauthorizedHandler = (fn: () => void) => (onUnauthorized = fn);

export async function api<T = unknown>(path: string, method = "GET", body?: unknown): Promise<T> {
  const token = getToken();
  let res: Response;
  try {
    res = await fetch(getServer() + "/api" + path, {
      method,
      headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, "Can't reach the server");
  }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && token && !path.startsWith("/auth/login")) onUnauthorized();
  if (!res.ok) throw new ApiError(res.status, (data as { error?: string }).error || res.statusText);
  return data as T;
}

export async function uploadFile(scope: "channel" | "dm", scopeId: string, file: File): Promise<Attachment> {
  const token = getToken();
  const form = new FormData();
  form.append("scope", scope);
  form.append("scope_id", scopeId);
  form.append("file", file, file.name);
  let res: Response;
  try {
    res = await fetch(getServer() + "/api/uploads", {
      method: "POST",
      headers: token ? { authorization: "Bearer " + token } : {},
      body: form,
    });
  } catch {
    throw new ApiError(0, "Can't reach the server");
  }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && token) onUnauthorized();
  if (!res.ok) throw new ApiError(res.status, (data as { error?: string }).error || res.statusText);
  return data as Attachment;
}

export async function fetchAttachmentBlob(id: string): Promise<Blob> {
  const token = getToken();
  const res = await fetch(getServer() + "/api/uploads/" + encodeURIComponent(id), {
    headers: token ? { authorization: "Bearer " + token } : {},
  });
  if (res.status === 401 && token) onUnauthorized();
  if (!res.ok) throw new ApiError(res.status, res.statusText);
  return res.blob();
}

export interface LinkPreview {
  url: string;
  title?: string | null;
  description?: string | null;
  site_name?: string | null;
  image?: string | null;
  icon?: string | null;
}

export async function fetchLinkPreview(url: string): Promise<LinkPreview | null> {
  const data = await api<{ preview: LinkPreview | null }>("/link-preview?url=" + encodeURIComponent(url));
  return data.preview;
}

export async function fetchLinkPreviewImage(url: string): Promise<Blob> {
  const token = getToken();
  const res = await fetch(getServer() + "/api/link-preview/image?url=" + encodeURIComponent(url), {
    headers: token ? { authorization: "Bearer " + token } : {},
  });
  if (!res.ok) throw new ApiError(res.status, res.statusText);
  return res.blob();
}

export async function uploadAvatar(file: File): Promise<{ avatar_updated_at: number }> {
  const form = new FormData();
  form.append("file", file);
  const token = getToken();
  const res = await fetch(getServer() + "/api/me/avatar", {
    method: "POST",
    headers: token ? { authorization: "Bearer " + token } : {},
    body: form,
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) throw new ApiError(res.status, data?.error ?? res.statusText);
  return data;
}

export function avatarUrl(userId?: string, updatedAt?: number | null): string | null {
  if (!userId || !updatedAt) return null;
  return `${getServer()}/api/users/${encodeURIComponent(userId)}/avatar?v=${updatedAt}`;
}

export function userBannerUrl(userId?: string, updatedAt?: number | null): string | null {
  if (!userId || !updatedAt) return null;
  return `${getServer()}/api/users/${encodeURIComponent(userId)}/banner?v=${updatedAt}`;
}

export function guildIconUrl(guildId?: string, updatedAt?: number | null): string | null {
  if (!guildId || !updatedAt) return null;
  return `${getServer()}/api/guilds/${encodeURIComponent(guildId)}/icon?v=${updatedAt}`;
}

export function guildBannerUrl(guildId?: string, updatedAt?: number | null): string | null {
  if (!guildId || !updatedAt) return null;
  return `${getServer()}/api/guilds/${encodeURIComponent(guildId)}/banner?v=${updatedAt}`;
}

export function stickerUrl(stickerId: string): string {
  return `${getServer()}/api/stickers/${encodeURIComponent(stickerId)}`;
}

export async function uploadUserBanner(file: File): Promise<{ banner_updated_at: number }> {
  const form = new FormData();
  form.append("file", file);
  const token = getToken();
  const res = await fetch(`${getServer()}/api/me/banner`, {
    method: "POST",
    headers: token ? { authorization: "Bearer " + token } : {},
    body: form,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, (data as { error?: string }).error ?? res.statusText);
  return data as { banner_updated_at: number };
}

export async function uploadGuildIcon(guildId: string, file: File): Promise<Guild> {
  const form = new FormData();
  form.append("file", file);
  const token = getToken();
  const res = await fetch(`${getServer()}/api/guilds/${encodeURIComponent(guildId)}/icon`, {
    method: "POST",
    headers: token ? { authorization: "Bearer " + token } : {},
    body: form,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, (data as { error?: string }).error ?? res.statusText);
  return data as Guild;
}

export async function uploadGuildBanner(guildId: string, file: File): Promise<Guild> {
  const form = new FormData();
  form.append("file", file);
  const token = getToken();
  const res = await fetch(`${getServer()}/api/guilds/${encodeURIComponent(guildId)}/banner`, {
    method: "POST",
    headers: token ? { authorization: "Bearer " + token } : {},
    body: form,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, (data as { error?: string }).error ?? res.statusText);
  return data as Guild;
}

export async function uploadGuildSticker(guildId: string, name: string, description: string, file: File): Promise<GuildSticker> {
  const form = new FormData();
  form.append("name", name);
  form.append("description", description);
  form.append("file", file);
  const token = getToken();
  const res = await fetch(`${getServer()}/api/guilds/${encodeURIComponent(guildId)}/stickers`, {
    method: "POST",
    headers: token ? { authorization: "Bearer " + token } : {},
    body: form,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, (data as { error?: string }).error ?? res.statusText);
  return data as GuildSticker;
}

export function gameIconUrl(gameId: string): string {
  return `${getServer()}/api/games/${encodeURIComponent(gameId)}/icon`;
}

export function emojiUrl(emojiId: string): string {
  return `${getServer()}/api/emojis/${encodeURIComponent(emojiId)}`;
}

export function soundUrl(soundId: string): string {
  return `${getServer()}/api/sounds/${encodeURIComponent(soundId)}`;
}

export async function uploadGuildEmoji(guildId: string, name: string, file: File): Promise<GuildEmoji> {
  const form = new FormData();
  form.append("name", name);
  form.append("file", file);
  const token = getToken();
  const res = await fetch(`${getServer()}/api/guilds/${encodeURIComponent(guildId)}/emojis`, {
    method: "POST",
    headers: token ? { authorization: "Bearer " + token } : {},
    body: form,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, (data as { error?: string }).error ?? res.statusText);
  return data as GuildEmoji;
}

export async function uploadGuildSound(guildId: string, name: string, emoji: string, file: File): Promise<SoundboardClip> {
  const form = new FormData();
  form.append("name", name);
  form.append("emoji", emoji);
  form.append("file", file);
  const token = getToken();
  const res = await fetch(`${getServer()}/api/guilds/${encodeURIComponent(guildId)}/soundboard`, {
    method: "POST",
    headers: token ? { authorization: "Bearer " + token } : {},
    body: form,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, (data as { error?: string }).error ?? res.statusText);
  return data as SoundboardClip;
}

export interface GameInfo {
  id: string;
  name: string;
  exe_names: string[];
  category: string;
  color: string;
}

export interface GameActivity {
  game_id: string;
  name: string;
  started_at: number;
}

export interface CallToken {
  url: string;
  token: string;
  room: string;
  video: boolean;
}

export type PresenceStatus = "online" | "idle" | "dnd" | "invisible" | "offline";

export interface Attachment { id: string; filename: string; mime: string; size: number }
export interface ReplyRef { id: string; author: string; content: string }
export interface Reaction { emoji: string; count: number; me: boolean }
export interface User {
  id: string;
  username: string;
  status_text?: string | null;
  avatar_updated_at?: number | null;
  bio?: string | null;
  banner_updated_at?: number | null;
  presence_status?: PresenceStatus;
}
export interface AuthResult { token: string; user: User }
export interface Guild {
  id: string;
  name: string;
  owner_id: string;
  invite_code: string;
  description?: string;
  icon_updated_at?: number | null;
  banner_updated_at?: number | null;
  afk_channel_id?: string | null;
  afk_timeout_secs?: number;
  verification_level?: number;
  invites_paused?: boolean;
  is_primary?: boolean;
}
export interface InstanceSettings {
  primary_guild_id: string | null;
  primary_guild_name: string | null;
  instance_owner_id: string | null;
  registration_mode: "open" | "closed";
  auto_join_primary: boolean;
  max_channels_per_guild: number;
  max_categories_per_guild: number;
  max_roles_per_guild: number;
  max_members_per_guild: number;
  max_upload_mb: number;
}
export interface UserServerQuota {
  is_instance_admin: boolean;
  primary_guild_id: string | null;
  primary_guild_name: string | null;
  max_owned_servers: number;
  owned_servers_count: number;
  can_create_servers: boolean;
}
export interface InstancePolicyResponse {
  settings: InstanceSettings;
  quota: UserServerQuota;
}
export interface ChannelCategory {
  id: string;
  guild_id: string;
  name: string;
  position: number;
}
export interface Channel {
  id: string;
  guild_id: string;
  name: string;
  kind: "text" | "voice";
  category_id?: string | null;
  position?: number;
  user_limit?: number;
  bitrate?: number;
  slowmode_secs?: number;
  has_password?: boolean;
}
export interface ChannelOverride {
  channel_id: string;
  role_id: string;
  allow_perms: number;
  deny_perms: number;
}
export interface Message {
  id: string;
  channel_id: string;
  author_id: string;
  author: string;
  author_avatar_updated_at?: number | null;
  content: string;
  created_at: number;
  edited_at?: number | null;
  pinned_at?: number | null;
  thread_id?: string | null;
  thread_count?: number;
  attachment?: Attachment | null;
  reply_to?: ReplyRef | null;
  reactions?: Reaction[];
}
export interface PinnedMessage {
  id: string;
  channel_id: string;
  author_id: string;
  author: string;
  author_avatar_updated_at?: number | null;
  content: string;
  created_at: number;
  pinned_at: number;
  pinned_by?: string | null;
}
export interface ThreadInfo {
  id: string;
  guild_id: string;
  channel_id: string;
  parent_message_id: string;
  name: string;
  created_by: string;
  created_at: number;
  archived: boolean;
  message_count: number;
}
export interface ThreadMessage {
  id: string;
  thread_id: string;
  author_id: string;
  author: string;
  author_avatar_updated_at?: number | null;
  content: string;
  created_at: number;
}
export interface DmMessage {
  id: string;
  sender_id: string;
  sender: string;
  sender_avatar_updated_at?: number | null;
  recipient_id: string;
  content: string;
  created_at: number;
  edited_at?: number | null;
  attachment?: Attachment | null;
  reply_to?: ReplyRef | null;
  reactions?: Reaction[];
}
export interface Friend {
  id: string;
  username: string;
  close: boolean;
  close_back: boolean;
  online: boolean;
  presence_status?: PresenceStatus;
  status_text?: string | null;
  avatar_updated_at?: number | null;
  bio?: string | null;
  banner_updated_at?: number | null;
  activity?: GameActivity | null;
}
export interface FriendsResponse { friends: Friend[]; incoming: User[]; outgoing: User[]; blocked: User[] }
export interface GuildRole {
  id: string;
  guild_id: string;
  name: string;
  color: string;
  permissions: number;
  position: number;
  is_default: boolean;
  hoist?: boolean;
  icon?: string;
  max_owned_servers?: number;
}

export interface MemberRoleTag {
  id: string;
  name: string;
  color: string;
  position: number;
  hoist?: boolean;
  icon?: string;
}

export interface Member {
  id: string;
  username: string;
  role: "owner" | "admin" | "member";
  roles?: MemberRoleTag[];
  permissions?: number;
  joined_at?: number;
  server_muted?: boolean;
  server_deafened?: boolean;
  timed_out_until?: number | null;
  online: boolean;
  presence_status?: PresenceStatus;
  status_text?: string | null;
  avatar_updated_at?: number | null;
  bio?: string | null;
  banner_updated_at?: number | null;
  activity?: GameActivity | null;
}
export interface BanEntry {
  user_id: string;
  username: string;
  avatar_updated_at?: number | null;
  reason?: string;
  banned_by_name?: string | null;
  created_at: number;
}
export interface AutoModConfig {
  enabled: boolean;
  blocked_words: string[];
  block_links: boolean;
  max_mentions: number;
  action: "block" | "timeout";
  timeout_secs: number;
}
export interface GuildSticker {
  id: string;
  guild_id: string;
  name: string;
  description: string;
  mime: string;
  created_at: number;
}
export interface ServerTemplate {
  code: string;
  source_guild_id: string;
  name: string;
  description: string;
  uses: number;
  created_at: number;
  summary: {
    categories: number;
    channels: number;
    roles: number;
    channel_names: string[];
  };
}
export interface AuditLogEntry {
  id: string;
  guild_id: string;
  actor_id: string;
  actor_name: string;
  action: string;
  target_id?: string | null;
  target_name?: string | null;
  details: string;
  created_at: number;
}
export interface GuildInvite {
  code: string;
  guild_id: string;
  created_by: string;
  creator_name: string;
  max_uses: number;
  uses: number;
  expires_at?: number | null;
  created_at: number;
}
export interface GuildEmoji {
  id: string;
  guild_id: string;
  name: string;
  mime: string;
  created_at: number;
}
export interface SoundboardClip {
  id: string;
  guild_id?: string | null;
  name: string;
  emoji: string;
  builtin: boolean;
}
export interface PokeEvent {
  id: string;
  from_id: string;
  from_username: string;
  from_avatar_updated_at?: number | null;
  guild_id?: string | null;
  message: string;
  created_at: number;
}
export interface VoiceMember {
  user_id: string;
  username: string;
  guild_id: string;
  channel_id: string;
  self_muted?: boolean;
  self_deafened?: boolean;
  server_muted?: boolean;
  server_deafened?: boolean;
  priority?: boolean;
}
export interface VoiceToken {
  url: string;
  token: string;
  room: string;
  can_speak?: boolean;
  priority?: boolean;
  server_muted?: boolean;
  server_deafened?: boolean;
  bitrate?: number;
}
export interface RemoteToken { url: string; token: string; room: string; role: "host" | "controller"; mode: "view" | "control" }
