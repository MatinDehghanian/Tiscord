import { Button, ContextMenu, Glass, Slider } from "glisse";
import { MicOff, Monitor, Volume2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { Track } from "livekit-client";

import { type Peer, useVoice, voice } from "../lib/voice";
import { Avatar } from "./Avatar";

export function TrackView({ track, className, onReady }: { track: Track; className?: string; onReady?: (el: HTMLVideoElement) => (() => void) | void }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const el = ref.current!;
    track.attach(el);
    el.muted = true; // screen-share audio is played through the voice engine's audio host
    const cleanup = onReady?.(el);
    return () => { track.detach(el); cleanup?.(); };
  }, [track]); // eslint-disable-line react-hooks/exhaustive-deps
  return <video ref={ref} className={className} autoPlay playsInline />;
}

function PeerTile({ peer }: { peer: Peer }) {
  useVoice(); // re-render on local-mute changes
  const muted = voice.isUserMuted(peer.identity);
  const tile = (
    <Glass className={"tile" + (peer.speaking ? " speaking" : "") + (peer.camera ? " has-cam" : "")} variant="regular" tabIndex={0}>
      {peer.camera ? (
        <TrackView track={peer.camera} className="tile-video" />
      ) : (
        <Avatar name={peer.name} size={84} speaking={peer.speaking} />
      )}
      <div className="tile-name">
        {(peer.micMuted || muted) && <MicOff size={14} aria-label="Muted" />}
        {peer.name}{peer.isLocal && " (you)"}
      </div>
    </Glass>
  );
  if (peer.isLocal) return tile;
  return (
    <ContextMenu aria-label={`Options for ${peer.name}`} items={[
      { label: muted ? "Unmute for me" : "Mute for me", onSelect: () => voice.setUserMuted(peer.identity, !muted) },
      { label: "Reset volume", onSelect: () => voice.setUserVolume(peer.identity, 100) },
    ]}>
      {tile}
    </ContextMenu>
  );
}

export function VoiceView() {
  const v = useVoice();
  const [focus, setFocus] = useState<string | null>(null);
  const screens = v.peers.filter((p) => p.screen);
  const focused = screens.find((p) => p.identity === focus) ?? screens[0];

  if (!v.channel) return null;
  return (
    <section className="voice-view">
      <header className="voice-head"><Volume2 size={18} /><b>{v.channel.name}</b><span>{v.status === "connecting" ? "Connecting…" : `${v.peers.length} in channel`}</span></header>
      {focused?.screen && (
        <Glass className="stage" variant="clear">
          <TrackView track={focused.screen} className="stage-video" />
          <div className="stage-label"><Monitor size={14} /> {focused.name}'s screen</div>
        </Glass>
      )}
      {screens.length > 1 && (
        <div className="strip">
          {screens.map((p) => <Button key={p.identity} size="sm" variant={p === focused ? "filled" : "glass"} onClick={() => setFocus(p.identity)}>{p.name}</Button>)}
        </div>
      )}
      <div className={"tiles" + (focused ? " small" : "")}>
        {v.peers.map((p) => <PeerTile key={p.identity} peer={p} />)}
      </div>
      {v.peers.some((p) => !p.isLocal) && (
        <Glass className="vol-panel" variant="regular">
          <b>Volumes</b>
          {v.peers.filter((p) => !p.isLocal).map((p) => (
            <label key={p.identity}><span>{p.name}</span>
              <Slider aria-label={`${p.name} volume`} min={0} max={100} value={voice.getUserVolume(p.identity)} onValueChange={(n) => voice.setUserVolume(p.identity, n)} />
            </label>
          ))}
        </Glass>
      )}
    </section>
  );
}
