import React from 'react';
import { resolveHoldingSceneText, type HoldingScenesText } from '../shared/api';
import { useCountdown } from './countdown';
import { MEDIA_PAUSE_LABEL } from './mediaPause';
import { AD_RUNNING } from './ui/statBarText';
import { BREAK_MINUTES, breakMinutesLabel, type BreakDefaults, type BreakMinutes } from './breakPlan';

/**
 * The tablet's break sheet and break card (breakPlan.ts has the logic).
 *
 * The sheet opens from the BRB scene button: one tap on a duration confirms, with the
 * two switches set beforehand and remembered for next time. The card takes the top of
 * the left column while the program scene is BRB.
 */

/** A switch row in the sheet. The checkbox covers the row, so the whole 44px row is the target. */
function SheetSwitch({
  checked,
  disabled,
  onChange,
  children,
  note,
}: {
  checked: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
  children: React.ReactNode;
  note?: string | null;
}) {
  return (
    <label className={'tb-tog' + (disabled ? ' is-disabled' : '')}>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={event => onChange(event.target.checked)} />
      <span className="tb-switch" aria-hidden="true" />
      <span>{children}</span>
      {note ? <small className="tb-tog-note">{note}</small> : null}
    </label>
  );
}

export function BreakSheet({
  brbLabel,
  defaults,
  onDefaults,
  adAvailable,
  adUnavailableReason,
  busy,
  onConfirm,
  onCancel,
}: {
  brbLabel: string;
  defaults: BreakDefaults;
  onDefaults: (next: BreakDefaults) => void;
  adAvailable: boolean;
  /** Why "Run a 3m ad now" cannot be used right now, shown in place of a tooltip. */
  adUnavailableReason: string;
  busy: boolean;
  onConfirm: (minutes: BreakMinutes) => void;
  onCancel: () => void;
}) {
  const firstRef = React.useRef<HTMLButtonElement>(null);
  React.useEffect(() => { firstRef.current?.focus(); }, []);
  React.useEffect(() => {
    // preventDefault: this Escape cancels the break sheet only, not an open queue sheet too.
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); onCancel(); } };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onCancel]);

  return (
    <div className="tb-sheet-wrap" onClick={event => { if (event.target === event.currentTarget) onCancel(); }}>
      <div className="tb-sheet" role="dialog" aria-modal="true" aria-labelledby="tb-sheet-title">
        <div className="tb-sheet-grab" aria-hidden="true" />
        <div className="tb-sheet-head">
          <h3 id="tb-sheet-title">Take a break</h3>
          <span className="tb-eyebrow">switches to {brbLabel} with a countdown</span>
          <button type="button" className="tb-btn" onClick={onCancel}>cancel</button>
        </div>
        <div className="tb-sheet-opts" role="group" aria-label="Break length">
          {BREAK_MINUTES.map((minutes, index) => (
            <button
              key={String(minutes)}
              ref={index === 0 ? firstRef : undefined}
              type="button"
              className={'tb-sheet-opt' + (minutes === defaults.minutes ? ' is-default' : '')}
              disabled={busy}
              onClick={() => onConfirm(minutes)}
            >
              {breakMinutesLabel(minutes)}
            </button>
          ))}
        </div>
        <div className="tb-sheet-togs">
          <SheetSwitch
            checked={defaults.pauseWhileAway}
            onChange={next => onDefaults({ ...defaults, pauseWhileAway: next })}
            note="Media redeems wait, and play when you're back."
          >
            {MEDIA_PAUSE_LABEL} while away
          </SheetSwitch>
          <SheetSwitch
            checked={defaults.runAd && adAvailable}
            disabled={!adAvailable}
            onChange={next => onDefaults({ ...defaults, runAd: next })}
            note={adAvailable ? null : adUnavailableReason}
          >
            Run a 3m ad now
          </SheetSwitch>
        </div>
      </div>
    </div>
  );
}

/**
 * "Media queue paused while away · 2 waiting · ad running", from what is known. Paused
 * holds redeems (they play on resume), so how many are waiting is worth a glance.
 */
export function breakStatusLine({
  paused,
  pausedForBreak,
  waiting,
  adRunning,
}: {
  /** Whether the Media queue is paused; null while unknown (or there is no Media queue). */
  paused: boolean | null;
  pausedForBreak: boolean;
  waiting: number;
  adRunning: boolean;
}): string {
  const parts = [
    paused === null ? null : paused ? (pausedForBreak ? 'Media queue paused while away' : 'Media queue paused') : 'Media queue playing',
    paused && waiting > 0 ? `${waiting} waiting` : null,
    adRunning ? AD_RUNNING : null,
  ].filter((part): part is string => part !== null);
  return parts.join(' · ');
}

export function BreakCard({
  endsAt,
  countdownKnown,
  text,
  statusLine,
  backLabel,
  busy,
  onNudge,
  onBack,
}: {
  endsAt: string | null;
  /** False while the countdowns could not be read: then the clock is "unknown", never "no timer". */
  countdownKnown: boolean;
  text: HoldingScenesText;
  statusLine: string;
  /** The scene "I'm back" switches to, labelled; null when there is none to go to. */
  backLabel: string | null;
  busy: boolean;
  onNudge: (deltaMinutes: number) => void;
  onBack: () => void;
}) {
  const reading = useCountdown(endsAt);
  const brb = resolveHoldingSceneText('brb', text);
  const timerSet = endsAt !== null;
  return (
    <section className="tb-break" aria-label="On a break">
      <div>
        <div className="tb-eyebrow tb-break-eyebrow">on a break</div>
        <div className={'tb-break-clock' + (reading && reading.msRemaining < 0 ? ' is-overdue' : '')} aria-live="off">
          {!countdownKnown ? 'unknown' : reading ? reading.label : 'no timer'}
        </div>
      </div>
      <div className="tb-break-text">
        Screen says <i>“{brb.headline}{brb.line ? ` — ${brb.line}` : ''}”</i>
        {statusLine ? <><br />{statusLine}</> : null}
      </div>
      <div className="tb-break-actions">
        <div className="tb-row">
          <button type="button" className="tb-btn" disabled={busy || !countdownKnown || !timerSet} onClick={() => onNudge(-1)} aria-label="One minute less">−1m</button>
          <button type="button" className="tb-btn" disabled={busy || !countdownKnown} onClick={() => onNudge(1)} aria-label="One minute more">+1m</button>
          <button type="button" className="tb-btn" disabled={busy || !countdownKnown} onClick={() => onNudge(5)} aria-label="Five minutes more">+5m</button>
        </div>
        <button type="button" className="tb-btn tb-btn--gold tb-back" disabled={busy || backLabel === null} onClick={onBack}>
          {backLabel ? <>I'm back → {backLabel}</> : 'No scene to go back to'}
        </button>
      </div>
    </section>
  );
}
