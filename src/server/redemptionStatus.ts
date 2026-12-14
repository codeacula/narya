import type { ActionRunStatus, PlaybackQueueOutcome, PlaybackQueueRedemption } from '../shared/api';

/**
 * Channel-point redemptions follow what happened to them (Code's rule, 2026-12).
 *
 * A reward with "skip the request queue" off leaves every redemption UNFULFILLED in
 * Twitch's reward request queue until something marks it. Narya marks its own:
 *
 *  - it played → FULFILLED
 *  - it was skipped, removed, cleared, failed, or skipped before it was ever queued (its
 *    asset is disabled, say) → CANCELED, which gives the viewer the points back
 *  - an Action with no queue → FULFILLED when it ran, CANCELED when it failed or did
 *    nothing
 *  - it timed out (no overlay reported it) → left UNFULFILLED, and the queue item says
 *    "not confirmed — left in Twitch's queue", so the operator decides (Hermes's call:
 *    a timeout means "nobody confirmed it", not "it did not play")
 *  - Stop all → nothing: the item is held and will play, and settles then
 *
 * Only for rewards Narya created (reward_provenance: 'narya' or a registered app; not
 * 'manual' or unknown), because Twitch lets only the app that created a reward update its
 * redemptions; and only while Twitch has it UNFULFILLED. A redemption that fires several
 * Actions (or several triggers) is decided once, when every part has ended: anything
 * delivered fulfills it; otherwise a timed-out part leaves it; otherwise it is refunded.
 * A redemption that ran nothing at all (no trigger, every trigger gated) is left alone.
 *
 * A failed status update never touches playback: it is logged and shown on the item.
 */

export type RedemptionRef = { redemptionId: string; rewardId: string };

/** What Twitch is asked to set (Helix Update Redemption Status). */
export type RedemptionStatusUpdate = 'FULFILLED' | 'CANCELED';

/** How one part of a redemption (one Action's run or queued item) ended. */
export type RedemptionPartEnd = 'delivered' | 'refund' | 'unconfirmed';

export function partEndForOutcome(outcome: PlaybackQueueOutcome): RedemptionPartEnd {
  // `partial`: one part failed but another reached the viewer, so it was delivered.
  if (outcome === 'played' || outcome === 'partial') return 'delivered';
  if (outcome === 'timed_out') return 'unconfirmed';
  // skipped, removed, cleared, failed, and stopped (its queue was deleted): it never played.
  return 'refund';
}

/** An Action that ran at once: something went out (succeeded/partial), or nothing did. */
export function partEndForRun(status: ActionRunStatus): RedemptionPartEnd {
  return status === 'succeeded' || status === 'partial' ? 'delivered' : 'refund';
}

export type RedemptionPort = {
  /** Twitch lets only the app that created a reward change its redemptions. */
  manages(rewardId: string): boolean;
  /** Helix PATCH …/custom_rewards/redemptions. Rejects on failure. */
  update(ref: RedemptionRef, status: RedemptionStatusUpdate): Promise<void>;
  /** Shows what happened on the redemption's queue items. */
  mark?(itemIds: string[], redemption: PlaybackQueueRedemption): void;
  log?(message: string, error?: unknown): void;
};

export type RedemptionPart = {
  /** The part ended. Only the first call counts. */
  end(end: RedemptionPartEnd): void;
  /** The part is (now) this queue item: a Stop all requeue gives it a new id. */
  item(itemId: string): void;
  /** It does not count after all (an override that skipped and fell back). */
  discard(): void;
};

export type RedemptionTicket = {
  /** What a queued item shows until the redemption is decided. */
  readonly view: PlaybackQueueRedemption;
  /** Narya may (and will) set its status. */
  readonly managed: boolean;
  part(): RedemptionPart;
  /** Every part has been added. Once each has ended, the status is decided. */
  close(): void;
  /** Settles once the decision (and its Twitch call, if any) is done. For tests. */
  readonly settled: Promise<void>;
};

const UNCONFIRMED_DETAIL = "Not confirmed — left in Twitch's queue.";

function errorText(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return typeof error === 'string' && error ? error : 'Twitch did not answer.';
}

/**
 * One redemption's ticket. `twitchStatus` is EventSub's `event.status`: a reward that
 * skips the request queue arrives `fulfilled` already, and Twitch refuses to change it.
 */
export function openRedemption(
  ref: RedemptionRef,
  twitchStatus: string | null | undefined,
  port: RedemptionPort,
): RedemptionTicket {
  const log = port.log ?? ((message: string, error?: unknown) => { console.error(message, error ?? ''); });
  const alreadyDone = twitchStatus === 'fulfilled' || twitchStatus === 'canceled';
  let owned = false;
  try {
    owned = port.manages(ref.rewardId);
  } catch (error) {
    log(`Redemptions: could not tell who owns reward ${ref.rewardId}:`, error);
  }
  const managed = owned && !alreadyDone;
  const view: PlaybackQueueRedemption = managed
    ? { id: ref.redemptionId, status: 'pending', detail: null }
    : {
      id: ref.redemptionId,
      status: 'untouched',
      detail: alreadyDone
        ? 'Twitch had already marked it (the reward skips the request queue).'
        : 'Not a reward Narya created, so Twitch lets only its own app mark it.',
    };

  type Part = { ended: RedemptionPartEnd | null; discarded: boolean; itemId: string | null };
  const parts: Part[] = [];
  let closed = false;
  let decided = false;
  let resolveSettled: () => void = () => {};
  const settled = new Promise<void>(resolve => { resolveSettled = resolve; });

  const itemIds = () => parts.flatMap(part => (!part.discarded && part.itemId ? [part.itemId] : []));
  const mark = (redemption: PlaybackQueueRedemption) => {
    const ids = itemIds();
    if (ids.length === 0 || !port.mark) return;
    try {
      port.mark(ids, redemption);
    } catch (error) {
      log('Redemptions: could not show the status on the queue item:', error);
    }
  };

  function decide() {
    if (decided || !closed) return;
    const live = parts.filter(part => !part.discarded);
    if (live.some(part => part.ended === null)) return;
    decided = true;
    // Nothing ran for it (no trigger, all gated), or not Narya's to mark: leave it.
    if (!managed || live.length === 0) {
      resolveSettled();
      return;
    }
    const ends = live.map(part => part.ended!);
    if (!ends.includes('delivered') && ends.includes('unconfirmed')) {
      mark({ id: ref.redemptionId, status: 'unconfirmed', detail: UNCONFIRMED_DETAIL });
      resolveSettled();
      return;
    }
    const status: RedemptionStatusUpdate = ends.includes('delivered') ? 'FULFILLED' : 'CANCELED';
    let call: Promise<void>;
    try {
      call = Promise.resolve(port.update(ref, status));
    } catch (error) {
      call = Promise.reject(error);
    }
    call.then(
      () => {
        mark({ id: ref.redemptionId, status: status === 'FULFILLED' ? 'fulfilled' : 'refunded', detail: null });
      },
      (error: unknown) => {
        const what = status === 'FULFILLED' ? 'mark it fulfilled' : 'refund it';
        log(`Redemptions: could not ${what} on Twitch (redemption ${ref.redemptionId}):`, error);
        mark({ id: ref.redemptionId, status: 'error', detail: `Could not ${what} on Twitch: ${errorText(error)}` });
      },
    ).finally(resolveSettled);
  }

  return {
    view,
    managed,
    part() {
      const part: Part = { ended: null, discarded: false, itemId: null };
      parts.push(part);
      return {
        end(end) {
          if (part.ended !== null) return;
          part.ended = end;
          decide();
        },
        item(itemId) {
          part.itemId = itemId;
        },
        discard() {
          part.discarded = true;
          decide();
        },
      };
    },
    close() {
      closed = true;
      decide();
    },
    settled,
  };
}
