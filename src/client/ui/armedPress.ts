import React from 'react';

/**
 * The two guards for operator actions that cannot be walked back, in one place.
 *
 * - **Armed press** ("press twice"): the first press arms the control and relabels it,
 *   the second press confirms. Used by the chat-row Ban (dashboard and tablet) and the
 *   stat bar's 3m ads. A confirming press is ignored when it lands less than
 *   `ARM_CONFIRM_DELAY_MS` after arming, or when the browser counts it as the second
 *   click of a double-click (`event.detail > 1`), so one double-click — a desktop
 *   habit — can only ever arm. The arm lapses after `ARM_LAPSE_MS`.
 * - **Hold to confirm**: the action fires only after the control has been held down
 *   for `HOLD_TO_CONFIRM_MS`; releasing early cancels. Used by End Stream. No sequence
 *   of clicks, however fast or slow, can fire it, and Space/Enter held on the focused
 *   button works the same as a held pointer.
 * - **Once press**: the first press fires, and a repeat inside `ARM_CONFIRM_DELAY_MS`
 *   (or a double-click's second click) is ignored. Used by Shout out and the Needs-you
 *   queue's chat lines: outward, but not worth a second press.
 *
 * The logic lives in small controllers with an injectable clock so it can be tested
 * without a DOM; the hooks only bind them to React state and DOM events.
 */

/** A confirming press sooner than this after arming is treated as part of the same gesture. */
export const ARM_CONFIRM_DELAY_MS = 600;
/** How long a control stays armed before reverting on its own. */
export const ARM_LAPSE_MS = 4_000;
/** How long End Stream has to be held down. */
export const HOLD_TO_CONFIRM_MS = 1_500;

export type Scheduler = {
  now: () => number;
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
};

export const realScheduler: Scheduler = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: handle => globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>),
};

export type ArmedPressOutcome = 'armed' | 'ignored' | 'fired';

export type ArmedPressController = {
  /** `detail` is the DOM click count (`MouseEvent.detail`; 0 for keyboard activation). */
  press: (detail?: number) => ArmedPressOutcome;
  disarm: () => void;
  isArmed: () => boolean;
  dispose: () => void;
};

export function createArmedPress({
  onConfirm,
  onArmedChange,
  confirmDelayMs = ARM_CONFIRM_DELAY_MS,
  lapseMs = ARM_LAPSE_MS,
  scheduler = realScheduler,
}: {
  onConfirm: () => void;
  onArmedChange?: (armed: boolean) => void;
  confirmDelayMs?: number;
  lapseMs?: number;
  scheduler?: Scheduler;
}): ArmedPressController {
  let armedAt: number | null = null;
  let lapseTimer: unknown = null;

  const clearLapse = () => {
    if (lapseTimer !== null) scheduler.clearTimeout(lapseTimer);
    lapseTimer = null;
  };
  const disarm = () => {
    clearLapse();
    if (armedAt === null) return;
    armedAt = null;
    onArmedChange?.(false);
  };

  return {
    press(detail = 1) {
      const now = scheduler.now();
      // A lapse timer that has not run yet (a busy main thread) must not leave a stale
      // arm confirmable: past the lapse, the press arms afresh.
      if (armedAt !== null && now - armedAt >= lapseMs) disarm();
      if (armedAt === null) {
        armedAt = now;
        lapseTimer = scheduler.setTimeout(disarm, lapseMs);
        onArmedChange?.(true);
        return 'armed';
      }
      if (detail > 1 || now - armedAt < confirmDelayMs) return 'ignored';
      disarm();
      onConfirm();
      return 'fired';
    },
    disarm,
    isArmed: () => armedAt !== null,
    dispose: clearLapse,
  };
}

export type OncePressOutcome = 'fired' | 'ignored';

/**
 * Press once to fire, for outward actions that are worth one press but not two: a
 * shout-out, a thank-you line in chat. The first press fires at once; a press less
 * than `repeatMs` after the last one that fired, or the second click of a
 * double-click (`detail > 1`), is ignored — so a double-click sends one shout-out,
 * not two. Uses the armed press's `ARM_CONFIRM_DELAY_MS` window, so "one gesture"
 * means the same thing on every guarded control.
 */
export function createOncePress({
  onFire,
  repeatMs = ARM_CONFIRM_DELAY_MS,
  scheduler = realScheduler,
}: {
  onFire: () => void;
  repeatMs?: number;
  scheduler?: Pick<Scheduler, 'now'>;
}): { press: (detail?: number) => OncePressOutcome } {
  let firedAt: number | null = null;
  return {
    press(detail = 1) {
      const now = scheduler.now();
      if (detail > 1) return 'ignored';
      if (firedAt !== null && now - firedAt < repeatMs) return 'ignored';
      firedAt = now;
      onFire();
      return 'fired';
    },
  };
}

export type HoldPressController = {
  /** Start a hold. A second start while one is running is ignored (key repeat). */
  start: () => void;
  /** Release or cancel. Before the hold completes, nothing fires. */
  release: () => void;
  isHolding: () => boolean;
  dispose: () => void;
};

export function createHoldPress({
  onConfirm,
  onHoldingChange,
  holdMs = HOLD_TO_CONFIRM_MS,
  scheduler = realScheduler,
}: {
  onConfirm: () => void;
  onHoldingChange?: (holding: boolean) => void;
  holdMs?: number;
  scheduler?: Scheduler;
}): HoldPressController {
  let timer: unknown = null;

  const stop = () => {
    if (timer === null) return false;
    scheduler.clearTimeout(timer);
    timer = null;
    onHoldingChange?.(false);
    return true;
  };

  return {
    start() {
      if (timer !== null) return;
      timer = scheduler.setTimeout(() => {
        timer = null;
        onHoldingChange?.(false);
        onConfirm();
      }, holdMs);
      onHoldingChange?.(true);
    },
    release() { stop(); },
    isHolding: () => timer !== null,
    dispose() {
      if (timer !== null) scheduler.clearTimeout(timer);
      timer = null;
    },
  };
}

/** Keep the latest callback without re-creating the controller on every render. */
function useLatest<T>(value: T) {
  const ref = React.useRef(value);
  ref.current = value;
  return ref;
}

/**
 * Press twice to confirm. Spread `onClick`/`onBlur` onto the button and render the
 * armed label while `armed` is true. `disabled` (busy, offline, …) disarms.
 */
export function useArmedPress({
  onConfirm,
  disabled = false,
  scheduler,
}: {
  onConfirm: () => void;
  disabled?: boolean;
  scheduler?: Scheduler;
}) {
  const [armed, setArmed] = React.useState(false);
  const confirmRef = useLatest(onConfirm);
  const controllerRef = React.useRef<ArmedPressController | null>(null);
  if (controllerRef.current === null) {
    controllerRef.current = createArmedPress({
      onConfirm: () => confirmRef.current(),
      onArmedChange: setArmed,
      scheduler,
    });
  }
  const controller = controllerRef.current;

  React.useEffect(() => () => controller.dispose(), [controller]);
  React.useEffect(() => {
    if (disabled) controller.disarm();
  }, [disabled, controller]);

  const onClick = React.useCallback((event: { detail: number }) => {
    controller.press(event.detail);
  }, [controller]);
  const disarm = React.useCallback(() => controller.disarm(), [controller]);

  return { armed, onClick, onBlur: disarm, disarm };
}

const HOLD_KEYS = new Set([' ', 'Enter', 'Spacebar']);

/**
 * Hold to confirm. Spread `bind` onto the button (it handles pointer and keyboard; do
 * not also give it an `onClick`), and add a fill while `holding` is true — the CSS
 * animation length should be `holdMs`.
 */
export function useHoldPress({
  onConfirm,
  disabled = false,
  holdMs = HOLD_TO_CONFIRM_MS,
  scheduler,
}: {
  onConfirm: () => void;
  disabled?: boolean;
  holdMs?: number;
  scheduler?: Scheduler;
}) {
  const [holding, setHolding] = React.useState(false);
  const confirmRef = useLatest(onConfirm);
  const disabledRef = useLatest(disabled);
  const controllerRef = React.useRef<HoldPressController | null>(null);
  if (controllerRef.current === null) {
    controllerRef.current = createHoldPress({
      onConfirm: () => { if (!disabledRef.current) confirmRef.current(); },
      onHoldingChange: setHolding,
      holdMs,
      scheduler,
    });
  }
  const controller = controllerRef.current;

  React.useEffect(() => () => controller.dispose(), [controller]);
  React.useEffect(() => {
    if (disabled) controller.release();
  }, [disabled, controller]);

  const bind = React.useMemo(() => {
    const release = () => controller.release();
    return {
      onPointerDown: (event: React.PointerEvent<HTMLElement>) => {
        // Primary button only: a right-click or middle-click is never a hold.
        if (disabledRef.current || event.button !== 0) return;
        controller.start();
      },
      onPointerUp: release,
      onPointerLeave: release,
      onPointerCancel: release,
      onBlur: release,
      onKeyDown: (event: React.KeyboardEvent<HTMLElement>) => {
        if (!HOLD_KEYS.has(event.key)) return;
        // Stop the browser's own button activation; the hold is the only way to fire.
        event.preventDefault();
        if (event.repeat || disabledRef.current) return;
        controller.start();
      },
      onKeyUp: (event: React.KeyboardEvent<HTMLElement>) => {
        if (!HOLD_KEYS.has(event.key)) return;
        event.preventDefault();
        release();
      },
      // A long touch opens the context menu on most touch browsers, which would steal
      // the pointer mid-hold.
      onContextMenu: (event: React.MouseEvent<HTMLElement>) => event.preventDefault(),
    };
  }, [controller, disabledRef]);

  return { holding, bind, holdMs };
}
