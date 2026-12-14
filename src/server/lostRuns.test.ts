import { beforeEach, describe, expect, test } from 'bun:test';
import { createAction } from './actions';
import { recoverLostQueuedRuns } from './automation';
import { createAutomationTrigger } from './automationTriggers';
import { db } from './db';
import { LOST_RUN_DETAIL, partEndForRunRow } from './lostRuns';
import type { RedemptionRef, RedemptionStatusUpdate } from './redemptionStatus';
import { clearRewardSource, setRewardSource } from './rewardProvenance';
import { RuntimeState } from './runtime';

/**
 * C4 restart orphans: queue items live in memory, so a run still `queued` at boot was lost
 * to the restart. It becomes `lost`, and the redeem it served is settled like the live
 * ticket would have been: refunded on Narya's own rewards when nothing was delivered.
 * Twitch is stubbed: every status update lands in `calls`.
 */

type Call = { ref: RedemptionRef; status: RedemptionStatusUpdate };
let calls: Call[];
let seq = 0;
let actionId: string;

const insert = db.prepare(`
  insert into automation_runs (id, trigger_id, dedupe_key, actor_login, status, detail, ran_at, redemption_id)
  values (?, ?, null, 'ada', ?, ?, ?, ?)
`);

function run(triggerId: string, status: string, redemptionId: string | null, detail = 'Queued in Alerts.'): string {
  const id = `lost-run-${++seq}`;
  insert.run(id, triggerId, status, detail, new Date().toISOString(), redemptionId);
  return id;
}

function row(id: string) {
  return db.prepare('select status, detail from automation_runs where id = ?').get(id) as { status: string; detail: string };
}

function rewardTrigger(rewardId: string) {
  return createAutomationTrigger({
    kind: 'reward', name: 'Redeem', moduleId: null, enabled: true, globalCooldownMs: 0, userCooldownMs: 0,
    config: { rewardId }, actions: [{ actionId, position: 0, enabled: true }], conditions: [],
  });
}

function recover(update?: (ref: RedemptionRef, status: RedemptionStatusUpdate) => Promise<void>) {
  return recoverLostQueuedRuns(new RuntimeState(), {
    updateRedemptionStatus: update ?? (async (ref, status) => { calls.push({ ref, status }); }),
  });
}

beforeEach(() => {
  db.exec('delete from automation_runs');
  db.exec('delete from automation_triggers');
  db.exec('delete from action_steps');
  db.exec('delete from actions');
  for (const id of ['narya-reward', 'manual-reward']) clearRewardSource(id);
  setRewardSource('narya-reward', 'narya');
  setRewardSource('manual-reward', 'manual');
  calls = [];
  const step = { type: 'send_chat' as const, enabled: true, delayMs: 0, payload: { template: 'hi', sender: 'bot' as const } };
  actionId = createAction({ name: 'Alert', description: '', enabled: true, queueId: null, steps: [step] }).id;
});

describe('runs left queued by a restart', () => {
  test('become lost, and the redeem on a Narya reward is refunded once', async () => {
    const trigger = rewardTrigger('narya-reward');
    const id = run(trigger.id, 'queued', 'redemption-1');
    const result = recover();
    expect(result.lost).toBe(1);
    // The row is lost at once; Twitch is only asked later, so boot never waits on it.
    expect(row(id)).toEqual({ status: 'lost', detail: LOST_RUN_DETAIL });
    expect(calls).toEqual([]);
    await result.settled;
    expect(calls).toEqual([{ ref: { redemptionId: 'redemption-1', rewardId: 'narya-reward' }, status: 'CANCELED' }]);
  });

  test('are lost, but a redeem on a reward Narya did not make is left alone', async () => {
    const trigger = rewardTrigger('manual-reward');
    const id = run(trigger.id, 'queued', 'redemption-2');
    const result = recover();
    await result.settled;
    expect(row(id).status).toBe('lost');
    expect(calls).toEqual([]);
  });

  test('without a redemption are lost and call nothing; rows that already ended are untouched', async () => {
    const trigger = rewardTrigger('narya-reward');
    const queued = run(trigger.id, 'queued', null);
    const played = run(trigger.id, 'played', 'redemption-old', 'Played.');
    const result = recover();
    await result.settled;
    expect(result.lost).toBe(1);
    expect(row(queued).status).toBe('lost');
    expect(row(played)).toEqual({ status: 'played', detail: 'Played.' });
    expect(calls).toEqual([]);
  });

  test('a redeem another trigger delivered is fulfilled, not refunded', async () => {
    const lostTrigger = rewardTrigger('narya-reward');
    const playedTrigger = rewardTrigger('narya-reward');
    run(lostTrigger.id, 'queued', 'redemption-3');
    run(playedTrigger.id, 'played', 'redemption-3', '');
    await recover().settled;
    expect(calls).toEqual([{ ref: { redemptionId: 'redemption-3', rewardId: 'narya-reward' }, status: 'FULFILLED' }]);
  });

  test('a redeem whose other part only timed out stays in Twitch\'s queue', async () => {
    const lostTrigger = rewardTrigger('narya-reward');
    const timedOutTrigger = rewardTrigger('narya-reward');
    run(lostTrigger.id, 'queued', 'redemption-4');
    run(timedOutTrigger.id, 'timed_out', 'redemption-4', '');
    await recover().settled;
    expect(calls).toEqual([]);
  });

  test('a redeem whose trigger was deleted is left alone (its reward is unknown)', async () => {
    const id = run('deleted-trigger', 'queued', 'redemption-5');
    await recover().settled;
    expect(row(id).status).toBe('lost');
    expect(calls).toEqual([]);
  });

  test('Twitch refusing the refund (already handled) is logged, never thrown', async () => {
    const trigger = rewardTrigger('narya-reward');
    const id = run(trigger.id, 'queued', 'redemption-6');
    const result = recover(async () => { throw new Error('Twitch did not update the redemption to CANCELED.'); });
    await expect(result.settled).resolves.toBeUndefined();
    expect(row(id).status).toBe('lost');
  });

  test('a second sweep finds nothing: one refund per redeem', async () => {
    const trigger = rewardTrigger('narya-reward');
    run(trigger.id, 'queued', 'redemption-7');
    await recover().settled;
    const again = recover();
    await again.settled;
    expect(again.lost).toBe(0);
    expect(calls.length).toBe(1);
  });
});

describe('partEndForRunRow', () => {
  test('counts a row the way the live ticket counts its part', () => {
    expect(partEndForRunRow('played')).toBe('delivered');
    expect(partEndForRunRow('partial')).toBe('delivered');
    expect(partEndForRunRow('succeeded')).toBe('delivered');
    expect(partEndForRunRow('timed_out')).toBe('unconfirmed');
    for (const status of ['lost', 'failed', 'skipped', 'removed', 'cleared', 'stopped', 'dropped'] as const) {
      expect(partEndForRunRow(status)).toBe('refund');
    }
  });
});
