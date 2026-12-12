import { useState } from "react";
import { createPortal } from "react-dom";
import { Monitor } from "lucide-react";
import { Button, Modal } from "./ui";

export function LiveBadge({ name, watching, onWatch, join }: {
  name: string;
  watching?: boolean;
  onWatch?: (enabled: boolean) => void;
  join?: string;
}) {
  const [open, setOpen] = useState(false);
  if (!onWatch) return <span className="live-badge">LIVE</span>;
  return <span onClick={e => e.stopPropagation()}>
    <button className="live-badge" type="button" aria-label={`Live stream by ${name}`} onClick={() => setOpen(true)}>LIVE</button>
    {open && createPortal(<Modal open size="sm" title="Live screen share" onClose={() => setOpen(false)}>
      <div className="modal-stack live-dialog">
        <p><b>{name}</b> is sharing their screen.</p>
        {join && <p className="set-hint">Watching will connect you to {join} and leave your current voice channel.</p>}
        <div className="ui-dialog-actions">
          <Button variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
          <Button variant="primary" icon={<Monitor size={16} />} onClick={() => {
            setOpen(false);
            onWatch(!watching);
          }}>{watching ? "Stop watching" : "Watch"}</Button>
        </div>
      </div>
    </Modal>, document.body)}
  </span>;
}
