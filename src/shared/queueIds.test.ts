import { describe, expect, test } from 'bun:test';
import { belongsToQueueItem, queuePartId } from './queueIds';

const ITEM = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const OTHER = '7c9e6679-7425-40de-944b-e07fc1f90ae8';

describe('queue ack ids', () => {
  test('a part id is the item id plus -p<n>', () => {
    expect(queuePartId(ITEM, 2)).toBe(`${ITEM}-p2`);
  });

  test('an item matches itself and its own parts', () => {
    expect(belongsToQueueItem(ITEM, ITEM)).toBe(true);
    expect(belongsToQueueItem(queuePartId(ITEM, 1), ITEM)).toBe(true);
    expect(belongsToQueueItem(queuePartId(ITEM, 12), ITEM)).toBe(true);
  });

  // A stop for one item must never cut another item's output.
  test('another item, or nothing, never matches', () => {
    expect(belongsToQueueItem(queuePartId(OTHER, 1), ITEM)).toBe(false);
    expect(belongsToQueueItem(OTHER, ITEM)).toBe(false);
    expect(belongsToQueueItem('item-10-p1', 'item-1')).toBe(false);
    expect(belongsToQueueItem(undefined, ITEM)).toBe(false);
    expect(belongsToQueueItem(ITEM, '')).toBe(false);
  });
});
