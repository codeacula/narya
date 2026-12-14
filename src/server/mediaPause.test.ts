import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from 'bun:test';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import type { PlaybackQueuesState } from '../shared/api';
import { MEDIA_QUEUE_ID } from '../shared/api';

type Emitted = { event: string; src?: string };
const emitted: Emitted[] = [];

// Intercept the broadcast before the modules under test bind to it (as in
// queuedActionsWiring.test.ts), so the test sees exactly what reaches the overlays.
const realtime = await import('./realtime');
mock.module('./realtime', () => ({
  ...realtime,
  broadcast: (event: string, payload: unknown) => {
    emitted.push({ event, src: (payload as { src?: string })?.src });
  },
}));

const { requireDashboardToken } = await import('./auth');
const { config } = await import('./config');
const { createAction } = await import('./actions');
const { initAutomation, getTriggerDispatcher } = await import('./automation');
const { createAutomationTrigger } = await import('./automationTriggers');
const { db } = await import('./db');
const { createMediaAsset } = await import('./mediaAssets');
const {
  MEDIA_MUTE_INTO_PAUSE_MIGRATION,
  getPlaybackEngine,
  legacyMediaMuted,
  migrateMediaMuteIntoPause,
  queueStore,
  registerQueueRoutes,
  seedPlaybackQueues,
} = await import('./queues');
const { RuntimeState } = await import('./runtime');
const { createLegacyTables } = await import('./__fixtures__/legacySchema');

/**
 * Q·5: "Mute media commands" became Pause/Resume Media queue. The dashboard and tablet
 * control sends the Media queue's pause/resume; a redeem that arrives while it is paused
 * is held and plays on resume (the mute dropped it); and a mute that was on at upgrade
 * comes up as a paused Media queue, once.
 */

const OWN_TABLES = ['automation_runs', 'trigger_overrides', 'automation_triggers', 'action_steps', 'actions', 'media_assets'];
const OPERATOR = 'media-pause-test-token';

function clearOwnRows() {
  for (const table of OWN_TABLES) db.exec(`delete from ${table}`);
}

/** The three seeded queues, unpaused, and the mute migration not yet run. */
function freshQueues() {
  db.exec('delete from queues');
  db.exec("delete from schema_migrations where id = 'seed-playback-queues'");
  db.exec(`delete from schema_migrations where id = '${MEDIA_MUTE_INTO_PAUSE_MIGRATION}'`);
  db.exec('delete from media_mute');
  seedPlaybackQueues();
}

const media = () => getPlaybackEngine().snapshot().queues.find(queue => queue.id === MEDIA_QUEUE_ID)!;

let server: Server;
let base = '';
let savedToken = '';

beforeAll(async () => {
  // An install from before the Media queue: the retired single-row media_mute table is
  // there for the one-time migration to read (a fresh install never has it, C7).
  createLegacyTables(db, ['media_mute']);
  savedToken = config.dashboardToken;
  config.dashboardToken = OPERATOR;
  const app = express();
  app.use(express.json());
  app.use('/api', requireDashboardToken);
  // The real routes on the real engine: what the dashboard and tablet press.
  registerQueueRoutes(app);
  server = app.listen(0);
  await new Promise<void>(resolve => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  config.dashboardToken = savedToken;
  getPlaybackEngine().dropAll();
  // Leave the three seeded queues, unpaused, for whichever file shares this database next.
  freshQueues();
  clearOwnRows();
  db.exec('drop table if exists media_mute');
  await new Promise<void>(resolve => server.close(() => resolve()));
});

beforeEach(() => {
  clearOwnRows();
  emitted.length = 0;
  freshQueues();
  getPlaybackEngine().dropAll();
  initAutomation(new RuntimeState());
});

afterEach(() => {
  getPlaybackEngine().dropAll();
});

/** What Pause/Resume Media queue sends (mediaToggleCommand → services/dashboard). */
async function press(kind: 'pause' | 'resume'): Promise<PlaybackQueuesState> {
  const response = await fetch(`${base}/api/queues/${MEDIA_QUEUE_ID}/${kind}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${OPERATOR}` },
  });
  expect(response.status).toBe(200);
  return response.json() as Promise<PlaybackQueuesState>;
}

function clipRedeem() {
  const asset = createMediaAsset({ label: 'dinosaur', kind: 'video', sourceType: 'local', src: '/clips/dinosaur.mp4', volume: 1, enabled: true });
  const action = createAction({
    name: 'Play: dinosaur', description: '', enabled: true,
    steps: [{ type: 'play_media', enabled: true, delayMs: 0, payload: { assetIds: [asset.id], selection: 'first' } }],
  });
  expect(action.queueId).toBe(MEDIA_QUEUE_ID);
  createAutomationTrigger({
    kind: 'reward', name: 'Dinosaur redeem', moduleId: null, enabled: true, globalCooldownMs: 0, userCooldownMs: 0,
    config: { rewardId: 'reward-dino' }, actions: [{ actionId: action.id, position: 0, enabled: true }], conditions: [],
  });
}

const plays = () => emitted.filter(entry => entry.event === 'media:play');

describe('Pause/Resume Media queue', () => {
  test('the toggle pauses Media, then resumes it, and the switch is stored', async () => {
    const paused = await press('pause');
    expect(paused.queues.find(queue => queue.id === MEDIA_QUEUE_ID)?.paused).toBe(true);
    expect(queueStore.get(MEDIA_QUEUE_ID)?.paused).toBe(true);
    // Only Media: the other queues keep playing.
    expect(paused.queues.filter(queue => queue.paused).map(queue => queue.id)).toEqual([MEDIA_QUEUE_ID]);
    // Every operator surface hears it (the tablet's button and the dashboard's switch).
    expect(emitted.some(entry => entry.event === 'queues:updated')).toBe(true);

    const resumed = await press('resume');
    expect(resumed.queues.find(queue => queue.id === MEDIA_QUEUE_ID)?.paused).toBe(false);
    expect(queueStore.get(MEDIA_QUEUE_ID)?.paused).toBe(false);
  });

  test('a clip redeem during a pause is held, not dropped, and plays on resume', async () => {
    clipRedeem();
    await press('pause');

    const [fired] = await getTriggerDispatcher().handleRewardRedemption({
      eventId: 'r1', rewardId: 'reward-dino', rewardTitle: 'Dinosaur', actor: 'Sorlus', login: 'sorlus',
    });
    expect(fired!.actions[0]!.status).toBe('succeeded');
    expect(fired!.actions[0]!.queued).toMatchObject({ queueId: MEDIA_QUEUE_ID });
    expect(plays()).toHaveLength(0);
    expect(media().current).toBeNull();
    expect(media().waiting.map(item => item.label)).toEqual(['Play: dinosaur · sorlus']);

    await press('resume');
    expect(plays()).toEqual([{ event: 'media:play', src: '/clips/dinosaur.mp4' }]);
    expect(media().current?.label).toBe('Play: dinosaur · sorlus');
    expect(media().waiting).toHaveLength(0);
  });
});

describe('a mute that was on before the upgrade', () => {
  test('comes up as a paused Media queue', () => {
    db.exec('insert into media_mute (id, muted) values (1, 1)');
    expect(legacyMediaMuted()).toBe(true);
    expect(migrateMediaMuteIntoPause()).toBe(true);
    expect(queueStore.get(MEDIA_QUEUE_ID)?.paused).toBe(true);
    expect(media().paused).toBe(true);
    // Alerts and TTS were never muted.
    expect(queueStore.get('alerts')?.paused).toBe(false);
    expect(queueStore.get('tts')?.paused).toBe(false);
  });

  test('only once: resuming Media afterwards is not undone by the next boot', () => {
    db.exec('insert into media_mute (id, muted) values (1, 1)');
    migrateMediaMuteIntoPause();
    getPlaybackEngine().resume(MEDIA_QUEUE_ID);
    expect(migrateMediaMuteIntoPause()).toBe(false);
    expect(queueStore.get(MEDIA_QUEUE_ID)?.paused).toBe(false);
  });

  test('a mute that was off, or never set, leaves Media playing', () => {
    expect(legacyMediaMuted()).toBe(false);
    expect(migrateMediaMuteIntoPause()).toBe(false);
    expect(queueStore.get(MEDIA_QUEUE_ID)?.paused).toBe(false);

    db.exec(`delete from schema_migrations where id = '${MEDIA_MUTE_INTO_PAUSE_MIGRATION}'`);
    db.exec('insert into media_mute (id, muted) values (1, 0)');
    expect(migrateMediaMuteIntoPause()).toBe(false);
    expect(queueStore.get(MEDIA_QUEUE_ID)?.paused).toBe(false);
  });

  test('a Media queue the operator deleted is not brought back', () => {
    db.exec('insert into media_mute (id, muted) values (1, 1)');
    db.exec(`delete from queues where id = '${MEDIA_QUEUE_ID}'`);
    expect(migrateMediaMuteIntoPause()).toBe(false);
    expect(queueStore.get(MEDIA_QUEUE_ID)).toBeNull();
  });

  test('a database without the media_mute table (a fresh install, or after the cleanup) reads as off', () => {
    db.exec('drop table media_mute');
    try {
      expect(legacyMediaMuted()).toBe(false);
      expect(migrateMediaMuteIntoPause()).toBe(false);
      expect(queueStore.get(MEDIA_QUEUE_ID)?.paused).toBe(false);
    } finally {
      createLegacyTables(db, ['media_mute']);
    }
  });
});
