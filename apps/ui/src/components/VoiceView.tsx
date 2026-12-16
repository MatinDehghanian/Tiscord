import {
  Maximize2,
  Minimize2,
  ArrowRightLeft,
  HeadphoneOff,
  Lock,
  Menu,
  MessageSquare,
  MicOff,
  Monitor,
  MonitorOff,
  Music,
  PhoneOff,
  Radio,
  ShieldAlert,
  Star,
  User as UserIcon,
  Video,
  Volume2,
  VolumeX,
} from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Track } from "livekit-client";

import { type Channel, type Member, type VoiceMember } from "../lib/api";
import { hasPerm, PERM } from "../lib/permissions";
import { type Peer, useUserVolume, useVoice, voice } from "../lib/voice";
import { LiveBadge } from "./LiveBadge";
import { Avatar } from "./Avatar";
import { type CtxItem, openContextMenu } from "./ContextMenu";
import { PeerVolume } from "./PeerVolume";
import { Button } from "./ui";

export interface VoiceModPayload {
  server_muted?: boolean;
  server_deafened?: boolean;
  disconnect?: boolean;
  move_channel_id?: string;
}

export function TrackView({
  track,
  className,
  onReady,
}: {
  track: Track | MediaStreamTrack;
  className?: string;
  onReady?: (el: HTMLVideoElement) => (() => void) | void;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const el = ref.current!;
    if ("attach" in track) track.attach(el);
    else el.srcObject = new MediaStream([track]);
    el.muted = true; // screen-share audio plays through voice engine audioHost
    const cleanup = onReady?.(el);
    return () => {
      if ("detach" in track) track.detach(el);
      else el.srcObject = null;
      cleanup?.();
    };
  }, [track]); // eslint-disable-line react-hooks/exhaustive-deps
  return <video ref={ref} className={className} autoPlay playsInline />;
}

function PeerTile({
  enlarged, onExpand,
  peer,
  member,
  vstate,
  voiceChannels,
  currentChannelId,
  myPerms,
  onModerate,
  onOpenProfile,
}: {
  enlarged: boolean;
  onExpand: () => void;
  peer: Peer;
  member?: Member;
  vstate?: VoiceMember;
  voiceChannels: Channel[];
  currentChannelId: string;
  myPerms: number;
  onModerate: (userId: string, body: VoiceModPayload) => void;
  onOpenProfile: (userId: string, username: string, anchor: { x: number; y: number }) => void;
}) {
  useVoice();
  const localMuted = voice.isUserMuted(peer.identity);
  const vol = useUserVolume(peer.identity);
  const serverMuted = Boolean(vstate?.server_muted ?? member?.server_muted);
  const serverDeafened = Boolean(vstate?.server_deafened ?? member?.server_deafened);
  const selfDeafened = Boolean(vstate?.self_deafened);
  const priority = Boolean(vstate?.priority);

  const canMute = hasPerm(myPerms, PERM.VOICE_MUTE_MEMBERS);
  const canDeafen = hasPerm(myPerms, PERM.VOICE_DEAFEN_MEMBERS);
  const canMove = hasPerm(myPerms, PERM.VOICE_MOVE_MEMBERS);
  const otherVoice = voiceChannels.filter((c) => c.id !== currentChannelId);

  function openMenu(e: React.MouseEvent) {
    const items: CtxItem[] = [{ kind: "header", label: peer.name }];
    items.push({
      label: "View Profile",
      icon: <UserIcon size={14} strokeWidth={1.8} />,
      onSelect: () => onOpenProfile(peer.identity, peer.name, { x: e.clientX, y: e.clientY }),
    });
    if (!peer.isLocal) {
      items.push(
        "separator",
        {
          label: localMuted ? "Unmute for Me" : "Mute for Me (Local)",
          icon: localMuted ? <Volume2 size={14} strokeWidth={1.8} /> : <VolumeX size={14} strokeWidth={1.8} />,
          onSelect: () => voice.setUserMuted(peer.identity, !localMuted),
        },
        {
          label: `Volume: 50%${vol === 50 && !localMuted ? " ✓" : ""}`,
          icon: <Volume2 size={14} strokeWidth={1.8} />,
          onSelect: () => { voice.setUserMuted(peer.identity, false); voice.setUserVolume(peer.identity, 50); },
        },
        {
          label: `Volume: 100%${vol === 100 && !localMuted ? " ✓" : ""}`,
          icon: <Volume2 size={14} strokeWidth={1.8} />,
          onSelect: () => { voice.setUserMuted(peer.identity, false); voice.setUserVolume(peer.identity, 100); },
        },
        {
          label: `Volume: 150%${vol === 150 && !localMuted ? " ✓" : ""}`,
          icon: <Volume2 size={14} strokeWidth={1.8} />,
          onSelect: () => { voice.setUserMuted(peer.identity, false); voice.setUserVolume(peer.identity, 150); },
        },
        {
          label: `Volume: 200% (Boost)${vol === 200 && !localMuted ? " ✓" : ""}`,
          icon: <Volume2 size={14} strokeWidth={1.8} />,
          onSelect: () => { voice.setUserMuted(peer.identity, false); voice.setUserVolume(peer.identity, 200); },
        },
      );
      if (canMute || canDeafen || canMove) {
        items.push("separator");
        if (canMute) {
          items.push({
            label: serverMuted ? "Remove Server Mute" : "Server Mute",
            icon: <MicOff size={14} strokeWidth={1.8} />,
            destructive: !serverMuted,
            onSelect: () => onModerate(peer.identity, { server_muted: !serverMuted }),
          });
        }
        if (canDeafen) {
          items.push({
            label: serverDeafened ? "Remove Server Deafen" : "Server Deafen",
            icon: <HeadphoneOff size={14} strokeWidth={1.8} />,
            destructive: !serverDeafened,
            onSelect: () => onModerate(peer.identity, { server_deafened: !serverDeafened }),
          });
        }
        if (canMove) {
          for (const ch of otherVoice) {
            items.push({
              label: `Move to ${ch.name}`,
              icon: <ArrowRightLeft size={14} strokeWidth={1.8} />,
              onSelect: () => onModerate(peer.identity, { move_channel_id: ch.id }),
            });
          }
          items.push({
            label: "Disconnect from Voice",
            icon: <PhoneOff size={14} strokeWidth={1.8} />,
            destructive: true,
            onSelect: () => onModerate(peer.identity, { disconnect: true }),
          });
        }
      }
    }
    openContextMenu(e, items);
  }

  return (
    <div
      className={"v-tile" + (enlarged ? " enlarged" : "") + (peer.speaking ? " speaking" : "") + (peer.camera ? " has-cam" : "")}
      onContextMenu={openMenu}
    >
      {peer.camera ? (
        <TrackView track={peer.camera} className="v-tile-video" />
      ) : (
        <Avatar
          name={peer.name}
          userId={peer.identity}
          avatarUpdatedAt={member?.avatar_updated_at}
          size={76}
          speaking={peer.speaking}
        />
      )}
      <button type="button" className="v-expand" aria-pressed={enlarged}
        aria-label={(enlarged ? "Restore grid for " : "Enlarge ") + peer.name} onClick={onExpand}>
        {enlarged ? <Minimize2 size={17} /> : <Maximize2 size={17} />}
      </button>
      <div className="v-tile-footer">
        <div className="v-tile-name">
          {priority && (
            <span className="v-badge-prio" title="Priority Speaker">
              <Star size={12} strokeWidth={2} fill="currentColor" />
            </span>
          )}
          {serverMuted ? (
            <span className="v-flag danger" title="Server Muted"><MicOff size={13} strokeWidth={2} /></span>
          ) : peer.micMuted ? (
            <span className="v-flag" title="Muted"><MicOff size={13} strokeWidth={2} /></span>
          ) : null}
          {serverDeafened ? (
            <span className="v-flag danger" title="Server Deafened"><HeadphoneOff size={13} strokeWidth={2} /></span>
          ) : selfDeafened ? (
            <span className="v-flag" title="Deafened"><HeadphoneOff size={13} strokeWidth={2} /></span>
          ) : null}
          <span className="nav-label">{member?.nickname || peer.name}</span>
          {peer.cameraOn && <Video size={14} aria-label="Camera on" />}
          {peer.sharing && <LiveBadge name={peer.name} watching={peer.watching}
            onWatch={peer.isLocal ? undefined : enabled => voice.watch(enabled ? peer.identity : null)} />}
          {peer.isLocal && <span className="you-tag">You</span>}
          {!peer.isLocal && localMuted && <span className="v-flag danger" title="Muted for you"><VolumeX size={13} strokeWidth={2} /></span>}
        </div>
        {!peer.isLocal && (
          <div className="v-tile-vol">
            <button
              type="button"
              className={"v-mute-btn" + (localMuted ? " on" : "")}
              title={localMuted ? "Unmute for me" : "Mute for me (local)"}
              aria-label={localMuted ? `Unmute ${peer.name} for me` : `Mute ${peer.name} for me`}
              onClick={() => voice.setUserMuted(peer.identity, !localMuted)}
            >
              {localMuted ? <VolumeX size={14} strokeWidth={1.8} /> : <Volume2 size={14} strokeWidth={1.8} />}
            </button>
            <PeerVolume id={peer.identity} name={peer.name} value={localMuted ? 0 : vol} />
          </div>
        )}
      </div>
    </div>
  );
}

export function VoiceView({
  onOpenMenu,
  voiceChannels,
  presence,
  members,
  myPerms,
  chatOpen,
  chatUnread = 0,
  onToggleChat,
  onModerate,
  onOpenProfile,
  onOpenSoundboard,
  onOpenWhisper,
  onOpenStreamPicker,
}: {
  voiceChannels: Channel[];
  onOpenMenu: () => void;
  presence: VoiceMember[];
  members: Member[];
  myPerms: number;
  chatOpen?: boolean;
  chatUnread?: number;
  onToggleChat?: () => void;
  onModerate: (userId: string, body: VoiceModPayload) => void;
  onOpenProfile: (userId: string, username: string, anchor: { x: number; y: number }) => void;
  onOpenSoundboard: () => void;
  onOpenWhisper: () => void;
  onOpenStreamPicker: () => void;
}) {
  const v = useVoice();
  const [focus, setFocus] = useState<string | null>(null);
  const watchingId = v.peers.find(p => p.watching)?.identity;
  useEffect(() => setFocus(watchingId ?? null), [watchingId]);
  const [expanded, setExpanded] = useState<string | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const selected = v.peers.find(p => p.identity === expanded);
  const expandedCamera = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (expanded && bodyRef.current) bodyRef.current.scrollTop = 0;
  }, [expanded]);
  useEffect(() => setExpanded(null), [watchingId, v.channel?.id]);
  useEffect(() => {
    if (!selected || (expandedCamera.current === selected.identity && !selected.cameraOn)) setExpanded(null);
    expandedCamera.current = selected?.cameraOn ? selected.identity : null;
  }, [selected]);
  useEffect(() => {
    if (!expanded) return;
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented && !document.querySelector('[role="dialog"], [role="menu"], .thread-pane, .search-bar, .reply-bar')) setExpanded(null);
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [expanded]);
  const screens = v.peers.filter((p) => p.screen);
  const focused = screens.find((p) => p.identity === focus) ?? screens[0];

  if (!v.channel) return null;
  const bitrateKbps = Math.round((v.channel.bitrate ?? 64000) / 1000);

  return (
    <section className="voice-view">
      <header className="view-head">
        <div className="head-title">
          <button type="button" className="ico-btn mobile-only" aria-label="Menu" onClick={onOpenMenu}>
            <Menu size={18} />
          </button>
          <Volume2 size={18} strokeWidth={1.8} />
          <h2>{v.channel.name}</h2>
          {v.region && <span className="region-badge">{v.region}{v.audioOnly && " · Audio only"}</span>}
          <span className="head-meta">
            {v.status === "connecting"
              ? "Connecting…"
              : `${v.peers.length}${v.channel.user_limit ? ` / ${v.channel.user_limit}` : ""} connected · ${bitrateKbps} kbps`}
          </span>
        </div>
        <div className="head-actions">
          {v.e2eeActive && (
            <div
              className="node-tag pq"
              style={{ padding: "5px 10px", fontSize: 12 }}
              title={v.e2eeCode ? `Voice SFrame 256-bit Epoch #${v.e2eeEpoch} · Code: ${v.e2eeCode}` : "Post-Quantum E2EE Voice"}
            >
              <Lock size={13} strokeWidth={2.2} />
              <span>PQ-E2EE Voice{v.e2eeEpoch ? ` #${v.e2eeEpoch}` : ""}</span>
            </div>
          )}
          {(v.serverMuted || v.serverDeafened || !v.canSpeak) && (
            <div className="v-enforced-pill">
              <ShieldAlert size={14} strokeWidth={2} />
              <span>
                {v.serverDeafened
                  ? "Server Deafened"
                  : v.serverMuted
                    ? "Server Muted"
                    : "Listen-only"}
              </span>
            </div>
          )}
          <Button
            size="sm"
            variant={v.whispering ? "danger" : "ghost"}
            icon={<Radio size={14} strokeWidth={1.8} />}
            aria-label={v.whispering ? "Stop Whisper" : "Whisper"}
            title="TeamSpeak Whisper Lists"
            onClick={() => (v.whispering ? void voice.stopWhisper() : onOpenWhisper())}
          >
            {v.whispering ? "Stop Whisper" : "Whisper"}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            icon={<Music size={14} strokeWidth={1.8} />}
            aria-label="Soundboard"
            title="Server Soundboard"
            onClick={onOpenSoundboard}
          >
            Soundboard
          </Button>
          <Button
            size="sm"
            variant={v.sharing ? "primary" : "secondary"}
            title={v.sharing ? "Stop Stream" : "Stream"}
            aria-label={v.sharing ? "Stop Stream" : "Stream"}
            icon={v.sharing ? <MonitorOff size={14} strokeWidth={1.8} /> : <Monitor size={14} strokeWidth={1.8} />}
            disabled={v.audioOnly || (!v.sharing && !v.canSpeak)}
            onClick={() => (v.sharing ? void voice.toggleShare() : onOpenStreamPicker())}
          >
            {v.sharing ? "Stop Stream" : "Stream"}
          </Button>
          {onToggleChat && (
            <Button
              size="sm"
              variant={chatOpen ? "primary" : "ghost"}
              icon={<MessageSquare size={14} strokeWidth={1.8} />}
              title={chatOpen ? "Hide Voice Text Chat" : "Open Voice Text Chat"}
              aria-label={chatOpen ? "Hide Voice Text Chat" : "Open Voice Text Chat"}
              onClick={onToggleChat}
            >
              Chat{!chatOpen && chatUnread > 0 ? ` (${chatUnread > 99 ? "99+" : chatUnread})` : ""}
            </Button>
          )}
        </div>
      </header>

      <div ref={bodyRef} className="voice-body">
        {v.incomingWhisper && (
          <div className="voice-live-banner whisper">
            <Radio size={15} strokeWidth={2} />
            <span>Incoming whisper from <b>{v.incomingWhisper.fromUsername}</b></span>
          </div>
        )}
        {v.lastSound && (
          <div className="voice-live-banner sound">
            <span>{v.lastSound.emoji}</span>
            <span><b>{v.lastSound.byUsername}</b> played <b>{v.lastSound.name}</b></span>
          </div>
        )}
        {watchingId && !screens.some(p => p.identity === watchingId) && <div className="strip">
          <span>Connecting to stream…</span>
          <Button size="sm" variant="secondary" onClick={() => voice.watch(null)}>Cancel</Button>
        </div>}
        {!selected && focused?.screen && (
          <div className="stage">
            <TrackView track={focused.screen} className="stage-video" />
            <div className="stage-label">
              <Monitor size={14} strokeWidth={1.8} />
              <span>{focused.name}'s screen</span>
              {focused.watching && <Button size="sm" variant="secondary" onClick={() => voice.watch(null)}>Stop watching</Button>}
            </div>
          </div>
        )}
        {!selected && screens.length > 1 && (
          <div className="strip">
            {screens.map((p) => (
              <Button key={p.identity} size="sm" variant={p === focused ? "primary" : "secondary"} onClick={() => setFocus(p.identity)}>
                {p.name}'s screen
              </Button>
            ))}
          </div>
        )}
        <div className={"v-grid" + (selected ? " expanded" : focused ? " compact" : "")}>
          {v.peers.map((p) => (
            <PeerTile
              key={p.identity}
              enlarged={selected === p}
              onExpand={() => setExpanded(selected === p ? null : p.identity)}
              peer={p}
              member={members.find((m) => m.id === p.identity)}
              vstate={presence.find((x) => x.user_id === p.identity)}
              voiceChannels={voiceChannels}
              currentChannelId={v.channel!.id}
              myPerms={myPerms}
              onModerate={onModerate}
              onOpenProfile={onOpenProfile}
            />
          ))}
        </div>
      </div>
    </section>
  );
}
