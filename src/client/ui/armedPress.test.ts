import { describe, expect, test } from 'bun:test';
import {
  ARM_CONFIRM_DELAY_MS,
  ARM_LAPSE_MS,
  HOLD_TO_CONFIRM_MS,
  createArmedPress,
  createHoldPress,
  type Scheduler,
} from './armedPress';

/** A hand-cranked clock: timers run only when the test advances time past them. */
function fakeScheduler() {
  let now = 1_000_000;
  let nextId = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const scheduler: Scheduler = {
    now: () => now,
    setTimeout: (fn, ms) => {
      const id = nextId++;
      timers.set(id, { at: now + ms, fn });
      return id;
    },
    clearTimeout: handle => { timers.delete(handle as number); },
  };
  const advance = (ms: number) => {
    const target = now + ms;
    for (;;) {
      const due = [...timers.entries()].filter(([, t]) => t.at <= target).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      timers.delete(due[0]);
      now = due[1].at;
      due[1].fn();
    }
    now = target;
  };
  return { scheduler, advance, pending: () => timers.size };
}

function armed() {
  const clock = fakeScheduler();
  const fired: number[] = [];
  const changes: boolean[] = [];
  const press = createArmedPress({
    onConfirm: () => fired.push(clock.scheduler.now()),
    onArmedChange: value => changes.push(value),
    scheduler: clock.scheduler,
  });
  return { clock, fired, changes, press };
}

describe('createArmedPress (Ban, 3m ads)', () => {
  test('the first press only arms', () => {
    const { press, fired, changes } = armed();
    expect(press.press(1)).toBe('armed');
    expect(press.isArmed()).toBe(true);
    expect(changes).toEqual([true]);
    expect(fired).toEqual([]);
  });

  test('a fast second press does nothing: a double-click cannot confirm', () => {
    const { press, fired, clock } = armed();
    press.press(1);
    clock.advance(120);
    // A real double-click: the second click carries detail 2.
    expect(press.press(2)).toBe('ignored');
    // Two separate fast clicks (detail 1 each) are ignored too.
    clock.advance(200);
    expect(press.press(1)).toBe('ignored');
    expect(fired).toEqual([]);
    expect(press.isArmed()).toBe(true);
  });

  test('a press counted as part of a multi-click never confirms, however late', () => {
    const { press, fired, clock } = armed();
    press.press(1);
    clock.advance(ARM_CONFIRM_DELAY_MS + 500);
    expect(press.press(3)).toBe('ignored');
    expect(fired).toEqual([]);
  });

  test('a deliberate second press fires once and disarms', () => {
    const { press, fired, changes, clock } = armed();
    press.press(1);
    clock.advance(ARM_CONFIRM_DELAY_MS);
    expect(press.press(1)).toBe('fired');
    expect(fired).toHaveLength(1);
    expect(press.isArmed()).toBe(false);
    expect(changes).toEqual([true, false]);
    // The next press starts over.
    expect(press.press(1)).toBe('armed');
    expect(fired).toHaveLength(1);
  });

  test('keyboard activation (detail 0) confirms like a click', () => {
    const { press, fired, clock } = armed();
    press.press(0);
    clock.advance(ARM_CONFIRM_DELAY_MS + 1);
    expect(press.press(0)).toBe('fired');
    expect(fired).toHaveLength(1);
  });

  test('the arm lapses after 4 s, and a later press only re-arms', () => {
    const { press, fired, changes, clock } = armed();
    press.press(1);
    clock.advance(ARM_LAPSE_MS);
    expect(press.isArmed()).toBe(false);
    expect(changes).toEqual([true, false]);
    expect(press.press(1)).toBe('armed');
    expect(fired).toEqual([]);
  });

  test('a press past the lapse re-arms even if the lapse timer has not run yet', () => {
    const clock = fakeScheduler();
    const fired: number[] = [];
    // A scheduler whose timers never run: a stalled main thread.
    const stalled: Scheduler = { ...clock.scheduler, setTimeout: () => 0, clearTimeout: () => {} };
    const press = createArmedPress({ onConfirm: () => fired.push(1), scheduler: stalled });
    press.press(1);
    clock.advance(ARM_LAPSE_MS + 10);
    expect(press.press(1)).toBe('armed');
    expect(fired).toEqual([]);
  });

  test('disarm (blur, going offline) cancels the arm', () => {
    const { press, fired, clock } = armed();
    press.press(1);
    press.disarm();
    clock.advance(ARM_CONFIRM_DELAY_MS + 100);
    expect(press.press(1)).toBe('armed');
    expect(fired).toEqual([]);
  });

  test('dispose leaves no timer behind', () => {
    const { press, clock } = armed();
    press.press(1);
    expect(clock.pending()).toBe(1);
    press.dispose();
    expect(clock.pending()).toBe(0);
  });
});

function hold() {
  const clock = fakeScheduler();
  const fired: number[] = [];
  const changes: boolean[] = [];
  const control = createHoldPress({
    onConfirm: () => fired.push(clock.scheduler.now()),
    onHoldingChange: value => changes.push(value),
    scheduler: clock.scheduler,
  });
  return { clock, fired, changes, control };
}

describe('createHoldPress (End Stream)', () => {
  test('holding for the full time fires once', () => {
    const { control, fired, changes, clock } = hold();
    control.start();
    expect(control.isHolding()).toBe(true);
    clock.advance(HOLD_TO_CONFIRM_MS - 1);
    expect(fired).toEqual([]);
    clock.advance(1);
    expect(fired).toHaveLength(1);
    expect(control.isHolding()).toBe(false);
    expect(changes).toEqual([true, false]);
    // Releasing after it fired changes nothing.
    control.release();
    expect(fired).toHaveLength(1);
    expect(changes).toEqual([true, false]);
  });

  test('releasing early cancels', () => {
    const { control, fired, changes, clock } = hold();
    control.start();
    clock.advance(HOLD_TO_CONFIRM_MS - 100);
    control.release();
    clock.advance(HOLD_TO_CONFIRM_MS * 2);
    expect(fired).toEqual([]);
    expect(changes).toEqual([true, false]);
  });

  test('a double-click (two short presses) never fires', () => {
    const { control, fired, clock } = hold();
    control.start(); clock.advance(80); control.release();
    clock.advance(60);
    control.start(); clock.advance(80); control.release();
    clock.advance(HOLD_TO_CONFIRM_MS * 2);
    expect(fired).toEqual([]);
  });

  test('presses that add up to the hold time do not fire: each hold starts over', () => {
    const { control, fired, clock } = hold();
    for (let i = 0; i < 5; i++) {
      control.start();
      clock.advance(HOLD_TO_CONFIRM_MS / 2);
      control.release();
    }
    expect(fired).toEqual([]);
  });

  test('key repeat does not restart or stack the hold', () => {
    const { control, fired, clock } = hold();
    control.start();
    clock.advance(1_000);
    control.start(); // auto-repeat keydown
    clock.advance(HOLD_TO_CONFIRM_MS - 1_000);
    expect(fired).toHaveLength(1);
    clock.advance(HOLD_TO_CONFIRM_MS * 2);
    expect(fired).toHaveLength(1);
  });

  test('dispose mid-hold never fires', () => {
    const { control, fired, clock } = hold();
    control.start();
    control.dispose();
    clock.advance(HOLD_TO_CONFIRM_MS * 2);
    expect(fired).toEqual([]);
  });
});
