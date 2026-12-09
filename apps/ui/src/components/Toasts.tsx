import { Glass } from "glisse";
import { useToasts } from "../lib/toast";

export function Toasts() {
  const toasts = useToasts();
  return (
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map((t) => (
        <Glass key={t.id} className={"toast " + t.kind} variant="regular">{t.text}</Glass>
      ))}
    </div>
  );
}
