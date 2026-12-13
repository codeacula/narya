import { ApiError, reportQueueItemFinished } from './services/dashboard';

/**
 * The overlays' half of the playback queues: reporting that what a queue handed them has
 * ended, so the queue can move on (POST /api/overlay/queue-finished, the overlay
 * token's one write).
 *
 * Each overlay page (`/overlay/clips`, `/overlay/text`, `/overlay/sounds`) receives only
 * its own kind of output, so a part is only ever acked by the page that played it. One
 * OBS browser source nested in many scenes is still one page, and this acker reports
 * each id at most once per page however many completion events fire (a failing file
 * can both reject play() and fire `error`). Two separate sources on the same URL would
 * each ack; the server treats the second as a no-op.
 */

/** A bounded memory of ids, oldest forgotten first. */
export function createRecentIds(limit: number) {
  const ids = new Set<string>();
  return {
    has: (id: string) => ids.has(id),
    /** Remembers `id`; false when it was already remembered. */
    add(id: string): boolean {
      if (ids.has(id)) return false;
      ids.add(id);
      if (ids.size > limit) {
        const oldest = ids.values().next().value;
        if (oldest !== undefined) ids.delete(oldest);
      }
      return true;
    },
  };
}

/** Waits between attempts; the queue's own timeout is the last resort. */
export const ACK_RETRY_DELAYS_MS = [1_000, 3_000];

export type QueueAckerDeps = {
  send: (queueItemId: string) => Promise<void>;
  wait?: (ms: number) => Promise<void>;
  log?: (message: string, error: unknown) => void;
};

export function createQueueAcker({
  send,
  wait = ms => new Promise(resolve => { setTimeout(resolve, ms); }),
  log = (message, error) => { console.error(message, error); },
}: QueueAckerDeps) {
  const acked = createRecentIds(500);

  async function deliver(queueItemId: string) {
    for (let attempt = 0; ; attempt++) {
      try {
        await send(queueItemId);
        return;
      } catch (error) {
        // A 4xx will not get better by asking again (a malformed id, a revoked token).
        const permanent = error instanceof ApiError && error.status >= 400 && error.status < 500;
        const delay = ACK_RETRY_DELAYS_MS[attempt];
        if (permanent || delay === undefined) {
          log(`Queue: could not report ${queueItemId} finished; the queue will move on at its timeout.`, error);
          return;
        }
        await wait(delay);
      }
    }
  }

  return {
    /**
     * Reports `queueItemId` finished, once. No id (a tablet pad, a Settings test, an
     * Action with no queue) is not from a queue and reports nothing. Returns whether a
     * report was sent.
     */
    ack(queueItemId: string | undefined | null): boolean {
      if (!queueItemId || !acked.add(queueItemId)) return false;
      void deliver(queueItemId);
      return true;
    },
  };
}

/** This page's acker: every player on the page reports through it. */
export const queueAcker = createQueueAcker({ send: reportQueueItemFinished });
