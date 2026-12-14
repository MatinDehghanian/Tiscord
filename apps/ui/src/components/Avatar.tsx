import { createContext, useContext, useState } from "react";

import { avatarUrl, guildAvatarUrl, type PresenceStatus } from "../lib/api";
import { hueFor } from "../lib/util";

export const GuildAvatars = createContext<ReadonlyMap<string, string> | null>(null);

export function Avatar({
  name,
  nodeId,
  userId,
  avatarUpdatedAt,
  guildAvatarKey,
  size = 36,
  online,
  presenceStatus,
  speaking,
}: {
  name: string;
  nodeId?: string;
  userId?: string;
  avatarUpdatedAt?: number | "unknown" | null;
  guildAvatarKey?: string | null;
  size?: number;
  online?: boolean;
  presenceStatus?: PresenceStatus;
  speaking?: boolean;
}) {
  const guildAvatars = useContext(GuildAvatars);
  const [failedGuild, setFailedGuild] = useState<string | null>(null);
  const [failedGlobal, setFailedGlobal] = useState<string | null>(null);
  const specific = guildAvatarUrl(guildAvatarKey === undefined && userId ? guildAvatars?.get(userId) : guildAvatarKey, nodeId);
  const global = avatarUrl(userId, avatarUpdatedAt, nodeId);
  const src = specific && specific !== failedGuild ? specific : global !== failedGlobal ? global : null;
  const showImg = Boolean(src);
  const hue = hueFor(name);

  const dotClass =
    presenceStatus && presenceStatus !== "offline" && presenceStatus !== "invisible"
      ? `presence st-${presenceStatus}`
      : online !== undefined
        ? "presence" + (online ? " on" : "")
        : presenceStatus
          ? "presence"
          : null;

  return (
    <span
      className={"avatar" + (speaking ? " speaking" : "") + (showImg ? " has-img" : "")}
      style={{
        width: size,
        height: size,
        fontSize: size * 0.42,
        background: showImg
          ? "var(--bg-elev)"
          : `linear-gradient(145deg, oklch(0.72 0.17 ${hue}), oklch(0.5 0.2 ${hue + 40}))`,
      }}
      aria-hidden="true"
    >
      {showImg ? (
        <img className="avatar-img" src={src ?? undefined} alt="" onError={() => {
          if (src === specific) setFailedGuild(src);
          else setFailedGlobal(src);
        }} />
      ) : (
        name.slice(0, 1).toUpperCase()
      )}
      {dotClass && <i className={dotClass} />}
    </span>
  );
}
