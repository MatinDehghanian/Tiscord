// U02: Focus trap & focus restoration helpers for modals and lightboxes.

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "textarea:not([disabled])",
  "select:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
].join(",");

export function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (el) => !el.hasAttribute("inert") && el.offsetParent !== null,
  );
}

/** Handles Tab / Shift+Tab wrapping inside `container` and Escape dismissal. */
export function handleTrapKeyDown(e: KeyboardEvent, container: HTMLElement, onEscape?: () => void): void {
  if (e.key === "Escape") {
    e.preventDefault();
    onEscape?.();
    return;
  }
  if (e.key !== "Tab") return;
  const items = getFocusableElements(container);
  if (items.length === 0) {
    e.preventDefault();
    return;
  }
  const first = items[0];
  const last = items[items.length - 1];
  const active = document.activeElement as HTMLElement | null;
  if (e.shiftKey) {
    if (!active || active === first || !container.contains(active)) {
      e.preventDefault();
      last.focus();
    }
  } else if (!active || active === last || !container.contains(active)) {
    e.preventDefault();
    first.focus();
  }
}
