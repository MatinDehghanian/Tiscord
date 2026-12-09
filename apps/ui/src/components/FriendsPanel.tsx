import { Button, Glass, ScrollArea, SearchField } from "glisse";
import { Check, MonitorUp, Star, X } from "lucide-react";
import { useState } from "react";

import { api, type Friend, type FriendsResponse } from "../lib/api";
import { remote } from "../lib/remote";
import { toast } from "../lib/toast";
import { Avatar } from "./Avatar";

export function FriendsPanel({ data, reload }: { data: FriendsResponse; reload: () => void }) {
  const [name, setName] = useState("");
  const online = data.friends.filter((f) => f.online);
  const offline = data.friends.filter((f) => !f.online);

  async function add() {
    const u = name.trim();
    if (!u) return;
    try {
      const r = await api<{ status: string }>("/friends", "POST", { username: u });
      toast(r.status === "accepted" ? `You and ${u} are now friends` : `Friend request sent to ${u}`);
      setName(""); reload();
    } catch (e) { toast((e as Error).message, "error"); }
  }
  const act = (p: Promise<unknown>) => p.then(reload).catch((e) => toast((e as Error).message, "error"));

  const row = (f: Friend) => {
    const mutual = f.close && f.close_back;
    return (
      <div className={"friend" + (f.online ? "" : " off")} key={f.id}>
        <Avatar name={f.username} size={34} online={f.online} />
        <div className="who"><b>{f.username}</b><small>{f.close && !f.close_back ? "Waiting for them to add you back" : mutual ? "Close Friend" : f.online ? "Online" : "Offline"}</small></div>
        {mutual && f.online && (
          <Button size="sm" icon={<MonitorUp size={15} />} aria-label={`Ask ${f.username} for remote desktop`} title="Ask to remote desktop" onClick={() => void remote.request(f.id, f.username)} />
        )}
        <Button size="sm" variant={f.close ? "filled" : "glass"} icon={<Star size={15} fill={f.close ? "currentColor" : "none"} />} aria-label={f.close ? `Remove ${f.username} from Close Friends` : `Add ${f.username} to Close Friends`} title="Close Friend: lets you ask each other for remote desktop (both must enable)" onClick={() => act(api(`/friends/${f.id}/close`, "PUT", { close: !f.close }))} />
      </div>
    );
  };

  return (
    <Glass className="panel friends" variant="regular">
      <h3>Friends</h3>
      <SearchField aria-label="Add friend by username" placeholder="Add friend by username" value={name} onValueChange={setName} onKeyDown={(e) => e.key === "Enter" && void add()} />
      <ScrollArea className="friend-scroll">
        {data.incoming.length > 0 && <h4>Requests — {data.incoming.length}</h4>}
        {data.incoming.map((r) => (
          <div className="friend" key={r.id}>
            <Avatar name={r.username} size={34} />
            <div className="who"><b>{r.username}</b><small>Wants to be friends</small></div>
            <Button size="sm" variant="filled" icon={<Check size={15} />} aria-label={`Accept ${r.username}`} onClick={() => act(api(`/friends/${r.id}/accept`, "POST"))} />
          </div>
        ))}
        {online.length > 0 && <h4>Online — {online.length}</h4>}
        {online.map(row)}
        {offline.length > 0 && <h4>Offline — {offline.length}</h4>}
        {offline.map(row)}
        {data.outgoing.length > 0 && <h4>Pending — {data.outgoing.length}</h4>}
        {data.outgoing.map((r) => (
          <div className="friend off" key={r.id}><Avatar name={r.username} size={34} /><div className="who"><b>{r.username}</b><small>Request sent</small></div><X size={14} opacity={0.4} /></div>
        ))}
        {data.friends.length + data.incoming.length + data.outgoing.length === 0 && (
          <p className="hint pad">Add a friend by username. Mark each other with ★ Close Friend to unlock remote desktop.</p>
        )}
      </ScrollArea>
    </Glass>
  );
}
