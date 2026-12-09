import { Button, Dialog, Glass } from "glisse";
import { MonitorUp, Octagon } from "lucide-react";
import { useEffect } from "react";

import { captureInput, remote, useRemote } from "../lib/remote";
import { isDesktop } from "../lib/session";
import { toast } from "../lib/toast";
import { TrackView } from "./VoiceView";

export function RemoteLayer() {
  const r = useRemote();

  useEffect(() => {
    if (r.notice) { toast(r.notice, "error"); remote.dismissNotice(); }
  }, [r.notice]);

  return (
    <>
      <Dialog
        open={!!r.incoming}
        dismissible={false}
        title={r.incoming ? `${r.incoming.from} wants to see your screen` : ""}
        description={`Nothing is shared unless you accept, and you can stop at any time${isDesktop ? " (or press Ctrl/Cmd + Alt + Shift + Q)" : ""}.`}
        actions={
          <>
            <Button onClick={() => void remote.respond(false)}>Decline</Button>
            <Button onClick={() => void remote.respond(true, "view")}>View only</Button>
            {isDesktop && <Button variant="filled" onClick={() => void remote.respond(true, "control")}>Allow control</Button>}
          </>
        }
      />

      {r.outgoing && (
        <Glass className="remote-pill" variant="regular">
          <MonitorUp size={16} /> Waiting for {r.outgoing.name} to accept…
          <Button size="sm" onClick={() => void remote.cancelOutgoing()}>Cancel</Button>
        </Glass>
      )}

      {r.active?.role === "host" && (
        <Glass className="remote-pill live" variant="regular" role="alert">
          <span className="rec" /> {r.active.peerName} is {r.active.mode === "control" ? "viewing and controlling" : "viewing"} your screen
          <Button destructive variant="filled" size="sm" icon={<Octagon size={14} />} onClick={() => void remote.end()}>Stop</Button>
        </Glass>
      )}

      {r.active?.role === "controller" && (
        <div className="remote-stage">
          <Glass className="remote-bar" variant="regular">
            <b>{r.active.mode === "control" ? "Controlling" : "Viewing"} {r.active.peerName}'s computer</b>
            <Button destructive variant="filled" size="sm" onClick={() => void remote.end()}>Disconnect</Button>
          </Glass>
          {r.active.video ? (
            <TrackView track={r.active.video} className={"remote-video" + (r.active.mode === "control" ? " live" : "")} onReady={r.active.mode === "control" ? captureInput : undefined} />
          ) : <p className="hint">Waiting for {r.active.peerName}'s screen…</p>}
        </div>
      )}
    </>
  );
}
