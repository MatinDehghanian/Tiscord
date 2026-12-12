import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";

type Kind = "guild" | "role" | "channel" | "category" | "uncat";
export type DragPayload =
  | { kind: "guild" | "role" | "category"; id: string }
  | { kind: "channel"; id: string; chKind: "text" | "voice"; categoryId: string | null }
  | { kind: "vmember"; userId: string; fromChannelId: string };

export type DropHint = {
  targetType: Kind;
  targetId: string;
  position: "before" | "after" | "inside";
};

export function resolveDrop(d: DragPayload, type: Kind, id: string, after: boolean,
  channelKind?: string, categorized = false): DropHint | null {
  let position: DropHint["position"] = after ? "after" : "before";
  if (d.kind === "vmember") {
    if (type !== "channel" || channelKind !== "voice" || id === d.fromChannelId) return null;
    position = "inside";
  } else if (d.kind === "channel" && (type === "category" || type === "uncat")) {
    if (type === "uncat" && id !== d.chKind) return null;
    position = "inside";
  } else {
    if (d.kind !== type || d.id === id) return null;
    if (d.kind === "channel" && !categorized && channelKind !== d.chKind) return null;
  }
  return { targetType: type, targetId: id, position };
}

// Use the same geometry for preview and commit, including the gaps between rows.
function locate(list: HTMLElement, d: DragPayload, x: number, y: number) {
  const box = list.getBoundingClientRect();
  if (x < box.left || x > box.right || y < box.top || y > box.bottom) return null;
  const selector = d.kind === "channel" ? '[data-sort="channel"],[data-sort="uncat"],[data-sort="category-head"]'
    : d.kind === "vmember" ? '[data-channel-kind="voice"]' : `[data-sort="${d.kind}"]`;
  // A sticky "move out" target can overlap the last visible row.
  const sticky = document.elementFromPoint(x, y)?.closest<HTMLElement>(".ungroup-drop");
  if (sticky && list.contains(sticky)) return resolveDrop(d, "uncat", sticky.dataset.sortId!, false);
  let nearest: HTMLElement | null = null;
  let gap = Infinity;
  for (const row of list.querySelectorAll<HTMLElement>(selector)) {
    const rect = row.getBoundingClientRect();
    const distance = Math.max(rect.top - y, y - rect.bottom, 0);
    if (distance < gap) {
      nearest = row;
      gap = distance;
    }
    if (!distance) break;
  }
  if (!nearest || gap > 36) return null;
  const { sort, sortId, channelKind, category } = nearest.dataset;
  const rect = nearest.getBoundingClientRect();
  return resolveDrop(d, sort === "category-head" ? "category" : sort as Kind, sortId!,
    y > rect.top + rect.height / 2, channelKind, !!category);
}

export function useSort(commit: (source: DragPayload, hint: DropHint) => void) {
  const [dragging, setDragging] = useState<DragPayload | null>(null);
  const [dropHint, setHint] = useState<DropHint | null>(null);
  const stop = useRef<(() => void) | null>(null);
  const latest = useRef(commit);
  useEffect(() => { latest.current = commit; }, [commit]);
  useEffect(() => () => stop.current?.(), []);

  function startDrag(e: ReactPointerEvent<HTMLElement>, source: DragPayload, label: string) {
    if (e.button !== 0 || !e.isPrimary || (e.target as Element).closest(".chan-acts, .sec-add, .ico-btn, input")) return;
    const origin = e.currentTarget;
    const list = origin.closest<HTMLElement>(".rail-guilds, .side-scroll, .roles-list");
    if (!list) return;
    stop.current?.();
    const { pointerId, clientX: startX, clientY: startY, pointerType } = e;
    let x = startX, y = startY;
    let frame = 0;
    let dirty = true;
    let active = false;
    let previous: DropHint | null = null;
    const ghost = document.createElement("div");
    ghost.className = "sort-ghost";
    ghost.textContent = label;
    const events = new AbortController();
    const options = { signal: events.signal, capture: true };

    function draw() {
      if (!list || !origin.isConnected) return cancel();
      const bounds = list.getBoundingClientRect();
      if (x >= bounds.left && x <= bounds.right && y >= bounds.top && y <= bounds.bottom) {
        const edge = Math.min(42, bounds.height / 4);
        const speed = Math.max(0, y - bounds.bottom + edge) - Math.max(0, bounds.top + edge - y);
        if (speed) list.scrollTop += speed * 0.32;
      }
      if (!dirty && y > bounds.top + 42 && y < bounds.bottom - 42) {
        frame = requestAnimationFrame(draw);
        return;
      }
      dirty = false;
      ghost.style.transform = `translate3d(${Math.min(x + 12, innerWidth - ghost.offsetWidth - 8)}px,${Math.min(y + 12, innerHeight - 42)}px,0)`;
      const next = locate(list, source, x, y);
      if (next?.targetId !== previous?.targetId || next?.position !== previous?.position || next?.targetType !== previous?.targetType) {
        previous = next;
        setHint(next);
      }
      frame = requestAnimationFrame(draw);
    }
    function begin() {
      if (!origin.isConnected || active) return cancel();
      active = true;
      origin.setPointerCapture(pointerId);
      document.body.classList.add("sorting");
      document.body.append(ghost);
      setDragging(source);
      draw();
    }
    const hold = pointerType === "touch" ? window.setTimeout(begin, 300) : undefined;
    function cancel() {
      events.abort();
      window.clearTimeout(hold);
      cancelAnimationFrame(frame);
      stop.current = null;
      if (!active) return;
      if (origin.hasPointerCapture(pointerId)) origin.releasePointerCapture(pointerId);
      document.body.classList.remove("sorting");
      ghost.remove();
      setHint(null);
      setDragging(null);
    }
    stop.current = cancel;
    list.addEventListener("scroll", () => { dirty = true; }, options);
    window.addEventListener("pointermove", ev => {
      if (ev.pointerId !== pointerId) return;
      dirty = true;
      x = ev.clientX;
      y = ev.clientY;
      if (!active && Math.hypot(x - startX, y - startY) >= 6) {
        if (pointerType === "touch") cancel();
        else begin();
      }
    }, options);
    window.addEventListener("touchmove", ev => {
      if (active && ev.cancelable) ev.preventDefault();
    }, { ...options, passive: false });
    window.addEventListener("pointerup", ev => {
      if (ev.pointerId !== pointerId) return;
      const hint = active && origin.isConnected ? locate(list, source, ev.clientX, ev.clientY) : null;
      cancel();
      if (!active) return;
      // Suppress only the synthetic click following this release.
      const block = (click: MouseEvent) => { click.preventDefault(); click.stopPropagation(); };
      window.addEventListener("click", block, { capture: true, once: true });
      window.setTimeout(() => window.removeEventListener("click", block, true), 0);
      if (hint) latest.current(source, hint);
    }, options);
    window.addEventListener("dragstart", ev => ev.preventDefault(), options);
    window.addEventListener("contextmenu", ev => {
      if (active) { ev.preventDefault(); ev.stopPropagation(); }
      else cancel();
    }, options);
    window.addEventListener("pointercancel", ev => { if (ev.pointerId === pointerId) cancel(); }, options);
    window.addEventListener("blur", cancel, { signal: events.signal });
    window.addEventListener("keydown", ev => {
      if (ev.key === "Escape") { ev.stopPropagation(); cancel(); }
    }, options);
  }
  return { dragging, dropHint, startDrag };
}
