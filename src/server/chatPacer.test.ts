import { describe, expect, test } from 'bun:test';
import {
  BOT_CHAT_LIMIT,
  BOT_CHAT_PRIVILEGED_LIMIT,
  botChatLimitForRole,
  ChatLineDroppedError,
  createChatPacer,
  type PacerTimers,
} from './chatPacer';

/** A hand-driven clock: timers fire only when the test advances time. */
function fakeClock() {
  let now = 0;
  let nextId = 0;
  const pending = new Map<number, { at: number; fn: () => void }>();
  const timers: PacerTimers = {
    set: (fn, ms) => {
      const id = ++nextId;
      pending.set(id, { at: now + ms, fn });
      return id;
    },
    clear: handle => { pending.delete(handle as number); },
  };
  return {
    timers,
    now: () => now,
    /** Moves time forward, firing every timer that comes due on the way, in order. */
    advance(ms: number) {
      const until = now + ms;
      for (;;) {
        const due = [...pending.entries()].filter(([, timer]) => timer.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        pending.delete(due[0]);
        now = due[1].at;
        due[1].fn();
      }
      now = until;
    },
  };
}

/** Lets resolved promises run their `.then`s. */
const flush = () => new Promise<void>(resolve => { setTimeout(resolve, 0); });

function track(promise: Promise<void>) {
  const state: { done: boolean; error: unknown } = { done: false, error: null };
  promise.then(() => { state.done = true; }, error => { state.error = error; });
  return state;
}

describe('bot chat pacer', () => {
  test('lets 18 lines through at once, delays the 19th, and drops it after 10 s', async () => {
    const clock = fakeClock();
    const logs: string[] = [];
    const pacer = createChatPacer({ now: clock.now, timers: clock.timers, log: message => logs.push(message) });

    const first = Array.from({ length: BOT_CHAT_LIMIT }, () => track(pacer.acquire()));
    await flush();
    expect(first.every(line => line.done)).toBe(true);

    const nineteenth = track(pacer.acquire('a bot line ("hello")'));
    await flush();
    expect(nineteenth.done).toBe(false);
    expect(nineteenth.error).toBeNull();
    expect(pacer.waiting()).toBe(1);

    clock.advance(9_999);
    await flush();
    expect(nineteenth.done).toBe(false);
    expect(nineteenth.error).toBeNull();

    clock.advance(1);
    await flush();
    expect(nineteenth.done).toBe(false);
    expect(nineteenth.error).toBeInstanceOf(ChatLineDroppedError);
    expect((nineteenth.error as Error).message).toContain('waited 10 s');
    expect(pacer.waiting()).toBe(0);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain('dropped a bot line ("hello")');
  });

  test('a delayed line goes as soon as a slot comes back within 10 s', async () => {
    const clock = fakeClock();
    const pacer = createChatPacer({ now: clock.now, timers: clock.timers, log: () => {} });
    for (let i = 0; i < BOT_CHAT_LIMIT; i++) {
      void pacer.acquire();
      clock.advance(1_000); // 18 lines spread over the first 18 s
    }
    // t = 25 s: the window is still full. The oldest token comes back at t = 30 s.
    clock.advance(7_000);
    const late = track(pacer.acquire());
    clock.advance(4_999);
    await flush();
    expect(late.done).toBe(false);
    expect(late.error).toBeNull();
    clock.advance(1); // t = 30 s, 5 s after it asked
    await flush();
    expect(late.done).toBe(true);
    expect(late.error).toBeNull();
  });

  test('never lets more than 18 lines into any 30 s window', async () => {
    const clock = fakeClock();
    const sentAt: number[] = [];
    const pacer = createChatPacer({ now: clock.now, timers: clock.timers, log: () => {} });
    // A steady flood: one line every 500 ms for two minutes. Time moves in 50 ms steps so
    // each send is recorded within 50 ms of when the pacer let it go.
    const step = 50;
    for (let t = 0; t < 120_000; t += step) {
      if (t % 500 === 0) void pacer.acquire().then(() => { sentAt.push(clock.now()); }, () => {});
      await Promise.resolve();
      await Promise.resolve();
      clock.advance(step);
    }
    for (const start of sentAt) {
      expect(sentAt.filter(at => at >= start && at < start + 30_000 - step).length).toBeLessThanOrEqual(BOT_CHAT_LIMIT);
    }
    // ...while still sending about as fast as it may: 18 per 30 s over two minutes.
    expect(sentAt.length).toBeGreaterThanOrEqual(BOT_CHAT_LIMIT * 4);
  });

  test('lines wait their turn, oldest first, and the one that would wait past 10 s is dropped', async () => {
    const clock = fakeClock();
    const order: string[] = [];
    const pacer = createChatPacer({ limit: () => 1, windowMs: 4_000, now: clock.now, timers: clock.timers, log: () => {} });
    for (const name of ['a', 'b', 'c', 'd']) {
      void pacer.acquire().then(() => order.push(`${name}@${clock.now()}`), () => order.push(`${name} dropped@${clock.now()}`));
      await flush();
    }
    for (let i = 0; i < 30; i++) {
      clock.advance(1_000);
      await flush();
    }
    expect(order).toEqual(['a@0', 'b@4000', 'c@8000', 'd dropped@10000']);
  });

  test('a mod, VIP or broadcaster bot gets 90; anyone else, or an unknown role, gets 18', () => {
    expect(botChatLimitForRole('moderator')).toBe(BOT_CHAT_PRIVILEGED_LIMIT);
    expect(botChatLimitForRole('vip')).toBe(BOT_CHAT_PRIVILEGED_LIMIT);
    expect(botChatLimitForRole('broadcaster')).toBe(BOT_CHAT_PRIVILEGED_LIMIT);
    expect(botChatLimitForRole('subscriber')).toBe(BOT_CHAT_LIMIT);
    expect(botChatLimitForRole('regular')).toBe(BOT_CHAT_LIMIT);
    expect(botChatLimitForRole(null)).toBe(BOT_CHAT_LIMIT);
    expect(BOT_CHAT_LIMIT).toBe(18);
    expect(BOT_CHAT_PRIVILEGED_LIMIT).toBe(90);
  });

  test('a raised limit lets waiting lines go at once', async () => {
    const clock = fakeClock();
    let limit = 18;
    const pacer = createChatPacer({ limit: () => limit, now: clock.now, timers: clock.timers, log: () => {} });
    for (let i = 0; i < 18; i++) void pacer.acquire();
    const waiting = track(pacer.acquire());
    await flush();
    expect(waiting.done).toBe(false);
    limit = 90;
    pacer.refresh();
    await flush();
    expect(waiting.done).toBe(true);
  });
});
