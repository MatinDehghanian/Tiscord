import { useState } from "react";

import { avatarUrl, type PresenceStatus } from "../lib/api";
import { hueFor } from "../lib/util";

export function Avatar({
  name,
  nodeId,
  userId,
  avatarUpdatedAt,
  size = 36,
  online,
  presenceStatus,
  speaking,
}: {
  name: string;
  nodeId?: string;
  userId?: string;
  avatarUpdatedAt?: number | null;
  size?: number;
  online?: boolean;
  presenceStatus?: PresenceStatus;
  speaking?: boolean;
}) {
  const src = avatarUrl(userId, avatarUpdatedAt, nodeId);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const showImg = !!src && failedSrc !== src;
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
        <img className="avatar-img" src={src} alt="" onError={() => setFailedSrc(src)} />
      ) : (
        name.slice(0, 1).toUpperCase()
      )}
      {dotClass && <i className={dotClass} />}
    </span>
  );
}
