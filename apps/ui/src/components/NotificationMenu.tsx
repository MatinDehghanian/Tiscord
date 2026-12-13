import { Bell, BellOff, Check } from "lucide-react";
import { useState } from "react";

import { type NotificationMode, type NotificationScope, useNotificationMode, saveNotificationMode } from "../lib/notificationPreferences";
import { toast } from "../lib/toast";
import { Button, DropdownMenu } from "./ui";

const modes: { mode: NotificationMode; label: string }[] = [
  { mode: "inherit", label: "Use default" },
  { mode: "all", label: "All messages" },
  { mode: "mentions", label: "Mentions only" },
  { mode: "mute", label: "Mute notifications" },
];

export function NotificationMenu({ nodeId, scope, target }: { nodeId: string; scope: NotificationScope; target: string }) {
  const mode = useNotificationMode(nodeId, scope, target);
  const [busy, setBusy] = useState(false);
  return <DropdownMenu
    trigger={<Button size="sm" variant="ghost" disabled={busy}
      icon={mode === "mute" ? <BellOff size={16} /> : <Bell size={16} />}
      aria-label="Notification settings" title="Notification settings" />}
    items={modes.filter(item => scope !== "dm" || item.mode !== "mentions").map(item => ({
      label: scope === "channel" && item.mode === "inherit" ? "Use server setting" : item.label,
      icon: mode === item.mode ? <Check size={15} /> : undefined,
      onSelect: () => {
        setBusy(true);
        void saveNotificationMode(nodeId, scope, target, item.mode)
          .catch(error => toast(error.message, "error")).finally(() => setBusy(false));
      },
    }))}
  />;
}
