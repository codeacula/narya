import { describe, expect, test } from 'bun:test';
import { ACK_RETRY_DELAYS_MS, createQueueAcker, createRecentIds } from './queueAck';
import { ApiError } from './services/dashboard';

const flush = () => new Promise(resolve => { setTimeout(resolve, 0); });

function setup(send: (id: string) => Promise<void>) {
  const waits: number[] = [];
  const logged: string[] = [];
  const acker = createQueueAcker({
    send,
    wait: async ms => { waits.push(ms); },
    log: message => { logged.push(message); },
  });
  return { acker, waits, logged };
}

describe('queue acks', () => {
  test('a part is reported once per page, however many completions fire', async () => {
    const sent: string[] = [];
    const { acker } = setup(async id => { sent.push(id); });
    expect(acker.ack('item-p1')).toBe(true);
    expect(acker.ack('item-p1')).toBe(false);
    expect(acker.ack('item-p2')).toBe(true);
    await flush();
    expect(sent).toEqual(['item-p1', 'item-p2']);
  });

  test('no id (a tablet pad, a Settings test) reports nothing', async () => {
    const sent: string[] = [];
    const { acker } = setup(async id => { sent.push(id); });
    expect(acker.ack(undefined)).toBe(false);
    expect(acker.ack('')).toBe(false);
    await flush();
    expect(sent).toEqual([]);
  });

  test('a network failure is retried, then left to the queue timeout', async () => {
    let attempts = 0;
    const { acker, waits, logged } = setup(async () => { attempts++; throw new TypeError('Failed to fetch'); });
    acker.ack('item-p1');
    await flush();
    expect(attempts).toBe(ACK_RETRY_DELAYS_MS.length + 1);
    expect(waits).toEqual(ACK_RETRY_DELAYS_MS);
    expect(logged).toHaveLength(1);
  });

  test('a retry that gets through stops retrying', async () => {
    let attempts = 0;
    const { acker, logged } = setup(async () => { if (++attempts === 1) throw new TypeError('Failed to fetch'); });
    acker.ack('item-p1');
    await flush();
    expect(attempts).toBe(2);
    expect(logged).toEqual([]);
  });

  test('a 4xx is not retried', async () => {
    let attempts = 0;
    const { acker, waits } = setup(async () => { attempts++; throw new ApiError('itemId must be an item id.', 400); });
    acker.ack('item-p1');
    await flush();
    expect(attempts).toBe(1);
    expect(waits).toEqual([]);
  });
});

describe('createRecentIds', () => {
  test('remembers up to its limit, forgetting the oldest first', () => {
    const recent = createRecentIds(2);
    expect(recent.add('a')).toBe(true);
    expect(recent.add('a')).toBe(false);
    recent.add('b');
    recent.add('c');
    expect(recent.has('a')).toBe(false);
    expect(recent.has('b')).toBe(true);
    expect(recent.has('c')).toBe(true);
  });
});
