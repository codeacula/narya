/** React-free helpers for the Queues settings page (QueuesPage.tsx). */

/** Which Actions (by name, A to Z) send their runs through each queue, by queue id. */
export function actionsByQueue(actions: ReadonlyArray<{ name: string; queueId: string | null }>): Record<string, string[]> {
  const byQueue: Record<string, string[]> = {};
  for (const action of actions) {
    if (!action.queueId) continue;
    (byQueue[action.queueId] ??= []).push(action.name);
  }
  for (const names of Object.values(byQueue)) names.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
  return byQueue;
}

/** The queue order with one queue moved up (-1) or down (+1); unchanged at an edge. */
export function moveQueueId(ids: ReadonlyArray<string>, id: string, delta: -1 | 1): string[] {
  const order = [...ids];
  const from = order.indexOf(id);
  const to = from + delta;
  if (from < 0 || to < 0 || to >= order.length) return order;
  [order[from], order[to]] = [order[to]!, order[from]!];
  return order;
}

/** The max waiting as the field shows it: the number, or empty for no limit. */
export function maxWaitingField(maxWaiting: number | null): string {
  return maxWaiting === null ? '' : String(maxWaiting);
}

/**
 * What a max-waiting field asks for: empty is no limit, otherwise a whole number from 1
 * to `limit` (the server checks again and stays the authority).
 */
export function parseMaxWaitingField(text: string, limit: number): { ok: true; value: number | null } | { ok: false; error: string } {
  const trimmed = text.trim();
  if (trimmed === '') return { ok: true, value: null };
  const value = Number(trimmed);
  if (!/^\d+$/.test(trimmed) || !Number.isInteger(value) || value < 1 || value > limit) {
    return { ok: false, error: `Max waiting is a whole number from 1 to ${limit}, or empty for no limit.` };
  }
  return { ok: true, value };
}

/** "Holds at most 15 waiting; one more is dropped (a redeem is refunded)." / "No limit." */
export function maxWaitingNote(maxWaiting: number | null): string {
  if (maxWaiting === null) return 'No limit: everything that arrives waits its turn.';
  return `Holds at most ${maxWaiting} waiting; one more is dropped, and a redeem is refunded.`;
}
