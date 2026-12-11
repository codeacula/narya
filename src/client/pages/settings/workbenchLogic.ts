import { draftsDiffer } from '../../ui/dirtyGuardLogic';

/**
 * The React-free half of the settings workbench (Workbench.tsx): how a list/editor page
 * filters and groups its rows, and what its editor's action bar says and allows.
 * Kept apart from the components so each rule is testable without a renderer.
 */

// --- List filter and grouping -------------------------------------------------------

/** The words of a filter box, lower-cased. Empty for a blank box. */
export function filterWords(query: string): string[] {
  return query.toLowerCase().split(/\s+/).filter(Boolean);
}

/**
 * Whether a row answers the list's filter box. Every word has to appear in one of the
 * row's fields (its name, its kind, its chips), so typing more narrows the list.
 */
export function matchesFilter(fields: ReadonlyArray<string | null | undefined>, query: string): boolean {
  const words = filterWords(query);
  if (words.length === 0) return true;
  const haystack = fields.filter(Boolean).join(' ').toLowerCase();
  return words.every(word => haystack.includes(word));
}

export type RowGroupSpec = { key: string; label: string };
export type RowGroup<T> = { key: string; label: string; items: T[] };

/**
 * A list's rows, filtered and grouped for the one-line list: groups in the order given
 * (a trigger list follows TRIGGER_KINDS), rows in their incoming order within a group,
 * and a group with no rows left after the filter dropped, so its heading and count
 * never sit over nothing. A row whose group is not in `groups` lands in a trailing
 * "Other" group rather than vanishing.
 */
export function groupRows<T>(
  items: ReadonlyArray<T>,
  {
    groups,
    groupOf,
    text,
    query = '',
  }: {
    groups: ReadonlyArray<RowGroupSpec>;
    groupOf: (item: T) => string;
    /** The fields the filter box searches. */
    text: (item: T) => ReadonlyArray<string | null | undefined>;
    query?: string;
  },
): RowGroup<T>[] {
  const known = new Set(groups.map(group => group.key));
  const buckets = new Map<string, T[]>();
  for (const group of groups) buckets.set(group.key, []);
  const other: T[] = [];
  for (const item of items) {
    if (!matchesFilter(text(item), query)) continue;
    const key = groupOf(item);
    if (known.has(key)) buckets.get(key)!.push(item);
    else other.push(item);
  }
  const out: RowGroup<T>[] = [];
  for (const group of groups) {
    const rows = buckets.get(group.key)!;
    if (rows.length > 0) out.push({ key: group.key, label: group.label, items: rows });
  }
  if (other.length > 0) out.push({ key: '__other', label: 'Other', items: other });
  return out;
}

/** How many rows the grouped list shows in all. */
export function groupedCount<T>(groups: ReadonlyArray<RowGroup<T>>): number {
  return groups.reduce((total, group) => total + group.items.length, 0);
}

// --- Editor action bar --------------------------------------------------------------

/**
 * How many of a draft's top-level fields differ from what it was opened from: the
 * number behind "2 unsaved changes". A nested field (a trigger's config, an action's
 * steps) counts once however much inside it moved. No draft, or one equal to its
 * baseline, is 0; a draft with no baseline counts every field it has.
 */
export function changedFieldCount(draft: unknown, baseline: unknown): number {
  if (draft === null || draft === undefined) return 0;
  if (typeof draft !== 'object' || Array.isArray(draft)) return draftsDiffer(draft, baseline) ? 1 : 0;
  const next = draft as Record<string, unknown>;
  if (baseline === null || baseline === undefined || typeof baseline !== 'object') {
    return Object.keys(next).length;
  }
  const before = baseline as Record<string, unknown>;
  const keys = new Set([...Object.keys(next), ...Object.keys(before)]);
  let count = 0;
  for (const key of keys) if (draftsDiffer(next[key], before[key])) count += 1;
  return count;
}

export type ActionBarTone = 'clean' | 'dirty' | 'new' | 'saving' | 'invalid';

export type ActionBarState = {
  /** The line beside the buttons. */
  status: string;
  tone: ActionBarTone;
  /** Save is always drawn; this says whether it takes a press. */
  canSave: boolean;
  canDiscard: boolean;
};

/**
 * What the editor's bottom bar says and allows. Save never leaves the bar; it only
 * greys out when there is nothing it could write (clean), nothing valid to write (the
 * validation message takes the status slot), or a write is already in flight.
 *
 * - A new, unsaved item can always be discarded, even before a keystroke: Discard is
 *   how you back out of New.
 * - A saved item can be discarded only while it differs from what was saved.
 * - The "saved" note (`savedNote`, e.g. "Trigger saved") only shows on a clean draft;
 *   the first edit after a save replaces it with the change count.
 */
export function actionBarState({
  isNew,
  changes,
  saving,
  problem,
  savedNote,
}: {
  isNew: boolean;
  changes: number;
  saving: boolean;
  /** The validation message, or null when the draft could be saved as it stands. */
  problem: string | null;
  savedNote?: string | null;
}): ActionBarState {
  const dirty = changes > 0;
  if (saving) return { status: 'Saving…', tone: 'saving', canSave: false, canDiscard: false };
  const canDiscard = isNew || dirty;
  if (problem && (dirty || isNew)) return { status: problem, tone: 'invalid', canSave: false, canDiscard };
  if (dirty) {
    return {
      status: `${changes} unsaved change${changes === 1 ? '' : 's'}`,
      tone: 'dirty',
      canSave: !problem,
      canDiscard,
    };
  }
  if (isNew) return { status: 'New, not saved yet', tone: 'new', canSave: !problem, canDiscard };
  return { status: savedNote || 'No unsaved changes', tone: 'clean', canSave: false, canDiscard: false };
}
