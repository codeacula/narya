import { afterAll, afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';

type Emitted = { event: string; src?: string; queueItemId?: string };
const emitted: Emitted[] = [];

// Intercept the broadcast before the modules under test bind to it (same pattern as
// redeemOnce.test.ts), so the test sees exactly what reaches the overlays.
const realtime = await import('./realtime');
mock.module('./realtime', () => ({
  ...realtime,
  broadcast: (event: string, payload: unknown) => {
    const body = payload as { src?: string; queueItemId?: string };
    emitted.push({ event, src: body?.src, queueItemId: body?.queueItemId });
  },
}));

const { createAction } = await import('./actions');
const { initAutomation, getTriggerDispatcher } = await import('./automation');
const { createAutomationTrigger } = await import('./automationTriggers');
const { db } = await import('./db');
const { createMediaAsset } = await import('./mediaAssets');
const { getPlaybackEngine, getQueueParts, seedPlaybackQueues } = await import('./queues');
const { RuntimeState } = await import('./runtime');

const OWN_TABLES = ['automation_runs', 'trigger_overrides', 'automation_triggers', 'action_steps', 'actions', 'media_assets'];

function clearOwnRows() {
  for (const table of OWN_TABLES) db.exec(`delete from ${table}`);
}

/**
 * The composition root's wiring: a real reward redemption, through the real dispatcher
 * and executor, lands in the real Media queue as one labelled item, and the overlay's
 * part ack ends it.
 */
describe('a queued Action through the real automation wiring', () => {
  beforeEach(() => {
    clearOwnRows();
    emitted.length = 0;
    // Other files share this in-memory database: start from the three seeded queues, unpaused.
    db.exec('delete from queues');
    db.exec("delete from schema_migrations where id = 'seed-playback-queues'");
    seedPlaybackQueues();
    getPlaybackEngine().stopAll();
    initAutomation(new RuntimeState());
  });

  afterEach(() => {
    getPlaybackEngine().stopAll();
  });

  // Other files share this in-memory database and the one real engine: leave no Action
  // (it would count as "in use" for a queue) and nothing playing or waiting behind us.
  afterAll(() => {
    getPlaybackEngine().stopAll();
    clearOwnRows();
  });

  test('a clip redeem waits in Media as "Play: dinosaur · sorlus", and its ack frees the queue', async () => {
    const asset = createMediaAsset({ label: 'dinosaur', kind: 'video', sourceType: 'local', src: '/clips/dinosaur.mp4', volume: 1, enabled: true });
    const action = createAction({
      name: 'Play: dinosaur', description: '', enabled: true,
      steps: [{ type: 'play_media', enabled: true, delayMs: 0, payload: { assetIds: [asset.id], selection: 'first' } }],
    });
    expect(action.queueId).toBe('media');
    createAutomationTrigger({
      kind: 'reward', name: 'Dinosaur redeem', moduleId: null, enabled: true, globalCooldownMs: 0, userCooldownMs: 0,
      config: { rewardId: 'reward-dino' }, actions: [{ actionId: action.id, position: 0, enabled: true }], conditions: [],
    });

    const dispatcher = getTriggerDispatcher();
    const [first] = await dispatcher.handleRewardRedemption({ eventId: 'r1', rewardId: 'reward-dino', rewardTitle: 'Dinosaur', actor: 'Sorlus', login: 'sorlus' });
    await dispatcher.handleRewardRedemption({ eventId: 'r2', rewardId: 'reward-dino', rewardTitle: 'Dinosaur', actor: 'Ada', login: 'ada' });

    expect(first!.actions[0]!.queued).toMatchObject({ queueId: 'media', queueName: 'Media' });
    const media = () => getPlaybackEngine().snapshot().queues.find(queue => queue.id === 'media')!;
    expect(media().current).toMatchObject({ label: 'Play: dinosaur · sorlus', source: 'Dinosaur redeem (reward)', kind: 'clip', video: true });
    expect(media().waiting.map(item => item.label)).toEqual(['Play: dinosaur · ada']);

    const plays = emitted.filter(entry => entry.event === 'media:play');
    expect(plays).toHaveLength(1);
    expect(plays[0]!.queueItemId).toBe(`${media().current!.id}-p1`);

    getQueueParts().ack(plays[0]!.queueItemId!);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(media().current?.label).toBe('Play: dinosaur · ada');
    expect(emitted.filter(entry => entry.event === 'media:play')).toHaveLength(2);
  });

  // C2: the old 30 s default global cooldown dropped this second alert outright. The
  // Alerts queue is what keeps two subs from overlapping now.
  test('a second sub inside 30 s queues behind the first instead of being dropped', async () => {
    const action = createAction({
      name: 'Sub alert', description: '', enabled: true,
      steps: [{ type: 'show_text', enabled: true, delayMs: 0, payload: { template: '{actor} subscribed!', durationMs: 5000, style: 'banner' } }],
    });
    expect(action.queueId).toBe('alerts');
    createAutomationTrigger({
      kind: 'twitch_event', name: 'Subscription', moduleId: null, enabled: true,
      // What a trigger made before C2 still has stored.
      globalCooldownMs: 30_000, userCooldownMs: 60_000,
      config: { eventKind: 'sub' }, actions: [{ actionId: action.id, position: 0, enabled: true }], conditions: [],
    });

    const dispatcher = getTriggerDispatcher();
    const first = await dispatcher.handleTwitchEvent({ kind: 'sub', eventId: 's1', actor: 'Ada', login: 'ada' });
    const second = await dispatcher.handleTwitchEvent({ kind: 'sub', eventId: 's2', actor: 'Bo', login: 'bo' });

    expect(first).toHaveLength(1);
    expect(second).toHaveLength(1);
    expect(second[0]!.actions[0]!.queued).toMatchObject({ queueId: 'alerts' });
    const alerts = getPlaybackEngine().snapshot().queues.find(queue => queue.id === 'alerts')!;
    expect(alerts.current?.label).toBe('Sub alert · ada');
    expect(alerts.waiting.map(item => item.label)).toEqual(['Sub alert · bo']);
  });
});
