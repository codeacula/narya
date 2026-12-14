import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import type { PlaybackQueuesState } from '../shared/api';
import { getOverlayToken, isOverlayEvent, requireDashboardToken } from './auth';
import { config } from './config';
import { db } from './db';
import { HttpRouteError } from './http';
import { createPlaybackEngine, type PlaybackEngine, type PlaybackItem } from './playbackQueue';
import { createQueueParts, type QueueParts } from './queueParts';
import {
  DEFAULT_QUEUE_MAX_WAITING,
  QUEUE_MAX_WAITING_MIGRATION,
  SEEDED_QUEUE_IDS,
  actionsUsingQueue,
  countActionsUsingQueue,
  createQueue,
  deleteQueue,
  queueStore,
  registerQueueRoutes,
  renameQueue,
  reorderQueues,
  seedPlaybackQueues,
  seedQueueMaxWaiting,
  setQueueMaxWaiting,
} from './queues';

function reseed() {
  db.exec('delete from queues');
  db.exec("delete from schema_migrations where id = 'seed-playback-queues'");
  seedPlaybackQueues();
}

/** Timers that never fire: the route tests are about who may do what, not timing. */
const idleTimers = { set: () => 0, clear: () => {} };

function item(label: string, started: string[] = [], options: Partial<PlaybackItem> = {}): PlaybackItem {
  return { label, kind: 'clip', video: false, run: () => { started.push(label); }, ...options };
}

function expectStatus(fn: () => unknown, status: number) {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(HttpRouteError);
    expect((error as HttpRouteError).status).toBe(status);
    return;
  }
  throw new Error(`expected an HttpRouteError ${status}`);
}

beforeEach(reseed);
// Leave the three seeded queues behind, not whatever the last test renamed or deleted:
// createAction's default queue reads this table in every other file.
afterAll(reseed);

describe('queues table', () => {
  test('seeds Alerts, Media and TTS on first run, unpaused, in that order', () => {
    const rows = queueStore.list();
    expect(rows.map(row => [row.id, row.name, row.paused])).toEqual([
      [SEEDED_QUEUE_IDS.alerts, 'Alerts', false],
      [SEEDED_QUEUE_IDS.media, 'Media', false],
      [SEEDED_QUEUE_IDS.tts, 'TTS', false],
    ]);
  });

  // A deleted seed must stay deleted: the seed is a first-run default, not a floor.
  test('seeds only once', () => {
    deleteQueue(SEEDED_QUEUE_IDS.tts);
    seedPlaybackQueues();
    expect(queueStore.list().map(row => row.name)).toEqual(['Alerts', 'Media']);
  });

  test('a restart keeps the paused flags', () => {
    const before = createPlaybackEngine({ store: queueStore, timers: idleTimers });
    expect(before.pause(SEEDED_QUEUE_IDS.media)).toBe(true);

    // A new engine over the same table is what a restart is.
    const started: string[] = [];
    const after = createPlaybackEngine({ store: queueStore, timers: idleTimers });
    const media = after.snapshot().queues.find(queue => queue.id === SEEDED_QUEUE_IDS.media)!;
    expect(media.paused).toBe(true);
    expect(after.snapshot().queues.find(queue => queue.id === SEEDED_QUEUE_IDS.alerts)!.paused).toBe(false);
    after.enqueue(SEEDED_QUEUE_IDS.media, item('held', started));
    expect(started).toEqual([]);
    after.resume(SEEDED_QUEUE_IDS.media);
    expect(started).toEqual(['held']);
    expect(queueStore.get(SEEDED_QUEUE_IDS.media)!.paused).toBe(false);
  });

  test('create trims the name and adds the queue at the end', () => {
    const created = createQueue('  Shoutouts ');
    expect(created.name).toBe('Shoutouts');
    expect(created.paused).toBe(false);
    expect(queueStore.list().map(row => row.name)).toEqual(['Alerts', 'Media', 'TTS', 'Shoutouts']);
  });

  test('create refuses an empty, overlong, non-text or duplicate name', () => {
    expectStatus(() => createQueue('   '), 400);
    expectStatus(() => createQueue('x'.repeat(41)), 400);
    expectStatus(() => createQueue(7 as unknown as string), 400);
    expectStatus(() => createQueue('media'), 409);
  });

  test('rename changes the name and refuses a duplicate or unknown queue', () => {
    expect(renameQueue(SEEDED_QUEUE_IDS.tts, 'Voice').name).toBe('Voice');
    expectStatus(() => renameQueue(SEEDED_QUEUE_IDS.tts, 'ALERTS'), 409);
    expectStatus(() => renameQueue('nope', 'Other'), 404);
    // Changing only the case of its own name is not a clash with itself.
    expect(renameQueue(SEEDED_QUEUE_IDS.tts, 'VOICE').name).toBe('VOICE');
  });

  test('reorder takes every queue id exactly once', () => {
    reorderQueues([SEEDED_QUEUE_IDS.tts, SEEDED_QUEUE_IDS.alerts, SEEDED_QUEUE_IDS.media]);
    expect(queueStore.list().map(row => row.name)).toEqual(['TTS', 'Alerts', 'Media']);
    expectStatus(() => reorderQueues([SEEDED_QUEUE_IDS.tts, SEEDED_QUEUE_IDS.alerts]), 400);
    expectStatus(() => reorderQueues([SEEDED_QUEUE_IDS.tts, SEEDED_QUEUE_IDS.tts, SEEDED_QUEUE_IDS.media]), 400);
    expectStatus(() => reorderQueues([SEEDED_QUEUE_IDS.tts, SEEDED_QUEUE_IDS.alerts, 'nope']), 400);
    expectStatus(() => reorderQueues('nope' as unknown as string[]), 400);
  });

  test('delete refuses an unknown queue, one Actions use (naming them), and the last one', () => {
    // "In use" is a seam here: the real list reads the actions table, which other test
    // files share, and actionsUsingQueue has its own tests below.
    const unused = () => [];
    expectStatus(() => deleteQueue('nope', unused), 404);
    expectStatus(() => deleteQueue(SEEDED_QUEUE_IDS.media, () => ['Play: dinosaur', 'Fart']), 409);
    expect(() => deleteQueue(SEEDED_QUEUE_IDS.media, () => ['Fart', 'Play: dinosaur']))
      .toThrow('"Media" is used by 2 Actions: "Fart" and "Play: dinosaur". Move them to another queue first.');
    expect(() => deleteQueue(SEEDED_QUEUE_IDS.media, () => ['A', 'B', 'C', 'D', 'E', 'F', 'G']))
      .toThrow('7 Actions: "A", "B", "C", "D", "E" and 2 more.');
    deleteQueue(SEEDED_QUEUE_IDS.media, unused);
    deleteQueue(SEEDED_QUEUE_IDS.tts, unused);
    expectStatus(() => deleteQueue(SEEDED_QUEUE_IDS.alerts, unused), 409);
    expect(queueStore.list().map(row => row.name)).toEqual(['Alerts']);
  });
});

/** C4: Alerts 15, Media 10, TTS 10, once per database, for a fresh install and an old one. */
describe('queue max waiting', () => {
  const caps = () => Object.fromEntries(queueStore.list().map(row => [row.id, row.maxWaiting]));
  const forgetCapSeed = () => { db.prepare('delete from schema_migrations where id = ?').run(QUEUE_MAX_WAITING_MIGRATION); };

  test('a fresh install starts with Alerts 15, Media 10, TTS 10', () => {
    db.exec('delete from queues');
    db.exec("delete from schema_migrations where id = 'seed-playback-queues'");
    forgetCapSeed();
    seedPlaybackQueues();
    expect(caps()).toEqual({ alerts: 15, media: 10, tts: 10 });
    expect(DEFAULT_QUEUE_MAX_WAITING).toEqual({ alerts: 15, media: 10, tts: 10 });
  });

  test('an existing install gets the same, applied once: a renamed seed keeps its cap, a deleted one stays gone, a new queue gets none', () => {
    // As an install from before C4 has them: seeded, uncapped, one renamed, one deleted, one added.
    renameQueue(SEEDED_QUEUE_IDS.media, 'Clips');
    deleteQueue(SEEDED_QUEUE_IDS.tts, () => []);
    const extra = createQueue('Shoutouts');
    db.exec('update queues set max_waiting = null');
    forgetCapSeed();
    seedQueueMaxWaiting();
    expect(caps()).toEqual({ alerts: 15, media: 10, [extra.id]: null });
    expect(queueStore.list().map(row => row.name)).toEqual(['Alerts', 'Clips', 'Shoutouts']);

    // Once: the operator clears and changes caps, and a restart leaves them alone.
    setQueueMaxWaiting(SEEDED_QUEUE_IDS.alerts, null);
    setQueueMaxWaiting(SEEDED_QUEUE_IDS.media, 3);
    seedPlaybackQueues();
    seedQueueMaxWaiting();
    expect(caps()).toEqual({ alerts: null, media: 3, [extra.id]: null });
  });

  test('the cap is editable, validated, and persists across a restart (a new engine over the table)', () => {
    expect(setQueueMaxWaiting(SEEDED_QUEUE_IDS.tts, 4).maxWaiting).toBe(4);
    expect(setQueueMaxWaiting(SEEDED_QUEUE_IDS.tts, '6').maxWaiting).toBe(6);
    expectStatus(() => setQueueMaxWaiting(SEEDED_QUEUE_IDS.tts, 0), 400);
    expectStatus(() => setQueueMaxWaiting(SEEDED_QUEUE_IDS.tts, -1), 400);
    expectStatus(() => setQueueMaxWaiting(SEEDED_QUEUE_IDS.tts, 2.5), 400);
    expectStatus(() => setQueueMaxWaiting(SEEDED_QUEUE_IDS.tts, 501), 400);
    expectStatus(() => setQueueMaxWaiting(SEEDED_QUEUE_IDS.tts, 'lots'), 400);
    expectStatus(() => setQueueMaxWaiting('nope', 5), 404);
    expect(queueStore.get(SEEDED_QUEUE_IDS.tts)!.maxWaiting).toBe(6);

    const restarted = createPlaybackEngine({ store: queueStore, timers: idleTimers });
    const tts = () => restarted.snapshot().queues.find(queue => queue.id === SEEDED_QUEUE_IDS.tts)!;
    expect(tts().maxWaiting).toBe(6);
    restarted.pause(SEEDED_QUEUE_IDS.tts);
    for (let index = 0; index < 7; index += 1) restarted.enqueue(SEEDED_QUEUE_IDS.tts, item(`line ${index}`));
    expect(tts().waiting).toHaveLength(6);
    expect(tts().history.map(entry => entry.outcome)).toEqual(['dropped']);

    // Empty (from a cleared field) or null is no limit.
    expect(setQueueMaxWaiting(SEEDED_QUEUE_IDS.tts, '').maxWaiting).toBeNull();
    expect(setQueueMaxWaiting(SEEDED_QUEUE_IDS.tts, null).maxWaiting).toBeNull();
  });
});

describe('actionsUsingQueue', () => {
  test('lists the Actions that point at the queue, A to Z', () => {
    const scratch = new Database(':memory:');
    scratch.exec('create table actions (id text primary key, name text, queue_id text)');
    scratch.exec("insert into actions values ('a', 'sub alert', 'alerts'), ('b', 'Play: dinosaur', 'media'), ('c', 'fart', 'media'), ('d', 'Lurk', null)");
    expect(actionsUsingQueue('media', scratch)).toEqual(['fart', 'Play: dinosaur']);
    expect(actionsUsingQueue('tts', scratch)).toEqual([]);
  });
});

describe('countActionsUsingQueue', () => {
  // Actions gain their queue column in the next change; until then nothing uses a queue.
  test('is 0 while actions has no queue column', () => {
    const scratch = new Database(':memory:');
    scratch.exec('create table actions (id text primary key)');
    expect(countActionsUsingQueue('media', scratch)).toBe(0);
  });

  test('counts the Actions that point at the queue', () => {
    const scratch = new Database(':memory:');
    scratch.exec('create table actions (id text primary key, queue_id text)');
    scratch.exec("insert into actions values ('a', 'media'), ('b', 'media'), ('c', 'alerts'), ('d', null)");
    expect(countActionsUsingQueue('media', scratch)).toBe(2);
    expect(countActionsUsingQueue('tts', scratch)).toBe(0);
  });
});

describe('/api/queues', () => {
  const OPERATOR = 'operator-secret-token';
  let server: Server;
  let base = '';
  let savedToken = '';
  let engine: PlaybackEngine;
  let parts: QueueParts;
  let started: string[] = [];
  const changes: PlaybackQueuesState[] = [];
  let inUse: string[] = [];

  beforeAll(async () => {
    savedToken = config.dashboardToken;
    config.dashboardToken = OPERATOR;
    const app = express();
    app.use(express.json());
    app.use('/api', requireDashboardToken);
    registerQueueRoutes(app, {
      engine: () => engine,
      parts: () => parts,
      queueUsers: () => inUse,
    });
    server = app.listen(0);
    await new Promise<void>(resolve => server.once('listening', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    config.dashboardToken = savedToken;
    await new Promise<void>(resolve => server.close(() => resolve()));
  });

  beforeEach(() => {
    started = [];
    changes.length = 0;
    inUse = [];
    engine = createPlaybackEngine({ store: queueStore, timers: idleTimers, onChange: state => { changes.push(state); } });
    parts = createQueueParts(itemId => { engine.finish(itemId); });
  });

  function call(method: string, path: string, options: { token?: string | null; body?: unknown } = {}) {
    const token = options.token === undefined ? OPERATOR : options.token;
    return fetch(`${base}${path}`, {
      method,
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
    });
  }

  async function state(response: Response): Promise<PlaybackQueuesState> {
    return await response.json() as PlaybackQueuesState;
  }

  const media = (snapshot: PlaybackQueuesState) => snapshot.queues.find(queue => queue.id === SEEDED_QUEUE_IDS.media)!;

  describe('as the operator', () => {
    test('lists each queue with what is playing and what is waiting', async () => {
      engine.enqueue(SEEDED_QUEUE_IDS.media, item('Play: dinosaur · sorlus', started, { source: 'reward: Dinosaur' }));
      engine.enqueue(SEEDED_QUEUE_IDS.media, item('Play: quack', started));
      const response = await call('GET', '/api/queues');
      expect(response.status).toBe(200);
      const body = await state(response);
      expect(body.queues.map(queue => queue.name)).toEqual(['Alerts', 'Media', 'TTS']);
      expect(media(body).current).toMatchObject({ label: 'Play: dinosaur · sorlus', kind: 'clip', source: 'reward: Dinosaur' });
      expect(media(body).waiting.map(entry => entry.label)).toEqual(['Play: quack']);
      expect(typeof media(body).waiting[0]!.enqueuedAt).toBe('string');
      // The socket event carries the same shape as the list.
      expect(changes.at(-1)).toEqual(body);
    });

    test('creates, renames, reorders and deletes a queue', async () => {
      let response = await call('POST', '/api/queues', { body: { name: 'Shoutouts' } });
      expect(response.status).toBe(201);
      const created = (await state(response)).queues.find(queue => queue.name === 'Shoutouts')!;
      expect(created).toBeDefined();

      response = await call('PATCH', `/api/queues/${created.id}`, { body: { name: 'Shout-outs' } });
      expect(response.status).toBe(200);
      expect((await state(response)).queues.map(queue => queue.name)).toContain('Shout-outs');

      const ids = [created.id, SEEDED_QUEUE_IDS.alerts, SEEDED_QUEUE_IDS.media, SEEDED_QUEUE_IDS.tts];
      response = await call('PUT', '/api/queues/order', { body: { ids } });
      expect(response.status).toBe(200);
      expect((await state(response)).queues.map(queue => queue.id)).toEqual(ids);

      response = await call('DELETE', `/api/queues/${created.id}`);
      expect(response.status).toBe(200);
      expect((await state(response)).queues.map(queue => queue.name)).toEqual(['Alerts', 'Media', 'TTS']);
      // Every one of those was announced.
      expect(changes.length).toBe(4);
    });

    test('PATCH sets, changes and clears a max waiting, alone or with a rename, and refuses a bad one', async () => {
      let response = await call('PATCH', `/api/queues/${SEEDED_QUEUE_IDS.alerts}`, { body: { maxWaiting: 15 } });
      expect(response.status).toBe(200);
      expect((await state(response)).queues.find(queue => queue.id === SEEDED_QUEUE_IDS.alerts)).toMatchObject({ name: 'Alerts', maxWaiting: 15 });
      expect(queueStore.get(SEEDED_QUEUE_IDS.alerts)!.maxWaiting).toBe(15);

      response = await call('PATCH', `/api/queues/${SEEDED_QUEUE_IDS.media}`, { body: { name: 'Clips', maxWaiting: 4 } });
      expect(response.status).toBe(200);
      expect(media(await state(response))).toMatchObject({ name: 'Clips', maxWaiting: 4 });

      // A bad cap changes nothing, not even the name sent with it.
      response = await call('PATCH', `/api/queues/${SEEDED_QUEUE_IDS.media}`, { body: { name: 'Videos', maxWaiting: 0 } });
      expect(response.status).toBe(400);
      expect((await response.json() as { error: string }).error).toContain('Max waiting must be a whole number from 1 to 500');
      expect(queueStore.get(SEEDED_QUEUE_IDS.media)).toMatchObject({ name: 'Clips', maxWaiting: 4 });

      response = await call('PATCH', `/api/queues/${SEEDED_QUEUE_IDS.media}`, { body: { maxWaiting: null } });
      expect(media(await state(response)).maxWaiting).toBeNull();
      expect((await call('PATCH', `/api/queues/${SEEDED_QUEUE_IDS.media}`, { body: {} })).status).toBe(400);
      expect((await call('PATCH', '/api/queues/nope', { body: { maxWaiting: 3 } })).status).toBe(404);
      // Only the operator: the overlay token cannot reach /api/queues at all.
      expect((await call('PATCH', `/api/queues/${SEEDED_QUEUE_IDS.media}`, { token: getOverlayToken(), body: { maxWaiting: 1 } })).status).toBe(403);
    });

    test('refuses a duplicate name, a bad order, and deleting a queue Actions use or the last one', async () => {
      expect((await call('POST', '/api/queues', { body: { name: 'MEDIA' } })).status).toBe(409);
      expect((await call('POST', '/api/queues', { body: {} })).status).toBe(400);
      expect((await call('PUT', '/api/queues/order', { body: { ids: [SEEDED_QUEUE_IDS.media] } })).status).toBe(400);
      expect((await call('DELETE', '/api/queues/nope')).status).toBe(404);
      inUse = ['Play: dinosaur'];
      const refused = await call('DELETE', `/api/queues/${SEEDED_QUEUE_IDS.media}`);
      expect(refused.status).toBe(409);
      expect((await refused.json() as { error: string }).error).toContain('1 Action: "Play: dinosaur"');
      inUse = [];
      expect((await call('DELETE', `/api/queues/${SEEDED_QUEUE_IDS.media}`)).status).toBe(200);
      expect((await call('DELETE', `/api/queues/${SEEDED_QUEUE_IDS.tts}`)).status).toBe(200);
      expect((await call('DELETE', `/api/queues/${SEEDED_QUEUE_IDS.alerts}`)).status).toBe(409);
    });

    test('deleting a queue drops what it held', async () => {
      const stopped: string[] = [];
      engine.enqueue(SEEDED_QUEUE_IDS.media, item('one', started, { stop: () => { stopped.push('one'); } }));
      engine.enqueue(SEEDED_QUEUE_IDS.media, item('two', started));
      expect((await call('DELETE', `/api/queues/${SEEDED_QUEUE_IDS.media}`)).status).toBe(200);
      expect(stopped).toEqual(['one']);
      expect(started).toEqual(['one']);
      expect(engine.snapshot().queues.some(queue => queue.id === SEEDED_QUEUE_IDS.media)).toBe(false);
    });

    test('pauses and resumes a queue', async () => {
      let response = await call('POST', `/api/queues/${SEEDED_QUEUE_IDS.media}/pause`);
      expect(response.status).toBe(200);
      expect(media(await state(response)).paused).toBe(true);
      engine.enqueue(SEEDED_QUEUE_IDS.media, item('held', started));
      expect(started).toEqual([]);
      response = await call('POST', `/api/queues/${SEEDED_QUEUE_IDS.media}/resume`);
      expect(media(await state(response)).paused).toBe(false);
      expect(started).toEqual(['held']);
      expect((await call('POST', '/api/queues/nope/pause')).status).toBe(404);
      expect((await call('POST', '/api/queues/nope/resume')).status).toBe(404);
    });

    test('skips the playing item, removes a waiting one, and clears the rest', async () => {
      const playing = engine.enqueue(SEEDED_QUEUE_IDS.media, item('one', started));
      const waiting = engine.enqueue(SEEDED_QUEUE_IDS.media, item('two', started));
      engine.enqueue(SEEDED_QUEUE_IDS.media, item('three', started));
      engine.enqueue(SEEDED_QUEUE_IDS.media, item('four', started));

      expect((await call('DELETE', `/api/queues/${SEEDED_QUEUE_IDS.media}/items/${playing}`)).status).toBe(409);
      expect((await call('DELETE', `/api/queues/${SEEDED_QUEUE_IDS.media}/items/nope`)).status).toBe(404);
      let response = await call('DELETE', `/api/queues/${SEEDED_QUEUE_IDS.media}/items/${waiting}`);
      expect(response.status).toBe(200);
      expect(media(await state(response)).waiting.map(entry => entry.label)).toEqual(['three', 'four']);

      response = await call('POST', `/api/queues/${SEEDED_QUEUE_IDS.media}/skip`);
      expect(response.status).toBe(200);
      expect(media(await state(response)).current?.label).toBe('three');

      response = await call('POST', `/api/queues/${SEEDED_QUEUE_IDS.media}/clear`);
      expect(response.status).toBe(200);
      expect(media(await state(response)).waiting).toEqual([]);
      expect(started).toEqual(['one', 'three']);

      expect((await call('POST', '/api/queues/nope/skip')).status).toBe(404);
      expect((await call('POST', '/api/queues/nope/clear')).status).toBe(404);
    });
  });

  describe('the overlay ack', () => {
    test('the overlay token can report the item it was given finished', async () => {
      const playing = engine.enqueue(SEEDED_QUEUE_IDS.media, item('one', started));
      engine.enqueue(SEEDED_QUEUE_IDS.media, item('two', started));
      const response = await call('POST', '/api/overlay/queue-finished', { token: getOverlayToken(), body: { itemId: playing } });
      expect(response.status).toBe(204);
      expect(started).toEqual(['one', 'two']);
    });

    // Only a playing item can be finished. A waiting id is never handed to an overlay,
    // and finishing one must not let a browser source drop it from the queue.
    test('acking an id that is not playing changes nothing', async () => {
      engine.enqueue(SEEDED_QUEUE_IDS.media, item('one', started));
      const waiting = engine.enqueue(SEEDED_QUEUE_IDS.media, item('two', started));
      const before = engine.snapshot();
      for (const itemId of [waiting, 'never-issued']) {
        const response = await call('POST', '/api/overlay/queue-finished', { token: getOverlayToken(), body: { itemId } });
        expect(response.status).toBe(204);
      }
      expect(engine.snapshot()).toEqual(before);
      expect(changes.length).toBe(2);
    });

    test('a malformed ack is refused', async () => {
      for (const body of [{}, { itemId: 7 }, { itemId: '' }, { itemId: 'x'.repeat(65) }, { itemId: '../queues' }]) {
        const response = await call('POST', '/api/overlay/queue-finished', { token: getOverlayToken(), body });
        expect(response.status).toBe(400);
      }
    });

    test('the operator can ack too', async () => {
      const playing = engine.enqueue(SEEDED_QUEUE_IDS.media, item('one', started));
      expect((await call('POST', '/api/overlay/queue-finished', { body: { itemId: playing } })).status).toBe(204);
      expect(media(engine.snapshot()).current).toBeNull();
    });

    // Q·2: a queued alert puts a banner and a sound on two overlays, each with its own
    // part id. The item ends when both have been reported, not on the first.
    test('a queued Action\'s parts each report, and the item ends after the last', async () => {
      const playing = engine.enqueue(SEEDED_QUEUE_IDS.alerts, item('Sub alert · ada', started, {
        run: itemId => {
          started.push('Sub alert · ada');
          parts.open(itemId, 2);
          parts.dispatched(itemId);
        },
      }));
      engine.enqueue(SEEDED_QUEUE_IDS.alerts, item('Sub alert · bo', started));
      const ack = (itemId: string) => call('POST', '/api/overlay/queue-finished', { token: getOverlayToken(), body: { itemId } });
      const alerts = () => engine.snapshot().queues.find(queue => queue.id === SEEDED_QUEUE_IDS.alerts)!;

      expect((await ack(`${playing}-p1`)).status).toBe(204);
      expect((await ack(`${playing}-p1`)).status).toBe(204);
      expect(alerts().current?.id).toBe(playing);
      expect((await ack(`${playing}-p2`)).status).toBe(204);
      expect(started).toEqual(['Sub alert · ada', 'Sub alert · bo']);
    });

    test('no token cannot ack', async () => {
      const playing = engine.enqueue(SEEDED_QUEUE_IDS.media, item('one', started));
      expect((await call('POST', '/api/overlay/queue-finished', { token: null, body: { itemId: playing } })).status).toBe(401);
      expect(media(engine.snapshot()).current?.id).toBe(playing);
    });
  });

  // A browser source URL is a long-lived credential sitting in OBS's config. It may say
  // "the thing you gave me finished"; it must never read the queues (labels carry viewer
  // logins and trigger names) or change them.
  describe('the overlay token cannot', () => {
    let playing = '';
    let waiting = '';
    beforeEach(() => {
      playing = engine.enqueue(SEEDED_QUEUE_IDS.media, item('one', started));
      waiting = engine.enqueue(SEEDED_QUEUE_IDS.media, item('two', started));
      changes.length = 0;
    });

    const forbidden: Array<[string, string, unknown?]> = [
      ['GET', '/api/queues'],
      ['POST', '/api/queues', { name: 'Sneaky' }],
      ['PUT', '/api/queues/order', { ids: [] }],
      ['PATCH', `/api/queues/${SEEDED_QUEUE_IDS.media}`, { name: 'Sneaky' }],
      ['DELETE', `/api/queues/${SEEDED_QUEUE_IDS.tts}`],
      ['POST', `/api/queues/${SEEDED_QUEUE_IDS.media}/pause`],
      ['POST', `/api/queues/${SEEDED_QUEUE_IDS.media}/resume`],
      ['POST', `/api/queues/${SEEDED_QUEUE_IDS.media}/skip`],
      ['POST', `/api/queues/${SEEDED_QUEUE_IDS.media}/clear`],
      // The ack is POST-only: a GET on the same path is not on the read allowlist.
      ['GET', '/api/overlay/queue-finished'],
      // Exact path only: a trailing slash or a different case is not the ack.
      ['POST', '/api/overlay/queue-finished/', { itemId: 'x' }],
      ['POST', '/api/OVERLAY/queue-finished', { itemId: 'x' }],
    ];

    for (const [method, path, body] of forbidden) {
      test(`${method} ${path}`, async () => {
        const response = await call(method, path, { token: getOverlayToken(), ...(body !== undefined ? { body } : {}) });
        expect(response.status).toBe(403);
        expect(media(engine.snapshot()).current?.id).toBe(playing);
        expect(media(engine.snapshot()).paused).toBe(false);
        expect(changes).toEqual([]);
      });
    }

    test('remove a waiting item', async () => {
      const response = await call('DELETE', `/api/queues/${SEEDED_QUEUE_IDS.media}/items/${waiting}`, { token: getOverlayToken() });
      expect(response.status).toBe(403);
      expect(media(engine.snapshot()).waiting.map(entry => entry.id)).toEqual([waiting]);
    });
  });

  test('queues:updated is operator-only', () => {
    expect(isOverlayEvent('queues:updated')).toBe(false);
  });
});
