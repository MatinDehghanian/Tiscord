import { ExternalLink, Maximize, Minimize, PictureInPicture2 } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Track } from "livekit-client";
import { TrackView } from "./TrackView";
import { streamWatch } from "../lib/streamWatch";

export function ScreenShareView({ track, children }: { track: Track | MediaStreamTrack; children?: ReactNode }) {
  const player = useRef<HTMLDivElement>(null);
  const [mode, setMode] = useState<"inline" | "fullscreen" | "window">("inline");
  const [idle, setIdle] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  const expanded = mode !== "inline";

  function reveal() {
    setIdle(false);
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setIdle(true), 2500);
  }

  useEffect(() => {
    const el = player.current!;
    function sync() {
      if (document.fullscreenElement === el) setMode("fullscreen");
      else setMode(current => current === "fullscreen" ? "inline" : current);
    }
    document.addEventListener("fullscreenchange", sync);
    return () => {
      clearTimeout(timer.current);
      document.removeEventListener("fullscreenchange", sync);
    };
  }, []);

  useEffect(() => {
    if (!expanded) return;
    reveal();
    const el = player.current!;
    // The top layer escapes the voice grid's size containment on WebViews.
    if (mode === "window" && el.showPopover) {
      el.setAttribute("popover", "manual");
      el.showPopover();
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      if (document.fullscreenElement === el) void document.exitFullscreen();
      else setMode("inline");
    }
    window.addEventListener("keydown", escape, true);
    return () => {
      window.removeEventListener("keydown", escape, true);
      el.removeAttribute("popover");
      clearTimeout(timer.current);
    };
  }, [mode, expanded]);

  async function toggle() {
    const el = player.current!;
    if (document.fullscreenElement === el) {
      await document.exitFullscreen();
    } else if (expanded) {
      setMode("inline");
    } else {
      try {
        await el.requestFullscreen();
      } catch {
        if (el.isConnected) setMode("window");
      }
    }
  }

  useEffect(() => () => {
    void streamWatch.closeAll();
  }, [track]);

  async function togglePiP() {
    const video = player.current?.querySelector("video") ?? null;
    await streamWatch.togglePiP(video).catch(() => {});
  }

  function togglePopout() {
    if (streamWatch.hasPopout()) {
      streamWatch.closePopout();
      return;
    }
    const video = player.current?.querySelector("video") ?? null;
    const src = video?.srcObject instanceof MediaStream ? video.srcObject : null;
    streamWatch.openPopout("Tiscord Stream", src);
  }

  const label = expanded ? "Exit fullscreen" : "Fullscreen screen share";
  return (
    <div ref={player} className={"share-player" + (expanded ? " expanded" : "") + (expanded && idle ? " idle" : "")}
      onPointerMove={expanded ? reveal : undefined} onPointerDown={expanded ? reveal : undefined}
      onFocus={expanded ? reveal : undefined}
      onDoubleClick={e => { if (e.target instanceof HTMLVideoElement) void toggle(); }}>
      <TrackView track={track} className="stage-video" />
      {children}
      <div style={{ position: "absolute", right: 12, bottom: 12, display: "flex", gap: 6, zIndex: 4 }}>
        <button type="button" className="share-fullscreen" style={{ position: "static" }} title="Picture-in-Picture" aria-label="Picture-in-Picture"
          onClick={() => void togglePiP()}>
          <PictureInPicture2 size={18} />
        </button>
        <button type="button" className="share-fullscreen" style={{ position: "static" }} title="Popout stream window" aria-label="Popout stream window"
          onClick={togglePopout}>
          <ExternalLink size={18} />
        </button>
        <button type="button" className="share-fullscreen" style={{ position: "static" }} title={label} aria-label={label}
          aria-pressed={expanded} onClick={() => void toggle()}>
          {expanded ? <Minimize size={18} /> : <Maximize size={18} />}
        </button>
      </div>
    </div>
  );
}
