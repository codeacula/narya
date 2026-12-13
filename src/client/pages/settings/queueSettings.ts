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
