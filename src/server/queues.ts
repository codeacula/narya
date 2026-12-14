import type { Database } from 'bun:sqlite';
import type express from 'express';
import { PLAYBACK_QUEUE_MAX_WAITING_LIMIT, type PlaybackQueuesState, type PlaybackStop } from '../shared/api';
import { db, isUniqueConstraintError, runOnce } from './db';
import { HttpRouteError, handle } from './http';
import { createPlaybackEngine, type PlaybackEngine, type QueueRow, type QueueStore } from './playbackQueue';
import { createQueueParts, type QueueParts } from './queueParts';
import { broadcast } from './realtime';

/**
 * The playback queues themselves: the `queues` table, the operator's REST surface, and
 * the overlay's one write (the ack). The engine that plays items is playbackQueue.ts.
 *
 * Only the queues are stored. The items waiting in them live in the engine's memory, so
 * a restart forgets them (like an Action's pending delays) but keeps every queue's
 * paused switch.
 */

/** The three first-run queues. Fixed ids, so later migrations can point Actions at them. */
export const SEEDED_QUEUE_IDS = { alerts: 'alerts', media: 'media', tts: 'tts' } as const;

export const QUEUE_NAME_MAX = 40;

type Row = {
  id: string;
  name: string;
  position: number;
  paused: number;
  heldByStopAll: number;
  maxWaiting: number | null;
  createdAt: string;
  updatedAt: string;
};

const SELECT = 'select id, name, position, paused, held_by_stop_all as heldByStopAll, max_waiting as maxWaiting, created_at as createdAt, updated_at as updatedAt from queues';
const selectAll = db.prepare(`${SELECT} order by position, created_at, id`);
const selectOne = db.prepare(`${SELECT} where id = ?`);
const selectByName = db.prepare(`${SELECT} where name = ? collate nocase`);
const selectMaxPosition = db.prepare('select max(position) as position from queues');
const selectCount = db.prepare('select count(*) as count from queues');
const insertRow = db.prepare('insert into queues (id, name, position, paused, created_at, updated_at) values (?, ?, ?, 0, ?, ?)');
const updatePaused = db.prepare('update queues set paused = ?, updated_at = ? where id = ?');
const updateHeld = db.prepare('update queues set held_by_stop_all = ? where id = ?');
const updateName = db.prepare('update queues set name = ?, updated_at = ? where id = ?');
const updatePosition = db.prepare('update queues set position = ?, updated_at = ? where id = ?');
const updateMaxWaiting = db.prepare('update queues set max_waiting = ?, updated_at = ? where id = ?');
const deleteRow = db.prepare('delete from queues where id = ?');

function toQueue(row: Row): QueueRow {
  return { ...row, paused: row.paused === 1, heldByStopAll: row.heldByStopAll === 1 };
}

function requireQueue(id: string): QueueRow {
  const row = selectOne.get(id) as Row | null;
  if (!row) throw new HttpRouteError(404, 'Queue not found.');
  return toQueue(row);
}

function parseName(value: unknown): string {
  if (typeof value !== 'string') throw new HttpRouteError(400, 'Queue name must be text.');
  const name = value.trim();
  if (!name) throw new HttpRouteError(400, 'Queue name is required.');
  if (name.length > QUEUE_NAME_MAX) throw new HttpRouteError(400, `Queue name must be ${QUEUE_NAME_MAX} characters or fewer.`);
  return name;
}

function nameTaken(name: string): never {
  throw new HttpRouteError(409, `There is already a queue called "${name}".`);
}

/** The SQLite store the engine reads. Paused is read on every pass, never cached. */
export const queueStore: QueueStore = {
  list: () => (selectAll.all() as Row[]).map(toQueue),
  get: id => {
    const row = selectOne.get(id) as Row | null;
    return row ? toQueue(row) : null;
  },
  setPaused: (id, paused) => {
    updatePaused.run(paused ? 1 : 0, new Date().toISOString(), id);
    return queueStore.get(id);
  },
  setHeldByStopAll: (id, held) => {
    updateHeld.run(held ? 1 : 0, id);
  },
};

/**
 * Alerts, Media and TTS, once per database. runOnce rather than "insert if missing" so a
 * queue the operator deleted stays deleted. Safe to call more than once and from any
 * boot step that needs the queues to exist first.
 */
export function seedPlaybackQueues(): void {
  runOnce('seed-playback-queues', () => {
    const now = new Date().toISOString();
    const seeds: Array<[string, string]> = [
      [SEEDED_QUEUE_IDS.alerts, 'Alerts'],
      [SEEDED_QUEUE_IDS.media, 'Media'],
      [SEEDED_QUEUE_IDS.tts, 'TTS'],
    ];
    seeds.forEach(([id, name], position) => {
      db.prepare('insert or ignore into queues (id, name, position, paused, created_at, updated_at) values (?, ?, ?, 0, ?, ?)')
        .run(id, name, position, now, now);
    });
  });
  seedQueueMaxWaiting();
}

/** The max waiting each seeded queue starts with (Code's call, 2026-12). */
export const DEFAULT_QUEUE_MAX_WAITING: Readonly<Record<string, number>> = {
  [SEEDED_QUEUE_IDS.alerts]: 15,
  [SEEDED_QUEUE_IDS.media]: 10,
  [SEEDED_QUEUE_IDS.tts]: 10,
};

export const QUEUE_MAX_WAITING_MIGRATION = '2026-12-queue-max-waiting-defaults';

/**
 * Once per database, a fresh install and an existing one alike: Alerts 15, Media 10, TTS
 * 10, by fixed id (so a renamed one still gets its cap; a deleted one is not recreated).
 * Only a queue with no cap yet is touched. runOnce, so a cap the operator later clears or
 * changes stays that way across restarts.
 */
export function seedQueueMaxWaiting(database: Database = db): void {
  runOnce(QUEUE_MAX_WAITING_MIGRATION, () => {
    const now = new Date().toISOString();
    const set = database.prepare('update queues set max_waiting = ?, updated_at = ? where id = ? and max_waiting is null');
    for (const [id, cap] of Object.entries(DEFAULT_QUEUE_MAX_WAITING)) set.run(cap, now, id);
  });
}

/**
 * The queue an Action lands in when nobody picked one (Code's rule, 2026-12):
 * `quickDisable` → Media (that flag meant "silenced by the media mute", which is now
 * "held while Media is paused"); else any show_text → Alerts (a banner and its sound
 * play together as one item); else any play_media → Media; else any tts_speak → TTS;
 * else none (chat replies, OBS, Twitch moderation run at once). Disabled steps count:
 * they are still what the Action is. Only the migration still has a quickDisable to
 * pass; a new Action has none.
 *
 * A seeded queue the operator has since deleted is not recreated: the Action gets no
 * queue instead of pointing at one that is gone.
 */
export function defaultQueueIdForAction(
  steps: ReadonlyArray<{ type: string }>,
  quickDisable = false,
  exists: (queueId: string) => boolean = queueId => queueStore.get(queueId) !== null,
): string | null {
  const has = (type: string) => steps.some(step => step.type === type);
  let queueId: string | null = null;
  if (quickDisable) queueId = SEEDED_QUEUE_IDS.media;
  else if (has('show_text')) queueId = SEEDED_QUEUE_IDS.alerts;
  else if (has('play_media')) queueId = SEEDED_QUEUE_IDS.media;
  else if (has('tts_speak')) queueId = SEEDED_QUEUE_IDS.tts;
  return queueId !== null && exists(queueId) ? queueId : null;
}

export const ACTIONS_INTO_QUEUES_MIGRATION = '2026-12-actions-into-playback-queues';

/**
 * Gives every Action that has no queue yet its default queue. Only touches rows whose
 * queue_id is null, so it never overrides a choice. Returns how many it moved.
 *
 * Reads actions.quick_disable when the column is there (an install that predates the
 * Media queue; legacySchema.ts drops it once this has run). A fresh install has none.
 */
export function mapActionsToQueues(database: Database = db): number {
  const exists = (queueId: string) => database.prepare('select 1 from queues where id = ?').get(queueId) !== null;
  const hasQuickDisable = (database.prepare('pragma table_info(actions)').all() as Array<{ name: string }>)
    .some(column => column.name === 'quick_disable');
  const actions = database.prepare(
    `select id, ${hasQuickDisable ? 'quick_disable' : '0'} as quickDisable from actions where queue_id is null`,
  ).all() as Array<{ id: string; quickDisable: number }>;
  const stepTypes = database.prepare('select step_type as type from action_steps where action_id = ?');
  const assign = database.prepare('update actions set queue_id = ? where id = ? and queue_id is null');
  let moved = 0;
  for (const action of actions) {
    const steps = stepTypes.all(action.id) as Array<{ type: string }>;
    const queueId = defaultQueueIdForAction(steps, action.quickDisable === 1, exists);
    if (queueId) moved += (assign.run(queueId, action.id) as { changes: number }).changes;
  }
  return moved;
}

/**
 * Once per database: the queues exist first (an Action must never point at a queue that
 * is not there yet), then every existing Action gets its default queue. runOnce, so an
 * Action the operator later sets to "no queue" stays that way across restarts. Run after
 * every migration that creates Actions (index.ts), so a fresh install's seeded !quack
 * lands in Media too.
 */
export function migrateActionsIntoQueues(): void {
  seedPlaybackQueues();
  runOnce(ACTIONS_INTO_QUEUES_MIGRATION, () => { mapActionsToQueues(db); });
}

export const MEDIA_MUTE_INTO_PAUSE_MIGRATION = '2026-12-media-mute-into-media-pause';

/**
 * Whether the retired master media mute was on. Its single-row table (media_mute) is
 * gone from a fresh install, and legacySchema.ts drops it once this has run; a database
 * without the row (or the table) reads as off.
 */
export function legacyMediaMuted(database: Database = db): boolean {
  const table = database.prepare("select 1 from sqlite_master where type = 'table' and name = 'media_mute'").get();
  if (!table) return false;
  const row = database.prepare('select muted from media_mute where id = 1').get() as { muted: number } | null;
  return row?.muted === 1;
}

/**
 * The master media mute ("Mute media commands") became pausing the Media queue. If the
 * mute was on when Narya was upgraded, Media starts paused, so nothing the operator had
 * silenced starts playing on its own. Once per database: after this, the Media queue's
 * own paused flag is the only switch, and resuming it is never undone by a restart. A
 * Media queue the operator deleted is not recreated. Returns whether it paused Media.
 */
export function migrateMediaMuteIntoPause(database: Database = db): boolean {
  let paused = false;
  runOnce(MEDIA_MUTE_INTO_PAUSE_MIGRATION, () => {
    if (!legacyMediaMuted(database)) return;
    const result = database.prepare('update queues set paused = 1, updated_at = ? where id = ? and paused = 0')
      .run(new Date().toISOString(), SEEDED_QUEUE_IDS.media) as { changes: number };
    paused = result.changes > 0;
  });
  return paused;
}

export function createQueue(rawName: unknown): QueueRow {
  const name = parseName(rawName);
  if (selectByName.get(name)) nameTaken(name);
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const max = (selectMaxPosition.get() as { position: number | null }).position;
  try {
    insertRow.run(id, name, max === null ? 0 : max + 1, now, now);
  } catch (error) {
    if (isUniqueConstraintError(error) && error.message.includes('queues.name')) nameTaken(name);
    throw error;
  }
  return requireQueue(id);
}

export function renameQueue(id: string, rawName: unknown): QueueRow {
  requireQueue(id);
  const name = parseName(rawName);
  const clash = selectByName.get(name) as Row | null;
  if (clash && clash.id !== id) nameTaken(name);
  try {
    updateName.run(name, new Date().toISOString(), id);
  } catch (error) {
    if (isUniqueConstraintError(error) && error.message.includes('queues.name')) nameTaken(name);
    throw error;
  }
  return requireQueue(id);
}

/** Null, or an empty field, is no limit; otherwise a whole number from 1 to the limit. */
export function parseMaxWaiting(value: unknown): number | null {
  if (value === null || value === '') return null;
  const number = typeof value === 'string' ? Number(value.trim()) : value;
  if (typeof number !== 'number' || !Number.isInteger(number) || number < 1 || number > PLAYBACK_QUEUE_MAX_WAITING_LIMIT) {
    throw new HttpRouteError(400, `Max waiting must be a whole number from 1 to ${PLAYBACK_QUEUE_MAX_WAITING_LIMIT}, or empty for no limit.`);
  }
  return number;
}

/**
 * A queue's max waiting. Applies to the next arrival: lowering it below what already
 * waits drops nothing that is waiting.
 */
export function setQueueMaxWaiting(id: string, rawValue: unknown): QueueRow {
  requireQueue(id);
  updateMaxWaiting.run(parseMaxWaiting(rawValue), new Date().toISOString(), id);
  return requireQueue(id);
}

/** PATCH /api/queues/:id: a rename, a new max waiting, or both (PlaybackQueueUpdate). */
export function updateQueue(id: string, body: Record<string, unknown>): QueueRow {
  const renames = 'name' in body;
  const caps = 'maxWaiting' in body;
  if (!renames && !caps) throw new HttpRouteError(400, 'Nothing to change: send a name, a maxWaiting, or both.');
  requireQueue(id);
  // Both or neither: a bad cap cannot leave a half-done rename.
  return db.transaction(() => {
    if (renames) renameQueue(id, body.name);
    return caps ? setQueueMaxWaiting(id, body.maxWaiting) : requireQueue(id);
  })();
}

/** The new order must name every queue exactly once. */
export function reorderQueues(value: unknown): QueueRow[] {
  if (!Array.isArray(value) || !value.every(id => typeof id === 'string')) {
    throw new HttpRouteError(400, 'The order must be a list of queue ids.');
  }
  const ids = value as string[];
  const existing = queueStore.list().map(row => row.id);
  const unique = new Set(ids);
  if (unique.size !== ids.length || ids.length !== existing.length || !existing.every(id => unique.has(id))) {
    throw new HttpRouteError(400, 'The order must list every queue exactly once.');
  }
  const now = new Date().toISOString();
  db.transaction(() => {
    ids.forEach((id, position) => { updatePosition.run(position, now, id); });
  })();
  return queueStore.list();
}

/**
 * How many Actions send their run through this queue. Read through pragma so it also
 * works on a database (or a test fixture) that predates the actions.queue_id column.
 */
export function countActionsUsingQueue(queueId: string, database: Database = db): number {
  return actionsUsingQueue(queueId, database).length;
}

/** The names of the Actions that send their run through this queue, A to Z. */
export function actionsUsingQueue(queueId: string, database: Database = db): string[] {
  const columns = database.prepare('pragma table_info(actions)').all() as Array<{ name: string }>;
  if (!columns.some(column => column.name === 'queue_id')) return [];
  const hasName = columns.some(column => column.name === 'name');
  const rows = database.prepare(`select ${hasName ? 'name' : 'id as name'} from actions where queue_id = ? order by 1 collate nocase`)
    .all(queueId) as Array<{ name: string }>;
  return rows.map(row => row.name);
}

/** How many Action names the delete refusal lists before "and N more". */
const USERS_NAMED = 5;

/** "Sub alert", "Sub alert and Raid alert", "A, B, C and 4 more". */
function nameList(names: string[]): string {
  const quoted = names.map(name => `"${name}"`);
  if (quoted.length <= USERS_NAMED) {
    return quoted.length === 1 ? quoted[0]! : `${quoted.slice(0, -1).join(', ')} and ${quoted.at(-1)}`;
  }
  return `${quoted.slice(0, USERS_NAMED).join(', ')} and ${quoted.length - USERS_NAMED} more`;
}

/**
 * Refuses the last queue (everything needs somewhere to wait) and one Actions use, naming
 * those Actions so the operator knows which to move.
 */
export function deleteQueue(id: string, queueUsers: (queueId: string) => string[] = actionsUsingQueue): void {
  const queue = requireQueue(id);
  const count = (selectCount.get() as { count: number }).count;
  if (count <= 1) throw new HttpRouteError(409, 'This is the last queue. Add another before deleting it.');
  const users = queueUsers(id);
  if (users.length > 0) {
    const many = users.length > 1;
    throw new HttpRouteError(
      409,
      `"${queue.name}" is used by ${users.length} Action${many ? 's' : ''}: ${nameList(users)}. Move ${many ? 'them' : 'it'} to another queue first.`,
    );
  }
  deleteRow.run(id);
}

let engine: PlaybackEngine | null = null;
let parts: QueueParts | null = null;

/** The one engine every producer enqueues into. Announces each change to operators. */
export function getPlaybackEngine(): PlaybackEngine {
  if (!engine) {
    seedPlaybackQueues();
    engine = createPlaybackEngine({
      store: queueStore,
      onChange: state => {
        // An item that ended without its parts reporting (timeout, skip, Stop all) has
        // nothing left to finish.
        parts?.retain(new Set(state.queues.flatMap(queue => (queue.current ? [queue.current.id] : []))));
        // Operator-only: queues:updated is deliberately not on OVERLAY_EVENTS (auth.ts).
        // Labels carry viewer logins and trigger names.
        broadcast('queues:updated', state);
      },
      // Skip, Stop all, a deleted queue: the overlays stop what they are playing for
      // that item (and only that item). On OVERLAY_EVENTS; the payload is the random id.
      onCut: itemId => {
        broadcast('playback:stop', { itemId } satisfies PlaybackStop);
      },
    });
  }
  return engine;
}

/** The ack ids of what queued Actions put on the overlays (queueParts.ts). */
export function getQueueParts(): QueueParts {
  if (!parts) {
    parts = createQueueParts(
      itemId => { getPlaybackEngine().finish(itemId); },
      // An overlay acked a part: the viewer got something, so a failed sibling part makes
      // the item `partial` (delivered), not `failed` (refunded).
      itemId => { getPlaybackEngine().markDelivered(itemId); },
    );
  }
  return parts;
}

/** The real queues, in the shape producers (the action executor) enqueue through. */
export function playbackQueuePort(): {
  enqueue: PlaybackEngine['enqueue'];
  queueName: (queueId: string) => string | null;
  parts: QueueParts;
  reportError: (itemId: string, message: string) => void;
} {
  return {
    enqueue: (queueId, item) => getPlaybackEngine().enqueue(queueId, item),
    queueName: queueId => queueStore.get(queueId)?.name ?? null,
    parts: getQueueParts(),
    reportError: (itemId, message) => { getPlaybackEngine().reportError(itemId, message); },
  };
}

/** An overlay reports the item it was handed. A UUID from the engine, nothing else. */
const ITEM_ID = /^[A-Za-z0-9-]{1,64}$/;

export type QueueRouteOptions = {
  /** Seam for tests; defaults to the shared engine. */
  engine?: () => PlaybackEngine;
  /** Seam for tests; defaults to the shared part tracker. */
  parts?: () => QueueParts;
  /** The names of the Actions using a queue (refuses its delete). */
  queueUsers?: (queueId: string) => string[];
};

/**
 * Every /api/queues route is operator-only: requireDashboardToken gates /api, and none of
 * them is on the overlay token's allowlists. The single overlay-reachable route is the
 * ack, POST /api/overlay/queue-finished, listed alone in OVERLAY_WRITE_PATHS (auth.ts).
 */
export function registerQueueRoutes(app: express.Express, options: QueueRouteOptions = {}) {
  const current = options.engine ?? getPlaybackEngine;
  const currentParts = options.parts ?? getQueueParts;
  const queueUsers = options.queueUsers ?? actionsUsingQueue;
  const reply = (response: express.Response, status = 200) => {
    response.status(status).json(current().snapshot() satisfies PlaybackQueuesState);
  };
  const body = (request: express.Request) => (request.body ?? {}) as Record<string, unknown>;

  app.get('/api/queues', (_request, response) => { reply(response); });

  app.post('/api/queues', handle((request, response) => {
    createQueue(body(request).name);
    current().notify();
    reply(response, 201);
  }));

  // Registered before /api/queues/:id so "order" is never read as a queue id.
  app.put('/api/queues/order', handle((request, response) => {
    reorderQueues(body(request).ids);
    current().notify();
    reply(response);
  }));

  app.patch('/api/queues/:id', handle<{ id: string }>((request, response) => {
    updateQueue(request.params.id, body(request));
    current().notify();
    reply(response);
  }));

  app.delete('/api/queues/:id', handle<{ id: string }>((request, response) => {
    deleteQueue(request.params.id, queueUsers);
    current().forgetQueue(request.params.id);
    reply(response);
  }));

  app.post('/api/queues/:id/pause', handle<{ id: string }>((request, response) => {
    if (!current().pause(request.params.id)) throw new HttpRouteError(404, 'Queue not found.');
    reply(response);
  }));

  app.post('/api/queues/:id/resume', handle<{ id: string }>((request, response) => {
    if (!current().resume(request.params.id)) throw new HttpRouteError(404, 'Queue not found.');
    reply(response);
  }));

  // Resume all: only the queues Stop all paused (POST /api/media/stop). A queue the
  // operator paused stays paused. No POST route takes /api/queues/:id, so this path
  // cannot be read as a queue id.
  app.post('/api/queues/resume-all', handle((_request, response) => {
    current().resumeAll();
    reply(response);
  }));

  app.post('/api/queues/:id/skip', handle<{ id: string }>((request, response) => {
    requireQueue(request.params.id);
    current().skip(request.params.id);
    reply(response);
  }));

  app.post('/api/queues/:id/clear', handle<{ id: string }>((request, response) => {
    requireQueue(request.params.id);
    current().clear(request.params.id);
    reply(response);
  }));

  app.delete('/api/queues/:id/items/:itemId', handle<{ id: string; itemId: string }>((request, response) => {
    requireQueue(request.params.id);
    const result = current().remove(request.params.id, request.params.itemId);
    if (result === 'playing') throw new HttpRouteError(409, 'That item is playing. Skip it instead.');
    if (result === 'not_found') throw new HttpRouteError(404, 'That item is not waiting in this queue.');
    reply(response);
  }));

  // The overlay's ack. It can only end the item that is playing under the id it was
  // handed (ids are random UUIDs, and a waiting item's id never reaches an overlay), and
  // it answers 204 whether or not that id was playing, so it reveals nothing about the
  // queues either. A queued Action's overlay output carries part ids (queueParts.ts):
  // the item ends once every part is reported. Any other id is a whole item's.
  app.post('/api/overlay/queue-finished', handle((request, response) => {
    const itemId = body(request).itemId;
    if (typeof itemId !== 'string' || !ITEM_ID.test(itemId)) {
      throw new HttpRouteError(400, 'itemId must be an item id.');
    }
    // An overlay's ack is the viewer getting it: a whole-item ack marks it delivered first.
    if (!currentParts().ack(itemId)) {
      current().markDelivered(itemId);
      current().finish(itemId);
    }
    response.status(204).end();
  }));
}
