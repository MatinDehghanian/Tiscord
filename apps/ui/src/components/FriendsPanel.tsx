import { Button, ContextMenu, Glass, ScrollArea, SearchField } from "glisse";
import { Check, MessageCircle, MonitorUp, Star, X } from "lucide-react";
import { useState } from "react";

import { api, type Friend, type FriendsResponse, type User } from "../lib/api";
import { remote } from "../lib/remote";
import { toast } from "../lib/toast";
import { Avatar } from "./Avatar";

export function FriendsPanel({
  data,
  reload,
  onOpenDm,
  activeDmId,
  unreadDms,
}: {
  data: FriendsResponse;
  reload: () => void;
  onOpenDm: (u: User) => void;
  activeDmId: string | null;
  unreadDms: Record<string, number>;
}) {
  const [name, setName] = useState("");
  const online = data.friends.filter((f) => f.online);
  const offline = data.friends.filter((f) => !f.online);

  async function add() {
    const u = name.trim();
    if (!u) return;
    try {
      const r = await api<{ status: string }>("/friends", "POST", { username: u });
      toast(r.status === "accepted" ? `You and ${u} are now friends` : `Friend request sent to ${u}`);
      setName("");
      reload();
    } catch (e) {
      toast((e as Error).message, "error");
    }
  }
  const act = (p: Promise<unknown>, okMsg?: string) =>
    p
      .then(() => {
        if (okMsg) toast(okMsg);
        reload();
      })
      .catch((e) => toast((e as Error).message, "error"));

  const row = (f: Friend) => {
    const mutual = f.close && f.close_back;
    const unread = unreadDms[f.id] ?? 0;
    const content = (
      <div className={"friend" + (f.online ? "" : " off") + (activeDmId === f.id ? " sel" : "")}>
        <Avatar name={f.username} size={34} online={f.online} />
        <button type="button" className="who who-btn" onClick={() => onOpenDm({ id: f.id, username: f.username })}>
          <b>
            {f.username}
            {unread > 0 && <span className="badge">{unread > 99 ? "99+" : unread}</span>}
          </b>
          <small>
            {f.close && !f.close_back
              ? "Waiting for them to add you back"
              : mutual
                ? "Close Friend"
                : f.online
                  ? "Online"
                  : "Offline"}
          </small>
        </button>
        <Button
          size="sm"
          variant={activeDmId === f.id ? "filled" : "glass"}
          icon={<MessageCircle size={15} />}
          aria-label={`Message ${f.username}`}
          title="Direct message"
          onClick={() => onOpenDm({ id: f.id, username: f.username })}
        />
        {mutual && f.online && (
          <Button
            size="sm"
            icon={<MonitorUp size={15} />}
            aria-label={`Ask ${f.username} for remote desktop`}
            title="Ask to remote desktop"
            onClick={() => void remote.request(f.id, f.username)}
          />
        )}
        <Button
          size="sm"
          variant={f.close ? "filled" : "glass"}
          icon={<Star size={15} fill={f.close ? "currentColor" : "none"} />}
          aria-label={f.close ? `Remove ${f.username} from Close Friends` : `Add ${f.username} to Close Friends`}
          title="Close Friend: lets you ask each other for remote desktop (both must enable)"
          onClick={() => act(api(`/friends/${f.id}/close`, "PUT", { close: !f.close }))}
        />
      </div>
    );
    return (
      <ContextMenu
        key={f.id}
        aria-label={`Options for ${f.username}`}
        items={[
          { label: "Send message", onSelect: () => onOpenDm({ id: f.id, username: f.username }) },
          {
            label: f.close ? "Remove Close Friend" : "Mark as Close Friend",
            onSelect: () => act(api(`/friends/${f.id}/close`, "PUT", { close: !f.close })),
          },
          "separator",
          {
            label: "Remove friend",
            destructive: true,
            onSelect: () => act(api(`/friends/${f.id}`, "DELETE"), `Removed ${f.username}`),
          },
          {
            label: "Block user",
            destructive: true,
            onSelect: () => act(api(`/blocks/${f.id}`, "POST"), `Blocked ${f.username}`),
          },
        ]}
      >
        {content}
      </ContextMenu>
    );
  };

  return (
    <Glass className="panel friends" variant="regular">
      <h3>Friends</h3>
      <SearchField
        aria-label="Add friend by username"
        placeholder="Add friend by username"
        value={name}
        onValueChange={setName}
        onKeyDown={(e) => e.key === "Enter" && void add()}
      />
      <ScrollArea className="friend-scroll">
        {data.incoming.length > 0 && <h4>Requests — {data.incoming.length}</h4>}
        {data.incoming.map((r) => (
          <div className="friend" key={r.id}>
            <Avatar name={r.username} size={34} />
            <div className="who">
              <b>{r.username}</b>
              <small>Wants to be friends</small>
            </div>
            <Button
              size="sm"
              variant="filled"
              icon={<Check size={15} />}
              aria-label={`Accept ${r.username}`}
              title="Accept"
              onClick={() => act(api(`/friends/${r.id}/accept`, "POST"), `You and ${r.username} are now friends`)}
            />
            <Button
              size="sm"
              destructive
              icon={<X size={15} />}
              aria-label={`Decline ${r.username}`}
              title="Decline"
              onClick={() => act(api(`/friends/${r.id}`, "DELETE"), `Declined ${r.username}`)}
            />
          </div>
        ))}
        {online.length > 0 && <h4>Online — {online.length}</h4>}
        {online.map(row)}
        {offline.length > 0 && <h4>Offline — {offline.length}</h4>}
        {offline.map(row)}
        {data.outgoing.length > 0 && <h4>Pending — {data.outgoing.length}</h4>}
        {data.outgoing.map((r) => (
          <div className="friend off" key={r.id}>
            <Avatar name={r.username} size={34} />
            <div className="who">
              <b>{r.username}</b>
              <small>Request sent</small>
            </div>
            <Button
              size="sm"
              icon={<X size={14} />}
              aria-label={`Cancel request to ${r.username}`}
              title="Cancel request"
              onClick={() => act(api(`/friends/${r.id}`, "DELETE"), `Cancelled request to ${r.username}`)}
            />
          </div>
        ))}
        {data.blocked.length > 0 && <h4>Blocked — {data.blocked.length}</h4>}
        {data.blocked.map((b) => (
          <div className="friend off" key={b.id}>
            <Avatar name={b.username} size={34} />
            <div className="who">
              <b>{b.username}</b>
              <small>Blocked</small>
            </div>
            <Button
              size="sm"
              onClick={() => act(api(`/blocks/${b.id}`, "DELETE"), `Unblocked ${b.username}`)}
            >
              Unblock
            </Button>
          </div>
        ))}
        {data.friends.length + data.incoming.length + data.outgoing.length + data.blocked.length === 0 && (
          <p className="hint pad">
            Add a friend by username. Click a friend to DM, or mark each other with ★ Close Friend to unlock remote desktop.
          </p>
        )}
      </ScrollArea>
    </Glass>
  );
}
