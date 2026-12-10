import { Ban, Check, MessageSquare, MonitorUp, MoreHorizontal, Star, UserMinus, UserPlus, Users, X } from "lucide-react";
import { useState } from "react";

import { api, type Friend, type FriendsResponse, type User } from "../lib/api";
import { remote } from "../lib/remote";
import { toast } from "../lib/toast";
import { Avatar } from "./Avatar";
import { Button, DropdownMenu, Input } from "./ui";

type Tab = "online" | "all" | "pending" | "blocked" | "add";

export function FriendsPanel({
  data,
  reload,
  onOpenDm,
  unreadDms,
}: {
  data: FriendsResponse;
  reload: () => void;
  onOpenDm: (u: User) => void;
  unreadDms: Record<string, number>;
}) {
  const [tab, setTab] = useState<Tab>("all");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);

  const online = data.friends.filter((f) => f.online);
  const pendingCount = data.incoming.length + data.outgoing.length;

  async function add() {
    const u = name.trim();
    if (!u) return;
    setBusy(true);
    try {
      const r = await api<{ status: string }>("/friends", "POST", { username: u });
      toast(r.status === "accepted" ? `You and ${u} are now friends` : `Friend request sent to ${u}`);
      setName("");
      reload();
      if (r.status === "accepted") setTab("all");
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  }

  const act = (p: Promise<unknown>, okMsg?: string) =>
    p
      .then(() => {
        if (okMsg) toast(okMsg);
        reload();
      })
      .catch((e) => toast((e as Error).message, "error"));

  const renderFriend = (f: Friend) => {
    const mutual = f.close && f.close_back;
    const unread = unreadDms[f.id] ?? 0;
    return (
      <div className="f-row" key={f.id}>
        <Avatar name={f.username} userId={f.id} avatarUpdatedAt={f.avatar_updated_at} size={38} online={f.online} />
        <div className="f-info">
          <div className="f-name">
            <b>{f.username}</b>
            {mutual && <span className="pill pill-accent">Close Friend</span>}
            {unread > 0 && <span className="badge">{unread > 99 ? "99+" : unread}</span>}
          </div>
          <small>
            {f.close && !f.close_back
              ? "Waiting for them to mark you as Close Friend"
              : f.status_text
                ? f.status_text
                : f.online
                  ? "Online"
                  : "Offline"}
          </small>
        </div>
        <div className="f-actions">
          <Button
            size="sm"
            variant="secondary"
            icon={<MessageSquare size={15} strokeWidth={1.8} />}
            onClick={() => onOpenDm({ id: f.id, username: f.username })}
          >
            Message
          </Button>
          {mutual && f.online && (
            <Button
              size="sm"
              variant="primary"
              icon={<MonitorUp size={15} strokeWidth={1.8} />}
              onClick={() => void remote.request(f.id, f.username)}
            >
              Remote
            </Button>
          )}
          <Button
            size="sm"
            variant={f.close ? "primary" : "ghost"}
            icon={<Star size={15} strokeWidth={1.8} fill={f.close ? "currentColor" : "none"} />}
            title={f.close ? "Remove Close Friend" : "Mark as Close Friend (enables Remote Desktop)"}
            aria-label={f.close ? `Remove ${f.username} from Close Friends` : `Mark ${f.username} as Close Friend`}
            onClick={() => act(api(`/friends/${f.id}/close`, "PUT", { close: !f.close }))}
          />
          <DropdownMenu
            trigger={
              <Button size="sm" variant="ghost" icon={<MoreHorizontal size={16} strokeWidth={1.8} />} aria-label={`More options for ${f.username}`} />
            }
            items={[
              {
                label: f.close ? "Remove Close Friend" : "Mark as Close Friend",
                icon: <Star size={14} strokeWidth={1.8} />,
                onSelect: () => act(api(`/friends/${f.id}/close`, "PUT", { close: !f.close })),
              },
              "separator",
              {
                label: "Remove friend",
                icon: <UserMinus size={14} strokeWidth={1.8} />,
                destructive: true,
                onSelect: () => act(api(`/friends/${f.id}`, "DELETE"), `Removed ${f.username}`),
              },
              {
                label: "Block user",
                icon: <Ban size={14} strokeWidth={1.8} />,
                destructive: true,
                onSelect: () => act(api(`/blocks/${f.id}`, "POST"), `Blocked ${f.username}`),
              },
            ]}
          />
        </div>
      </div>
    );
  };

  const list = tab === "online" ? online : data.friends;

  return (
    <section className="friends-view">
      <header className="view-head">
        <div className="head-title">
          <Users size={18} strokeWidth={1.8} />
          <h2>Friends</h2>
        </div>
        <div className="tab-strip" role="tablist" aria-label="Friends filter">
          <button type="button" role="tab" aria-selected={tab === "online"} className={"tab-pill" + (tab === "online" ? " active" : "")} onClick={() => setTab("online")}>
            Online <span className="tab-count">{online.length}</span>
          </button>
          <button type="button" role="tab" aria-selected={tab === "all"} className={"tab-pill" + (tab === "all" ? " active" : "")} onClick={() => setTab("all")}>
            All <span className="tab-count">{data.friends.length}</span>
          </button>
          <button type="button" role="tab" aria-selected={tab === "pending"} className={"tab-pill" + (tab === "pending" ? " active" : "")} onClick={() => setTab("pending")}>
            Pending {pendingCount > 0 && <span className="badge">{pendingCount}</span>}
          </button>
          <button type="button" role="tab" aria-selected={tab === "blocked"} className={"tab-pill" + (tab === "blocked" ? " active" : "")} onClick={() => setTab("blocked")}>
            Blocked {data.blocked.length > 0 && <span className="tab-count">{data.blocked.length}</span>}
          </button>
          <Button size="sm" variant={tab === "add" ? "primary" : "secondary"} icon={<UserPlus size={15} strokeWidth={1.8} />} onClick={() => setTab("add")}>
            Add Friend
          </Button>
        </div>
      </header>

      <div className="friends-body">
        {tab === "add" && (
          <div className="add-friend-card">
            <h3>Add a Friend</h3>
            <p>Enter their Tiscord username to send a friend request. Mark each other with ★ Close Friend to enable Remote Desktop.</p>
            <form className="add-friend-form" onSubmit={(e) => { e.preventDefault(); void add(); }}>
              <Input
                size="lg"
                placeholder="Enter a username (e.g. alice)"
                value={name}
                onValueChange={setName}
                autoFocus
              />
              <Button type="submit" variant="primary" size="lg" loading={busy} disabled={!name.trim()}>
                Send Request
              </Button>
            </form>
          </div>
        )}

        {(tab === "online" || tab === "all") && (
          list.length > 0 ? (
            <div className="f-list">{list.map(renderFriend)}</div>
          ) : (
            <div className="empty-state">
              <Users size={36} strokeWidth={1.5} />
              <h3>{tab === "online" ? "No friends online right now" : "No friends yet"}</h3>
              <p>Add someone by username to start direct messaging or share your screen with Remote Desktop.</p>
              <Button variant="primary" icon={<UserPlus size={16} strokeWidth={1.8} />} onClick={() => setTab("add")}>
                Add Friend
              </Button>
            </div>
          )
        )}

        {tab === "pending" && (
          pendingCount > 0 ? (
            <div className="f-list">
              {data.incoming.length > 0 && <div className="f-sec">Incoming Requests — {data.incoming.length}</div>}
              {data.incoming.map((r) => (
                <div className="f-row" key={r.id}>
                  <Avatar name={r.username} size={38} />
                  <div className="f-info">
                    <b>{r.username}</b>
                    <small>Incoming friend request</small>
                  </div>
                  <div className="f-actions">
                    <Button size="sm" variant="primary" icon={<Check size={15} strokeWidth={2} />} onClick={() => act(api(`/friends/${r.id}/accept`, "POST"), `You and ${r.username} are now friends`)}>
                      Accept
                    </Button>
                    <Button size="sm" variant="ghost" icon={<X size={15} strokeWidth={2} />} onClick={() => act(api(`/friends/${r.id}`, "DELETE"), `Declined ${r.username}`)}>
                      Decline
                    </Button>
                  </div>
                </div>
              ))}
              {data.outgoing.length > 0 && <div className="f-sec">Sent Requests — {data.outgoing.length}</div>}
              {data.outgoing.map((r) => (
                <div className="f-row" key={r.id}>
                  <Avatar name={r.username} size={38} />
                  <div className="f-info">
                    <b>{r.username}</b>
                    <small>Pending approval</small>
                  </div>
                  <div className="f-actions">
                    <Button size="sm" variant="ghost" icon={<X size={15} strokeWidth={2} />} onClick={() => act(api(`/friends/${r.id}`, "DELETE"), `Cancelled request to ${r.username}`)}>
                      Cancel
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="empty-state">
              <Check size={36} strokeWidth={1.5} />
              <h3>No pending requests</h3>
              <p>Incoming and outgoing friend requests will appear here.</p>
            </div>
          )
        )}

        {tab === "blocked" && (
          data.blocked.length > 0 ? (
            <div className="f-list">
              {data.blocked.map((b) => (
                <div className="f-row" key={b.id}>
                  <Avatar name={b.username} size={38} />
                  <div className="f-info">
                    <b>{b.username}</b>
                    <small>Blocked user</small>
                  </div>
                  <div className="f-actions">
                    <Button size="sm" onClick={() => act(api(`/blocks/${b.id}`, "DELETE"), `Unblocked ${b.username}`)}>
                      Unblock
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="empty-state">
              <Ban size={36} strokeWidth={1.5} />
              <h3>No blocked users</h3>
              <p>Users you block can't send you friend requests or messages.</p>
            </div>
          )
        )}
      </div>
    </section>
  );
}
