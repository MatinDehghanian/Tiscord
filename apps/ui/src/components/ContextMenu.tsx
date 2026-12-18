import { Clipboard, Copy, ExternalLink, RefreshCw, Scissors, SunMoon, Type } from "lucide-react";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

import { openValidatedLink } from "../lib/links";
import { getSettings, updateSettings } from "../lib/settings";
import { toast } from "../lib/toast";

export type CtxItem =
  | { kind?: "item"; label: string; icon?: ReactNode; shortcut?: string; destructive?: boolean; disabled?: boolean; onSelect: () => void }
  | { kind: "header"; label: string }
  | { kind: "emojis"; emojis: string[]; onPick: (emoji: string) => void }
  | "separator";

interface MenuState {
  x: number;
  y: number;
  items: CtxItem[];
}

let state: MenuState | null = null;
const listeners = new Set<() => void>();
let fallbackBuilder: (() => CtxItem[]) | null = null;

function notify() {
  listeners.forEach((l) => l());
}

export function openContextMenu(e: { preventDefault(): void; stopPropagation(): void; clientX: number; clientY: number }, items: CtxItem[]) {
  e.preventDefault();
  e.stopPropagation();
  // Clean up leading/trailing/duplicate separators.
  const cleaned: CtxItem[] = [];
  for (const it of items) {
    if (it === "separator") {
      if (cleaned.length > 0 && cleaned[cleaned.length - 1] !== "separator") cleaned.push(it);
    } else {
      cleaned.push(it);
    }
  }
  while (cleaned[cleaned.length - 1] === "separator") cleaned.pop();
  if (cleaned.length === 0) return;
  state = { x: e.clientX, y: e.clientY, items: cleaned };
  notify();
}

export function closeContextMenu() {
  if (!state) return;
  state = null;
  notify();
}

export function setContextMenuFallback(fn: (() => CtxItem[]) | null) {
  fallbackBuilder = fn;
}

const subscribe = (l: () => void) => (listeners.add(l), () => listeners.delete(l));
const getSnapshot = () => state;

function buildDefaultMenu(target: EventTarget | null): CtxItem[] {
  const el = target instanceof HTMLElement ? target : null;
  const items: CtxItem[] = [];

  // 1. Editable input / textarea
  const input = el?.closest("input, textarea") as HTMLInputElement | HTMLTextAreaElement | null;
  if (input && !input.readOnly && !input.disabled) {
    const start = input.selectionStart ?? 0;
    const end = input.selectionEnd ?? 0;
    const hasSel = end > start;
    items.push(
      {
        label: "Cut",
        icon: <Scissors size={14} strokeWidth={1.8} />,
        shortcut: "Ctrl+X",
        disabled: !hasSel,
        onSelect: () => {
          const sel = input.value.slice(start, end);
          void navigator.clipboard?.writeText(sel);
          input.setRangeText("", start, end, "end");
          input.dispatchEvent(new Event("input", { bubbles: true }));
        },
      },
      {
        label: "Copy",
        icon: <Copy size={14} strokeWidth={1.8} />,
        shortcut: "Ctrl+C",
        disabled: !hasSel,
        onSelect: () => {
          void navigator.clipboard?.writeText(input.value.slice(start, end));
        },
      },
      {
        label: "Paste",
        icon: <Clipboard size={14} strokeWidth={1.8} />,
        shortcut: "Ctrl+V",
        onSelect: () => {
          void navigator.clipboard?.readText().then((txt) => {
            if (!txt) return;
            input.focus();
            const s = input.selectionStart ?? input.value.length;
            const en = input.selectionEnd ?? input.value.length;
            const setter = Object.getOwnPropertyDescriptor(
              input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype,
              "value",
            )?.set;
            const next = input.value.slice(0, s) + txt + input.value.slice(en);
            setter?.call(input, next);
            input.dispatchEvent(new Event("input", { bubbles: true }));
            input.setSelectionRange(s + txt.length, s + txt.length);
          }).catch(() => toast("Clipboard paste blocked by browser", "error"));
        },
      },
      "separator",
      {
        label: "Select All",
        icon: <Type size={14} strokeWidth={1.8} />,
        shortcut: "Ctrl+A",
        onSelect: () => {
          input.focus();
          input.select();
        },
      },
    );
    return items;
  }

  // 2. Link element
  const anchor = el?.closest("a[href]") as HTMLAnchorElement | null;
  if (anchor?.href) {
    items.push(
      {
        label: "Open Link",
        icon: <ExternalLink size={14} strokeWidth={1.8} />,
        onSelect: () => {
          if (!openValidatedLink(anchor.href)) toast("Blocked unsupported link scheme", "error");
        },
      },
      {
        label: "Copy Link Address",
        icon: <Copy size={14} strokeWidth={1.8} />,
        onSelect: () => {
          void navigator.clipboard?.writeText(anchor.href);
          toast("Link copied");
        },
      },
      "separator",
    );
  }

  // 3. Selected text
  const sel = window.getSelection()?.toString().trim();
  if (sel) {
    items.push(
      {
        label: "Copy Selection",
        icon: <Copy size={14} strokeWidth={1.8} />,
        shortcut: "Ctrl+C",
        onSelect: () => {
          void navigator.clipboard?.writeText(sel);
          toast("Copied to clipboard");
        },
      },
      "separator",
    );
  }

  // 4. App-wide fallback actions
  if (fallbackBuilder) {
    items.push(...fallbackBuilder());
  } else {
    const theme = getSettings().theme;
    items.push(
      {
        label: theme === "dark" ? "Switch to Light Theme" : "Switch to Dark Theme",
        icon: <SunMoon size={14} strokeWidth={1.8} />,
        onSelect: () => updateSettings({ theme: theme === "dark" ? "light" : "dark" }),
      },
      {
        label: "Reload App",
        icon: <RefreshCw size={14} strokeWidth={1.8} />,
        onSelect: () => window.location.reload(),
      },
    );
  }

  return items;
}

export function ContextMenuHost() {
  const menu = useSyncExternalStore(subscribe, getSnapshot);
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: 0, top: 0 });

  // Intercept native context menu globally except inside editable text controls so native spellcheck is preserved.
  useEffect(() => {
    const TEXT_INPUT_TYPES = new Set(["", "text", "search", "email", "url", "tel", "password", "number"]);
    const onCtx = (e: MouseEvent) => {
      if (e.defaultPrevented) return;
      const el = e.target instanceof HTMLElement ? e.target : null;
      const editable = el?.closest("input, textarea, [contenteditable='true']") as
        | HTMLInputElement
        | HTMLTextAreaElement
        | HTMLElement
        | null;
      const isTextControl =
        editable &&
        (editable instanceof HTMLTextAreaElement
          ? !editable.readOnly && !editable.disabled
          : editable instanceof HTMLInputElement
            ? !editable.readOnly && !editable.disabled && TEXT_INPUT_TYPES.has((editable.type || "text").toLowerCase())
            : editable.isContentEditable);
      if (isTextControl) {
        closeContextMenu();
        return;
      }
      const items = buildDefaultMenu(e.target);
      openContextMenu(e, items);
    };
    window.addEventListener("contextmenu", onCtx);
    return () => window.removeEventListener("contextmenu", onCtx);
  }, []);

  useEffect(() => {
    if (!menu) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) closeContextMenu();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); closeContextMenu(); }
    };
    const onScroll = (e: Event) => {
      if (!(e.target instanceof Node && ref.current?.contains(e.target))) closeContextMenu();
    };
    document.addEventListener("mousedown", onDown, true);
    document.addEventListener("keydown", onKey);
    window.addEventListener("resize", onScroll);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("mousedown", onDown, true);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", onScroll);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [menu]);

  useLayoutEffect(() => {
    if (!menu || !ref.current) return;
    ref.current.scrollTop = 0;
    const rect = ref.current.getBoundingClientRect();
    const pad = 8;
    const left = Math.max(pad, Math.min(menu.x, window.innerWidth - rect.width - pad));
    const top = Math.max(pad, Math.min(menu.y, window.innerHeight - rect.height - pad));
    setPos({ left, top });
  }, [menu]);

  if (!menu) return null;

  return (
    <div
      ref={ref}
      className="ctx-menu"
      role="menu"
      style={{ left: pos.left, top: pos.top }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {menu.items.map((it, idx) => {
        if (it === "separator") return <div key={idx} className="ui-menu-sep" role="separator" />;
        if (it.kind === "header") return <div key={idx} className="ctx-header">{it.label}</div>;
        if (it.kind === "emojis") {
          return (
            <div key={idx} className="ctx-emojis">
              {it.emojis.map((em) => (
                <button
                  key={em}
                  type="button"
                  className="emoji-btn"
                  onClick={() => {
                    closeContextMenu();
                    it.onPick(em);
                  }}
                >
                  {em}
                </button>
              ))}
            </div>
          );
        }
        return (
          <button
            key={idx}
            type="button"
            role="menuitem"
            disabled={it.disabled}
            className={"ui-menu-item" + (it.destructive ? " danger" : "")}
            onClick={() => {
              closeContextMenu();
              it.onSelect();
            }}
          >
            {it.icon}
            <span className="ctx-label">{it.label}</span>
            {it.shortcut && <kbd className="ctx-kbd">{it.shortcut}</kbd>}
          </button>
        );
      })}
    </div>
  );
}
