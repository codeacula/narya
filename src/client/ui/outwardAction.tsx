import React from 'react';
import { sendViewerShoutout } from '../services/dashboard';
import { errorMessage } from '../errors';
import { createOncePress, realScheduler, type Scheduler } from './armedPress';

/**
 * One outward action on a button: a shout-out, a thank-you line in chat. It reports
 * its result where it was pressed (sent / on cooldown / failed) because Twitch
 * rate-limits shout-outs, and a press that silently did nothing gets pressed again.
 *
 * Guarded by the once press, so a double-click sends once. While a request is in
 * flight every press is ignored, and `sent` is final: the button has done its job.
 * `cooldown` and `failed` take a fresh press, so the operator can try again later.
 */
export type OutwardPhase = 'idle' | 'busy' | 'sent' | 'cooldown' | 'failed';
export type OutwardState = { phase: OutwardPhase; message: string | null };

export const OUTWARD_IDLE: OutwardState = { phase: 'idle', message: null };

// Twitch's shout-out limits come back as 429 ("…more than once every 2 minutes",
// "…the same streamer … within 60 minutes"). The wording is the fallback for a
// response that lost its status on the way.
const COOLDOWN_WORDING = /\bcooldown\b|\bcooling down\b|once every|more than every|within \d+ minutes|too many requests/i;

/** Read a failed outward action: Twitch's rate limit is `cooldown`, anything else `failed`. */
export function outwardFailure(caught: unknown, fallback: string): OutwardState {
  const message = errorMessage(caught, fallback);
  const status = (caught as { status?: unknown } | null)?.status;
  if (status === 429 || COOLDOWN_WORDING.test(message)) return { phase: 'cooldown', message };
  return { phase: 'failed', message };
}

export type OutwardActionController = {
  /** `detail` is the DOM click count (`MouseEvent.detail`; 0 for keyboard activation). */
  press: (detail?: number) => 'fired' | 'ignored';
  state: () => OutwardState;
  /** Resolves once the request a press started has settled. For tests. */
  settled: () => Promise<void>;
};

export function createOutwardAction({
  run,
  onChange,
  failureFallback,
  scheduler = realScheduler,
}: {
  /** Performs the action; resolves to a confirmation message (or nothing) when it worked. */
  run: () => Promise<string | null | void>;
  onChange?: (state: OutwardState) => void;
  failureFallback: string;
  scheduler?: Pick<Scheduler, 'now'>;
}): OutwardActionController {
  let state = OUTWARD_IDLE;
  let inFlight: Promise<void> = Promise.resolve();
  const set = (next: OutwardState) => {
    state = next;
    onChange?.(next);
  };
  const start = () => {
    set({ phase: 'busy', message: null });
    inFlight = (async () => {
      try {
        const message = await run();
        set({ phase: 'sent', message: typeof message === 'string' ? message : null });
      } catch (caught: unknown) {
        set(outwardFailure(caught, failureFallback));
      }
    })();
  };
  const guard = createOncePress({ onFire: start, scheduler });

  return {
    press(detail = 1) {
      if (state.phase === 'busy' || state.phase === 'sent') return 'ignored';
      return guard.press(detail);
    },
    state: () => state,
    settled: () => inFlight,
  };
}

/** Bind an outward action to React state. `run` may change between renders. */
export function useOutwardAction(run: () => Promise<string | null | void>, failureFallback: string) {
  const [state, setState] = React.useState<OutwardState>(OUTWARD_IDLE);
  const runRef = React.useRef(run);
  runRef.current = run;
  const controllerRef = React.useRef<OutwardActionController | null>(null);
  if (controllerRef.current === null) {
    controllerRef.current = createOutwardAction({
      run: () => runRef.current(),
      onChange: setState,
      failureFallback,
    });
  }
  const controller = controllerRef.current;
  const onClick = React.useCallback((event: { detail: number }) => {
    controller.press(event.detail);
  }, [controller]);
  return { state, onClick };
}

/** The button face for each phase. `idle` and `sent` name the action; the rest are shared. */
export function outwardLabel(phase: OutwardPhase, labels: { idle: string; sent: string }): string {
  switch (phase) {
    case 'busy': return 'sending…';
    case 'sent': return labels.sent;
    case 'cooldown': return 'on cooldown';
    case 'failed': return 'failed · retry';
    default: return labels.idle;
  }
}

/** Sent is final and busy is waiting; cooldown and failed take another press. */
export function outwardDisabled(phase: OutwardPhase): boolean {
  return phase === 'busy' || phase === 'sent';
}

const LOGIN_SHAPE = /^[a-z0-9_]{1,25}$/i;

/**
 * The Twitch login to act on: only the one Twitch sent, never a guess from the
 * display name. An anonymous gift or cheer is recorded as actor 'Anonymous' with no
 * login, and 'anonymous' is a real, unrelated channel, so a guess would shout out a
 * stranger. Logins have been stored since 2026-07, so a current-session row without
 * one is exactly the case to leave alone.
 */
export function actionLogin(login: string | null | undefined): string | null {
  return login && LOGIN_SHAPE.test(login) ? login.toLowerCase() : null;
}

export const SHOUTOUT_LABELS = { idle: 'shout out', sent: 'shouted out ✓' };

/**
 * The inline Shout out button: the same `sendViewerShoutout(login)` call Spotlight
 * makes, without opening the viewer popout. Its face is the result.
 */
export function ShoutoutButton({ login, className = '' }: { login: string; className?: string }) {
  const run = React.useCallback(async () => (await sendViewerShoutout(login)).message, [login]);
  const { state, onClick } = useOutwardAction(run, 'Shout-out failed');
  return (
    <button
      type="button"
      className={`modbtn gold out-btn out-btn--${state.phase} ${className}`.trim()}
      disabled={outwardDisabled(state.phase)}
      onClick={onClick}
      title={state.message ?? `Shout out ${login} on Twitch`}
      aria-label={`${outwardLabel(state.phase, SHOUTOUT_LABELS)}: ${login}`}
    >
      {outwardLabel(state.phase, SHOUTOUT_LABELS)}
    </button>
  );
}
