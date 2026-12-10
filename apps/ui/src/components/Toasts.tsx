import { AlertCircle, CheckCircle2, X } from "lucide-react";

import { dismiss, useToasts } from "../lib/toast";

export function Toasts() {
  const toasts = useToasts();
  if (toasts.length === 0) return null;
  return (
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={"toast " + t.kind}>
          {t.kind === "error" ? <AlertCircle size={16} strokeWidth={2} /> : <CheckCircle2 size={16} strokeWidth={2} />}
          <span>{t.text}</span>
          <button type="button" className="toast-x" aria-label="Dismiss" onClick={() => dismiss(t.id)}>
            <X size={14} strokeWidth={2} />
          </button>
        </div>
      ))}
    </div>
  );
}
