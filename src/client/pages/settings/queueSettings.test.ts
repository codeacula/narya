import { describe, expect, test } from 'bun:test';
import { actionsByQueue, moveQueueId } from './queueSettings';

describe('actionsByQueue', () => {
  test('groups Action names by queue, A to Z, and leaves out Actions with no queue', () => {
    expect(actionsByQueue([
      { name: 'Sub alert', queueId: 'alerts' },
      { name: 'quack', queueId: 'media' },
      { name: 'Play: dinosaur', queueId: 'media' },
      { name: 'Lurk reply', queueId: null },
    ])).toEqual({ alerts: ['Sub alert'], media: ['Play: dinosaur', 'quack'] });
  });
});

describe('moveQueueId', () => {
  const ids = ['alerts', 'media', 'tts'];
  test('swaps a queue with its neighbour', () => {
    expect(moveQueueId(ids, 'tts', -1)).toEqual(['alerts', 'tts', 'media']);
    expect(moveQueueId(ids, 'alerts', 1)).toEqual(['media', 'alerts', 'tts']);
  });
  test('leaves the order alone at an edge or for an unknown id, and never mutates its input', () => {
    expect(moveQueueId(ids, 'alerts', -1)).toEqual(ids);
    expect(moveQueueId(ids, 'tts', 1)).toEqual(ids);
    expect(moveQueueId(ids, 'nope', 1)).toEqual(ids);
    expect(ids).toEqual(['alerts', 'media', 'tts']);
  });
});
