/**
 * Ack ids for playback-queue items, shared by the server (which mints them) and the
 * overlays (which report them and obey `playback:stop`).
 *
 * An item id is a random UUID from the engine. A queued Action puts several things on
 * the overlays (an alert's banner and its sound), and each is a *part* with its own ack
 * id, `<itemId>-p<n>` (queueParts.ts). An item with one part (a `!tts` line) carries
 * `<itemId>-p1` the same way; an overlay never needs to know which it was handed.
 */

/** The ack id of an item's `part`th overlay output (1-based). */
export function queuePartId(itemId: string, part: number): string {
  return `${itemId}-p${part}`;
}

/**
 * True when `queueItemId` (what an overlay was handed) is `itemId` itself or one of its
 * parts. A UUID never contains "-p", so one item's parts can never match another item.
 */
export function belongsToQueueItem(queueItemId: string | undefined | null, itemId: string): boolean {
  if (!queueItemId || !itemId) return false;
  return queueItemId === itemId || queueItemId.startsWith(`${itemId}-p`);
}
