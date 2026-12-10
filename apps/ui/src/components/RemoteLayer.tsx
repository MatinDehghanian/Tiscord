import { MonitorUp, Square } from "lucide-react";
import { useEffect } from "react";

import { captureInput, remote, useRemote } from "../lib/remote";
import { isDesktop } from "../lib/session";
import { toast } from "../lib/toast";
import { TrackView } from "./VoiceView";
import { Button, ConfirmDialog } from "./ui";

export function RemoteLayer() {
  const r = useRemote();

  useEffect(() => {
    if (r.notice) {
      toast(r.notice, "error");
      remote.dismissNotice();
    }
  }, [r.notice]);

  return (
    <>
      <ConfirmDialog
        open={!!r.incoming}
        dismissible={false}
        title={r.incoming ? `${r.incoming.from} wants to view your screen` : ""}
        description={`Nothing is shared unless you accept, and you can stop at any time${isDesktop ? " (or press Ctrl/Cmd + Alt + Shift + Q)" : ""}.`}
        actions={
          <>
            <Button variant="ghost" onClick={() => void remote.respond(false)}>Decline</Button>
            <Button onClick={() => void remote.respond(true, "view")}>View only</Button>
            {isDesktop && (
              <Button variant="primary" onClick={() => void remote.respond(true, "control")}>Allow control</Button>
            )}
          </>
        }
      />

      {r.outgoing && (
        <div className="remote-pill">
          <MonitorUp size={16} strokeWidth={1.8} />
          <span>Waiting for <b>{r.outgoing.name}</b> to accept…</span>
          <Button size="sm" onClick={() => void remote.cancelOutgoing()}>Cancel</Button>
        </div>
      )}

      {r.active?.role === "host" && (
        <div className="remote-pill live" role="alert">
          <span className="rec-dot" />
          <span>
            <b>{r.active.peerName}</b> is {r.active.mode === "control" ? "controlling" : "viewing"} your screen
          </span>
          <Button variant="danger" size="sm" icon={<Square size={12} fill="currentColor" />} onClick={() => void remote.end()}>
            Stop
          </Button>
        </div>
      )}

      {r.active?.role === "controller" && (
        <div className="remote-stage">
          <div className="remote-bar">
            <span>
              {r.active.mode === "control" ? "Controlling" : "Viewing"} <b>{r.active.peerName}'s</b> computer
            </span>
            <Button variant="danger" size="sm" onClick={() => void remote.end()}>Disconnect</Button>
          </div>
          {r.active.video ? (
            <TrackView
              track={r.active.video}
              className={"remote-video" + (r.active.mode === "control" ? " live" : "")}
              onReady={r.active.mode === "control" ? captureInput : undefined}
            />
          ) : (
            <p className="muted-msg">Waiting for {r.active.peerName}'s screen…</p>
          )}
        </div>
      )}
    </>
  );
}
