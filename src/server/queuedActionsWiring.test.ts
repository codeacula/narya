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
const { setRewardSource, clearRewardSource } = await import('./rewardProvenance');
const { naryaCreatedReward } = await import('./automation');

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
    getPlaybackEngine().dropAll();
    initAutomation(new RuntimeState());
  });

  afterEach(() => {
    getPlaybackEngine().dropAll();
  });

  // Other files share this in-memory database and the one real engine: leave no Action
  // (it would count as "in use" for a queue) and nothing playing or waiting behind us.
  afterAll(() => {
    getPlaybackEngine().dropAll();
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

  // C3: the row says `queued` until the item ends; Stop all cuts it and puts it back, and
  // the replay is what plays, once, and what the row then names.
  test('the run row goes queued → played through a Stop all and Resume all, naming the replay', async () => {
    const asset = createMediaAsset({ label: 'dinosaur', kind: 'video', sourceType: 'local', src: '/clips/dinosaur.mp4', volume: 1, enabled: true });
    const action = createAction({
      name: 'Play: dinosaur', description: '', enabled: true,
      steps: [{ type: 'play_media', enabled: true, delayMs: 0, payload: { assetIds: [asset.id], selection: 'first' } }],
    });
    const trigger = createAutomationTrigger({
      kind: 'reward', name: 'Dinosaur redeem', moduleId: null, enabled: true, globalCooldownMs: 0, userCooldownMs: 0,
      config: { rewardId: 'reward-dino' }, actions: [{ actionId: action.id, position: 0, enabled: true }], conditions: [],
    });
    const row = () => db.prepare('select id, status, queue_item_ids as itemIds from automation_runs where trigger_id = ?')
      .get(trigger.id) as { id: string; status: string; itemIds: string };
    const media = () => getPlaybackEngine().snapshot().queues.find(queue => queue.id === 'media')!;

    await getTriggerDispatcher().handleRewardRedemption({ eventId: 'r1', rewardId: 'reward-dino', rewardTitle: 'Dinosaur', actor: 'Sorlus', login: 'sorlus' });
    const first = media().current!.id;
    expect(row()).toMatchObject({ status: 'queued', itemIds: first });
    expect(media().current!.runId).toBe(row().id);

    getPlaybackEngine().stopAll();
    const second = media().waiting[0]!.id;
    expect(row()).toMatchObject({ status: 'queued', itemIds: second });
    // The overlay's late ack for the cut play changes nothing.
    getQueueParts().ack(`${first}-p1`);
    expect(row().status).toBe('queued');

    getPlaybackEngine().resumeAll();
    await new Promise(resolve => setTimeout(resolve, 0));
    const plays = emitted.filter(entry => entry.event === 'media:play');
    expect(plays.map(entry => entry.queueItemId)).toEqual([`${first}-p1`, `${second}-p1`]);
    getQueueParts().ack(`${second}-p1`);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(row()).toMatchObject({ status: 'played', itemIds: second });
    // The shared engine keeps earlier tests' history behind these two.
    expect(media().history.slice(0, 2).map(entry => [entry.id, entry.outcome, entry.runId])).toEqual([
      [second, 'played', row().id],
      [first, 'stopped', row().id],
    ]);
  });
});

/**
 * C3 through the real wiring: the real dispatcher, executor and engine, with Twitch's
 * Update Redemption Status stubbed (initAutomation's seam). Nothing reaches Twitch.
 */
describe('a Narya reward\'s redeem through the real automation wiring', () => {
  type Call = { redemptionId: string; rewardId: string; status: string };
  let calls: Call[];
  let failNext: boolean;

  beforeEach(() => {
    clearOwnRows();
    emitted.length = 0;
    calls = [];
    failNext = false;
    db.exec('delete from queues');
    db.exec("delete from schema_migrations where id = 'seed-playback-queues'");
    seedPlaybackQueues();
    getPlaybackEngine().dropAll();
    initAutomation(new RuntimeState(), {
      updateRedemptionStatus: async (ref, status) => {
        calls.push({ ...ref, status });
        if (failNext) {
          failNext = false;
          throw new Error('Twitch is down');
        }
      },
    });
    setRewardSource('reward-dino', 'narya');
  });

  afterEach(() => {
    getPlaybackEngine().dropAll();
    clearRewardSource('reward-dino');
  });

  afterAll(() => {
    getPlaybackEngine().dropAll();
    clearOwnRows();
    // Leave the real wiring as other files expect it: Twitch's real updater, which
    // without a signed-in token can only fail locally.
    initAutomation(new RuntimeState());
  });

  function dinoRedeem() {
    const asset = createMediaAsset({ label: 'dinosaur', kind: 'video', sourceType: 'local', src: '/clips/dinosaur.mp4', volume: 1, enabled: true });
    const action = createAction({
      name: 'Play: dinosaur', description: '', enabled: true,
      steps: [{ type: 'play_media', enabled: true, delayMs: 0, payload: { assetIds: [asset.id], selection: 'first' } }],
    });
    createAutomationTrigger({
      kind: 'reward', name: 'Dinosaur redeem', moduleId: null, enabled: true, globalCooldownMs: 0, userCooldownMs: 0,
      config: { rewardId: 'reward-dino' }, actions: [{ actionId: action.id, position: 0, enabled: true }], conditions: [],
    });
  }
  const media = () => getPlaybackEngine().snapshot().queues.find(queue => queue.id === 'media')!;
  const tick = () => new Promise(resolve => setTimeout(resolve, 0));
  const redeem = (n: number) => getTriggerDispatcher().handleRewardRedemption({
    eventId: `msg-${n}`, rewardId: 'reward-dino', rewardTitle: 'Dinosaur', actor: 'Sorlus', login: 'sorlus',
    redemptionId: `redemption-${n}`, redemptionStatus: 'unfulfilled',
  });

  test('only rewards Narya created are Narya\'s to mark', () => {
    expect(naryaCreatedReward('reward-dino')).toBe(true);
    setRewardSource('reward-hand', 'manual');
    expect(naryaCreatedReward('reward-hand')).toBe(false);
    expect(naryaCreatedReward('reward-never-seen')).toBe(false);
    clearRewardSource('reward-hand');
  });

  test('the item shows pending, then fulfilled, after its ack; one FULFILLED call', async () => {
    dinoRedeem();
    await redeem(1);
    expect(media().current!.redemption).toEqual({ id: 'redemption-1', status: 'pending', detail: null });
    const part = emitted.find(entry => entry.event === 'media:play')!.queueItemId!;
    getQueueParts().ack(part);
    getQueueParts().ack(part);
    await tick();
    expect(calls).toEqual([{ redemptionId: 'redemption-1', rewardId: 'reward-dino', status: 'FULFILLED' }]);
    expect(media().history[0]).toMatchObject({ outcome: 'played', redemption: { id: 'redemption-1', status: 'fulfilled' } });
  });

  test('Skip refunds it; Stop all does not, and the replay that plays fulfills it once', async () => {
    dinoRedeem();
    await redeem(1);
    getPlaybackEngine().skip('media');
    await tick();
    expect(calls.map(call => [call.redemptionId, call.status])).toEqual([['redemption-1', 'CANCELED']]);
    expect(media().history[0]).toMatchObject({ outcome: 'skipped', redemption: { status: 'refunded' } });

    await redeem(2);
    getPlaybackEngine().stopAll();
    await tick();
    expect(calls).toHaveLength(1);
    getPlaybackEngine().resumeAll();
    await tick();
    const replayPart = emitted.filter(entry => entry.event === 'media:play').at(-1)!.queueItemId!;
    getQueueParts().ack(replayPart);
    await tick();
    expect(calls.map(call => [call.redemptionId, call.status])).toEqual([['redemption-1', 'CANCELED'], ['redemption-2', 'FULFILLED']]);
  });

  test('a failed status update shows on the item and the next redeem still plays', async () => {
    dinoRedeem();
    await redeem(1);
    await redeem(2);
    failNext = true;
    getQueueParts().ack(emitted.find(entry => entry.event === 'media:play')!.queueItemId!);
    await tick();
    // The next one started, untouched by the failure.
    expect(media().current!.redemption).toMatchObject({ id: 'redemption-2', status: 'pending' });
    expect(media().history[0]).toMatchObject({
      outcome: 'played',
      redemption: { status: 'error', detail: 'Could not mark it fulfilled on Twitch: Twitch is down' },
    });
    getQueueParts().ack(emitted.filter(entry => entry.event === 'media:play').at(-1)!.queueItemId!);
    await tick();
    expect(calls.map(call => call.status)).toEqual(['FULFILLED', 'FULFILLED']);
    expect(media().history[0]).toMatchObject({ redemption: { id: 'redemption-2', status: 'fulfilled' } });
  });

  test('a reward Narya did not create is never touched', async () => {
    clearRewardSource('reward-dino');
    dinoRedeem();
    await redeem(1);
    expect(media().current!.redemption).toMatchObject({ id: 'redemption-1', status: 'untouched' });
    getPlaybackEngine().skip('media');
    await tick();
    expect(calls).toEqual([]);
  });

  test('EventSub\'s event.id rides onto the run row and the queue item, and settles the redeem', async () => {
    const { handleEventSubNotification } = await import('./eventsub');
    dinoRedeem();
    await handleEventSubNotification(new RuntimeState(), 'channel.channel_points_custom_reward_redemption.add', {
      id: 'redemption-from-eventsub', status: 'unfulfilled', user_id: '42', user_name: 'Sorlus', user_login: 'sorlus',
      user_input: '', reward: { id: 'reward-dino', title: 'Dinosaur' },
    }, 'eventsub-message-1');
    const run = db.prepare('select redemption_id as redemptionId, status from automation_runs').get() as { redemptionId: string; status: string };
    expect(run).toEqual({ redemptionId: 'redemption-from-eventsub', status: 'queued' });
    expect(media().current!.redemption).toMatchObject({ id: 'redemption-from-eventsub', status: 'pending' });
    getPlaybackEngine().skip('media');
    await tick();
    expect(calls).toEqual([{ redemptionId: 'redemption-from-eventsub', rewardId: 'reward-dino', status: 'CANCELED' }]);
  });

  // C4: a full queue. Media holds one waiting at most here; a third redeem arrives while
  // one plays and one waits, so it is dropped at once and refunded.
  test('a redeem arriving at a full queue is dropped (`dropped`, with why) and refunded; the run row says dropped', async () => {
    const { setQueueMaxWaiting } = await import('./queues');
    setQueueMaxWaiting('media', 1);
    dinoRedeem();
    await redeem(1);
    await redeem(2);
    const [third] = await redeem(3);
    await tick();
    expect(third!.actions[0]!.queued).toMatchObject({ queueId: 'media', dropped: 'Media was full: 1 waiting, max 1' });
    expect(media().current!.redemption).toMatchObject({ id: 'redemption-1' });
    expect(media().waiting.map(entry => entry.redemption?.id)).toEqual(['redemption-2']);
    expect(media().history[0]).toMatchObject({
      outcome: 'dropped', error: 'Media was full: 1 waiting, max 1', startedAt: null,
      redemption: { id: 'redemption-3', status: 'refunded' },
    });
    expect(calls).toEqual([{ redemptionId: 'redemption-3', rewardId: 'reward-dino', status: 'CANCELED' }]);
    const runs = db.prepare('select redemption_id as redemptionId, status, detail from automation_runs order by redemption_id')
      .all() as Array<{ redemptionId: string; status: string; detail: string }>;
    expect(runs.map(run => [run.redemptionId, run.status])).toEqual([
      ['redemption-1', 'queued'], ['redemption-2', 'queued'], ['redemption-3', 'dropped'],
    ]);
    expect(runs[2]!.detail).toBe('Media: dropped (Media was full: 1 waiting, max 1).');
    // Nothing of the dropped one ever reached an overlay.
    expect(emitted.filter(entry => entry.event === 'media:play')).toHaveLength(1);
  });

  test('a dropped redeem on a reward Narya did not create is never touched', async () => {
    const { setQueueMaxWaiting } = await import('./queues');
    setQueueMaxWaiting('media', 1);
    clearRewardSource('reward-dino');
    dinoRedeem();
    await redeem(1);
    await redeem(2);
    await redeem(3);
    await tick();
    expect(media().history[0]).toMatchObject({ outcome: 'dropped', redemption: { id: 'redemption-3', status: 'untouched' } });
    expect(calls).toEqual([]);
  });

  // C4 (the C3 review's probe P6): the clip played, the chat line failed because the bot
  // is not signed in. The viewer saw it, so it is fulfilled, not refunded.
  describe('partial delivery', () => {
    const realFetch = globalThis.fetch;
    beforeEach(() => {
      // Nothing here may reach Twitch: the bot has no login, so send_chat fails locally.
      globalThis.fetch = (async (input: unknown) => {
        throw new Error(`Unexpected fetch in test: ${String(input)}`);
      }) as unknown as typeof fetch;
    });
    afterEach(() => { globalThis.fetch = realFetch; });

    function dinoWithChatLine(queueId: string | null = null) {
      const asset = createMediaAsset({ label: 'dinosaur', kind: 'video', sourceType: 'local', src: '/clips/dinosaur.mp4', volume: 1, enabled: true });
      const steps = [
        ...(queueId === 'alerts' ? [] : [{ type: 'play_media' as const, enabled: true, delayMs: 0, payload: { assetIds: [asset.id], selection: 'first' as const } }]),
        { type: 'send_chat' as const, enabled: true, delayMs: 0, payload: { template: 'Rawr, {actor}!', sender: 'bot' as const } },
      ];
      const action = createAction({ name: 'Play: dinosaur', description: '', enabled: true, ...(queueId ? { queueId } : {}), steps });
      const trigger = createAutomationTrigger({
        kind: 'reward', name: 'Dinosaur redeem', moduleId: null, enabled: true, globalCooldownMs: 0, userCooldownMs: 0,
        config: { rewardId: 'reward-dino' }, actions: [{ actionId: action.id, position: 0, enabled: true }], conditions: [],
      });
      return { action, trigger };
    }
    const runRow = (triggerId: string) => db.prepare('select status, detail from automation_runs where trigger_id = ?')
      .get(triggerId) as { status: string; detail: string };
    /** The failed send_chat step settles on its own schedule. */
    const settle = async () => { for (let i = 0; i < 5; i++) await tick(); };

    test('a clip that played with a failed chat line is partial, FULFILLED, and shows the failed step', async () => {
      const { action, trigger } = dinoWithChatLine();
      expect(action.queueId).toBe('media');
      await redeem(1);
      await settle();
      const part = emitted.find(entry => entry.event === 'media:play')!.queueItemId!;
      getQueueParts().ack(part); // the clip overlay reports it played
      await settle();
      expect(media().history[0]).toMatchObject({ outcome: 'partial', redemption: { status: 'fulfilled' } });
      expect(media().history[0]!.error).toContain('send_chat');
      expect(calls).toEqual([{ redemptionId: 'redemption-1', rewardId: 'reward-dino', status: 'FULFILLED' }]);
      expect(runRow(trigger.id).status).toBe('partial');
      expect(runRow(trigger.id).detail).toContain('Media: partly played (send_chat');
    });

    test('a failed item that delivered nothing is still refunded', async () => {
      const { trigger } = dinoWithChatLine('alerts'); // just the chat line, queued in Alerts
      await redeem(1);
      await settle();
      const alerts = getPlaybackEngine().snapshot().queues.find(queue => queue.id === 'alerts')!;
      expect(alerts.history[0]).toMatchObject({ outcome: 'failed', redemption: { status: 'refunded' } });
      expect(calls).toEqual([{ redemptionId: 'redemption-1', rewardId: 'reward-dino', status: 'CANCELED' }]);
      expect(runRow(trigger.id).status).toBe('failed');
    });
  });
});
