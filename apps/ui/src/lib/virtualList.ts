// U05: Virtualized message list window calculation & scroll anchor preservation.

export interface VirtualWindow {
  start: number;
  end: number;
  topSpacerPx: number;
  bottomSpacerPx: number;
  renderedCount: number;
}

export function computeVisibleWindow(
  totalItems: number,
  scrollTop: number,
  viewportHeight: number,
  estimatedRowHeight = 56,
  overscan = 8,
): VirtualWindow {
  if (totalItems <= 0) {
    return { start: 0, end: 0, topSpacerPx: 0, bottomSpacerPx: 0, renderedCount: 0 };
  }
  const rowH = Math.max(16, estimatedRowHeight);
  const firstVisible = Math.floor(Math.max(0, scrollTop) / rowH);
  const visibleRows = Math.ceil(Math.max(rowH, viewportHeight) / rowH);
  const start = Math.max(0, firstVisible - overscan);
  const end = Math.min(totalItems, firstVisible + visibleRows + overscan);
  return {
    start,
    end,
    topSpacerPx: start * rowH,
    bottomSpacerPx: Math.max(0, (totalItems - end) * rowH),
    renderedCount: end - start,
  };
}

/** Keeps the reference message fixed in viewport when older history is prepended. */
export function preserveAnchorOffset(prevScrollTop: number, prevScrollHeight: number, nextScrollHeight: number): number {
  return Math.max(0, prevScrollTop + (nextScrollHeight - prevScrollHeight));
}
