import type express from 'express';
import {
  CHECKLIST_ITEM_TEXT_MAX,
  CHECKLIST_MAX_GAMES,
  CHECKLIST_MAX_ITEMS,
  CHECKLIST_MAX_LISTS,
  CHECKLIST_TITLE_MAX,
  type Checklist,
  type ChecklistCreated,
  type ChecklistInput,
  type ChecklistItem,
  type ChecklistOverlayState,
  type ChecklistsState,
  type RewardStreamCategory,
} from '../shared/api';
import { db } from './db';
import { HttpRouteError, handle } from './http';
import { broadcast } from './realtime';
import { parseTwitchGameId } from './streamCategories';

// --- Statements --------------------------------------------------------------

type ListRow = { id: string; title: string; createdAt: string; updatedAt: string };
type ItemRow = { id: string; checklistId: string; text: string; done: number };
type GameRow = { checklistId: string; id: string; name: string };
type StateRow = { activeId: string | null; show: number; lastGameId: string | null };

const LIST_COLUMNS = 'id, title, created_at as createdAt, updated_at as updatedAt';

const listListRows = db.prepare(`select ${LIST_COLUMNS} from checklists order by title collate nocase, created_at`);
const getListRow = db.prepare(`select ${LIST_COLUMNS} from checklists where id = ?`);
const countLists = db.prepare('select count(*) as count from checklists');
const insertListRow = db.prepare('insert into checklists (id, title, created_at, updated_at) values (?, ?, ?, ?)');
const updateListRow = db.prepare('update checklists set title = ?, updated_at = ? where id = ?');
const touchListRow = db.prepare('update checklists set updated_at = ? where id = ?');
const deleteListRow = db.prepare('delete from checklists where id = ?');

const listItemRows = db.prepare(`
  select id, checklist_id as checklistId, text, done from checklist_items
  order by position, created_at
`);
const listItemRowsFor = db.prepare(`
  select id, checklist_id as checklistId, text, done from checklist_items
  where checklist_id = ? order by position, created_at
`);
const getItemRow = db.prepare('select id, checklist_id as checklistId, text, done from checklist_items where id = ? and checklist_id = ?');
const countItems = db.prepare('select count(*) as count from checklist_items where checklist_id = ?');
const nextPosition = db.prepare('select coalesce(max(position), -1) + 1 as next from checklist_items where checklist_id = ?');
const insertItemRow = db.prepare(`
  insert into checklist_items (id, checklist_id, text, done, position, created_at, updated_at)
  values (?, ?, ?, 0, ?, ?, ?)
`);
const updateItemText = db.prepare('update checklist_items set text = ?, updated_at = ? where id = ?');
const updateItemDone = db.prepare('update checklist_items set done = ?, updated_at = ? where id = ?');
const updateItemPosition = db.prepare('update checklist_items set position = ? where id = ?');
const deleteItemRow = db.prepare('delete from checklist_items where id = ?');
const uncheckAllRows = db.prepare('update checklist_items set done = 0, updated_at = ? where checklist_id = ? and done = 1');
const deleteDoneRows = db.prepare('delete from checklist_items where checklist_id = ? and done = 1');

const listGameRows = db.prepare(`
  select checklist_id as checklistId, game_id as id, game_name as name
  from checklist_games order by game_name collate nocase
`);
const getGameOwner = db.prepare(`
  select g.checklist_id as checklistId, c.title as title
  from checklist_games g join checklists c on c.id = g.checklist_id
  where g.game_id = ?
`);
const deleteGamesFor = db.prepare('delete from checklist_games where checklist_id = ?');
const insertGameRow = db.prepare('insert into checklist_games (game_id, checklist_id, game_name, created_at) values (?, ?, ?, ?)');

const selectState = db.prepare(`
  select active_checklist_id as activeId, show_on_stream as show, last_game_id as lastGameId
  from checklist_state where id = 1
`);
const writeActive = db.prepare(`
  insert into checklist_state (id, active_checklist_id, updated_at) values (1, ?, ?)
  on conflict(id) do update set active_checklist_id = excluded.active_checklist_id, updated_at = excluded.updated_at
`);
const writeShow = db.prepare(`
  insert into checklist_state (id, show_on_stream, updated_at) values (1, ?, ?)
  on conflict(id) do update set show_on_stream = excluded.show_on_stream, updated_at = excluded.updated_at
`);
const writeCategory = db.prepare(`
  insert into checklist_state (id, active_checklist_id, last_game_id, updated_at) values (1, ?, ?, ?)
  on conflict(id) do update set
    active_checklist_id = excluded.active_checklist_id,
    last_game_id = excluded.last_game_id,
    updated_at = excluded.updated_at
`);

// --- Reads -------------------------------------------------------------------

function readState(): { activeId: string | null; show: boolean; lastGameId: string | null } {
  const row = selectState.get() as StateRow | null;
  return { activeId: row?.activeId ?? null, show: row?.show === 1, lastGameId: row?.lastGameId ?? null };
}

function toItem(row: ItemRow): ChecklistItem {
  return { id: row.id, text: row.text, done: row.done === 1 };
}

function toChecklist(row: ListRow, games: RewardStreamCategory[], items: ChecklistItem[]): Checklist {
  return { id: row.id, title: row.title, games, items, createdAt: row.createdAt, updatedAt: row.updatedAt };
}

export function listChecklists(): Checklist[] {
  const games = new Map<string, RewardStreamCategory[]>();
  for (const row of listGameRows.all() as GameRow[]) {
    const list = games.get(row.checklistId) ?? [];
    list.push({ id: row.id, name: row.name });
    games.set(row.checklistId, list);
  }
  const items = new Map<string, ChecklistItem[]>();
  for (const row of listItemRows.all() as ItemRow[]) {
    const list = items.get(row.checklistId) ?? [];
    list.push(toItem(row));
    items.set(row.checklistId, list);
  }
  return (listListRows.all() as ListRow[]).map(row => toChecklist(row, games.get(row.id) ?? [], items.get(row.id) ?? []));
}

export function getChecklist(id: string): Checklist | null {
  return listChecklists().find(list => list.id === id) ?? null;
}

export function getChecklistsState(): ChecklistsState {
  const state = readState();
  return { lists: listChecklists(), activeChecklistId: state.activeId, showOnStream: state.show };
}

/**
 * What an overlay may know: the active list's title and each item's text and done
 * flag, plus the show switch. Built field by field, not spread from a row — this
 * reaches the overlay role over both REST and the broadcast, and broadcasts are
 * filtered by event name only, so an id or a column added later must not ride along.
 */
export function getChecklistOverlay(): ChecklistOverlayState {
  const state = readState();
  const row = state.activeId ? getListRow.get(state.activeId) as ListRow | null : null;
  if (!row) return { show: state.show, title: null, items: [] };
  const items = (listItemRowsFor.all(row.id) as ItemRow[]).map(item => ({ text: item.text, done: item.done === 1 }));
  return { show: state.show, title: row.title, items };
}

function publish(): ChecklistsState {
  const state = getChecklistsState();
  broadcast('checklists:updated', state);
  broadcast('overlay:checklist', getChecklistOverlay());
  return state;
}

// --- Validation --------------------------------------------------------------

function requireList(id: string): ListRow {
  const row = getListRow.get(id) as ListRow | null;
  if (!row) throw new HttpRouteError(404, 'Checklist not found.');
  return row;
}

function requireItem(checklistId: string, itemId: string): ItemRow {
  const row = getItemRow.get(itemId, checklistId) as ItemRow | null;
  if (!row) throw new HttpRouteError(404, 'Checklist item not found.');
  return row;
}

/** One line of text, trimmed, non-empty and within `max`. Over-long text is refused, not cut. */
function parseLine(value: unknown, label: string, max: number): string {
  if (typeof value !== 'string') throw new HttpRouteError(400, `${label} must be text.`);
  const text = value.replace(/\s+/g, ' ').trim();
  if (!text) throw new HttpRouteError(400, `${label} is required.`);
  if (text.length > max) throw new HttpRouteError(400, `${label} must be ${max} characters or fewer.`);
  return text;
}

function parseGames(value: unknown): RewardStreamCategory[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new HttpRouteError(400, 'Linked games must be a list.');
  const seen = new Set<string>();
  const games: RewardStreamCategory[] = [];
  for (const entry of value as Array<{ id?: unknown; name?: unknown } | null>) {
    const id = parseTwitchGameId(entry?.id);
    const name = typeof entry?.name === 'string' ? entry.name.trim() : '';
    if (!id || !name) throw new HttpRouteError(400, 'Each linked game needs a valid Twitch category id and a name.');
    if (seen.has(id)) continue;
    seen.add(id);
    games.push({ id, name: name.slice(0, 160) });
  }
  if (games.length > CHECKLIST_MAX_GAMES) {
    throw new HttpRouteError(400, `A checklist can link at most ${CHECKLIST_MAX_GAMES} games.`);
  }
  return games;
}

export function normalizeChecklistInput(body: unknown): ChecklistInput {
  const value = (body ?? {}) as { title?: unknown; games?: unknown };
  return {
    title: parseLine(value.title, 'Title', CHECKLIST_TITLE_MAX),
    games: parseGames(value.games),
  };
}

function parseBoolean(value: unknown, label: string): boolean {
  if (typeof value !== 'boolean') throw new HttpRouteError(400, `${label} must be true or false.`);
  return value;
}

// --- List writes -------------------------------------------------------------

/**
 * `checklist_games.game_id` is the primary key, so a game links to one list at most.
 * Check first so the refusal names the other list instead of surfacing a raw SQLite
 * constraint error; the key stays the backstop.
 */
function linkGames(checklistId: string, games: RewardStreamCategory[], now: string) {
  for (const game of games) {
    const owner = getGameOwner.get(game.id) as { checklistId: string; title: string } | null;
    if (owner && owner.checklistId !== checklistId) {
      throw new HttpRouteError(409, `"${game.name}" is already linked to the checklist "${owner.title}".`);
    }
  }
  deleteGamesFor.run(checklistId);
  for (const game of games) insertGameRow.run(game.id, checklistId, game.name, now);
}

export function createChecklist(body: unknown, nowMs = Date.now()): ChecklistCreated {
  const input = normalizeChecklistInput(body);
  if ((countLists.get() as { count: number }).count >= CHECKLIST_MAX_LISTS) {
    throw new HttpRouteError(400, `Narya keeps at most ${CHECKLIST_MAX_LISTS} checklists. Delete one first.`);
  }
  const id = crypto.randomUUID();
  const now = new Date(nowMs).toISOString();
  db.transaction(() => {
    insertListRow.run(id, input.title, now, now);
    linkGames(id, input.games, now);
  })();
  const state = publish();
  return { checklist: state.lists.find(list => list.id === id)!, state };
}

/** Rename a list and replace its linked games. Items are untouched. */
export function updateChecklist(id: string, body: unknown, nowMs = Date.now()): ChecklistsState {
  requireList(id);
  const input = normalizeChecklistInput(body);
  const now = new Date(nowMs).toISOString();
  db.transaction(() => {
    updateListRow.run(input.title, now, id);
    linkGames(id, input.games, now);
  })();
  return publish();
}

/** Deleting the active list leaves no list active (`on delete set null`). */
export function deleteChecklist(id: string): ChecklistsState {
  requireList(id);
  deleteListRow.run(id);
  return publish();
}

// --- Item writes -------------------------------------------------------------

export function addChecklistItem(checklistId: string, text: unknown, nowMs = Date.now()): ChecklistsState {
  requireList(checklistId);
  const line = parseLine(text, 'Item text', CHECKLIST_ITEM_TEXT_MAX);
  if ((countItems.get(checklistId) as { count: number }).count >= CHECKLIST_MAX_ITEMS) {
    throw new HttpRouteError(400, `A checklist holds at most ${CHECKLIST_MAX_ITEMS} items.`);
  }
  const now = new Date(nowMs).toISOString();
  db.transaction(() => {
    const position = (nextPosition.get(checklistId) as { next: number }).next;
    insertItemRow.run(crypto.randomUUID(), checklistId, line, position, now, now);
    touchListRow.run(now, checklistId);
  })();
  return publish();
}

/** Edit an item's text, tick or untick it, or both. At least one must be given. */
export function updateChecklistItem(checklistId: string, itemId: string, body: unknown, nowMs = Date.now()): ChecklistsState {
  requireList(checklistId);
  requireItem(checklistId, itemId);
  const value = (body ?? {}) as { text?: unknown; done?: unknown };
  if (value.text === undefined && value.done === undefined) {
    throw new HttpRouteError(400, 'Send text, done, or both.');
  }
  const text = value.text === undefined ? null : parseLine(value.text, 'Item text', CHECKLIST_ITEM_TEXT_MAX);
  const done = value.done === undefined ? null : parseBoolean(value.done, 'done');
  const now = new Date(nowMs).toISOString();
  db.transaction(() => {
    if (text !== null) updateItemText.run(text, now, itemId);
    if (done !== null) updateItemDone.run(done ? 1 : 0, now, itemId);
    touchListRow.run(now, checklistId);
  })();
  return publish();
}

export function deleteChecklistItem(checklistId: string, itemId: string, nowMs = Date.now()): ChecklistsState {
  requireList(checklistId);
  requireItem(checklistId, itemId);
  const now = new Date(nowMs).toISOString();
  db.transaction(() => {
    deleteItemRow.run(itemId);
    touchListRow.run(now, checklistId);
  })();
  return publish();
}

/**
 * Put the list's items in the given order. The ids must be exactly the list's current
 * items: a stale order (an item added or removed since the editor loaded) is a 409
 * rather than a partial reorder that drops or misplaces the item nobody saw.
 */
export function reorderChecklistItems(checklistId: string, itemIds: unknown, nowMs = Date.now()): ChecklistsState {
  requireList(checklistId);
  if (!Array.isArray(itemIds) || itemIds.some(id => typeof id !== 'string')) {
    throw new HttpRouteError(400, 'itemIds must be a list of item ids.');
  }
  const current = (listItemRowsFor.all(checklistId) as ItemRow[]).map(row => row.id);
  const wanted = itemIds as string[];
  const sameSet = wanted.length === current.length
    && new Set(wanted).size === wanted.length
    && wanted.every(id => current.includes(id));
  if (!sameSet) throw new HttpRouteError(409, 'The checklist changed since it was loaded. Reload and try again.');
  const now = new Date(nowMs).toISOString();
  db.transaction(() => {
    wanted.forEach((id, index) => updateItemPosition.run(index, id));
    touchListRow.run(now, checklistId);
  })();
  return publish();
}

export function uncheckAllChecklistItems(checklistId: string, nowMs = Date.now()): ChecklistsState {
  requireList(checklistId);
  const now = new Date(nowMs).toISOString();
  db.transaction(() => {
    uncheckAllRows.run(now, checklistId);
    touchListRow.run(now, checklistId);
  })();
  return publish();
}

export function removeCompletedChecklistItems(checklistId: string, nowMs = Date.now()): ChecklistsState {
  requireList(checklistId);
  const now = new Date(nowMs).toISOString();
  db.transaction(() => {
    deleteDoneRows.run(checklistId);
    touchListRow.run(now, checklistId);
  })();
  return publish();
}

// --- Active list and show switch --------------------------------------------

/**
 * The operator's pick: one list, or null for none. It holds until the stream category
 * actually changes (`noteChecklistCategory`), so a reconnect re-announcing the same
 * category cannot undo it.
 */
export function setActiveChecklist(checklistId: unknown, nowMs = Date.now()): ChecklistsState {
  if (checklistId !== null && typeof checklistId !== 'string') {
    throw new HttpRouteError(400, 'checklistId must be a checklist id or null.');
  }
  if (checklistId !== null) requireList(checklistId);
  writeActive.run(checklistId, new Date(nowMs).toISOString());
  return publish();
}

export function setChecklistShowOnStream(show: unknown, nowMs = Date.now()): ChecklistsState {
  writeShow.run(parseBoolean(show, 'show') ? 1 : 0, new Date(nowMs).toISOString());
  return publish();
}

/**
 * Fed every authoritative stream-category signal (`onCategorySignal`). When the
 * category CHANGES, the list linked to the new one becomes active — or none, when no
 * list is linked to it, so a game's list does not linger on stream over another game.
 * A repeat of the category already seen (an EventSub reconnect, a title-only
 * `channel.update`, a manual reconcile) changes nothing, which is what lets a manual
 * pick win until the next real switch. A failed lookup never reaches here.
 */
export function noteChecklistCategory(rawGameId: string | null, nowMs = Date.now()): void {
  const gameId = rawGameId ? parseTwitchGameId(rawGameId) : null;
  const state = readState();
  if (state.lastGameId === gameId) return;
  const owner = gameId ? getGameOwner.get(gameId) as { checklistId: string } | null : null;
  writeCategory.run(owner?.checklistId ?? null, gameId, new Date(nowMs).toISOString());
  publish();
}

// --- Routes ------------------------------------------------------------------

export function registerChecklistRoutes(app: express.Express) {
  // On OVERLAY_PATHS in auth.ts: the checklist overlay seeds itself from this. Every
  // write below is under /api/checklists, which is deliberately absent, so the
  // overlay token (GET-only) cannot tick an item, switch lists, or show one.
  app.get('/api/overlay/checklist', (_request, response) => {
    response.json(getChecklistOverlay());
  });

  app.get('/api/checklists', (_request, response) => {
    response.json(getChecklistsState());
  });

  // Literal paths before /:id so they win.
  app.put('/api/checklists/active', handle((request, response) => {
    const body = (request.body ?? {}) as { checklistId?: unknown };
    response.json(setActiveChecklist(body.checklistId === undefined ? Number.NaN : body.checklistId));
  }));

  app.put('/api/checklists/show', handle((request, response) => {
    response.json(setChecklistShowOnStream((request.body as { show?: unknown } | null)?.show));
  }));

  app.post('/api/checklists', handle((request, response) => {
    response.status(201).json(createChecklist(request.body));
  }));

  app.put('/api/checklists/:id', handle<{ id: string }>((request, response) => {
    response.json(updateChecklist(request.params.id, request.body));
  }));

  app.delete('/api/checklists/:id', handle<{ id: string }>((request, response) => {
    response.json(deleteChecklist(request.params.id));
  }));

  app.post('/api/checklists/:id/items', handle<{ id: string }>((request, response) => {
    response.status(201).json(addChecklistItem(request.params.id, (request.body as { text?: unknown } | null)?.text));
  }));

  // Before /items/:itemId so "order" is never read as an item id.
  app.put('/api/checklists/:id/items/order', handle<{ id: string }>((request, response) => {
    response.json(reorderChecklistItems(request.params.id, (request.body as { itemIds?: unknown } | null)?.itemIds));
  }));

  app.patch('/api/checklists/:id/items/:itemId', handle<{ id: string; itemId: string }>((request, response) => {
    response.json(updateChecklistItem(request.params.id, request.params.itemId, request.body));
  }));

  app.delete('/api/checklists/:id/items/:itemId', handle<{ id: string; itemId: string }>((request, response) => {
    response.json(deleteChecklistItem(request.params.id, request.params.itemId));
  }));

  app.post('/api/checklists/:id/uncheck-all', handle<{ id: string }>((request, response) => {
    response.json(uncheckAllChecklistItems(request.params.id));
  }));

  app.post('/api/checklists/:id/remove-completed', handle<{ id: string }>((request, response) => {
    response.json(removeCompletedChecklistItems(request.params.id));
  }));
}
