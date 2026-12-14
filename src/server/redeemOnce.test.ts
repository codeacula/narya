import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from 'bun:test';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { MediaPlayback, MediaStop } from '../shared/api';

type Emitted = { event: string; src?: string; text?: string; payload?: unknown };

/** Every broadcast the run produced. Cleared per case. */
const emitted: Emitted[] = [];

// Intercept the broadcast before anything imports it, so the modules under test bind
// to the spy. Static imports are hoisted above this, hence the dynamic imports below.
const realtime = await import('./realtime');
mock.module('./realtime', () => ({
  ...realtime,
  broadcast: (event: string, payload: unknown) => {
    const body = payload as { src?: string; text?: string };
    emitted.push({ event, src: body?.src, text: body?.text, payload });
  },
}));

const { default: express } = await import('express');
const { createAction } = await import('./actions');
const { getTriggerDispatcher, initAutomation } = await import('./automation');
const { createAutomationTrigger } = await import('./automationTriggers');
const { getPlaybackEngine, seedPlaybackQueues, SEEDED_QUEUE_IDS } = await import('./queues');
const { db } = await import('./db');
const { handleEventSubNotification } = await import('./eventsub');
const { createMediaAsset } = await import('./mediaAssets');
const { stopAllMedia } = await import('./mediaStop');
const { migratePadsIntoManualTriggers } = await import('./padMigration');
const { registerCoreRoutes } = await import('./routes');
const { RuntimeState } = await import('./runtime');
const { upsertTriggerOverride } = await import('./triggerOverrides');
const { EMPTY_CLIP_SCREEN, nextClipScreen } = await import('../client/clips');
const { createLegacyTables } = await import('./__fixtures__/legacySchema');

/**
 * The one unforgivable failure mode: a redeem or an alert firing twice, once through a
 * retired path and once through its trigger. These exercise the real EventSub handler
 * end to end, because a unit test of either half in isolation cannot see the double.
 */

const REWARD_ID = 'reward-double-check';
const PAD_SOUND_VOLUME = 0.25;

/**
 * The operator's real shape, as the (retired, C7) July conversions left it: a reward
 * bound to a clip by a reward trigger, and an enabled follow alert as a twitch_event
 * trigger whose Action shows a banner and plays the same clip.
 */
function seedRedeemAndAlert(): void {
  const dino = createMediaAsset({ label: 'dinosaur', kind: 'video', sourceType: 'local', src: '/clips/dinosaur.mp4', volume: 0.8, enabled: true });
  const redeem = createAction({
    name: 'Redeem: dinosaur', description: '', enabled: true,
    steps: [{ type: 'play_media', enabled: true, delayMs: 0, payload: { assetIds: [dino.id], selection: 'first', volume: 1 } }],
  });
  createAutomationTrigger({
    kind: 'reward', name: 'Redeem: dinosaur', moduleId: null, enabled: true, globalCooldownMs: 0, userCooldownMs: 0,
    config: { rewardId: REWARD_ID }, actions: [{ actionId: redeem.id, position: 0, enabled: true }], conditions: [],
  });
  const alert = createAction({
    name: 'Alert: follow', description: '', enabled: true,
    steps: [
      { type: 'show_text', enabled: true, delayMs: 0, payload: { template: '{actor} just followed!', durationMs: 6000, style: 'banner', tone: 'silver' } },
      { type: 'play_media', enabled: true, delayMs: 0, payload: { assetIds: [dino.id], selection: 'first', volume: 0.8 } },
    ],
  });
  createAutomationTrigger({
    kind: 'twitch_event', name: 'Alert: follow', moduleId: null, enabled: true, globalCooldownMs: 0, userCooldownMs: 0,
    config: { eventKind: 'follow' }, actions: [{ actionId: alert.id, position: 0, enabled: true }], conditions: [],
  });
}

beforeAll(() => createLegacyTables(db, ['sound_buttons', 'clip_buttons']));

beforeEach(() => {
  for (const table of [
    'automation_runs', 'trigger_overrides', 'automation_triggers', 'action_steps', 'actions',
    'media_assets', 'clip_buttons', 'sound_buttons', 'stream_events',
  ]) {
    db.exec(`delete from ${table}`);
  }
  db.exec('delete from schema_migrations');
  // No playback queues, so every Action here runs at once, as this file asserts. What an
  // earlier file left in the queues table would otherwise decide createAction's default
  // queue, and an unacked queued item would hold the next banner. getPlaybackEngine()
  // comes first because creating the engine seeds the queues.
  getPlaybackEngine().dropAll();
  db.exec('delete from queues');
  emitted.length = 0;

  seedRedeemAndAlert();
  // ...and the tablet's clip and sound pads, as an install from before C6 has them.
  db.prepare('insert into clip_buttons (id, label, filename) values (?, ?, ?)')
    .run('clip-dino', 'Dinosaur', '/clips/dinosaur.mp4');
  db.prepare('insert into sound_buttons (id, label, filename) values (?, ?, ?)')
    .run('quack-1', 'Quack', '/sounds/quacks/quack-1.mp3');
  // The pads become Manual buttons (padMigration.ts), as at boot.
  migratePadsIntoManualTriggers(db, { soundVolume: PAD_SOUND_VOLUME });
  initAutomation(new RuntimeState());
});

// Every other file expects the three seeded queues: put them back.
afterAll(() => {
  getPlaybackEngine().dropAll();
  db.exec("delete from schema_migrations where id = 'seed-playback-queues'");
  seedPlaybackQueues();
  db.exec('drop table if exists sound_buttons');
  db.exec('drop table if exists clip_buttons');
});

describe('an event fires exactly once', () => {
  test('a redeem plays its media once, not once per system', async () => {
    await handleEventSubNotification(new RuntimeState(), 'channel.channel_points_custom_reward_redemption.add', {
      user_name: 'Sorlus', user_login: 'sorlus', reward: { id: REWARD_ID, title: 'Play a clip' },
    }, 'evt-redeem-1');

    const plays = emitted.filter(entry => entry.event === 'media:play');
    // Two would mean the redemption handler still plays the binding itself while the
    // reward trigger also runs — the clip would play twice on stream.
    expect(plays).toHaveLength(1);
    expect(plays[0]!.src).toBe('/clips/dinosaur.mp4');
  });

  test('a follow fires its migrated alert once, as overlay text plus its clip', async () => {
    await handleEventSubNotification(new RuntimeState(), 'channel.follow', {
      user_name: 'Sorlus', user_login: 'sorlus',
    }, 'evt-follow-1');

    // The retired alerts module broadcast `alert:show`; nothing may still do that.
    expect(emitted.filter(entry => entry.event === 'alert:show')).toHaveLength(0);
    expect(emitted.filter(entry => entry.event === 'overlay:text')).toHaveLength(1);
    expect(emitted.filter(entry => entry.event === 'media:play')).toHaveLength(1);
    expect(emitted.find(entry => entry.event === 'overlay:text')?.text).toBe('Sorlus just followed!');
  });

  test('a redelivered EventSub message does not replay the redeem', async () => {
    await handleEventSubNotification(new RuntimeState(), 'channel.channel_points_custom_reward_redemption.add', {
      user_name: 'Sorlus', user_login: 'sorlus', reward: { id: REWARD_ID, title: 'Play a clip' },
    }, 'evt-redeem-dupe');
    expect(emitted.filter(entry => entry.event === 'media:play')).toHaveLength(1);

    emitted.length = 0;
    // Same message id: Twitch redelivering, not a second redemption.
    await handleEventSubNotification(new RuntimeState(), 'channel.channel_points_custom_reward_redemption.add', {
      user_name: 'Sorlus', user_login: 'sorlus', reward: { id: REWARD_ID, title: 'Play a clip' },
    }, 'evt-redeem-dupe');
    expect(emitted.filter(entry => entry.event === 'media:play')).toHaveLength(0);
  });
});

describe('per-viewer overrides keep the exactly-once guarantee', () => {
  function migratedRewardTriggerId(): string {
    const row = db.prepare("select id from automation_triggers where kind = 'reward'").get() as { id: string };
    return row.id;
  }

  test('an overridden redeem broadcasts the override, not the base — once', async () => {
    // show_text instead of play_media so the assertion does not depend on files on disk.
    const special = createAction({
      name: 'Sorlus special', description: '', enabled: true,
      steps: [{ type: 'show_text', enabled: true, delayMs: 0, payload: { template: 'SORLUS SPECIAL', durationMs: 6000, style: 'banner' } }],
    });
    upsertTriggerOverride(migratedRewardTriggerId(), { login: 'sorlus', actionId: special.id, enabled: true, note: '' });

    await handleEventSubNotification(new RuntimeState(), 'channel.channel_points_custom_reward_redemption.add', {
      user_name: 'Sorlus', user_login: 'sorlus', reward: { id: REWARD_ID, title: 'Play a clip' },
    }, 'evt-override-1');

    expect(emitted.filter(entry => entry.event === 'media:play')).toHaveLength(0);
    const texts = emitted.filter(entry => entry.event === 'overlay:text');
    expect(texts).toHaveLength(1);
    expect(texts[0]!.text).toBe('SORLUS SPECIAL');

    // Redelivery of the same EventSub message must produce no alert output. (stream:event
    // still fires — eventsub.ts broadcasts the event-feed entry before the dedup gate,
    // which is pre-existing behavior outside this invariant.)
    emitted.length = 0;
    await handleEventSubNotification(new RuntimeState(), 'channel.channel_points_custom_reward_redemption.add', {
      user_name: 'Sorlus', user_login: 'sorlus', reward: { id: REWARD_ID, title: 'Play a clip' },
    }, 'evt-override-1');
    expect(emitted.filter(entry => entry.event === 'media:play' || entry.event === 'overlay:text')).toHaveLength(0);
  });

  test('a skipped override falls back to the base clip — exactly one media:play', async () => {
    // play_media on an asset id that exists in no catalog: the run rolls up skipped.
    const broken = createAction({
      name: 'Sorlus broken special', description: '', enabled: true,
      steps: [{ type: 'play_media', enabled: true, delayMs: 0, payload: { assetIds: ['no-such-asset'], selection: 'first' } }],
    });
    upsertTriggerOverride(migratedRewardTriggerId(), { login: 'sorlus', actionId: broken.id, enabled: true, note: '' });

    await handleEventSubNotification(new RuntimeState(), 'channel.channel_points_custom_reward_redemption.add', {
      user_name: 'Sorlus', user_login: 'sorlus', reward: { id: REWARD_ID, title: 'Play a clip' },
    }, 'evt-override-2');

    const plays = emitted.filter(entry => entry.event === 'media:play');
    expect(plays).toHaveLength(1);
    expect(plays[0]!.src).toBe('/clips/dinosaur.mp4');
  });
});

describe('a multi-action trigger keeps the exactly-once guarantee', () => {
  function migratedRewardTriggerId(): string {
    const row = db.prepare("select id from automation_triggers where kind = 'reward'").get() as { id: string };
    return row.id;
  }

  function runCount(triggerId: string): number {
    return (db.prepare('select count(*) as n from automation_runs where trigger_id = ?').get(triggerId) as { n: number }).n;
  }

  test('a redelivered redeem with N actions still claims one dedupe key — no replay', async () => {
    // Give the migrated reward trigger a second enabled action, so its one claimed
    // invocation now fans out to two — the base clip plus a banner.
    const second = createAction({
      name: 'Second reward action', description: '', enabled: true,
      steps: [{ type: 'show_text', enabled: true, delayMs: 0, payload: { template: 'SECOND', durationMs: 3000, style: 'banner' } }],
    });
    const triggerId = migratedRewardTriggerId();
    db.prepare('insert into automation_trigger_actions (trigger_id, action_id, position, enabled) values (?, ?, 1, 1)')
      .run(triggerId, second.id);

    await handleEventSubNotification(new RuntimeState(), 'channel.channel_points_custom_reward_redemption.add', {
      user_name: 'Sorlus', user_login: 'sorlus', reward: { id: REWARD_ID, title: 'Play a clip' },
    }, 'evt-multi-redeem');

    // Both actions fired once: the base clip AND the second banner.
    expect(emitted.filter(entry => entry.event === 'media:play')).toHaveLength(1);
    const texts = emitted.filter(entry => entry.event === 'overlay:text');
    expect(texts).toHaveLength(1);
    expect(texts[0]!.text).toBe('SECOND');
    // A single claimed run row despite two actions — the fan-out runs after the one claim.
    expect(runCount(triggerId)).toBe(1);

    // Redelivery of the same EventSub message id replays neither action.
    emitted.length = 0;
    await handleEventSubNotification(new RuntimeState(), 'channel.channel_points_custom_reward_redemption.add', {
      user_name: 'Sorlus', user_login: 'sorlus', reward: { id: REWARD_ID, title: 'Play a clip' },
    }, 'evt-multi-redeem');
    expect(emitted.filter(entry => entry.event === 'media:play' || entry.event === 'overlay:text')).toHaveLength(0);
    expect(runCount(triggerId)).toBe(1);
  });

  test('the composite primary key rejects listing one action twice on a trigger', async () => {
    const triggerId = migratedRewardTriggerId();
    const existing = db.prepare('select action_id as actionId from automation_trigger_actions where trigger_id = ?')
      .get(triggerId) as { actionId: string };

    // Listing the same action a second time is what would double-play it; the
    // (trigger_id, action_id) primary key makes that unrepresentable in the schema.
    expect(() =>
      db.prepare('insert into automation_trigger_actions (trigger_id, action_id, position, enabled) values (?, ?, 1, 1)')
        .run(triggerId, existing.actionId),
    ).toThrow();
  });
});

/**
 * Pads used to play through their own routes (POST /api/sounds/:id/play, /api/clips/:id/play),
 * past the asset catalog. They are Manual buttons now, and play through the trigger's run,
 * the one path: exactly once, at once (no queue), through the catalog, and Stop all stops them.
 */
describe('a pad press plays exactly once, through the one path', () => {
  function padTriggerId(label: string): string {
    const rows = db.prepare("select id, config_json as configJson from automation_triggers where kind = 'manual'")
      .all() as Array<{ id: string; configJson: string }>;
    const row = rows.find(entry => (JSON.parse(entry.configJson) as { label: string }).label === label);
    if (!row) throw new Error(`no pad "${label}"`);
    return row.id;
  }
  const mediaPlays = () => emitted.filter(entry => entry.event === 'media:play').map(entry => entry.payload as MediaPlayback);
  const press = (label: string) => getTriggerDispatcher().runTriggerManually(padTriggerId(label));

  test('the clip pad plays once, at volume 1 and through its asset, while the Media queue is paused', async () => {
    // The real queues, with Media paused: a pad has no queue, so it does not wait there.
    db.exec("delete from schema_migrations where id = 'seed-playback-queues'");
    seedPlaybackQueues();
    expect(getPlaybackEngine().pause(SEEDED_QUEUE_IDS.media)).toBe(true);

    const result = await press('Dinosaur');

    expect(result.status).toBe('succeeded');
    expect(mediaPlays()).toHaveLength(1);
    expect(mediaPlays()[0]).toMatchObject({ kind: 'video', src: '/clips/dinosaur.mp4', volume: 1 });
    // Played now, not queued: no queue part id, and nothing is waiting in Media.
    expect(mediaPlays()[0]!.queueItemId).toBeUndefined();
    const media = getPlaybackEngine().snapshot().queues.find(queue => queue.id === SEEDED_QUEUE_IDS.media)!;
    expect(media.paused).toBe(true);
    expect(media.waiting).toHaveLength(0);
    expect(media.current).toBeNull();
  });

  test('the sound pad plays on /overlay/clips (media:play) at the old sound volume, never sound:play', async () => {
    await press('Quack');
    expect(emitted.filter(entry => entry.event === 'sound:play')).toHaveLength(0);
    expect(mediaPlays()).toHaveLength(1);
    expect(mediaPlays()[0]).toMatchObject({ kind: 'audio', src: '/sounds/quacks/quack-1.mp3', volume: PAD_SOUND_VOLUME });
  });

  test('a disabled asset does not play from its pad', async () => {
    db.prepare("update media_assets set enabled = 0 where src = '/clips/dinosaur.mp4'").run();
    const result = await press('Dinosaur');
    expect(result.status).toBe('skipped');
    expect(mediaPlays()).toHaveLength(0);
  });

  test('Stop all stops what a pad started, sound and clip alike', async () => {
    await press('Dinosaur');
    await press('Quack');
    const plays = mediaPlays();
    expect(plays).toHaveLength(2);
    // What /overlay/clips does with exactly these broadcasts.
    let screen = EMPTY_CLIP_SCREEN;
    for (const item of plays) screen = nextClipScreen(screen, { type: 'play', item });
    expect(screen.playing.map(item => item.src)).toEqual(['/clips/dinosaur.mp4', '/sounds/quacks/quack-1.mp3']);

    stopAllMedia();
    const stops = emitted.filter(entry => entry.event === 'media:stop');
    expect(stops).toHaveLength(1);
    screen = nextClipScreen(screen, { type: 'stop' });
    expect(screen.playing).toEqual([]);
    expect(screen.held).toEqual([]);
    expect((stops[0]!.payload as MediaStop).stoppedAt).toBeTruthy();
  });

  test('the old pad routes are gone: they answer 404 and play nothing', async () => {
    const app = express();
    app.use(express.json());
    registerCoreRoutes(app, new RuntimeState());
    const server: Server = app.listen(0);
    try {
      await new Promise<void>(resolve => server.once('listening', resolve));
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      for (const path of ['/api/clips/clip-dino/play', '/api/sounds/quack-1/play']) {
        const response = await fetch(`${base}${path}`, { method: 'POST' });
        expect(response.status).toBe(404);
      }
      for (const path of ['/api/clips', '/api/sounds']) {
        expect((await fetch(`${base}${path}`)).status).toBe(404);
      }
      expect(emitted.filter(entry => entry.event === 'media:play' || entry.event === 'sound:play')).toHaveLength(0);
    } finally {
      server.close();
    }
  });
});
