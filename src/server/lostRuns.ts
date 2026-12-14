import type { AutomationRunStatus } from '../shared/api';
import { db } from './db';
import { openRedemption, type RedemptionPartEnd, type RedemptionPort } from './redemptionStatus';

/**
 * Restart orphans (C4). Waiting and held queue items live in memory only, so a restart
 * forgets them. Their run rows would say `queued` forever, and a channel-point redeem
 * they served would sit UNFULFILLED in Twitch's request queue: its ticket was never
 * decided, because a ticket waits for every part.
 *
 * Once per boot, before anything can enqueue: every `queued` run row becomes `lost`
 * (synchronously; a local write). Then, in the background and never awaited by boot,
 * each redemption those rows served is decided the way the live ticket would have been
 * (redemptionStatus.ts), with the lost part counted as "not delivered": a refund unless
 * another of its parts was delivered (FULFILLED) or only timed out (left alone). Only
 * Narya's own rewards are touched (the port's `manages`). Twitch refuses to change a
 * redemption that is no longer UNFULFILLED (the operator already handled it), which is
 * just logged.
 */

export const LOST_RUN_DETAIL = 'Lost: Narya restarted before it played.';

type QueuedRow = { id: string; redemptionId: string | null };
type RedemptionRow = { status: AutomationRunStatus; configJson: string | null };

const selectQueued = db.prepare("select id, redemption_id as redemptionId from automation_runs where status = 'queued'");
const markLost = db.prepare("update automation_runs set status = 'lost', detail = ? where id = ?");
const selectRedemptionRuns = db.prepare(`
  select r.status as status, t.config_json as configJson
  from automation_runs r left join automation_triggers t on t.id = r.trigger_id
  where r.redemption_id = ?
`);

/** How one run row (one part of a redemption) ended, as the live ticket would count it. */
export function partEndForRunRow(status: AutomationRunStatus): RedemptionPartEnd {
  if (status === 'played' || status === 'partial' || status === 'succeeded') return 'delivered';
  if (status === 'timed_out') return 'unconfirmed';
  // lost, failed, skipped, removed, cleared, stopped, dropped: it never reached the viewer.
  return 'refund';
}

function rewardIdFrom(configJson: string | null): string | null {
  if (!configJson) return null;
  try {
    const config = JSON.parse(configJson) as { rewardId?: unknown };
    return typeof config.rewardId === 'string' && config.rewardId.trim() ? config.rewardId.trim() : null;
  } catch {
    return null;
  }
}

export type LostRunsResult = {
  /** How many `queued` rows became `lost`. */
  lost: number;
  /** Settles once every redemption has been decided (and its Twitch call made). For tests. */
  settled: Promise<void>;
};

export function recoverLostRuns(port: RedemptionPort): LostRunsResult {
  const log = port.log ?? ((message: string, error?: unknown) => { console.error(message, error ?? ''); });
  let rows: QueuedRow[];
  try {
    rows = selectQueued.all() as QueuedRow[];
    db.transaction(() => {
      for (const row of rows) markLost.run(LOST_RUN_DETAIL, row.id);
    })();
  } catch (error) {
    log('Startup: could not mark leftover queued runs as lost:', error);
    return { lost: 0, settled: Promise.resolve() };
  }
  if (rows.length > 0) console.log(`Automation: ${rows.length} queued run(s) were lost to the restart.`);

  const redemptionIds = [...new Set(rows.flatMap(row => (row.redemptionId ? [row.redemptionId] : [])))];
  // A microtask later: boot never waits on (or fails because of) Twitch.
  const settled = Promise.resolve().then(async () => {
    const pending: Promise<void>[] = [];
    for (const redemptionId of redemptionIds) {
      try {
        const runs = selectRedemptionRuns.all(redemptionId) as RedemptionRow[];
        const rewardId = runs.map(run => rewardIdFrom(run.configJson)).find(id => id !== null) ?? null;
        if (!rewardId) {
          log(`Redemptions: redemption ${redemptionId} was lost to a restart, but its reward is unknown (trigger deleted?); left in Twitch's queue.`);
          continue;
        }
        const ticket = openRedemption({ redemptionId, rewardId }, null, { ...port, log });
        for (const run of runs) ticket.part().end(partEndForRunRow(run.status));
        ticket.close();
        pending.push(ticket.settled);
      } catch (error) {
        log(`Redemptions: could not settle lost redemption ${redemptionId}:`, error);
      }
    }
    await Promise.all(pending);
  });
  return { lost: rows.length, settled };
}
