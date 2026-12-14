import React from 'react';
import { useQuickActions, type QuickAction } from '../../quickActions';
import { padStateLine, quickActionFace, type QuickActionFace, type QuickActionMedia } from '../../quickActionFace';
import { formatPadLength, padLengthMs, padPlayFaceFor, useFileDurations, usePadPlayback, visiblePads, type PadPlay } from '../../soundPads';
import { listFace } from '../../pages/settings/listState';
import { ListUnavailable, SettingsAnnouncer } from '../../pages/settings/shared';
import { TRIGGER_KIND_LABELS } from '../../pages/settings/automation';
import { SettingsLink } from '../settingsLink';

/**
 * The one button grid, on the dashboard's Live controls and the tablet: every Manual
 * button trigger (the Triggers settings), quick actions and pads together, in grid order
 * (a migrated pad keeps its place). Each shows its live state underneath
 * (quickActionFace): a counter it moves, "ready", "held" (it waits in the paused Media
 * queue), how the last press went, or, for a module-scoped button whose module is not
 * active, why it cannot fire ("Dev stream only").
 *
 * A pad is a button whose Action plays a clip or sound (QuickAction.media). It also says
 * what it is and how long it plays ("clip · 8s"), and lights up with a progress bar while
 * its file plays, wherever it was pressed from (usePadPlayback, fed by `media:play`;
 * `media:stop` clears it). A pad's Action has no queue unless someone gave it one, so it
 * plays at once even while the Media queue is paused.
 *
 * `mediaPaused` is the Media queue's paused switch as the page read it (null while unknown).
 */
export type QuickActionsGridProps = {
  mediaPaused: boolean | null;
  variant?: 'dashboard' | 'tablet';
  /** Show this many tiles, the last one "more", until expanded. Absent = all of them. */
  collapseAt?: number;
  /** Tiles that always end the grid, even with no buttons (the tablet's Stop all). */
  after?: React.ReactNode;
  /** Dim the pads that play anyway (on a break with Media paused, as a warning). */
  dimLivePads?: boolean;
};

/** Gold, red, blue… by pair, so neighbouring sound pads read apart (the tablet's old pads). */
const SOUND_ACCENTS = ['var(--gold-500)', 'var(--danger-base)', 'var(--note-base)', 'var(--info-base)', 'var(--success-base)', 'var(--silver-400)'];

export type PadFace = {
  kind: QuickActionMedia['kind'];
  playing: boolean;
  /** 0–1 while playing with a known length; null otherwise (no bar). */
  progress: number | null;
  /** "8s", "1:05", or null when the length is not known. */
  length: string | null;
  accent: string;
};

/** A pad's face from what it plays, the files' known durations and what is playing now. */
export function padFace(
  media: QuickActionMedia,
  index: number,
  durations: ReadonlyMap<string, number | null>,
  plays: readonly PadPlay[],
  now: number,
): PadFace {
  const lengthMs = media.srcs.length === 1
    ? padLengthMs({ fileMs: durations.get(media.srcs[0]!), stopAfterMs: media.stopAfterMs })
    : null;
  const live = padPlayFaceFor(plays, media.srcs, now);
  return {
    kind: media.kind,
    playing: live.playing,
    progress: live.progress,
    length: lengthMs === null ? null : formatPadLength(lengthMs),
    accent: media.kind === 'clip' ? 'var(--note-fg)' : SOUND_ACCENTS[Math.floor(index / 2) % SOUND_ACCENTS.length]!,
  };
}

export function QuickActionsGrid({ mediaPaused, variant = 'dashboard', collapseAt, after, dimLivePads = false }: QuickActionsGridProps) {
  const { actions, loading, loadError, runError, retry, runs, runningId, run, counters } = useQuickActions();
  const face = listFace({ loading, loadFailed: loadError !== null, count: actions.length });
  const srcs = React.useMemo(() => [...new Set(actions.flatMap(action => action.media?.srcs ?? []))], [actions]);
  const durations = useFileDurations(srcs);
  const playback = usePadPlayback(durations);
  const [expanded, setExpanded] = React.useState(false);

  const { shown, hidden } = visiblePads(actions, expanded || collapseAt === undefined, collapseAt ?? Number.POSITIVE_INFINITY);
  const showGrid = face === 'items' || after !== undefined;

  return (
    <>
      <SettingsAnnouncer error={runError} />
      {runError ? <p className="lc-note lc-note--problem" aria-hidden="true">{runError}</p> : null}
      {face === 'unavailable' ? (
        <ListUnavailable size="note" title="Buttons unavailable" onRetry={retry} retrying={loading} />
      ) : face === 'loading' ? (
        <p className="lc-note">Loading buttons…</p>
      ) : face === 'empty' ? (
        <p className="lc-note">No buttons yet. Make a pad (one clip or sound) or a “{TRIGGER_KIND_LABELS.manual}” trigger in <SettingsLink section="automation" />.</p>
      ) : null}
      {showGrid ? (
        <div
          className={`lc-qa-grid lc-qa-grid--${variant}` + (dimLivePads ? ' is-dimmed' : '')}
          role="group"
          aria-label="Quick actions and pads"
        >
          {face === 'items' ? shown.map((action, index) => (
            <QuickActionButton
              key={action.id}
              label={action.label}
              face={quickActionFace(action, { running: runningId === action.id, lastRun: runs[action.id], counters, mediaPaused })}
              pad={action.media ? padFace(action.media, index, durations, playback.plays, playback.now) : undefined}
              heldScope={action.heldScope}
              onRun={() => run(action.id)}
            />
          )) : null}
          {hidden > 0 ? (
            <button type="button" className="lc-qa lc-qa--more" aria-expanded={false} onClick={() => setExpanded(true)}>
              <span className="lc-qa-label">more · {hidden}</span>
            </button>
          ) : expanded && collapseAt !== undefined && actions.length > collapseAt ? (
            <button type="button" className="lc-qa lc-qa--more" aria-expanded={true} onClick={() => setExpanded(false)}>
              <span className="lc-qa-label">fewer</span>
            </button>
          ) : null}
          {after}
        </div>
      ) : null}
    </>
  );
}

/**
 * One button: the action's name, and under it what quickActionFace says about it. A pad
 * also carries its kind and length, a highlight while it plays and a progress bar.
 */
export function QuickActionButton({ label, face, pad, heldScope, onRun }: {
  label: string;
  face: QuickActionFace;
  pad?: PadFace;
  heldScope?: QuickAction['heldScope'];
  onRun: () => void;
}) {
  const sub = pad ? padStateLine(face, pad.kind, pad.length) : face.sub;
  const className = [
    'lc-qa',
    `lc-qa--${face.tone}`,
    pad ? `lc-qa--pad lc-qa--${pad.kind}` : null,
    // A pad with no queue plays even while Media is paused: dimmed on a break as a warning.
    pad && heldScope === 'none' ? 'lc-qa--live' : null,
    pad?.playing ? 'is-playing' : null,
  ].filter(Boolean).join(' ');
  return (
    <button
      type="button"
      className={className}
      disabled={face.disabled}
      title={face.title}
      style={pad ? ({ '--pad-accent': pad.accent } as React.CSSProperties) : undefined}
      onClick={event => {
        // A finger tap must not leave the tile looking pressed (focus ring) on the tablet.
        if (event.detail > 0) event.currentTarget.blur();
        onRun();
      }}
    >
      <span className="lc-qa-label">{label}</span>
      <small className="lc-qa-state">{sub}</small>
      {pad?.progress !== null && pad?.progress !== undefined ? (
        <span className="lc-qa-prog" aria-hidden="true" style={{ width: `${Math.round(pad.progress * 1000) / 10}%` }} />
      ) : null}
    </button>
  );
}
