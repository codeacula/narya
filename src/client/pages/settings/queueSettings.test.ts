import { describe, expect, test } from 'bun:test';
import { actionsByQueue, maxWaitingField, maxWaitingNote, moveQueueId, parseMaxWaitingField } from './queueSettings';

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

describe('max waiting field', () => {
  test('shows the number, or empty for no limit', () => {
    expect(maxWaitingField(15)).toBe('15');
    expect(maxWaitingField(null)).toBe('');
  });

  test('empty is no limit; a whole number from 1 to the limit is taken; anything else is refused', () => {
    expect(parseMaxWaitingField('', 500)).toEqual({ ok: true, value: null });
    expect(parseMaxWaitingField('  ', 500)).toEqual({ ok: true, value: null });
    expect(parseMaxWaitingField(' 15 ', 500)).toEqual({ ok: true, value: 15 });
    expect(parseMaxWaitingField('500', 500)).toEqual({ ok: true, value: 500 });
    for (const bad of ['0', '-3', '2.5', '501', 'ten', '1e2']) {
      expect(parseMaxWaitingField(bad, 500)).toEqual({ ok: false, error: 'Max waiting is a whole number from 1 to 500, or empty for no limit.' });
    }
  });

  test('says what the cap does', () => {
    expect(maxWaitingNote(10)).toBe('Holds at most 10 waiting; one more is dropped, and a redeem is refunded.');
    expect(maxWaitingNote(null)).toBe('No limit: everything that arrives waits its turn.');
  });
});
