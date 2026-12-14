import { beforeEach, describe, expect, test } from 'bun:test';
import type { ActionRunResult, PlaybackQueueOutcome, TemplateContext } from '../shared/api';
import type { QueuedRunHooks, RunActionOptions } from './actionExecutor';
import { createAction } from './actions';
import { createAutomationTrigger } from './automationTriggers';
import { db } from './db';
import { createTriggerDispatcher, type TriggerDispatcherDeps } from './triggerDispatcher';

/**
 * C3: a queued run's row says `queued` when it is accepted, then how its item left the
 * queue (played, skipped, removed, cleared, timed out, failed), and names the item; the
 * item carries the run id. The executor is a fake here that queues on request and hands
 * the test the hooks the real engine would call (playbackQueue.ts onSettled/onRequeued).
 */

type Queued = { itemId: string; hooks: QueuedRunHooks; options: RunActionOptions };

let queued: Queued[];
let immediate: Map<string, ActionRunResult['status']>;
let itemSeq: number;
let alertActionId: string;
let chatActionId: string;

function fakeRunAction() {
  return async (actionId: string, _context: TemplateContext, options?: RunActionOptions): Promise<ActionRunResult> => {
    const ranAt = new Date().toISOString();
    const status = immediate.get(actionId);
    if (status) return { actionId, status, steps: [], ranAt };
    const itemId = `item-${++itemSeq}`;
    queued.push({ itemId, hooks: options!.queueHooks!, options: options! });
    return { actionId, status: 'succeeded', steps: [], ranAt, queued: { queueId: 'alerts', queueName: 'Alerts', itemId } };
  };
}

function dispatcher(overrides: Partial<TriggerDispatcherDeps> = {}) {
  return createTriggerDispatcher({
    runAction: fakeRunAction(),
    getActiveModuleId: () => null,
    getBotLogin: () => 'naryabot',
    ...overrides,
  });
}

function rewardTrigger(rewardId: string, actionIds: string[]) {
  return createAutomationTrigger({
    kind: 'reward', name: 'Redeem', moduleId: null, enabled: true, globalCooldownMs: 0, userCooldownMs: 0,
    config: { rewardId }, actions: actionIds.map((actionId, position) => ({ actionId, position, enabled: true })), conditions: [],
  });
}

function row(triggerId: string) {
  return db.prepare('select id, status, detail, queue_item_ids as itemIds from automation_runs where trigger_id = ?')
    .get(triggerId) as { id: string; status: string; detail: string; itemIds: string | null };
}

beforeEach(() => {
  db.exec('delete from automation_runs');
  db.exec('delete from trigger_overrides');
  db.exec('delete from automation_triggers');
  db.exec('delete from action_steps');
  db.exec('delete from actions');
  queued = [];
  immediate = new Map();
  itemSeq = 0;
  const step = { type: 'send_chat' as const, enabled: true, delayMs: 0, payload: { template: 'hi', sender: 'bot' as const } };
  alertActionId = createAction({ name: 'Alert', description: '', enabled: true, queueId: null, steps: [step] }).id;
  chatActionId = createAction({ name: 'Chat', description: '', enabled: true, queueId: null, steps: [step] }).id;
});

describe('a queued run\'s row', () => {
  test('is `queued` when accepted, names its item, and the item gets the run id', async () => {
    const trigger = rewardTrigger('reward-1', [alertActionId]);
    await dispatcher().handleRewardRedemption({ eventId: 'e1', rewardId: 'reward-1', rewardTitle: 'Hi', actor: 'Ada', login: 'ada' });
    const run = row(trigger.id);
    expect(run.status).toBe('queued');
    expect(run.detail).toBe('Queued in Alerts.');
    expect(run.itemIds).toBe('item-1');
    expect(queued[0]!.options.runId).toBe(run.id);
  });

  const endings: PlaybackQueueOutcome[] = ['played', 'skipped', 'removed', 'cleared', 'timed_out', 'failed', 'dropped'];
  for (const outcome of endings) {
    test(`moves from queued to ${outcome} when the item leaves its queue that way`, async () => {
      const trigger = rewardTrigger('reward-1', [alertActionId]);
      await dispatcher().handleRewardRedemption({ eventId: 'e1', rewardId: 'reward-1', rewardTitle: 'Hi', actor: 'Ada', login: 'ada' });
      const why = outcome === 'failed' ? 'show_text: no overlay' : outcome === 'dropped' ? 'Alerts was full: 15 waiting, max 15' : null;
      queued[0]!.hooks.settled('item-1', outcome, why);
      const run = row(trigger.id);
      expect(run.status).toBe(outcome);
      if (outcome === 'played') expect(run.detail).toBe('');
      if (outcome === 'failed') expect(run.detail).toContain('no overlay');
      if (outcome === 'dropped') expect(run.detail).toBe('Alerts: dropped (Alerts was full: 15 waiting, max 15).');
    });
  }

  test('follows a Stop all requeue to the new item id, then the replay\'s outcome', async () => {
    const trigger = rewardTrigger('reward-1', [alertActionId]);
    await dispatcher().handleRewardRedemption({ eventId: 'e1', rewardId: 'reward-1', rewardTitle: 'Hi', actor: 'Ada', login: 'ada' });
    queued[0]!.hooks.requeued!('item-1', 'item-1b');
    expect(row(trigger.id)).toMatchObject({ status: 'queued', itemIds: 'item-1b' });
    queued[0]!.hooks.settled('item-1b', 'played', null);
    expect(row(trigger.id)).toMatchObject({ status: 'played', itemIds: 'item-1b' });
  });

  test('an item that settles before the slower Actions return is not overwritten by `queued`', async () => {
    let release: () => void = () => {};
    const slow = new Promise<void>(resolve => { release = resolve; });
    const runAction = fakeRunAction();
    const trigger = rewardTrigger('reward-1', [alertActionId, chatActionId]);
    immediate.set(chatActionId, 'succeeded');
    const pending = dispatcher({
      runAction: async (actionId, context, options) => {
        if (actionId === chatActionId) await slow;
        return runAction(actionId, context, options);
      },
    }).handleRewardRedemption({ eventId: 'e1', rewardId: 'reward-1', rewardTitle: 'Hi', actor: 'Ada', login: 'ada' });
    await new Promise(resolve => setTimeout(resolve, 0));
    queued[0]!.hooks.settled('item-1', 'played', null);
    release();
    await pending;
    expect(row(trigger.id).status).toBe('played');
  });

  test('a queued outcome beside an Action that failed at once reads partial, with both in the detail', async () => {
    const trigger = rewardTrigger('reward-1', [alertActionId, chatActionId]);
    immediate.set(chatActionId, 'failed');
    await dispatcher().handleRewardRedemption({ eventId: 'e1', rewardId: 'reward-1', rewardTitle: 'Hi', actor: 'Ada', login: 'ada' });
    queued[0]!.hooks.settled('item-1', 'skipped', null);
    expect(row(trigger.id)).toMatchObject({ status: 'partial', detail: 'Alerts: skipped.' });
  });

  test('a run with no queue still records its roll-up at once', async () => {
    const trigger = rewardTrigger('reward-1', [chatActionId]);
    immediate.set(chatActionId, 'succeeded');
    await dispatcher().handleRewardRedemption({ eventId: 'e1', rewardId: 'reward-1', rewardTitle: 'Hi', actor: 'Ada', login: 'ada' });
    expect(row(trigger.id)).toMatchObject({ status: 'succeeded', itemIds: null });
  });
});

/**
 * C3: Narya's channel-point redeems follow the queue outcome. Twitch is a stub: each
 * status call is recorded, and none ever leaves the test.
 */
describe('a redeem\'s Twitch status', () => {
  type Call = { redemptionId: string; rewardId: string; status: string };
  let calls: Call[];
  let marks: Array<{ itemIds: string[]; status: string; detail: string | null }>;
  let narya: Set<string>;
  let failUpdate: Error | null;
  let logged: string[];

  function redemptionDispatcher(overrides: Partial<TriggerDispatcherDeps> = {}) {
    return dispatcher({
      redemptions: {
        manages: rewardId => narya.has(rewardId),
        update: async (ref, status) => {
          calls.push({ ...ref, status });
          if (failUpdate) throw failUpdate;
        },
        mark: (itemIds, redemption) => { marks.push({ itemIds, status: redemption.status, detail: redemption.detail }); },
        log: message => { logged.push(message); },
      },
      ...overrides,
    });
  }

  const redeem = (d: ReturnType<typeof redemptionDispatcher>, extra: Partial<Parameters<ReturnType<typeof redemptionDispatcher>['handleRewardRedemption']>[0]> = {}) =>
    d.handleRewardRedemption({
      eventId: 'e1', rewardId: 'reward-1', rewardTitle: 'Hi', actor: 'Ada', login: 'ada',
      redemptionId: 'redemption-1', redemptionStatus: 'unfulfilled', ...extra,
    });

  /** Lets the stubbed Twitch call and its follow-up run. */
  const flush = () => new Promise(resolve => setTimeout(resolve, 0));

  beforeEach(() => {
    calls = [];
    marks = [];
    narya = new Set(['reward-1']);
    failUpdate = null;
    logged = [];
  });

  test('carries the redemption id onto the run row and the queued item', async () => {
    const trigger = rewardTrigger('reward-1', [alertActionId]);
    await redeem(redemptionDispatcher());
    const run = db.prepare('select redemption_id as redemptionId from automation_runs where trigger_id = ?').get(trigger.id) as { redemptionId: string };
    expect(run.redemptionId).toBe('redemption-1');
    expect(queued[0]!.options.redemption).toEqual({ id: 'redemption-1', status: 'pending', detail: null });
  });

  test('played → FULFILLED, once, and the item says so', async () => {
    rewardTrigger('reward-1', [alertActionId]);
    await redeem(redemptionDispatcher());
    expect(calls).toEqual([]);
    queued[0]!.hooks.settled('item-1', 'played', null);
    queued[0]!.hooks.settled('item-1', 'played', null);
    await flush();
    expect(calls).toEqual([{ redemptionId: 'redemption-1', rewardId: 'reward-1', status: 'FULFILLED' }]);
    expect(marks).toEqual([{ itemIds: ['item-1'], status: 'fulfilled', detail: null }]);
  });

  for (const outcome of ['skipped', 'removed', 'cleared', 'failed', 'dropped'] as const) {
    test(`${outcome} → CANCELED (the viewer gets the points back)`, async () => {
      rewardTrigger('reward-1', [alertActionId]);
      await redeem(redemptionDispatcher());
      queued[0]!.hooks.settled('item-1', outcome, null);
      await flush();
      expect(calls.map(call => call.status)).toEqual(['CANCELED']);
      expect(marks.map(mark => mark.status)).toEqual(['refunded']);
    });
  }

  test('skipped before it was ever queued (its asset is disabled) → CANCELED', async () => {
    rewardTrigger('reward-1', [alertActionId]);
    immediate.set(alertActionId, 'skipped');
    await redeem(redemptionDispatcher());
    await flush();
    expect(calls.map(call => call.status)).toEqual(['CANCELED']);
  });

  test('an Action with no queue: FULFILLED when it ran, CANCELED when it failed', async () => {
    rewardTrigger('reward-1', [chatActionId]);
    immediate.set(chatActionId, 'succeeded');
    await redeem(redemptionDispatcher());
    await flush();
    immediate.set(chatActionId, 'failed');
    await redeem(redemptionDispatcher(), { eventId: 'e2', redemptionId: 'redemption-2' });
    await flush();
    expect(calls.map(call => [call.redemptionId, call.status])).toEqual([['redemption-1', 'FULFILLED'], ['redemption-2', 'CANCELED']]);
  });

  // C4: partial delivery is delivery. The viewer saw the clip; the chat line failing
  // (the bot signed out, say) must not refund them.
  test('a queued item that partly played (a part reached the viewer, another failed) → FULFILLED, and the row says so', async () => {
    const trigger = rewardTrigger('reward-1', [alertActionId]);
    await redeem(redemptionDispatcher());
    queued[0]!.hooks.settled('item-1', 'partial', 'send_chat: Twitch bot login is required.');
    await flush();
    expect(calls.map(call => call.status)).toEqual(['FULFILLED']);
    expect(marks.map(mark => mark.status)).toEqual(['fulfilled']);
    expect(row(trigger.id)).toMatchObject({
      status: 'partial',
      detail: 'Alerts: partly played (send_chat: Twitch bot login is required.).',
    });
  });

  test('an Action with no queue that partly ran (partial) → FULFILLED, as before', async () => {
    rewardTrigger('reward-1', [chatActionId]);
    immediate.set(chatActionId, 'partial');
    await redeem(redemptionDispatcher());
    await flush();
    expect(calls.map(call => call.status)).toEqual(['FULFILLED']);
  });

  test('timed out → left UNFULFILLED, and the item says it was not confirmed', async () => {
    rewardTrigger('reward-1', [alertActionId]);
    await redeem(redemptionDispatcher());
    queued[0]!.hooks.settled('item-1', 'timed_out', null);
    await flush();
    expect(calls).toEqual([]);
    expect(marks).toEqual([{ itemIds: ['item-1'], status: 'unconfirmed', detail: "Not confirmed — left in Twitch's queue." }]);
  });

  test('Stop all → nothing; the replay that plays is what FULFILLs it, once', async () => {
    rewardTrigger('reward-1', [alertActionId]);
    await redeem(redemptionDispatcher());
    queued[0]!.hooks.requeued!('item-1', 'item-1b');
    await flush();
    expect(calls).toEqual([]);
    queued[0]!.hooks.settled('item-1b', 'played', null);
    await flush();
    expect(calls.map(call => call.status)).toEqual(['FULFILLED']);
    expect(marks).toEqual([{ itemIds: ['item-1b'], status: 'fulfilled', detail: null }]);
  });

  test('a reward Narya did not create is never touched', async () => {
    narya.clear();
    rewardTrigger('reward-1', [alertActionId]);
    await redeem(redemptionDispatcher());
    expect(queued[0]!.options.redemption).toMatchObject({ id: 'redemption-1', status: 'untouched' });
    queued[0]!.hooks.settled('item-1', 'skipped', null);
    await flush();
    expect(calls).toEqual([]);
    expect(marks).toEqual([]);
  });

  test('a redemption Twitch already fulfilled (the reward skips the request queue) is never touched', async () => {
    rewardTrigger('reward-1', [alertActionId]);
    await redeem(redemptionDispatcher(), { redemptionStatus: 'fulfilled' });
    queued[0]!.hooks.settled('item-1', 'skipped', null);
    await flush();
    expect(calls).toEqual([]);
  });

  test('a redemption no trigger ran (none matched, or a redelivery) is left alone', async () => {
    rewardTrigger('reward-1', [chatActionId]);
    immediate.set(chatActionId, 'succeeded');
    const d = redemptionDispatcher();
    await redeem(d, { rewardId: 'reward-other' });
    await redeem(d);
    await redeem(d); // the same EventSub message again: deduplicated, nothing runs
    await flush();
    expect(calls).toEqual([{ redemptionId: 'redemption-1', rewardId: 'reward-1', status: 'FULFILLED' }]);
  });

  test('a played item beside a failed Action still FULFILLs: the viewer got the alert', async () => {
    rewardTrigger('reward-1', [alertActionId, chatActionId]);
    immediate.set(chatActionId, 'failed');
    await redeem(redemptionDispatcher());
    await flush();
    expect(calls).toEqual([]);
    queued[0]!.hooks.settled('item-1', 'played', null);
    await flush();
    expect(calls.map(call => call.status)).toEqual(['FULFILLED']);
  });

  test('a skipped override that falls back to a base alert that plays FULFILLs, not CANCELs', async () => {
    const overrideAction = createAction({
      name: 'Override', description: '', enabled: true, queueId: null,
      steps: [{ type: 'send_chat', enabled: true, delayMs: 0, payload: { template: 'hi', sender: 'bot' } }],
    });
    const trigger = rewardTrigger('reward-1', [alertActionId]);
    db.prepare("insert into trigger_overrides (id, trigger_id, login, action_id, enabled, note, created_at, updated_at) values ('o1', ?, 'ada', ?, 1, '', '', '')")
      .run(trigger.id, overrideAction.id);
    immediate.set(overrideAction.id, 'skipped');
    await redeem(redemptionDispatcher());
    expect(row(trigger.id).detail).toContain('Override for ada skipped');
    queued[0]!.hooks.settled('item-1', 'played', null);
    await flush();
    expect(calls.map(call => call.status)).toEqual(['FULFILLED']);
  });

  test('a failed status update is logged and shown on the item, and the queue never hears of it', async () => {
    failUpdate = new Error('403: the reward was created by another app');
    const trigger = rewardTrigger('reward-1', [alertActionId]);
    await redeem(redemptionDispatcher());
    // The engine's onSettled call returns normally: playback goes on.
    expect(() => queued[0]!.hooks.settled('item-1', 'played', null)).not.toThrow();
    await flush();
    expect(calls.map(call => call.status)).toEqual(['FULFILLED']);
    expect(marks).toEqual([{ itemIds: ['item-1'], status: 'error', detail: 'Could not mark it fulfilled on Twitch: 403: the reward was created by another app' }]);
    expect(logged.some(message => message.includes('could not mark it fulfilled'))).toBe(true);
    expect(row(trigger.id).status).toBe('played');
  });
});
