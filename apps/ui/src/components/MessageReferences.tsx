import { createContext, useContext, useMemo, useState, type ReactNode } from "react";
import type { Channel, GuildRole, Member, User } from "../lib/api";
import { Input, Modal } from "./ui";

type Person = Pick<User, "id" | "username">;
type Audience = { name: string; roleId?: string; online?: boolean };
type Action = { label: string; open: (anchor: DOMRect) => void };
type Resolve = (kind: string, target: string, explicit: boolean) => Action | undefined;
const References = createContext<Resolve>(() => undefined);

function indexByName<T extends { id: string }>(items: T[], name: (item: T) => string) {
  const ids = new Map<string, T>();
  const names = new Map<string, T | undefined>();
  for (const item of items) {
    if (ids.has(item.id)) continue;
    ids.set(item.id, item);
    const key = name(item).toLowerCase();
    // Duplicate names need an explicit ID to avoid opening the wrong destination.
    names.set(key, names.has(key) ? undefined : item);
  }
  return (key: string, explicit: boolean) => (explicit ? ids.get(key) : undefined) ?? names.get(key.toLowerCase());
}

type Props = {
  children: ReactNode;
  people: Person[];
  guildMembers?: Member[];
  channels?: Channel[];
  roles?: GuildRole[];
  onProfile: (id: string, name: string, anchor: { x: number; y: number }) => void;
  onChannel: (destination: { guildId: string; channelId: string }) => void;
};

export function MessageReferences({ children, people, guildMembers, channels, roles, onProfile, onChannel }: Props) {
  const [audience, setAudience] = useState<Audience | null>(null);
  const [query, setQuery] = useState("");
  const person = useMemo(() => indexByName(people, p => p.username), [people]);
  const channel = useMemo(() => indexByName(channels ?? [], c => c.name), [channels]);
  const role = useMemo(() => indexByName(roles ?? [], r => r.name.replace(/^@/, "")), [roles]);
  const inGuild = !!guildMembers;
  const resolve = useMemo<Resolve>(() => (kind, target, explicit) => {
    if (kind === "#") {
      const c = channel(target, explicit);
      if (c) return { label: "#" + c.name, open: () => onChannel({ guildId: c.guild_id, channelId: c.id }) };
      return;
    }
    const key = target.toLowerCase();
    if (inGuild && !explicit && (key === "everyone" || key === "here")) {
      return { label: "@" + key, open: () => setAudience({ name: key, online: key === "here" }) };
    }
    if (kind !== "@&") {
      const p = person(target, explicit);
      if (p) return { label: "@" + p.username, open: r => onProfile(p.id, p.username, { x: r.left, y: r.bottom + 6 }) };
    }
    if (kind === "@&" || !explicit) {
      const r = role(target, explicit);
      if (r) {
        const name = r.name.replace(/^@/, "");
        return { label: "@" + name, open: () => setAudience({ name, roleId: r.is_default ? undefined : r.id }) };
      }
    }
  }, [channel, person, role, inGuild, onChannel, onProfile]);

  const matches = useMemo(() => {
    if (!audience || !guildMembers) return [];
    const key = query.trim().toLowerCase();
    return guildMembers.filter(m => (!audience.online || m.online) &&
      (!audience.roleId || m.roles?.some(r => r.id === audience.roleId)) &&
      (m.username.toLowerCase().includes(key) || m.nickname?.toLowerCase().includes(key)));
  }, [audience, guildMembers, query]);
  function close() { setAudience(null); setQuery(""); }
  return (
    <References.Provider value={resolve}>
      {children}
      {audience && guildMembers && (
        <Modal open onClose={close} title={`@${audience.name} · ${matches.length}`} size="sm">
          <div className="modal-stack">
            <Input aria-label="Search members" placeholder="Search members" value={query} onValueChange={setQuery} />
            <div className="mention-members">
              {matches.slice(0, 50).map(m => (
                <button key={m.id} type="button" onClick={e => {
                  const rect = e.currentTarget.getBoundingClientRect();
                  close();
                  onProfile(m.id, m.username, { x: rect.left, y: rect.top });
                }}>
                  {m.nickname && m.nickname + " "}@{m.username}
                </button>
              ))}
              {!matches.length && <small>No matching members</small>}
              {matches.length > 50 && <small>Showing the first 50. Search to narrow the list.</small>}
            </div>
          </div>
        </Modal>
      )}
    </References.Provider>
  );
}

export function MessageReference({ kind, target, explicit = false, me = false, code = false }: {
  kind: string; target: string; explicit?: boolean; me?: boolean; code?: boolean;
}) {
  const resolve = useContext(References);
  const action = resolve(kind, target, explicit);
  const label = (kind === "#" ? "#" : "@") + target;
  const className = "md-mention" + (me ? " me" : "");
  if (!action) {
    if (code) return <code className="md-code">{label}</code>;
    return kind === "#" && !explicit ? label : <span className={className}>{label}</span>;
  }
  return (
    <button type="button" dir="auto" className={className} onClick={e => {
      e.stopPropagation();
      action.open(e.currentTarget.getBoundingClientRect());
    }}>{action.label}</button>
  );
}
