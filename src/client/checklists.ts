import React from 'react';
import type { Checklist, ChecklistInput, ChecklistItem, ChecklistsState } from '../shared/api';
import { draftIsDirty } from './ui/dirtyGuardLogic';
import { errorMessage } from './errors';
import { useLiveValueState, type LiveValueStatus } from './liveValue';
import {
  addChecklistItem,
  deleteChecklistItem,
  getChecklists,
  setActiveChecklist,
  setChecklistShowOnStream,
  updateChecklistItem,
} from './services/dashboard';

export const EMPTY_CHECKLISTS: ChecklistsState = { lists: [], activeChecklistId: null, showOnStream: false };

/** The active list, or null when none is (or the active id names a list since deleted). */
export function activeChecklist(state: ChecklistsState): Checklist | null {
  return state.lists.find(list => list.id === state.activeChecklistId) ?? null;
}

export function checklistProgress(list: Pick<Checklist, 'items'>): { done: number; total: number } {
  return { done: list.items.filter(item => item.done).length, total: list.items.length };
}

/**
 * The item ids with the one at `index` moved by `delta` (−1 up, +1 down), or null when
 * that would leave the list — the move buttons at either end are disabled, and this is
 * the backstop. The result is always the full id list, which is what the server's
 * reorder takes.
 */
export function movedItemIds(items: ReadonlyArray<Pick<ChecklistItem, 'id'>>, index: number, delta: number): string[] | null {
  const target = index + delta;
  if (index < 0 || index >= items.length || target < 0 || target >= items.length || delta === 0) return null;
  const ids = items.map(item => item.id);
  const [moved] = ids.splice(index, 1);
  ids.splice(target, 0, moved!);
  return ids;
}

/**
 * Whether the title/games editor holds unsaved work. Linked games are a set to the
 * server (`checklist_games.game_id` is a primary key), but the picker appends, so
 * removing a game and adding it back must not read as an edit.
 */
export function checklistDraftDirty(draft: ChecklistInput | null, baseline: ChecklistInput | null): boolean {
  const canonical = (input: ChecklistInput | null) => input
    ? { title: input.title, games: [...input.games].sort((a, b) => a.id.localeCompare(b.id)) }
    : input;
  return draftIsDirty(canonical(draft), canonical(baseline));
}

/**
 * The tablet's "show on stream" button. An unread switch is neither lit nor dark: the
 * fallback says off, and a list may well be on stream, so the button names the unknown
 * and takes no input until the state lands.
 */
export function checklistShowFace(status: LiveValueStatus, show: boolean): {
  pressed: boolean | undefined;
  locked: boolean;
  label: string;
} {
  if (status === 'loading') return { pressed: undefined, locked: true, label: 'Checking…' };
  if (status === 'failed') return { pressed: undefined, locked: true, label: 'On stream: unknown' };
  return { pressed: show, locked: false, label: show ? 'On stream' : 'Off stream' };
}

/**
 * The operator's live checklists: REST seed + `checklists:updated`, plus the writes a
 * live surface needs (switch list, show on stream, tick, quick add, rename, remove). A write's response
 * is applied locally as well, so a missed socket event cannot leave a stale tick.
 *
 * `status`/`stale`/`retry` say whether `state` is known (useLiveValueState). Until it
 * is, `state` is the empty fallback, which must not read as "no checklists" — nor its
 * show switch as off: a list may be on stream.
 */
export function useChecklistControls(onError: (message: string) => void) {
  const { value: state, setValue: setState, status, stale, retry } = useLiveValueState<ChecklistsState>(
    getChecklists,
    'checklists:updated',
    EMPTY_CHECKLISTS,
  );
  const [busy, setBusy] = React.useState(false);

  const run = React.useCallback((write: () => Promise<ChecklistsState>, fallback: string) => {
    setBusy(true);
    return write()
      .then((next) => { setState(next); return true; })
      .catch((caught: unknown) => { onError(errorMessage(caught, fallback)); return false; })
      .finally(() => setBusy(false));
  }, [onError, setState]);

  return {
    state,
    setState,
    status,
    stale,
    retry,
    busy,
    run,
    setActive: (checklistId: string | null) => run(() => setActiveChecklist(checklistId), 'Could not switch the checklist'),
    setShow: (show: boolean) => run(() => setChecklistShowOnStream(show), 'Could not change whether the checklist is on stream'),
    setDone: (checklistId: string, itemId: string, done: boolean) =>
      run(() => updateChecklistItem(checklistId, itemId, { done }), done ? 'Could not tick the item' : 'Could not untick the item'),
    addItem: (checklistId: string, text: string) => run(() => addChecklistItem(checklistId, text), 'Could not add the item'),
    renameItem: (checklistId: string, itemId: string, text: string) =>
      run(() => updateChecklistItem(checklistId, itemId, { text }), 'Could not rename the item'),
    removeItem: (checklistId: string, itemId: string) =>
      run(() => deleteChecklistItem(checklistId, itemId), 'Could not remove the item'),
  };
}

/**
 * What an edited item name should be saved as, or null when there is nothing to save:
 * unchanged once trimmed, or emptied (an item cannot have no name; removing it is the
 * remove button's job, so an empty field just reverts).
 */
export function renamedItemText(draft: string, current: string): string | null {
  const next = draft.trim();
  if (!next || next === current) return null;
  return next;
}
