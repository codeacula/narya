import { describe, expect, test } from 'bun:test';
import { createQueueParts } from './queueParts';

describe('queue parts', () => {
  function setup() {
    const finished: string[] = [];
    return { finished, parts: createQueueParts(itemId => { finished.push(itemId); }) };
  }

  test('an item finishes once every part is acked and every step dispatched, in either order', () => {
    const { finished, parts } = setup();
    const [banner, sound] = parts.open('item-a', 2);
    expect([banner, sound]).toEqual(['item-a-p1', 'item-a-p2']);

    expect(parts.ack(banner!)).toBe(true);
    parts.dispatched('item-a');
    expect(finished).toEqual([]);
    expect(parts.ack(sound!)).toBe(true);
    expect(finished).toEqual(['item-a']);
    expect(parts.size()).toBe(0);

    const [only] = parts.open('item-b', 1);
    parts.ack(only!);
    expect(finished).toEqual(['item-a']);
    parts.dispatched('item-b');
    expect(finished).toEqual(['item-a', 'item-b']);
  });

  test('an item with no overlay parts finishes when its steps are dispatched', () => {
    const { finished, parts } = setup();
    expect(parts.open('item-a', 0)).toEqual([]);
    parts.dispatched('item-a');
    expect(finished).toEqual(['item-a']);
  });

  // The same browser source can sit in several scenes, and a second page may report too.
  test('a repeated ack is a no-op and never counts toward another part', () => {
    const { finished, parts } = setup();
    const [banner] = parts.open('item-a', 2);
    parts.dispatched('item-a');
    parts.ack(banner!);
    expect(parts.ack(banner!)).toBe(false);
    expect(finished).toEqual([]);
  });

  test('unknown ids are not parts, so the route treats them as whole-item ids', () => {
    const { parts } = setup();
    parts.open('item-a', 1);
    expect(parts.ack('item-a')).toBe(false);
    expect(parts.ack('never-issued-p1')).toBe(false);
  });

  test('a forgotten (cut) item never finishes, and its parts stop counting', () => {
    const { finished, parts } = setup();
    const [banner] = parts.open('item-a', 1);
    parts.forget('item-a');
    expect(parts.ack(banner!)).toBe(false);
    parts.dispatched('item-a');
    expect(finished).toEqual([]);
  });

  test('retain drops items that are no longer playing (timed out)', () => {
    const { parts } = setup();
    parts.open('item-a', 1);
    parts.open('item-b', 1);
    parts.retain(new Set(['item-b']));
    expect(parts.size()).toBe(1);
    expect(parts.ack('item-a-p1')).toBe(false);
    expect(parts.ack('item-b-p1')).toBe(true);
  });

  test("an overlay's ack marks the item delivered before it can finish; a server-side settle never does", () => {
    const events: string[] = [];
    const parts = createQueueParts(itemId => { events.push(`finish ${itemId}`); }, itemId => { events.push(`delivered ${itemId}`); });
    const [banner, speech] = parts.open('item-a', 2);
    parts.dispatched('item-a');
    // Speech was off: the server ends that part. Nothing reached the viewer from it.
    expect(parts.settle(speech!)).toBe(true);
    expect(events).toEqual([]);
    // The banner's overlay reports it: delivered, then (last part) finished.
    expect(parts.ack(banner!)).toBe(true);
    expect(events).toEqual(['delivered item-a', 'finish item-a']);
    // Settled and acked parts are both spent.
    expect(parts.settle(speech!)).toBe(false);
    expect(parts.ack(banner!)).toBe(false);

    const [only] = parts.open('item-b', 1);
    parts.dispatched('item-b');
    parts.settle(only!);
    expect(events).toEqual(['delivered item-a', 'finish item-a', 'finish item-b']);
  });
});
