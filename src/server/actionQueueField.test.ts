import { Database } from 'bun:sqlite';
import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import type { ActionStepInput, ActionUpsert } from '../shared/api';
import { playActionUpsert } from '../client/pages/settings/quickMedia';
import { LEGACY_COLUMN_DDL } from './__fixtures__/legacySchema';
import { createAction, getActionById, normalizeActionUpsert, updateAction } from './actions';
import { db } from './db';
import { HttpRouteError } from './http';
import {
  ACTIONS_INTO_QUEUES_MIGRATION,
  SEEDED_QUEUE_IDS,
  countActionsUsingQueue,
  defaultQueueIdForAction,
  mapActionsToQueues,
  migrateActionsIntoQueues,
  queueStore,
  seedPlaybackQueues,
} from './queues';

/**
 * Q·2: an Action's optional queue. The column and its validation, the default a new
 * Action gets, and the one-time migration that gives every existing Action its queue.
 */

const text = (template = '{actor} subscribed!'): ActionStepInput =>
  ({ type: 'show_text', enabled: true, delayMs: 0, payload: { template, durationMs: 5000, style: 'banner' } });
const media = (): ActionStepInput =>
  ({ type: 'play_media', enabled: true, delayMs: 0, payload: { assetIds: ['asset-1'], selection: 'first' } });
const tts = (): ActionStepInput =>
  ({ type: 'tts_speak', enabled: true, delayMs: 0, payload: { template: '{input}' } });
const chat = (): ActionStepInput =>
  ({ type: 'send_chat', enabled: true, delayMs: 0, payload: { template: 'hi', sender: 'bot' } });
const obs = (): ActionStepInput =>
  ({ type: 'obs_scene', enabled: true, delayMs: 0, payload: { sceneName: 'Scene - Main' } });
const ban = (): ActionStepInput =>
  ({ type: 'twitch_ban', enabled: true, delayMs: 0, payload: { loginTemplate: '{arg1}', reasonTemplate: '' } });

function clearActions() {
  db.exec('delete from trigger_overrides');
  db.exec('delete from automation_triggers');
  db.exec('delete from action_steps');
  db.exec('delete from actions');
}

function reseedQueues() {
  db.exec('delete from queues');
  db.prepare("delete from schema_migrations where id in ('seed-playback-queues', ?)").run(ACTIONS_INTO_QUEUES_MIGRATION);
  seedPlaybackQueues();
}

function expectStatus(fn: () => unknown, status: number, message?: RegExp) {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(HttpRouteError);
    expect((error as HttpRouteError).status).toBe(status);
    if (message) expect((error as HttpRouteError).message).toMatch(message);
    return;
  }
  throw new Error(`expected an HttpRouteError ${status}`);
}

/** An Action row as an older build wrote it: no queue column value. */
function insertLegacyAction(name: string, stepTypes: string[]): string {
  const id = `legacy-${name}`;
  const now = '2026-12-01T00:00:00.000Z';
  db.prepare('insert into actions (id, name, description, enabled, created_at, updated_at) values (?, ?, ?, 1, ?, ?)')
    .run(id, name, '', now, now);
  stepTypes.forEach((type, position) => {
    db.prepare(`insert into action_steps (id, action_id, step_type, payload_json, delay_ms, enabled, position, created_at, updated_at)
      values (?, ?, ?, '{}', 0, 1, ?, ?, ?)`).run(`${id}-s${position}`, id, type, position, now, now);
  });
  return id;
}

const queueOf = (id: string) => (db.prepare('select queue_id as queueId from actions where id = ?').get(id) as { queueId: string | null }).queueId;

beforeEach(() => {
  clearActions();
  reseedQueues();
});

// Other files share this database: leave no queued Actions and the seeded queues intact.
afterAll(() => {
  clearActions();
  reseedQueues();
});

describe('defaultQueueIdForAction', () => {
  const all = () => true;
  test('show_text → Alerts, else play_media → Media, else tts_speak → TTS, else none', () => {
    expect(defaultQueueIdForAction([{ type: 'show_text' }, { type: 'play_media' }], false, all)).toBe('alerts');
    expect(defaultQueueIdForAction([{ type: 'send_chat' }, { type: 'play_media' }, { type: 'tts_speak' }], false, all)).toBe('media');
    expect(defaultQueueIdForAction([{ type: 'tts_speak' }, { type: 'send_chat' }], false, all)).toBe('tts');
    expect(defaultQueueIdForAction([{ type: 'send_chat' }, { type: 'obs_scene' }, { type: 'twitch_ban' }], false, all)).toBeNull();
  });

  test('quickDisable → Media whatever the steps are (it meant "silenced by the media mute")', () => {
    expect(defaultQueueIdForAction([{ type: 'show_text' }], true, all)).toBe('media');
    expect(defaultQueueIdForAction([{ type: 'send_chat' }], true, all)).toBe('media');
  });

  test('a seeded queue the operator deleted is never pointed at', () => {
    expect(defaultQueueIdForAction([{ type: 'show_text' }], false, id => id !== 'alerts')).toBeNull();
  });
});

describe('the actions-into-queues migration', () => {
  test('maps sample Actions by the rule', () => {
    const alert = insertLegacyAction('Sub alert', ['show_text', 'play_media']);
    const redeem = insertLegacyAction('Play: dinosaur', ['play_media']);
    const speech = insertLegacyAction('TTS redeem', ['tts_speak']);
    const reply = insertLegacyAction('Lurk reply', ['send_chat']);
    const scene = insertLegacyAction('BRB scene', ['obs_scene']);
    const banHammer = insertLegacyAction('Ban', ['twitch_ban']);

    migrateActionsIntoQueues();

    expect(queueOf(alert)).toBe(SEEDED_QUEUE_IDS.alerts);
    expect(queueOf(redeem)).toBe(SEEDED_QUEUE_IDS.media);
    expect(queueOf(speech)).toBe(SEEDED_QUEUE_IDS.tts);
    expect(queueOf(reply)).toBeNull();
    expect(queueOf(scene)).toBeNull();
    expect(queueOf(banHammer)).toBeNull();
    // Q·1's delete guard now sees them.
    expect(countActionsUsingQueue(SEEDED_QUEUE_IDS.media)).toBe(1);
  });

  // An install from before the Media queue still has actions.quick_disable until the
  // legacy cleanup drops it (legacySchema.ts, after this mapping has run). A fresh one
  // never had it (C7): the mapping must work on both shapes.
  describe('on an older database that still has actions.quick_disable', () => {
    function oldDatabase(): Database {
      const old = new Database(':memory:');
      old.exec(LEGACY_COLUMN_DDL.actions);
      old.exec("create table action_steps (id text primary key, action_id text not null, step_type text not null)");
      old.exec('create table queues (id text primary key)');
      old.exec("insert into queues (id) values ('alerts'), ('media'), ('tts')");
      return old;
    }
    function insertOld(old: Database, name: string, stepTypes: string[], quickDisable: boolean): string {
      const now = '2026-12-01T00:00:00.000Z';
      old.prepare('insert into actions (id, name, description, enabled, created_at, updated_at, quick_disable) values (?, ?, ?, 1, ?, ?, ?)')
        .run(name, name, '', now, now, quickDisable ? 1 : 0);
      stepTypes.forEach((type, position) => {
        old.prepare('insert into action_steps (id, action_id, step_type) values (?, ?, ?)').run(`${name}-s${position}`, name, type);
      });
      return name;
    }

    test('an Action the media mute silenced goes into Media whatever its steps are', () => {
      const old = oldDatabase();
      insertOld(old, 'Fart', ['send_chat'], true);
      insertOld(old, 'Quack banner', ['show_text'], true);
      insertOld(old, 'Sub alert', ['show_text'], false);

      expect(mapActionsToQueues(old)).toBe(3);
      const queues = Object.fromEntries((old.prepare('select id, queue_id as queueId from actions').all() as Array<{ id: string; queueId: string }>)
        .map(row => [row.id, row.queueId]));
      expect(queues).toEqual({ Fart: 'media', 'Quack banner': 'media', 'Sub alert': 'alerts' });
    });

    test('a database without the column maps by steps alone', () => {
      const fresh = new Database(':memory:');
      fresh.exec('create table actions (id text primary key, queue_id text)');
      fresh.exec('create table action_steps (id text primary key, action_id text not null, step_type text not null)');
      fresh.exec("create table queues (id text primary key); insert into queues (id) values ('alerts'), ('media'), ('tts')");
      fresh.exec("insert into actions (id) values ('speak'); insert into action_steps (id, action_id, step_type) values ('s0', 'speak', 'tts_speak')");
      expect(mapActionsToQueues(fresh)).toBe(1);
      expect(fresh.prepare('select queue_id as queueId from actions').get()).toEqual({ queueId: 'tts' });
    });
  });

  test('is idempotent: a second boot changes nothing, even an Action set to no queue since', () => {
    const alert = insertLegacyAction('Sub alert', ['show_text', 'play_media']);
    const redeem = insertLegacyAction('Play: dinosaur', ['play_media']);
    migrateActionsIntoQueues();
    // The operator takes the redeem out of its queue.
    db.prepare('update actions set queue_id = null where id = ?').run(redeem);

    migrateActionsIntoQueues();
    migrateActionsIntoQueues();

    expect(queueOf(alert)).toBe(SEEDED_QUEUE_IDS.alerts);
    expect(queueOf(redeem)).toBeNull();
    const ledger = db.prepare('select count(*) as count from schema_migrations where id = ?').get(ACTIONS_INTO_QUEUES_MIGRATION) as { count: number };
    expect(ledger.count).toBe(1);
  });

  test('mapActionsToQueues never overrides a queue already chosen', () => {
    const alert = insertLegacyAction('Sub alert', ['show_text']);
    db.prepare("update actions set queue_id = 'tts' where id = ?").run(alert);
    expect(mapActionsToQueues()).toBe(0);
    expect(queueOf(alert)).toBe('tts');
  });

  test('seeds the queues first when the queues table is empty, so no Action points at a missing queue', () => {
    db.exec('delete from queues');
    db.exec("delete from schema_migrations where id = 'seed-playback-queues'");
    const alert = insertLegacyAction('Sub alert', ['show_text']);
    const speech = insertLegacyAction('TTS redeem', ['tts_speak']);

    migrateActionsIntoQueues();

    expect(queueStore.list().map(row => row.id)).toEqual(['alerts', 'media', 'tts']);
    expect(queueOf(alert)).toBe('alerts');
    expect(queueOf(speech)).toBe('tts');
    const dangling = db.prepare('select count(*) as count from actions where queue_id is not null and queue_id not in (select id from queues)').get() as { count: number };
    expect(dangling.count).toBe(0);
  });

  test('leaves an Action with no queue when its default queue was deleted before the migration ran', () => {
    // Q·1 shipped first; the operator deleted TTS before this migration ran.
    db.exec("delete from queues where id = 'tts'");
    const speech = insertLegacyAction('TTS redeem', ['tts_speak']);
    migrateActionsIntoQueues();
    expect(queueOf(speech)).toBeNull();
  });
});

describe('Action.queueId', () => {
  test('a new Action gets its default queue when none is named', () => {
    expect(createAction({ name: 'Sub alert', description: '', enabled: true, steps: [text(), media()] }).queueId).toBe('alerts');
    expect(createAction({ name: 'Redeem', description: '', enabled: true, steps: [media()] }).queueId).toBe('media');
    expect(createAction({ name: 'Speak', description: '', enabled: true, steps: [tts()] }).queueId).toBe('tts');
    expect(createAction({ name: 'Reply', description: '', enabled: true, steps: [chat(), obs(), ban()] }).queueId).toBeNull();
    // The retired media-mute flag no longer picks a queue: a stale client sending it is ignored.
    expect(createAction({ name: 'Muted reply', description: '', enabled: true, quickDisable: true, steps: [chat()] } as ActionUpsert).queueId).toBeNull();
  });

  test('a "Play: X" Action from the trigger editor lands in Media', () => {
    const upsert = playActionUpsert({ id: 'asset-dino', label: 'dinosaur' }, []);
    const saved = createAction(upsert);
    expect(saved.name).toBe('Play: dinosaur');
    expect(saved.queueId).toBe('media');
  });

  test('an explicit queue (or null) wins over the default', () => {
    expect(createAction({ name: 'Alert, no queue', description: '', enabled: true, queueId: null, steps: [text()] }).queueId).toBeNull();
    expect(createAction({ name: 'Alert in TTS', description: '', enabled: true, queueId: 'tts', steps: [text()] }).queueId).toBe('tts');
  });

  test('an unknown queue id is a 400, and so is a non-string', () => {
    expectStatus(() => normalizeActionUpsert({ name: 'x', steps: [chat()], queueId: 'nope' }), 400, /Unknown queue/);
    expectStatus(() => normalizeActionUpsert({ name: 'x', steps: [chat()], queueId: '' }), 400, /Unknown queue/);
    expectStatus(() => normalizeActionUpsert({ name: 'x', steps: [chat()], queueId: 7 }), 400);
    expectStatus(() => createAction({ name: 'x', description: '', enabled: true, steps: [chat()], queueId: 'nope' }), 400);
  });

  test('an update without queueId keeps the queue; null clears it; a new id moves it', () => {
    const saved = createAction({ name: 'Sub alert', description: '', enabled: true, steps: [text()] });
    expect(saved.queueId).toBe('alerts');

    // The current Action editor does not send the field yet.
    expect(updateAction(saved.id, { name: 'Sub alert', description: 'edited', enabled: true, steps: [text('hi')] }).queueId).toBe('alerts');
    expect(updateAction(saved.id, { name: 'Sub alert', description: '', enabled: true, queueId: 'media', steps: [text()] }).queueId).toBe('media');
    expect(updateAction(saved.id, { name: 'Sub alert', description: '', enabled: true, queueId: null, steps: [text()] }).queueId).toBeNull();
    expectStatus(() => updateAction(saved.id, { name: 'Sub alert', description: '', enabled: true, queueId: 'gone', steps: [text()] }), 400);
    expect(getActionById(saved.id)!.queueId).toBeNull();
  });
});
