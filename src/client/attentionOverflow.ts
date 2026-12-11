/**
 * What lies below the visible part of a scrolling list — the attention feed's "n more
 * below" cue. Kept free of the DOM so the counting rule is testable: the panel measures
 * its rows and hands the numbers in.
 */

/** One row's vertical extent in the list's scroll coordinates (offsetTop / offsetHeight). */
export type ListRow = { top: number; bottom: number; unacked: boolean };

export type ListViewport = { scrollTop: number; clientHeight: number };

export type OverflowBelow = {
  /** Rows not fully readable: cut by the bottom edge, or entirely past it. */
  count: number;
  /** How many of those still carry an unacknowledged highlight. */
  unacked: number;
  /** Where "show me" should scroll to, or null when nothing is below. */
  scrollTarget: number | null;
  /**
   * Index of the first row below the fold, or null when nothing is below. "Show me"
   * moves focus there: scrolling to the end unmounts the footer that had focus.
   */
  firstIndex: number | null;
  /**
   * How many pixels at the bottom of the viewport show only a cut row: the distance from
   * the last whole row's bottom edge to the viewport's. A list that snaps to rows (the
   * tablet) lets the cue cover exactly this, so it sits under a whole row and never
   * over half a row of buttons. 0 when nothing is cut, and 0 when snapping would hide
   * more than half the list (one row taller than the viewport, say).
   */
  cut: number;
};

/**
 * Sub-pixel layout (zoom, fractional row heights) can leave the last row a fraction of a
 * pixel past the edge when it is in fact fully shown; that must not read as "1 more".
 */
const EDGE_TOLERANCE_PX = 1;

export const NOTHING_BELOW: OverflowBelow = { count: 0, unacked: 0, scrollTarget: null, firstIndex: null, cut: 0 };

export function overflowBelow(rows: readonly ListRow[], viewport: ListViewport): OverflowBelow {
  const viewBottom = viewport.scrollTop + viewport.clientHeight;
  let count = 0;
  let unacked = 0;
  let firstTop: number | null = null;
  let firstIndex: number | null = null;
  // The bottom edge of the last row that is whole on screen: it ends inside the
  // viewport, below the viewport's top edge.
  let lastWholeBottom: number | null = null;
  for (const [index, row] of rows.entries()) {
    // A row cut by the edge counts: its detail line is exactly what goes unread.
    if (row.bottom <= viewBottom + EDGE_TOLERANCE_PX) {
      if (row.bottom > viewport.scrollTop) lastWholeBottom = row.bottom;
      continue;
    }
    count++;
    if (row.unacked) unacked++;
    if (firstTop === null) {
      firstTop = row.top;
      firstIndex = index;
    }
  }
  if (firstTop === null) return NOTHING_BELOW;
  // Bring the first unread row to the top. A row taller than the viewport would already
  // start above the top edge, and scrolling "to" it would go nowhere or backwards — page
  // down instead.
  const scrollTarget = firstTop > viewport.scrollTop ? firstTop : viewBottom;
  return { count, unacked, scrollTarget, firstIndex, cut: cutBelow(lastWholeBottom, viewBottom, viewport.clientHeight) };
}

function cutBelow(lastWholeBottom: number | null, viewBottom: number, clientHeight: number): number {
  if (lastWholeBottom === null) return 0;
  const cut = Math.floor(viewBottom - lastWholeBottom);
  return cut > 0 && cut <= clientHeight / 2 ? cut : 0;
}

export function sameOverflow(a: OverflowBelow, b: OverflowBelow): boolean {
  return a.count === b.count
    && a.unacked === b.unacked
    && a.scrollTarget === b.scrollTarget
    && a.firstIndex === b.firstIndex
    && a.cut === b.cut;
}

/** "3 more below", or "3 more below · 2 new" when some of them are still highlighted. */
export function overflowLabel(overflow: OverflowBelow): string {
  const base = `${overflow.count} more below`;
  return overflow.unacked > 0 ? `${base} · ${overflow.unacked} new` : base;
}
