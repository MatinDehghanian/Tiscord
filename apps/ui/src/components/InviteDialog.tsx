import { Check, Copy, Hash, Volume2 } from "lucide-react";
import { useState } from "react";
import { nodeApi, type Guild, type Friend, type Channel } from "../lib/api";
import { dmGroupIdFor, e2eeManager } from "../lib/crypto/e2eeManager";
import { inviteLink, nodeManager } from "../lib/nodes";
import { toast } from "../lib/toast";
import { Avatar } from "./Avatar";
import { Button, Input, Modal } from "./ui";

export async function copyInvite(link: string) {
  try {
    await navigator.clipboard.writeText(link);
    toast("Invite link copied");
  } catch {
    window.prompt("Copy this invite link", link);
  }
}

export function InviteDialog({ guild, channel, friends, onClose }: {
  guild: Guild;
  channel?: Channel;
  friends: Friend[];
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<Record<string, "sending" | "sent" | undefined>>({});
  const nodeId = guild._nodeId ?? nodeManager.getActiveNodeId();
  const link = inviteLink(guild.invite_code, guild._nodeId, channel?.id);
  const matches = friends.filter(f => f.username.toLowerCase().includes(query.trim().toLowerCase()));

  async function send(peer: Friend) {
    if (!nodeId || status[peer.id]) return;
    const self = nodeManager.getNode(nodeId)?.user;
    if (!self || nodeId !== nodeManager.getActiveNodeId()) return;
    setStatus(prev => ({ ...prev, [peer.id]: "sending" }));
    try {
      const group = dmGroupIdFor(self.id, peer.id);
      const body = localStorage.getItem(`tiscord.dm_e2ee.${nodeId}.${group}`) === "1"
        ? await e2eeManager.encryptPayloadForGroup(nodeId, group, "dm", { v: 1, text: link })
        : { content: link };
      await nodeApi(nodeId, `/dms/${peer.id}/messages`, "POST", body);
      setStatus(prev => ({ ...prev, [peer.id]: "sent" }));
    } catch (e) {
      setStatus(prev => ({ ...prev, [peer.id]: undefined }));
      toast((e as Error).message, "error");
    }
  }

  return (
    <Modal open onClose={onClose} title={`Invite friends to ${guild.name}`} size="sm">
      <div className="modal-stack">
        {channel && <div className="invite-target">
          {channel.kind === "voice" ? <Volume2 size={17} /> : <Hash size={17} />}
          <b>{channel.name}</b>
        </div>}
        {friends.length > 0 && <>
          <Input aria-label="Search friends" placeholder="Search friends" value={query} onValueChange={setQuery} />
          <div className="invite-list">
            {!matches.length && <small className="set-hint">No matching friends</small>}
            {matches.map(f => (
              <div key={f.id}>
                <Avatar name={f.username} userId={f.id} avatarUpdatedAt={f.avatar_updated_at} online={f.online} size={30} />
                <span className="nav-label">{f.username}</span>
                <Button size="sm" loading={status[f.id] === "sending"} disabled={!!status[f.id]}
                  icon={status[f.id] === "sent" ? <Check size={14} /> : undefined}
                  onClick={() => void send(f)}>
                  {status[f.id] === "sent" ? "Sent" : "Invite"}
                </Button>
              </div>
            ))}
          </div>
        </>}
        <div className="invite-copy">
          <input aria-label="Invite link" readOnly value={link} onFocus={e => e.currentTarget.select()} />
          <Button variant="primary" icon={<Copy size={15} />} onClick={() => void copyInvite(link)}>Copy</Button>
        </div>
        <small className="set-hint">Anyone with this permanent link can join the server. Channel permissions still apply.</small>
      </div>
    </Modal>
  );
}
