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

  const endings: PlaybackQueueOutcome[] = ['played', 'skipped', 'removed', 'cleared', 'timed_out', 'failed'];
  for (const outcome of endings) {
    test(`moves from queued to ${outcome} when the item leaves its queue that way`, async () => {
      const trigger = rewardTrigger('reward-1', [alertActionId]);
      await dispatcher().handleRewardRedemption({ eventId: 'e1', rewardId: 'reward-1', rewardTitle: 'Hi', actor: 'Ada', login: 'ada' });
      queued[0]!.hooks.settled('item-1', outcome, outcome === 'failed' ? 'show_text: no overlay' : null);
      const run = row(trigger.id);
      expect(run.status).toBe(outcome);
      if (outcome === 'played') expect(run.detail).toBe('');
      if (outcome === 'failed') expect(run.detail).toContain('no overlay');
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
