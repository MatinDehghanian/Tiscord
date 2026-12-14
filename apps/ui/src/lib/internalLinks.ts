import { nodeManager, normalizeNodeUrl, parseInviteInput } from "./nodes";
import { toast } from "./toast";

export type InternalLink = {
  nodeUrl: string;
  profile?: string;
  guild?: string;
  channel?: string;
  message?: string;
  invite?: string;
};

function linkBase(nodeId?: string) {
  const node = nodeManager.getNode(nodeId ?? nodeManager.getActiveNodeId());
  const url = new URL(node?.url ?? location.origin);
  url.username = url.password = url.search = url.hash = "";
  return url;
}

export function profileLink(userId: string, nodeId?: string) {
  const url = linkBase(nodeId);
  url.searchParams.set("tiscord-user", userId);
  return url.href;
}

export function serverLink(guild: string, nodeId?: string, channel?: string, message?: string) {
  const url = linkBase(nodeId);
  url.searchParams.set("tiscord", guild);
  if (channel) url.searchParams.set("channel", channel);
  if (channel && message) url.searchParams.set("message", message);
  return url.href;
}

const validId = /^[a-zA-Z0-9_-]{1,128}$/;

export function parseInternalLink(href: string): InternalLink | null {
  let url: URL;
  try { url = new URL(href); } catch { return null; }
  if (url.username || url.password) return null;
  const p = url.searchParams;
  if (p.has("tiscord-user")) {
    const profile = p.get("tiscord-user");
    if (!/^https?:$/.test(url.protocol) || !profile || !validId.test(profile) ||
        p.getAll("tiscord-user").length !== 1 || ["invite", "tiscord", "channel", "message"].some(k => p.has(k))) return null;
    return { nodeUrl: normalizeNodeUrl(url.origin + url.pathname), profile };
  }
  if ((url.protocol === "tiscord:" && url.hostname === "join") ||
      (/^https?:$/.test(url.protocol) && p.has("invite"))) {
    const { code, nodeUrl, channelId } = parseInviteInput(href);
    if (!code || !nodeUrl || (channelId && !validId.test(channelId))) return null;
    try {
      const node = new URL(nodeUrl);
      if (!/^https?:$/.test(node.protocol) || node.username || node.password) return null;
    } catch { return null; }
    return { nodeUrl, invite: code, channel: channelId };
  }
  if (!/^https?:$/.test(url.protocol)) return null;
  const guild = p.get("tiscord");
  const channel = p.get("channel") ?? undefined;
  const message = p.get("message") ?? undefined;
  if (!guild || !validId.test(guild) || (channel !== undefined && !validId.test(channel)) ||
      (message !== undefined && (!channel || !validId.test(message)))) return null;
  return { nodeUrl: normalizeNodeUrl(url.origin + url.pathname), guild, channel, message };
}

export function linkKind(link: InternalLink) {
  if (link.profile) return "Profile";
  return link.invite ? "Server invite" : link.message ? "Message" : link.channel ? "Channel" : "Server";
}

export async function copyInternalLink(url: string) {
  try {
    await navigator.clipboard.writeText(url);
    toast("Link copied");
  } catch {
    window.prompt("Copy this link", url);
  }
}
