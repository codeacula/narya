import { queuePartId } from '../shared/queueIds';

/**
 * The parts of one playback-queue item.
 *
 * A queued Action is one item, but it can put several things on the overlays: a sub
 * alert's banner goes to /overlay/text and its sound to /overlay/clips. Each of those
 * is a *part* with its own ack id (`<itemId>-p<n>`), carried as `queueItemId` on the
 * broadcast. The item finishes when every part has been reported done AND every step
 * has been dispatched (a delayed sound has not gone out yet while the banner is up).
 *
 * A part that never reaches an overlay (TTS turned off, the engine failed, the text
 * rendered empty) is settled here by the server (`settle`), so it cannot hold the queue
 * until the timeout. Only an overlay's ack (`ack`) counts as the part reaching the
 * viewer: an item with one acked part was delivered, even if another part failed, which
 * is what fulfils its redeem instead of refunding it (`onDelivered`).
 * Acks are idempotent: a second page (or a replayed ack) for a part already reported is
 * a no-op, so it cannot count toward another part.
 */
export type QueueParts = {
  /** Opens an item with `count` overlay parts and returns their ack ids, in order. */
  open(itemId: string, count: number): string[];
  /** An overlay reported the part done: it reached the viewer. True when the id was a live part. */
  ack(partId: string): boolean;
  /** The server ended a part that never reached an overlay. True when the id was a live part. */
  settle(partId: string): boolean;
  /** Every step of the item has been dispatched. */
  dispatched(itemId: string): void;
  /** The item was cut short (skip, Stop all): drop it without finishing it. */
  forget(itemId: string): void;
  /** Drops items that are no longer playing (ended by timeout, say). */
  retain(playingItemIds: ReadonlySet<string>): void;
  /** Open items, for tests and diagnostics. */
  size(): number;
};

type Open = { pending: Set<string>; dispatched: boolean };

export function createQueueParts(
  finish: (itemId: string) => void,
  onDelivered: (itemId: string) => void = () => {},
): QueueParts {
  const items = new Map<string, Open>();
  const owners = new Map<string, string>();

  function drop(itemId: string) {
    const entry = items.get(itemId);
    if (!entry) return;
    for (const partId of entry.pending) owners.delete(partId);
    items.delete(itemId);
  }

  function settleIfDone(itemId: string) {
    const entry = items.get(itemId);
    if (!entry || !entry.dispatched || entry.pending.size > 0) return;
    drop(itemId);
    finish(itemId);
  }

  function end(partId: string, delivered: boolean): boolean {
    const itemId = owners.get(partId);
    if (!itemId) return false;
    owners.delete(partId);
    items.get(itemId)?.pending.delete(partId);
    // Before the item can finish on this very part, so its outcome already knows.
    if (delivered) onDelivered(itemId);
    settleIfDone(itemId);
    return true;
  }

  return {
    open(itemId, count) {
      drop(itemId);
      const ids = Array.from({ length: Math.max(0, count) }, (_, index) => queuePartId(itemId, index + 1));
      items.set(itemId, { pending: new Set(ids), dispatched: false });
      for (const id of ids) owners.set(id, itemId);
      return ids;
    },

    ack: partId => end(partId, true),

    settle: partId => end(partId, false),

    dispatched(itemId) {
      const entry = items.get(itemId);
      if (!entry) return;
      entry.dispatched = true;
      settleIfDone(itemId);
    },

    forget: drop,

    retain(playing) {
      for (const itemId of [...items.keys()]) {
        if (!playing.has(itemId)) drop(itemId);
      }
    },

    size: () => items.size,
  };
}
