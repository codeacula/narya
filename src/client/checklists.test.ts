import { describe, expect, test } from 'bun:test';
import type { Checklist } from '../shared/api';
import { activeChecklist, checklistDraftDirty, checklistProgress, checklistShowFace, EMPTY_CHECKLISTS, movedItemIds, renamedItemText } from './checklists';
import { settingsSection } from './pages/settings/sections';

const items = [
  { id: 'a', text: 'Build oil', done: true },
  { id: 'b', text: 'Trains', done: false },
  { id: 'c', text: 'Red science', done: true },
];

const list: Checklist = {
  id: 'list-1',
  title: 'Factorio',
  games: [{ id: '1003', name: 'Factorio' }],
  items,
  createdAt: '',
  updatedAt: '',
};

describe('movedItemIds', () => {
  test('moves an item up or down and returns the whole order', () => {
    expect(movedItemIds(items, 1, -1)).toEqual(['b', 'a', 'c']);
    expect(movedItemIds(items, 1, 1)).toEqual(['a', 'c', 'b']);
    expect(movedItemIds(items, 0, 2)).toEqual(['b', 'c', 'a']);
  });

  test('refuses a move off either end, a no-op, or an unknown index', () => {
    expect(movedItemIds(items, 0, -1)).toBeNull();
    expect(movedItemIds(items, 2, 1)).toBeNull();
    expect(movedItemIds(items, 1, 0)).toBeNull();
    expect(movedItemIds(items, 5, -1)).toBeNull();
    expect(movedItemIds([], 0, 1)).toBeNull();
  });

  test('does not mutate the list it was given', () => {
    movedItemIds(items, 0, 1);
    expect(items.map(item => item.id)).toEqual(['a', 'b', 'c']);
  });
});

describe('checklist helpers', () => {
  test('progress counts done items', () => {
    expect(checklistProgress(list)).toEqual({ done: 2, total: 3 });
    expect(checklistProgress({ items: [] })).toEqual({ done: 0, total: 0 });
  });

  test('the active list is the one the state names, if it still exists', () => {
    expect(activeChecklist(EMPTY_CHECKLISTS)).toBeNull();
    expect(activeChecklist({ lists: [list], activeChecklistId: 'list-1', showOnStream: false })).toBe(list);
    expect(activeChecklist({ lists: [list], activeChecklistId: 'gone', showOnStream: true })).toBeNull();
  });

  test('the empty fallback says nothing is shown and nothing is active', () => {
    expect(EMPTY_CHECKLISTS).toEqual({ lists: [], activeChecklistId: null, showOnStream: false });
  });
});

describe('checklistDraftDirty', () => {
  const zomboid = { id: '1001', name: 'Project Zomboid' };
  const factorio = { id: '1003', name: 'Factorio' };

  test('a title edit or a changed game set is dirty', () => {
    expect(checklistDraftDirty({ title: 'Factorio!', games: [factorio] }, { title: 'Factorio', games: [factorio] })).toBe(true);
    expect(checklistDraftDirty({ title: 'Factorio', games: [] }, { title: 'Factorio', games: [factorio] })).toBe(true);
  });

  test('the same games in another order are not an edit', () => {
    expect(checklistDraftDirty(
      { title: 'Both', games: [zomboid, factorio] },
      { title: 'Both', games: [factorio, zomboid] },
    )).toBe(false);
  });

  test('a new list is dirty once typed in, and no editor is never dirty', () => {
    expect(checklistDraftDirty({ title: '', games: [] }, { title: '', games: [] })).toBe(false);
    expect(checklistDraftDirty({ title: 'F', games: [] }, { title: '', games: [] })).toBe(true);
    expect(checklistDraftDirty(null, null)).toBe(false);
  });
});

test('Checklists is a stream settings section', () => {
  expect(settingsSection('checklists')).toMatchObject({ group: 'stream', label: 'Checklists' });
});

describe('checklistShowFace (tablet show-on-stream button)', () => {
  // The fallback state says "off"; drawing that before the server answers would hide a
  // list that is on stream right now.
  test('an unread switch is neither lit nor dark, and takes no input', () => {
    expect(checklistShowFace('loading', false)).toEqual({ pressed: undefined, locked: true, label: 'Checking…' });
    expect(checklistShowFace('failed', false)).toEqual({ pressed: undefined, locked: true, label: 'On stream: unknown' });
  });

  test('a known switch draws as itself', () => {
    expect(checklistShowFace('loaded', true)).toEqual({ pressed: true, locked: false, label: 'On stream' });
    expect(checklistShowFace('loaded', false)).toEqual({ pressed: false, locked: false, label: 'Off stream' });
  });
});

describe('renamedItemText', () => {
  test('a changed name is saved trimmed', () => {
    expect(renamedItemText('  Build more oil ', 'Build oil')).toBe('Build more oil');
  });

  test('an unchanged name saves nothing, trailing spaces included', () => {
    expect(renamedItemText('Build oil', 'Build oil')).toBeNull();
    expect(renamedItemText('Build oil  ', 'Build oil')).toBeNull();
  });

  test('an emptied name saves nothing rather than blanking the item', () => {
    expect(renamedItemText('   ', 'Build oil')).toBeNull();
  });
});
