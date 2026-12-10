import type { ChecklistOverlayState } from '../shared/api';
import { useLiveValue } from './liveValue';
import { getChecklistOverlay } from './services/dashboard';

/** Item rows the overlay card draws before it collapses the rest into "+N more". */
export const CHECKLIST_OVERLAY_MAX_ROWS = 8;

/** Nothing on stream: the fallback until the seed lands, and what a failed seed leaves. */
export const HIDDEN_CHECKLIST_OVERLAY: ChecklistOverlayState = { show: false, title: null, items: [] };

export type ChecklistOverlayRow = { text: string; done: boolean };

export type ChecklistOverlayView = {
  title: string;
  rows: ChecklistOverlayRow[];
  /** Items not drawn; the card ends with "+N more" when this is above zero. */
  more: number;
  done: number;
  total: number;
};

/**
 * What the checklist browser source draws, or null for nothing at all.
 *
 * Null when the operator has the list off stream, or no list is active (`title` is
 * null) — an empty card would read as a list that lost its items.
 *
 * Up to `maxRows` items the list keeps the operator's order, done items included (they
 * are dimmed, not dropped, so progress stays visible). Past that the open items come
 * first, then the done ones, and whatever does not fit becomes "+N more": what is still
 * left to do is the part worth the screen space. The sort is stable, so each group
 * keeps its own order.
 */
export function checklistOverlayView(
  state: ChecklistOverlayState,
  maxRows: number = CHECKLIST_OVERLAY_MAX_ROWS,
): ChecklistOverlayView | null {
  if (!state.show || state.title === null) return null;
  const items = state.items.map(item => ({ text: item.text, done: item.done }));
  const done = items.filter(item => item.done).length;
  const total = items.length;
  if (total <= maxRows) return { title: state.title, rows: items, more: 0, done, total };
  const ordered = [...items.filter(item => !item.done), ...items.filter(item => item.done)];
  return { title: state.title, rows: ordered.slice(0, maxRows), more: total - maxRows, done, total };
}

/** A 1.5px line box, ticked when done. No emoji on stream (design rules). */
function ChecklistMark({ done }: { done: boolean }) {
  return (
    <svg className="checklist-card-mark" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3.5" y="3.5" width="17" height="17" rx="2" />
      {done ? <path d="M8 12.5l2.75 2.75L16 9.5" /> : null}
    </svg>
  );
}

/**
 * The on-stream card: eyebrow, list title and progress, then the rows. Renders nothing
 * for a null view, so the browser source stays fully transparent.
 */
export function ChecklistCard({ view }: { view: ChecklistOverlayView | null }) {
  if (!view) return null;
  return (
    <section className="checklist-card" aria-label={`${view.title} checklist`}>
      <div className="checklist-card-head">
        <span className="checklist-card-eyebrow">checklist</span>
        <span className="checklist-card-progress">{view.done}/{view.total}</span>
      </div>
      <h2 className="checklist-card-title">{view.title}</h2>
      {view.rows.length > 0 ? (
        <ul className="checklist-card-items">
          {view.rows.map((row, index) => (
            <li key={index} className={'checklist-card-item' + (row.done ? ' is-done' : '')}>
              <ChecklistMark done={row.done} />
              <span className="checklist-card-text">{row.text}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {view.more > 0 ? <p className="checklist-card-more">+{view.more} more</p> : null}
    </section>
  );
}

/**
 * REST seed + live `overlay:checklist`, refetched on socket reconnect (useLiveValue),
 * so ticking an item or flipping "show on stream" reaches an open source with no
 * refresh, and a change missed while disconnected is picked up on reconnect.
 */
export function useChecklistOverlay(): ChecklistOverlayState {
  const [state] = useLiveValue<ChecklistOverlayState>(getChecklistOverlay, 'overlay:checklist', HIDDEN_CHECKLIST_OVERLAY);
  return state;
}
