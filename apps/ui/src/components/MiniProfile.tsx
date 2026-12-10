import { Gamepad2, MessageSquare, MonitorUp, Phone, Settings, Star, UserPlus, Video } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { formatElapsed } from "../lib/activity";
import { type GameActivity, gameIconUrl } from "../lib/api";
import { hueFor } from "../lib/util";
import { Avatar } from "./Avatar";
import { Button } from "./ui";

export interface MiniProfileData {
  id: string;
  username: string;
  online?: boolean;
  role?: "owner" | "admin" | "member";
  statusText?: string | null;
  avatarUpdatedAt?: number | null;
  activity?: GameActivity | null;
  isSelf?: boolean;
  isFriend?: boolean;
  isClose?: boolean;
  isMutualClose?: boolean;
  anchor: { x: number; y: number };
}

export function MiniProfile({
  profile,
  onClose,
  onMessage,
  onVoiceCall,
  onVideoCall,
  onRemote,
  onAddFriend,
  onToggleClose,
  onOpenSettings,
}: {
  profile: MiniProfileData | null;
  onClose: () => void;
  onMessage: () => void;
  onVoiceCall: () => void;
  onVideoCall: () => void;
  onRemote: () => void;
  onAddFriend: () => void;
  onToggleClose: () => void;
  onOpenSettings: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: 0, top: 0 });
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!profile) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [onClose, profile]);

  useEffect(() => {
    if (!profile?.activity) return;
    const t = window.setInterval(() => setTick((n) => n + 1), 1000);
    return () => window.clearInterval(t);
  }, [profile?.activity]);

  useLayoutEffect(() => {
    if (!profile || !ref.current) return;
    const rect = ref.current.getBoundingClientRect();
    const pad = 12;
    let left = profile.anchor.x;
    let top = profile.anchor.y;
    if (left + rect.width + pad > window.innerWidth) {
      left = Math.max(pad, profile.anchor.x - rect.width - 12);
    }
    if (top + rect.height + pad > window.innerHeight) {
      top = Math.max(pad, window.innerHeight - rect.height - pad);
    }
    setPos({ left: Math.max(pad, left), top: Math.max(pad, top) });
  }, [profile]);

  if (!profile) return null;

  const hue = hueFor(profile.username);
  const elapsed = profile.activity ? formatElapsed(profile.activity.started_at, Date.now() + tick * 0) : "";

  return (
    <div
      ref={ref}
      className="mini-profile"
      role="dialog"
      aria-label={`${profile.username} profile`}
      style={{ left: pos.left, top: pos.top }}
    >
      <div
        className="mp-banner"
        style={{ background: `linear-gradient(135deg, oklch(0.58 0.16 ${hue}), oklch(0.36 0.14 ${hue + 38}))` }}
      />
      <div className="mp-head">
        <div className="mp-avatar-ring">
          <Avatar
            name={profile.username}
            userId={profile.id}
            avatarUpdatedAt={profile.avatarUpdatedAt}
            size={64}
            online={profile.online}
          />
        </div>
        <div className="mp-badges">
          {profile.role && profile.role !== "member" && (
            <span className={"role-pill " + profile.role}>{profile.role === "owner" ? "Owner" : "Admin"}</span>
          )}
          {profile.isMutualClose && <span className="pill pill-accent">★ Close Friend</span>}
        </div>
      </div>

      <div className="mp-body">
        <div className="mp-identity">
          <h3>{profile.username}</h3>
          <small>{profile.online ? "Online" : "Offline"}</small>
        </div>

        {profile.statusText && (
          <div className="mp-status" dir="auto">
            {profile.statusText}
          </div>
        )}

        {profile.activity && (
          <div className="mp-activity">
            <div className="mp-act-head">
              <Gamepad2 size={12} strokeWidth={2} />
              <span>Playing a Game</span>
            </div>
            <div className="mp-act-row">
              <img className="mp-game-ico" src={gameIconUrl(profile.activity.game_id)} alt="" />
              <div className="mp-act-meta">
                <b>{profile.activity.name}</b>
                <small>{elapsed} elapsed</small>
              </div>
            </div>
          </div>
        )}

        <div className="mp-actions">
          {profile.isSelf ? (
            <Button size="sm" variant="secondary" icon={<Settings size={14} strokeWidth={1.8} />} block onClick={() => { onClose(); onOpenSettings(); }}>
              Edit Profile &amp; Activity
            </Button>
          ) : profile.isFriend ? (
            <>
              <Button size="sm" variant="primary" icon={<MessageSquare size={14} strokeWidth={1.8} />} onClick={() => { onClose(); onMessage(); }}>
                Message
              </Button>
              {profile.online && (
                <>
                  <Button size="sm" variant="secondary" icon={<Phone size={14} strokeWidth={1.8} />} title="Voice call" aria-label="Voice call" onClick={() => { onClose(); onVoiceCall(); }} />
                  <Button size="sm" variant="secondary" icon={<Video size={14} strokeWidth={1.8} />} title="Video call" aria-label="Video call" onClick={() => { onClose(); onVideoCall(); }} />
                </>
              )}
              {profile.isMutualClose && profile.online && (
                <Button size="sm" variant="secondary" icon={<MonitorUp size={14} strokeWidth={1.8} />} title="Ask to Remote Desktop" aria-label="Ask to Remote Desktop" onClick={() => { onClose(); onRemote(); }} />
              )}
              <Button
                size="sm"
                variant={profile.isClose ? "primary" : "ghost"}
                icon={<Star size={14} strokeWidth={1.8} fill={profile.isClose ? "currentColor" : "none"} />}
                title={profile.isClose ? "Remove Close Friend" : "Mark as Close Friend"}
                aria-label="Toggle Close Friend"
                onClick={() => { onToggleClose(); onClose(); }}
              />
            </>
          ) : (
            <Button size="sm" variant="primary" icon={<UserPlus size={14} strokeWidth={1.8} />} block onClick={() => { onAddFriend(); onClose(); }}>
              Add Friend
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
