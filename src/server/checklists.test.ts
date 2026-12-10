import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from 'bun:test';
import type { AddressInfo } from 'net';
import type { Server } from 'http';
import type { ChecklistsState } from '../shared/api';

// Bind the module under test to a broadcast spy (static imports are hoisted, so the
// modules are imported dynamically below, after the mock is installed).
const emitted: Array<{ event: string; payload: unknown }> = [];
const realtime = await import('./realtime');
mock.module('./realtime', () => ({
  ...realtime,
  broadcast: (event: string, payload: unknown) => { emitted.push({ event, payload }); },
}));

const express = (await import('express')).default;
const { db } = await import('./db');
const { HttpRouteError } = await import('./http');
const { config } = await import('./config');
const { getOverlayToken, isOverlayEvent, requireDashboardToken } = await import('./auth');
const { RuntimeState } = await import('./runtime');
const { onCategorySignal, resetCategoryModuleCoordinator } = await import('./categoryModules');
const checklists = await import('./checklists');
const {
  addChecklistItem,
  createChecklist,
  deleteChecklist,
  deleteChecklistItem,
  getChecklistOverlay,
  getChecklistsState,
  noteChecklistCategory,
  registerChecklistRoutes,
  removeCompletedChecklistItems,
  reorderChecklistItems,
  setActiveChecklist,
  setChecklistShowOnStream,
  uncheckAllChecklistItems,
  updateChecklist,
  updateChecklistItem,
} = checklists;

const FACTORIO = { id: '1003', name: 'Factorio' };
const ZOMBOID = { id: '1001', name: 'Project Zomboid' };
const JUST_CHATTING = '509658';

function statusOf(fn: () => unknown): number | null {
  try {
    fn();
    return null;
  } catch (error) {
    return error instanceof HttpRouteError ? error.status : -1;
  }
}

function listOf(state: ChecklistsState, id: string) {
  const list = state.lists.find(entry => entry.id === id);
  if (!list) throw new Error(`no list ${id}`);
  return list;
}

function makeList(title: string, games: Array<{ id: string; name: string }> = [], items: string[] = []) {
  const id = createChecklist({ title, games }).checklist.id;
  for (const text of items) addChecklistItem(id, text);
  return id;
}

function clearTables() {
  db.exec('delete from checklist_state');
  db.exec('delete from checklist_items');
  db.exec('delete from checklist_games');
  db.exec('delete from checklists');
}

beforeEach(() => {
  clearTables();
  resetCategoryModuleCoordinator();
  emitted.length = 0;
});

afterAll(() => {
  clearTables();
});

describe('checklist lists', () => {
  test('creates, renames, links games and deletes', () => {
    const created = createChecklist({ title: '  Factorio   goals ', games: [FACTORIO] });
    expect(created.checklist).toMatchObject({ title: 'Factorio goals', games: [FACTORIO], items: [] });
    expect(created.state.lists).toHaveLength(1);

    const id = created.checklist.id;
    const renamed = updateChecklist(id, { title: 'Factorio', games: [FACTORIO, ZOMBOID] });
    expect(listOf(renamed, id)).toMatchObject({ title: 'Factorio', games: [FACTORIO, ZOMBOID] });

    const unlinked = updateChecklist(id, { title: 'Factorio', games: [] });
    expect(listOf(unlinked, id).games).toEqual([]);

    expect(deleteChecklist(id).lists).toEqual([]);
    expect(statusOf(() => deleteChecklist(id))).toBe(404);
    expect(statusOf(() => updateChecklist('nope', { title: 'x' }))).toBe(404);
  });

  test('validates the title and caps it', () => {
    expect(statusOf(() => createChecklist({ title: '   ' }))).toBe(400);
    expect(statusOf(() => createChecklist({ title: 42 }))).toBe(400);
    expect(statusOf(() => createChecklist({}))).toBe(400);
    expect(statusOf(() => createChecklist({ title: 'x'.repeat(61) }))).toBe(400);
    expect(statusOf(() => createChecklist({ title: 'x'.repeat(60) }))).toBeNull();
  });

  test('validates linked games', () => {
    expect(statusOf(() => createChecklist({ title: 'A', games: 'Factorio' }))).toBe(400);
    expect(statusOf(() => createChecklist({ title: 'A', games: [{ id: 'abc', name: 'Factorio' }] }))).toBe(400);
    expect(statusOf(() => createChecklist({ title: 'A', games: [{ id: '1003', name: ' ' }] }))).toBe(400);
    const many = Array.from({ length: 21 }, (_, index) => ({ id: String(2000 + index), name: `Game ${index}` }));
    expect(statusOf(() => createChecklist({ title: 'A', games: many }))).toBe(400);
    // A repeated game is folded, not refused.
    const created = createChecklist({ title: 'A', games: [FACTORIO, FACTORIO] });
    expect(created.checklist.games).toEqual([FACTORIO]);
  });

  test('a game links to one checklist only, and a refused save changes nothing', () => {
    const factorio = makeList('Factorio', [FACTORIO]);
    const other = makeList('Other', [ZOMBOID]);
    expect(statusOf(() => createChecklist({ title: 'Dup', games: [FACTORIO] }))).toBe(409);
    expect(statusOf(() => updateChecklist(other, { title: 'Renamed', games: [ZOMBOID, FACTORIO] }))).toBe(409);
    const state = getChecklistsState();
    expect(state.lists.map(list => list.title).sort()).toEqual(['Factorio', 'Other']);
    expect(listOf(state, other).games).toEqual([ZOMBOID]);
    expect(listOf(state, factorio).games).toEqual([FACTORIO]);
    // Re-saving a list with its own game is fine.
    expect(statusOf(() => updateChecklist(factorio, { title: 'Factorio', games: [FACTORIO] }))).toBeNull();
  });

  test('caps the number of lists', () => {
    for (let index = 0; index < 50; index++) createChecklist({ title: `List ${index}` });
    expect(statusOf(() => createChecklist({ title: 'One too many' }))).toBe(400);
  });

  test('deleting a list removes its items and games and frees the game', () => {
    const id = makeList('Factorio', [FACTORIO], ['Build oil']);
    deleteChecklist(id);
    expect((db.prepare('select count(*) as count from checklist_items').get() as { count: number }).count).toBe(0);
    expect(statusOf(() => createChecklist({ title: 'Again', games: [FACTORIO] }))).toBeNull();
  });
});

describe('checklist items', () => {
  test('adds items in order, edits, checks and unchecks, deletes', () => {
    const id = makeList('Factorio', [], ['Build oil', 'Automate red science']);
    let list = listOf(getChecklistsState(), id);
    expect(list.items.map(item => item.text)).toEqual(['Build oil', 'Automate red science']);
    const [oil, red] = list.items;

    list = listOf(updateChecklistItem(id, oil!.id, { done: true }), id);
    expect(list.items[0]).toMatchObject({ text: 'Build oil', done: true });

    list = listOf(updateChecklistItem(id, oil!.id, { text: '  Build   oil refinery ' }), id);
    expect(list.items[0]).toMatchObject({ text: 'Build oil refinery', done: true });

    list = listOf(updateChecklistItem(id, oil!.id, { done: false, text: 'Oil' }), id);
    expect(list.items[0]).toMatchObject({ text: 'Oil', done: false });

    list = listOf(deleteChecklistItem(id, red!.id), id);
    expect(list.items.map(item => item.text)).toEqual(['Oil']);
    expect(statusOf(() => deleteChecklistItem(id, red!.id))).toBe(404);
  });

  test('validates item text and caps it at 120 characters', () => {
    const id = makeList('Factorio');
    expect(statusOf(() => addChecklistItem(id, ''))).toBe(400);
    expect(statusOf(() => addChecklistItem(id, '   '))).toBe(400);
    expect(statusOf(() => addChecklistItem(id, 7))).toBe(400);
    expect(statusOf(() => addChecklistItem(id, 'x'.repeat(121)))).toBe(400);
    expect(statusOf(() => addChecklistItem(id, 'x'.repeat(120)))).toBeNull();
    expect(statusOf(() => addChecklistItem('nope', 'Build oil'))).toBe(404);

    const itemId = listOf(getChecklistsState(), id).items[0]!.id;
    expect(statusOf(() => updateChecklistItem(id, itemId, {}))).toBe(400);
    expect(statusOf(() => updateChecklistItem(id, itemId, { done: 'yes' }))).toBe(400);
    expect(statusOf(() => updateChecklistItem(id, itemId, { text: 'x'.repeat(121) }))).toBe(400);
    // A bad field in the same request writes neither field.
    expect(statusOf(() => updateChecklistItem(id, itemId, { done: true, text: '' }))).toBe(400);
    expect(listOf(getChecklistsState(), id).items[0]!.done).toBe(false);
  });

  test('an item is reached only through its own list', () => {
    const a = makeList('A', [], ['From A']);
    const b = makeList('B');
    const itemId = listOf(getChecklistsState(), a).items[0]!.id;
    expect(statusOf(() => updateChecklistItem(b, itemId, { done: true }))).toBe(404);
    expect(statusOf(() => deleteChecklistItem(b, itemId))).toBe(404);
    expect(listOf(getChecklistsState(), a).items[0]!.done).toBe(false);
  });

  test('caps a list at 50 items', () => {
    const id = makeList('Big');
    for (let index = 0; index < 50; index++) addChecklistItem(id, `Item ${index}`);
    expect(statusOf(() => addChecklistItem(id, 'One too many'))).toBe(400);
  });

  test('reorders by an exact list of the item ids', () => {
    const id = makeList('Factorio', [], ['a', 'b', 'c']);
    const ids = listOf(getChecklistsState(), id).items.map(item => item.id);
    const reordered = reorderChecklistItems(id, [ids[2], ids[0], ids[1]]);
    expect(listOf(reordered, id).items.map(item => item.text)).toEqual(['c', 'a', 'b']);
    // A new item still lands at the end after a reorder.
    expect(listOf(addChecklistItem(id, 'd'), id).items.map(item => item.text)).toEqual(['c', 'a', 'b', 'd']);
  });

  test('refuses a stale, partial or duplicated order without changing anything', () => {
    const id = makeList('Factorio', [], ['a', 'b', 'c']);
    const ids = listOf(getChecklistsState(), id).items.map(item => item.id);
    expect(statusOf(() => reorderChecklistItems(id, [ids[1], ids[0]]))).toBe(409);
    expect(statusOf(() => reorderChecklistItems(id, [ids[0], ids[0], ids[1]]))).toBe(409);
    expect(statusOf(() => reorderChecklistItems(id, [ids[0], ids[1], 'stranger']))).toBe(409);
    expect(statusOf(() => reorderChecklistItems(id, 'nope'))).toBe(400);
    expect(statusOf(() => reorderChecklistItems(id, [1, 2, 3]))).toBe(400);
    expect(listOf(getChecklistsState(), id).items.map(item => item.text)).toEqual(['a', 'b', 'c']);
  });

  test('unchecks all and removes completed, on that list only', () => {
    const id = makeList('Factorio', [], ['a', 'b', 'c']);
    const other = makeList('Other', [], ['x']);
    const ids = listOf(getChecklistsState(), id).items.map(item => item.id);
    updateChecklistItem(id, ids[0]!, { done: true });
    updateChecklistItem(id, ids[2]!, { done: true });
    const otherItem = listOf(getChecklistsState(), other).items[0]!.id;
    updateChecklistItem(other, otherItem, { done: true });

    const unchecked = uncheckAllChecklistItems(id);
    expect(listOf(unchecked, id).items.map(item => item.done)).toEqual([false, false, false]);
    expect(listOf(unchecked, other).items[0]!.done).toBe(true);

    updateChecklistItem(id, ids[1]!, { done: true });
    const removed = removeCompletedChecklistItems(id);
    expect(listOf(removed, id).items.map(item => item.text)).toEqual(['a', 'c']);
    expect(listOf(removed, other).items).toHaveLength(1);
    expect(statusOf(() => uncheckAllChecklistItems('nope'))).toBe(404);
    expect(statusOf(() => removeCompletedChecklistItems('nope'))).toBe(404);
  });
});

describe('active list and show switch', () => {
  test('starts with no list active and nothing shown', () => {
    expect(getChecklistsState()).toEqual({ lists: [], activeChecklistId: null, showOnStream: false });
    expect(getChecklistOverlay()).toEqual({ show: false, title: null, items: [] });
  });

  test('picks one list by hand, or none, and refuses an unknown one', () => {
    const a = makeList('A');
    const b = makeList('B');
    expect(setActiveChecklist(a).activeChecklistId).toBe(a);
    expect(setActiveChecklist(b).activeChecklistId).toBe(b);
    expect(setActiveChecklist(null).activeChecklistId).toBeNull();
    expect(statusOf(() => setActiveChecklist('nope'))).toBe(404);
    expect(statusOf(() => setActiveChecklist(42))).toBe(400);
    expect(statusOf(() => setActiveChecklist(undefined))).toBe(400);
  });

  test('deleting the active list leaves none active', () => {
    const a = makeList('A');
    setActiveChecklist(a);
    expect(deleteChecklist(a).activeChecklistId).toBeNull();
  });

  test('the show switch takes a boolean only', () => {
    expect(setChecklistShowOnStream(true).showOnStream).toBe(true);
    expect(setChecklistShowOnStream(false).showOnStream).toBe(false);
    expect(statusOf(() => setChecklistShowOnStream('true'))).toBe(400);
    expect(statusOf(() => setChecklistShowOnStream(1))).toBe(400);
  });
});

describe('category auto-activation', () => {
  test('switching to a linked game activates its list; an unlinked game leaves none active', () => {
    const factorio = makeList('Factorio', [FACTORIO]);
    const zomboid = makeList('Zomboid', [ZOMBOID]);
    noteChecklistCategory(FACTORIO.id);
    expect(getChecklistsState().activeChecklistId).toBe(factorio);
    noteChecklistCategory(ZOMBOID.id);
    expect(getChecklistsState().activeChecklistId).toBe(zomboid);
    noteChecklistCategory(JUST_CHATTING);
    expect(getChecklistsState().activeChecklistId).toBeNull();
    noteChecklistCategory(FACTORIO.id);
    expect(getChecklistsState().activeChecklistId).toBe(factorio);
    noteChecklistCategory(null);
    expect(getChecklistsState().activeChecklistId).toBeNull();
  });

  test('a manual pick holds through repeats of the same category, until it changes', () => {
    const factorio = makeList('Factorio', [FACTORIO]);
    const general = makeList('Stream goals');
    const zomboid = makeList('Zomboid', [ZOMBOID]);

    noteChecklistCategory(FACTORIO.id);
    expect(getChecklistsState().activeChecklistId).toBe(factorio);

    setActiveChecklist(general);
    // A reconnect or title-only channel.update re-announces the same category.
    noteChecklistCategory(FACTORIO.id);
    noteChecklistCategory(FACTORIO.id);
    expect(getChecklistsState().activeChecklistId).toBe(general);

    // Picking none by hand holds the same way.
    setActiveChecklist(null);
    noteChecklistCategory(FACTORIO.id);
    expect(getChecklistsState().activeChecklistId).toBeNull();

    // The next real switch takes over again.
    setActiveChecklist(general);
    noteChecklistCategory(ZOMBOID.id);
    expect(getChecklistsState().activeChecklistId).toBe(zomboid);
  });

  test('switching games does not touch the show switch', () => {
    makeList('Factorio', [FACTORIO]);
    setChecklistShowOnStream(true);
    noteChecklistCategory(FACTORIO.id);
    noteChecklistCategory(JUST_CHATTING);
    expect(getChecklistsState().showOnStream).toBe(true);
  });

  test('ignores a malformed category id as no category', () => {
    const factorio = makeList('Factorio', [FACTORIO]);
    noteChecklistCategory(FACTORIO.id);
    noteChecklistCategory('not-a-number');
    expect(getChecklistsState().activeChecklistId).toBeNull();
    noteChecklistCategory(` ${FACTORIO.id}`);
    expect(getChecklistsState().activeChecklistId).toBe(factorio);
  });

  test('the category-module signal drives it, on arrival', async () => {
    const factorio = makeList('Factorio', [FACTORIO]);
    const general = makeList('Stream goals');
    const state = new RuntimeState();
    await onCategorySignal(state, 'channel_update', FACTORIO.id, FACTORIO.name);
    expect(getChecklistsState().activeChecklistId).toBe(factorio);
    setActiveChecklist(general);
    await onCategorySignal(state, 'manual_reconcile', FACTORIO.id, FACTORIO.name);
    expect(getChecklistsState().activeChecklistId).toBe(general);
    await onCategorySignal(state, 'stream_info_update', JUST_CHATTING, 'Just Chatting');
    expect(getChecklistsState().activeChecklistId).toBeNull();
  });
});

describe('overlay payload', () => {
  test('carries only the active title, item text and done flags, and the show flag', () => {
    const id = makeList('Factorio', [FACTORIO], ['Build oil', 'Trains']);
    makeList('Secret other list', [], ['Not for stream']);
    const oil = listOf(getChecklistsState(), id).items[0]!.id;
    updateChecklistItem(id, oil, { done: true });
    setActiveChecklist(id);
    setChecklistShowOnStream(true);

    const overlay = getChecklistOverlay();
    expect(overlay).toEqual({
      show: true,
      title: 'Factorio',
      items: [{ text: 'Build oil', done: true }, { text: 'Trains', done: false }],
    });
    expect(Object.keys(overlay).sort()).toEqual(['items', 'show', 'title']);
    for (const item of overlay.items) expect(Object.keys(item).sort()).toEqual(['done', 'text']);
    const json = JSON.stringify(overlay);
    expect(json).not.toContain(id);
    expect(json).not.toContain(oil);
    expect(json).not.toContain(FACTORIO.id);
    expect(json).not.toContain('Secret other list');
  });

  test('every write broadcasts the overlay payload and the operator state', () => {
    const id = makeList('Factorio');
    setActiveChecklist(id);
    emitted.length = 0;
    addChecklistItem(id, 'Build oil');
    expect(emitted.map(entry => entry.event)).toEqual(['checklists:updated', 'overlay:checklist']);
    expect(emitted[1]!.payload).toEqual(getChecklistOverlay());
    expect(emitted[0]!.payload).toEqual(getChecklistsState());
  });

  test('the overlay event is allowlisted and the operator event is not', () => {
    expect(isOverlayEvent('overlay:checklist')).toBe(true);
    expect(isOverlayEvent('checklists:updated')).toBe(false);
  });
});

describe('checklist routes', () => {
  const OPERATOR = 'checklist-operator-token';
  let savedToken = '';
  let server: Server;
  let base = '';

  beforeAll(async () => {
    savedToken = config.dashboardToken;
    config.dashboardToken = OPERATOR;
    const app = express();
    app.use(express.json());
    app.use('/api', requireDashboardToken);
    registerChecklistRoutes(app);
    server = app.listen(0);
    await new Promise<void>(resolve => server.once('listening', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    config.dashboardToken = savedToken;
    if (server) await new Promise<void>(resolve => server.close(() => resolve()));
  });

  const operator = { Authorization: `Bearer ${OPERATOR}`, 'Content-Type': 'application/json' };

  async function send(method: string, path: string, body?: unknown, headers: Record<string, string> = operator) {
    return fetch(`${base}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  }

  test('the operator drives a list end to end', async () => {
    const created = await send('POST', '/api/checklists', { title: 'Factorio', games: [FACTORIO] });
    expect(created.status).toBe(201);
    const id = ((await created.json()) as { checklist: { id: string } }).checklist.id;

    expect((await send('POST', `/api/checklists/${id}/items`, { text: 'Build oil' })).status).toBe(201);
    let state = await (await send('POST', `/api/checklists/${id}/items`, { text: 'Trains' })).json() as ChecklistsState;
    const [oil, trains] = listOf(state, id).items;

    state = await (await send('PATCH', `/api/checklists/${id}/items/${oil!.id}`, { done: true })).json() as ChecklistsState;
    expect(listOf(state, id).items[0]!.done).toBe(true);

    state = await (await send('PUT', `/api/checklists/${id}/items/order`, { itemIds: [trains!.id, oil!.id] })).json() as ChecklistsState;
    expect(listOf(state, id).items.map(item => item.text)).toEqual(['Trains', 'Build oil']);

    state = await (await send('PUT', '/api/checklists/active', { checklistId: id })).json() as ChecklistsState;
    expect(state.activeChecklistId).toBe(id);
    state = await (await send('PUT', '/api/checklists/show', { show: true })).json() as ChecklistsState;
    expect(state.showOnStream).toBe(true);

    state = await (await send('POST', `/api/checklists/${id}/uncheck-all`)).json() as ChecklistsState;
    expect(listOf(state, id).items.every(item => !item.done)).toBe(true);
    await send('PATCH', `/api/checklists/${id}/items/${trains!.id}`, { done: true });
    state = await (await send('POST', `/api/checklists/${id}/remove-completed`)).json() as ChecklistsState;
    expect(listOf(state, id).items.map(item => item.text)).toEqual(['Build oil']);

    state = await (await send('PUT', `/api/checklists/${id}`, { title: 'Factorio run', games: [FACTORIO] })).json() as ChecklistsState;
    expect(listOf(state, id).title).toBe('Factorio run');
    expect((await send('DELETE', `/api/checklists/${id}/items/${oil!.id}`)).status).toBe(200);

    const bad = await send('POST', `/api/checklists/${id}/items`, { text: 'x'.repeat(121) });
    expect(bad.status).toBe(400);

    expect((await send('DELETE', `/api/checklists/${id}`)).status).toBe(200);
    expect((await send('GET', '/api/checklists')).status).toBe(200);
  });

  test('the overlay token reads the overlay state and is refused on every write', async () => {
    const id = makeList('Factorio', [FACTORIO], ['Build oil']);
    const itemId = listOf(getChecklistsState(), id).items[0]!.id;
    setActiveChecklist(id);
    const token = getOverlayToken()!;
    const json = { 'Content-Type': 'application/json' };

    const read = await fetch(`${base}/api/overlay/checklist?token=${token}`);
    expect(read.status).toBe(200);
    expect(await read.json()).toEqual({ show: false, title: 'Factorio', items: [{ text: 'Build oil', done: false }] });

    // The operator state carries every list and id: not for a browser source.
    expect((await fetch(`${base}/api/checklists?token=${token}`)).status).toBe(403);

    const writes: Array<[string, string, unknown]> = [
      ['POST', '/api/checklists', { title: 'Sneaky' }],
      ['PUT', `/api/checklists/${id}`, { title: 'Renamed', games: [] }],
      ['DELETE', `/api/checklists/${id}`, undefined],
      ['POST', `/api/checklists/${id}/items`, { text: 'Injected' }],
      ['PATCH', `/api/checklists/${id}/items/${itemId}`, { done: true }],
      ['DELETE', `/api/checklists/${id}/items/${itemId}`, undefined],
      ['PUT', `/api/checklists/${id}/items/order`, { itemIds: [itemId] }],
      ['POST', `/api/checklists/${id}/uncheck-all`, undefined],
      ['POST', `/api/checklists/${id}/remove-completed`, undefined],
      ['PUT', '/api/checklists/active', { checklistId: null }],
      ['PUT', '/api/checklists/show', { show: true }],
      ['PUT', '/api/overlay/checklist', { show: true }],
      ['POST', '/api/overlay/checklist', { show: true }],
    ];
    for (const [method, path, body] of writes) {
      const response = await fetch(`${base}${path}?token=${token}`, {
        method, headers: json, body: body === undefined ? undefined : JSON.stringify(body),
      });
      expect(`${method} ${path} ${response.status}`).toBe(`${method} ${path} 403`);
    }

    const state = getChecklistsState();
    expect(state.lists.map(list => list.title)).toEqual(['Factorio']);
    expect(state.activeChecklistId).toBe(id);
    expect(state.showOnStream).toBe(false);
    expect(listOf(state, id).items).toEqual([{ id: itemId, text: 'Build oil', done: false }]);
  });
});
