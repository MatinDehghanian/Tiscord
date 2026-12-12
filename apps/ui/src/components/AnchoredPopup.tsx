import { type ReactNode, useEffect, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";

// Render outside scrolling lists and transformed panels. Measure after mounting,
// including when a search or a category switch changes the contents.
export function AnchoredPopup({ anchor, align = "end", className, label, children, dismiss }: {
  anchor: HTMLElement;
  align?: "start" | "end";
  className: string;
  label?: string;
  children: ReactNode;
  dismiss: () => void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const close = useRef(dismiss);
  useLayoutEffect(() => { close.current = dismiss; });

  useLayoutEffect(() => {
    const el = panel.current!;
    const pad = 8;
    const gap = 6;
    function place() {
      const r = anchor.getBoundingClientRect();
      if (!anchor.isConnected || !r.width || r.bottom < 0 || r.top > innerHeight) {
        close.current();
        return;
      }
      const above = r.top - gap - pad;
      const below = innerHeight - r.bottom - gap - pad;
      const up = below < el.scrollHeight + 2 && above > below;
      // Very short windows may need to overlap the trigger to keep rows usable.
      const height = Math.min(innerHeight - pad * 2, Math.max(140, up ? above : below));
      el.style.maxHeight = height + "px";
      const top = up ? r.top - gap - el.offsetHeight : r.bottom + gap;
      const left = align === "end" ? r.right - el.offsetWidth : r.left;
      el.style.top = Math.max(pad, Math.min(top, innerHeight - pad - el.offsetHeight)) + "px";
      el.style.left = Math.max(pad, Math.min(left, innerWidth - pad - el.offsetWidth)) + "px";
    }
    function scroll(e: Event) {
      if (!el.contains(e.target as Node)) place();
    }
    const observer = new ResizeObserver(place);
    observer.observe(el);
    observer.observe(anchor);
    place();
    window.addEventListener("resize", place);
    document.addEventListener("scroll", scroll, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
      document.removeEventListener("scroll", scroll, true);
    };
  }, [align, anchor]);

  useEffect(() => {
    const outside = (e: PointerEvent) => {
      if (!panel.current?.contains(e.target as Node) && !anchor.contains(e.target as Node)) close.current();
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || document.querySelector(".ctx-menu")) return;
      e.preventDefault();
      e.stopPropagation();
      close.current();
      anchor.focus({ preventScroll: true });
    };
    document.addEventListener("pointerdown", outside, true);
    window.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("keydown", escape, true);
    };
  }, [anchor]);

  return createPortal(
    <div className={"anchored-popup " + className} role="menu" aria-label={label} ref={panel}
      onClick={e => e.stopPropagation()} onPointerDown={e => e.stopPropagation()}>
      {children}
    </div>, document.body,
  );
}
