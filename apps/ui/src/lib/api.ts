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

export function gameIconUrl(gameId: string): string {
  return `${getServer()}/api/games/${encodeURIComponent(gameId)}/icon`;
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

export interface Attachment { id: string; filename: string; mime: string; size: number }
export interface ReplyRef { id: string; author: string; content: string }
export interface Reaction { emoji: string; count: number; me: boolean }
export interface User { id: string; username: string; status_text?: string | null; avatar_updated_at?: number | null }
export interface AuthResult { token: string; user: User }
export interface Guild { id: string; name: string; owner_id: string; invite_code: string }
export interface Channel { id: string; guild_id: string; name: string; kind: "text" | "voice" }
export interface Message {
  id: string;
  channel_id: string;
  author_id: string;
  author: string;
  author_avatar_updated_at?: number | null;
  content: string;
  created_at: number;
  edited_at?: number | null;
  attachment?: Attachment | null;
  reply_to?: ReplyRef | null;
  reactions?: Reaction[];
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
  status_text?: string | null;
  avatar_updated_at?: number | null;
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
}

export interface MemberRoleTag {
  id: string;
  name: string;
  color: string;
  position: number;
}

export interface Member {
  id: string;
  username: string;
  role: "owner" | "admin" | "member";
  roles?: MemberRoleTag[];
  permissions?: number;
  server_muted?: boolean;
  server_deafened?: boolean;
  online: boolean;
  status_text?: string | null;
  avatar_updated_at?: number | null;
  activity?: GameActivity | null;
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
}
export interface RemoteToken { url: string; token: string; room: string; role: "host" | "controller"; mode: "view" | "control" }
