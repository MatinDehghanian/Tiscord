import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { ApiError, nodeApi, type Guild, type User } from "../lib/api";
import { onAnyNode } from "../lib/events";
import { nodeManager } from "../lib/nodes";
import { Avatar } from "./Avatar";

type Summary = { total: number; online: number; members: User[] };

export function ServerPreview({ guild, anchor }: { guild: Guild; anchor: HTMLElement }) {
  const [summary, setSummary] = useState<Summary | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const node = nodeManager.getNode(guild._nodeId ?? nodeManager.getActiveNodeId());
  const nodeId = node?.id;
  const offline = node?.status === "offline";

  useEffect(() => {
    if (!nodeId || offline) return;
    let live = true;
    let version = 0;
    let timer: number | undefined;
    function refresh() {
      timer = undefined;
      const request = ++version;
      nodeApi<Summary>(nodeId!, `/guilds/${guild.id}/online`).then(data => {
        if (live && request === version) {
          setSummary(data);
          setFailed(null);
        }
      }).catch(e => { if (live && request === version) setFailed(failureReason(e)); });
    }
    refresh();
    const off = ["presence.update", "guild.member_joined", "guild.member_left"].map(event =>
      onAnyNode(event, (data, id) => {
        if (id === nodeId && (!data.guild_id || data.guild_id === guild.id)) {
          timer ??= window.setTimeout(refresh, 300);
        }
      })
    );
    return () => {
      live = false;
      window.clearTimeout(timer);
      off.forEach(unsubscribe => unsubscribe());
    };
  }, [nodeId, offline, guild.id]);

  const rect = anchor.getBoundingClientRect();
  const height = 94 + (summary?.members.length ?? 0) * 34;
  const top = Math.max(8, Math.min(rect.top, window.innerHeight - height - 12));
  return createPortal(
    <div role="tooltip" id="server-preview" className="server-preview" style={{ top, left: rect.right + 12 }}>
      <strong>{guild.name}{guild.is_encrypted && " · PQ-E2EE"}</strong>
      {node && <small>{nodeManager.nodeDisplayName(node)} · {nodeManager.nodeVersionLabel(node)}</small>}
      {offline || failed ? <small>{offline ? "Node offline" : `Presence unavailable — ${failed}`}</small> : !summary ? (
        <small>Loading members…</small>
      ) : <>
        <div className="server-count"><i />{summary.online} online <span>·</span> {summary.total} members</div>
        {summary.members.map(m => (
          <div className="preview-member" key={m.id}>
            <Avatar size={24} nodeId={nodeId} userId={m.id} name={m.username}
              avatarUpdatedAt={m.avatar_updated_at} presenceStatus={m.presence_status} />
            <span className="nav-label">{m.username}</span>
          </div>
        ))}
        {summary.online > summary.members.length && <small>+{summary.online - summary.members.length} more online</small>}
      </>}
    </div>, document.body
  );
}

function failureReason(e: unknown): string {
  const status = e instanceof ApiError ? e.status : 0;
  if (status === 404) return "node is outdated";
  if (status === 403) return "not a member";
  if (status === 401) return "session expired";
  if (status >= 500) return `server error (${status})`;
  if (status) return `HTTP ${status}`;
  return "network error";
}
