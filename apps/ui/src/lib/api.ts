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

export interface Attachment { id: string; filename: string; mime: string; size: number }
export interface User { id: string; username: string }
export interface AuthResult { token: string; user: User }
export interface Guild { id: string; name: string; owner_id: string; invite_code: string }
export interface Channel { id: string; guild_id: string; name: string; kind: "text" | "voice" }
export interface Message { id: string; channel_id: string; author_id: string; author: string; content: string; created_at: number; edited_at?: number | null; attachment?: Attachment | null }
export interface DmMessage { id: string; sender_id: string; sender: string; recipient_id: string; content: string; created_at: number; edited_at?: number | null; attachment?: Attachment | null }
export interface Friend { id: string; username: string; close: boolean; close_back: boolean; online: boolean }
export interface FriendsResponse { friends: Friend[]; incoming: User[]; outgoing: User[]; blocked: User[] }
export interface Member { id: string; username: string; role: "owner" | "admin" | "member"; online: boolean }
export interface VoiceMember { user_id: string; username: string; guild_id: string; channel_id: string }
export interface VoiceToken { url: string; token: string; room: string }
export interface RemoteToken { url: string; token: string; room: string; role: "host" | "controller"; mode: "view" | "control" }
