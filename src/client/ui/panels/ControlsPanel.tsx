import React from 'react';
import type { DashboardStatus, HoldingScene } from '../../../shared/api';
import { useCountdown } from '../../countdown';
import { endsAtFor, useHoldingSceneControls } from '../../holdingScenes';
import { usePinnedCardControls } from '../../pinnedCard';
import { useToast } from '../notifications';
import { sceneLabel, switchableScenes } from '../../scenes';
import { mediaPauseLabel, mediaPausedLine, NO_MEDIA_QUEUE, useMediaPause, type MediaPause } from '../../mediaPause';
import { useStopAll, type PlaybackQueuesController } from '../../playbackQueues';
import { useWindDown } from '../../windDown';
import { useDirtyGuard } from '../dirtyGuard';
import { ControlProblem } from '../controlProblem';
import { SettingsAnnouncer } from '../../pages/settings/shared';
import { obsNotice } from '../../obsNotice';
import { clearOffered, holdingReadoutText, liveValueProblem, pinnedCardReadout } from '../../controlFaces';
import type { LiveValueStatus } from '../../liveValue';
import { QuickActionsGrid } from './QuickActionsGrid';
import { SoundsRow } from './SoundsRow';
import { ChecklistPanel, type ChecklistControls } from './ChecklistPanel';
import { PreShowChecks } from './PreShowChecks';
import type { SettingsRoute } from '../../routing';
import {
  holdingAct,
  holdingDisclosureOpen,
  holdingSummary,
  initialHoldingDisclosure,
  nextHoldingDisclosure,
  type HoldingAct,
} from '../../holdingDisclosure';

/**
 * The dashboard's stream controls. Always mounted: only the scene buttons need OBS, and
 * the panel used to unmount whenever OBS dropped — taking the Media pause, wind-down, holding
 * scenes and pinned card with it, and discarding a typed next-stream line or topic
 * without the unsaved-edit prompt (an unmounting editor reports itself clean).
 */
/** The tablet's sentence for OBS being down, so both surfaces say the same thing. */
const OBS_OFFLINE_NOTE = obsNotice({
  obsStatus: { connected: false, lastError: null },
  loaded: true,
  statusError: null,
  commandError: null,
})?.message ?? '';

/** One Live controls section: a mono eyebrow (name left, a fact right) over its body. */
function LiveSection({
  label,
  aside,
  className = '',
  children,
}: {
  label: string;
  aside?: React.ReactNode;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <section className={'lc-section ' + className} aria-label={label}>
      <div className="lc-eyebrow">
        <span>{label}</span>
        {aside ? <span>{aside}</span> : null}
      </div>
      {children}
    </section>
  );
}

/**
 * The dashboard's Live controls column (the right-hand column of the three-column
 * cockpit; the top of the controls stack in the narrower layouts). Top to bottom:
 * the pre-show "ready to go live" checks (offline only), scenes, quick actions,
 * sounds, the checklist, the "Scenes & holding" disclosure, and the switches
 * (wind-down, Pause/Resume Media queue) at the bottom.
 */
export function ControlsPanel({
  status,
  statusKnown,
  scenes,
  scenePrefix,
  currentScene,
  studioMode,
  onSwitchScene,
  sceneSwitching,
  sceneError,
  activeModuleName,
  checklistControls,
  gameId,
  gameName,
  streamInfoVersion,
  onNavigate,
  onOpenStreamInfo,
  playbackQueues,
}: {
  status: DashboardStatus;
  /** False until the first status lands, so "OBS offline" is not said off a placeholder. */
  statusKnown: boolean;
  scenes: string[];
  scenePrefix: string;
  currentScene: string | null;
  /** OBS studio mode, as OBS reports it (false while OBS is down). */
  studioMode: boolean;
  onSwitchScene: (sceneName: string) => void;
  sceneSwitching: boolean;
  /** The operator's last scene switch failed, already worded. Cleared by the next one. */
  sceneError: string | null;
  /** The category module now active, named beside the quick actions it arms. */
  activeModuleName: string | null;
  /** The dashboard's one checklist state (useChecklistControls), shared with the pre-show checks. */
  checklistControls: ChecklistControls;
  /** The live Twitch category, for the pre-show checklist check. */
  gameId: string | null;
  gameName: string | null;
  /** Bumped after a stream-info save, so the pre-show title/category check re-reads. */
  streamInfoVersion: number;
  onNavigate: (route: SettingsRoute) => void;
  onOpenStreamInfo: () => void;
  /** The dashboard's one playback-queues controller (the Queues tab reads it too). */
  playbackQueues: PlaybackQueuesController;
}) {
  const { pushToast } = useToast();
  const onSoundError = React.useCallback(
    (message: string) => pushToast({ kind: 'error', title: 'Sounds', message }),
    [pushToast],
  );
  // One read of the Media queue for the whole column: the switch at the bottom, and the
  // quick actions it holds ("held" under the button).
  const media = useMediaPause(playbackQueues);
  const sceneOptions = switchableScenes(scenes, scenePrefix);
  const showScenes = status.obsConnected && sceneOptions.length > 0;
  const obsOffline = statusKnown && !status.obsConnected;
  return (
    <div className="ctrl-panel lc-panel">
      {/* Hidden while live; an unknown stream state (null) shows nothing either way. */}
      {status.streamActive === false ? (
        <PreShowChecks
          statusKnown={statusKnown}
          obsConnected={status.obsConnected}
          twitchAuthenticated={status.twitchAuthenticated}
          checklistControls={checklistControls}
          gameId={gameId}
          gameName={gameName}
          streamInfoVersion={streamInfoVersion}
          onNavigate={onNavigate}
          onOpenStreamInfo={onOpenStreamInfo}
        />
      ) : null}
      <LiveSection label="scene" aside={status.obsConnected && studioMode ? 'studio mode on' : null} className="lc-scenes">
        {showScenes ? (
          <div className="lc-scene-grid" role="group" aria-label="Switch OBS scene">
            {sceneOptions.map(sceneName => {
              const isActive = currentScene === sceneName;
              return (
                <button
                  className={`ctrl-scene-button lc-scene${isActive ? ' active' : ''}`}
                  type="button"
                  aria-pressed={isActive}
                  disabled={sceneSwitching || isActive}
                  key={sceneName}
                  onClick={() => onSwitchScene(sceneName)}
                >
                  {sceneLabel(sceneName, scenePrefix)}
                </button>
              );
            })}
          </div>
        ) : obsOffline ? (
          <p className="lc-note">{OBS_OFFLINE_NOTE}</p>
        ) : status.obsConnected ? (
          <p className="lc-note">OBS reports no scenes to switch between.</p>
        ) : (
          <p className="lc-note">Checking OBS…</p>
        )}
        {sceneError ? <p className="lc-note lc-note--problem" aria-hidden="true">{sceneError}</p> : null}
        {/* The spoken half of a failed switch, mounted before the failure arrives. */}
        <SettingsAnnouncer error={sceneError} />
      </LiveSection>
      <LiveSection label="quick actions" aside={activeModuleName ? `module · ${activeModuleName}` : null}>
        <QuickActionsGrid mediaPaused={media.paused} />
      </LiveSection>
      <LiveSection label="sounds">
        <SoundsRow onError={onSoundError} />
      </LiveSection>
      {/* The checklist used to be a tab of its own in the tabbed panel; it lives here
          now, beside the other things pressed mid-stream, and the tab is gone. */}
      <LiveSection label="checklist" className="lc-checklist">
        <ChecklistPanel controls={checklistControls} />
      </LiveSection>
      <HoldingDisclosure currentScene={status.obsConnected ? currentScene : null} scenePrefix={scenePrefix} />
      {/* The overlay-bounds switch used to live here. It moved to the nav bar's
          Display panel, which is reachable from every page. The Media pause stays:
          it is persisted operator state, not a positioning aid. */}
      <div className="lc-section lc-switches">
        <WindDownToggle />
        <MediaPauseToggle media={media} />
        <StopAllControl queues={playbackQueues} />
      </div>
    </div>
  );
}

/**
 * Stop all, a hold: what each queue plays goes back to the front of it, every queue that
 * was playing pauses, and the overlays stop everything (pads and Settings tests too).
 * Resume all shows while Stop all holds a queue, and resumes only those: a queue you had
 * paused yourself stays paused.
 */
function StopAllControl({ queues }: { queues: PlaybackQueuesController }) {
  const { held, line, stopping, resuming, error, stopAll, resumeAll } = useStopAll(queues);
  return (
    <div className="ctrl-section ctrl-stopall-section">
      <span className="ctrl-label">all output</span>
      <div className="ctrl-stopall-buttons">
        <button
          type="button"
          className="modbtn ctrl-stop-all"
          disabled={stopping}
          title="Stop what is playing, put it back at the front of its queue, and pause every queue"
          onClick={event => stopAll(event.detail)}
        >
          <span aria-hidden="true">■</span> Stop all
        </button>
        {held ? (
          <button
            type="button"
            className="modbtn ctrl-resume-all"
            disabled={resuming}
            title="Resume the queues Stop all paused"
            onClick={event => resumeAll(event.detail)}
          >
            <span aria-hidden="true">▶</span> Resume all
          </button>
        ) : null}
      </div>
      {line ? <p className="ctrl-inline-warning" role="status">{line}. What was cut plays again first.</p> : null}
      <ControlProblem unreadable={null} error={error} />
    </div>
  );
}

/**
 * Pause/Resume Media queue (mediaPause.ts). It replaced the master media mute: while the
 * Media queue is paused, media redeems wait in it rather than being dropped, and they
 * play, in order, once it is resumed. The pause is persisted, so a restart keeps it until
 * the operator resumes. The button is named for what a press does.
 */
function MediaPauseToggle({ media }: { media: MediaPause }) {
  const { paused, exists, status, stale, retry, busy, error, toggle, waiting } = media;
  // Until the server has said, the button does not claim a position it does not know.
  const known = status === 'loaded';
  const isPaused = paused === true;

  return (
    <div className="ctrl-section ctrl-media-section">
      <span className="ctrl-label">media</span>
      <button
        type="button"
        className={'modbtn ctrl-media-pause' + (isPaused ? ' is-paused' : '')}
        disabled={busy || paused === null}
        onClick={event => toggle(event.detail)}
      >
        <span aria-hidden="true">{isPaused ? '▶' : '⏸'}</span> {mediaPauseLabel(isPaused)}
      </button>
      {isPaused ? (
        <p className="ctrl-inline-warning" role="status">
          {mediaPausedLine(waiting)}. Media redeems wait there and play, in order, when you resume it.
        </p>
      ) : null}
      {known && !exists ? <p className="ctrl-inline-warning">{NO_MEDIA_QUEUE}</p> : null}
      <ControlProblem
        unreadable={liveValueProblem({ status, stale }, 'whether the Media queue is paused')}
        error={error}
        onRetry={retry}
      />
    </div>
  );
}

/**
 * The wind-down switch. Signals that the stream is wrapping up — the ending-soon
 * title suffix and the overlay countdown. It does NOT block incoming raids: Twitch
 * exposes no API for that, and a raid during wind-down still celebrates in full.
 */
function WindDownToggle() {
  const { state, status, retry, busy, error, toggle } = useWindDown();
  const known = status === 'loaded';
  const active = known && Boolean(state?.active);

  return (
    <div className="ctrl-section ctrl-winddown-section">
      <span className="ctrl-label">wind-down</span>
      <label className={'ctrl-toggle' + (active ? ' is-winding-down' : '')}>
        <input
          type="checkbox"
          checked={active}
          disabled={busy || !known}
          onChange={event => toggle(event.target.checked)}
        />
        <span>Signal ending soon</span>
      </label>
      {active && (
        <p className="ctrl-inline-warning" role="status">
          {state?.source === 'scheduled' ? 'Started automatically. ' : ''}
          Title suffix and countdown overlay are live. Raids still land and still celebrate.
        </p>
      )}
      <ControlProblem
        unreadable={status === 'failed' ? 'Could not read whether the wind-down is on.' : null}
        error={error}
        onRetry={retry}
      />
    </div>
  );
}

const HOLDING_PRESETS = [5, 10, 15] as const;
const HOLDING_NUDGE_MINUTES = 5;
const HOLDING_SCENES: { scene: HoldingScene; label: string }[] = [
  { scene: 'starting', label: 'starting' },
  { scene: 'brb', label: 'brb' },
];

type HoldingControls = ReturnType<typeof useHoldingSceneControls>;
type PinnedControls = ReturnType<typeof usePinnedCardControls>;

/**
 * "Scenes & holding": the countdowns, the next-stream line and the pinned card behind
 * one disclosure row whose summary reads "BRB 04:12 · next: Fri 7pm · no pin". It opens
 * by itself while the program scene is Starting, BRB or Ending and is closed otherwise;
 * a manual open or close holds until the scene changes (holdingDisclosure.ts).
 *
 * Closed means hidden, not unmounted: a typed next-stream line or topic keeps its
 * unsaved-edit guard when the scene changes under it.
 */
function HoldingDisclosure({ currentScene, scenePrefix }: { currentScene: string | null; scenePrefix: string }) {
  const { pushToast } = useToast();
  const onHoldingError = React.useCallback(
    (message: string) => pushToast({ kind: 'error', title: 'Holding scenes', message }),
    [pushToast],
  );
  const onPinError = React.useCallback(
    (message: string) => pushToast({ kind: 'error', title: 'Pinned card', message }),
    [pushToast],
  );
  const holding = useHoldingSceneControls(onHoldingError);
  const pinned = usePinnedCardControls(onPinError);
  const [disclosure, dispatch] = React.useReducer(nextHoldingDisclosure, currentScene, initialHoldingDisclosure);
  React.useEffect(() => { dispatch({ type: 'scene', scene: currentScene }); }, [currentScene]);
  // Until the effect lands, a new scene is judged afresh rather than by the old manual choice.
  const shown = disclosure.scene === currentScene ? disclosure : initialHoldingDisclosure(currentScene);
  const open = holdingDisclosureOpen(shown, scenePrefix);
  const act = holdingAct(currentScene, scenePrefix);
  const starting = useCountdown(holding.state.startingEndsAt);
  const brb = useCountdown(holding.state.brbEndsAt);
  const summary = holdingSummary({
    holdingStatus: holding.status,
    starting: starting?.label ?? null,
    brb: brb?.label ?? null,
    nextStream: holding.state.nextStream,
    pinStatus: pinned.status,
    pinned: pinned.card !== null,
  });

  return (
    <section className={'lc-section lc-holding' + (open ? ' is-open' : '')} aria-label="scenes and holding">
      <button
        type="button"
        className="lc-disclosure"
        aria-expanded={open}
        aria-controls="lc-holding-body"
        onClick={() => dispatch({ type: 'toggle', scenePrefix })}
      >
        <span className="lc-disclosure-name">scenes &amp; holding</span>
        <span className="lc-disclosure-sum" title={summary}>{summary}</span>
        <span className="lc-disclosure-chev" aria-hidden="true">{open ? '▾' : '▸'}</span>
      </button>
      <div id="lc-holding-body" className="lc-holding-body" hidden={!open}>
        <HoldingScenesControls controls={holding} act={act} />
        <PinnedCardControls controls={pinned} />
      </div>
    </section>
  );
}

/**
 * One scene's clock readout: ticking, negative once overdue, a dash when none is set,
 * "unknown" when the clocks could not be read (never the dash: it may be ticking).
 */
function HoldingReadout({ endsAt, status }: { endsAt: string | null; status: LiveValueStatus }) {
  const reading = useCountdown(endsAt);
  const overdue = status === 'loaded' && reading !== null && reading.msRemaining < 0;
  const text = holdingReadoutText(status, reading ? reading.label : null, '—');
  return (
    <span
      className={'ctrl-holding-readout' + (overdue ? ' is-overdue' : '') + (status === 'failed' ? ' is-unknown' : '')}
      aria-live="off"
    >
      {text}
    </span>
  );
}

/**
 * Countdowns for the Starting soon and Be right back scenes, plus the Ending scene's
 * "next stream" line. A countdown never stops on its own: past zero it runs negative
 * on stream, so the operator sees the same "-02:15" the viewers do and can nudge it.
 * The row for the act on screen (`act`) is marked.
 */
function HoldingScenesControls({ controls, act }: { controls: HoldingControls; act: HoldingAct | null }) {
  const { state, busy, status, stale, retry } = controls;
  const known = status === 'loaded';
  const [nextDraft, setNextDraft] = React.useState<string | null>(null);
  const nextValue = nextDraft ?? state.nextStream;
  useDirtyGuard(nextDraft !== null && nextDraft !== state.nextStream, 'the next-stream line');

  return (
    <div className="ctrl-section ctrl-holding-section">
      {HOLDING_SCENES.map(({ scene, label }) => {
        const endsAt = endsAtFor(state, scene);
        const isSet = endsAt !== null;
        return (
          <div className={'ctrl-holding-row' + (act === scene ? ' is-current' : '')} key={scene} role="group" aria-label={`${label} countdown`}>
            <span className="ctrl-label">{label}</span>
            <HoldingReadout endsAt={endsAt} status={status} />
            <div className="ctrl-holding-buttons">
              {HOLDING_PRESETS.map(minutes => (
                <button
                  className="ctrl-scene-button"
                  type="button"
                  disabled={busy}
                  key={minutes}
                  onClick={() => { void controls.start(scene, minutes); }}
                >
                  {minutes}m
                </button>
              ))}
              <button
                className="ctrl-scene-button"
                type="button"
                disabled={busy || !known || !isSet}
                aria-label={`Subtract ${HOLDING_NUDGE_MINUTES} minutes from ${label}`}
                onClick={() => { void controls.adjust(scene, -HOLDING_NUDGE_MINUTES); }}
              >
                −{HOLDING_NUDGE_MINUTES}
              </button>
              <button
                className="ctrl-scene-button"
                type="button"
                disabled={busy || !known || !isSet}
                aria-label={`Add ${HOLDING_NUDGE_MINUTES} minutes to ${label}`}
                onClick={() => { void controls.adjust(scene, HOLDING_NUDGE_MINUTES); }}
              >
                +{HOLDING_NUDGE_MINUTES}
              </button>
              <button
                className="ctrl-scene-button"
                type="button"
                disabled={busy || !clearOffered(status, isSet)}
                onClick={() => { void controls.clear(scene); }}
              >
                clear
              </button>
            </div>
          </div>
        );
      })}
      <form
        className={'ctrl-holding-row' + (act === 'ending' ? ' is-current' : '')}
        onSubmit={event => {
          event.preventDefault();
          void controls.saveNext(nextValue).then(saved => { if (saved) setNextDraft(null); });
        }}
      >
        <label className="ctrl-label" htmlFor="holding-next-stream">next</label>
        <input
          id="holding-next-stream"
          className="ctrl-holding-input"
          type="text"
          maxLength={140}
          placeholder="Next stream: day and time"
          value={nextValue}
          // Until the saved line is known the field would show it as empty, and a save
          // from there would overwrite it.
          disabled={!known}
          onChange={event => setNextDraft(event.target.value)}
        />
        <button
          className="ctrl-scene-button"
          type="submit"
          disabled={busy || !known || nextValue.trim() === state.nextStream}
        >
          save
        </button>
      </form>
      <ControlProblem
        unreadable={liveValueProblem({ status, stale }, 'the holding-scene countdowns')}
        error={null}
        onRetry={retry}
      />
    </div>
  );
}

/** Matches the server's cap, so the field stops where the card would truncate. */
const PINNED_TOPIC_MAX = 200;

/**
 * The card on stream: what it shows now, a field for the operator's own topic, and
 * clear. Pinning a viewer's question is a button on the chat row, not here — the
 * server reads the message itself, so there is nothing to type for that.
 */
function PinnedCardControls({ controls }: { controls: PinnedControls }) {
  const { card, status, stale, retry, busy, pinTopic, clear } = controls;
  const [draft, setDraft] = React.useState('');
  useDirtyGuard(draft.trim() !== '', 'the pinned topic');
  const readout = pinnedCardReadout(status, card);

  return (
    <div className="ctrl-section ctrl-pinned-section">
      <p className={'ctrl-pinned-readout' + (readout.empty ? ' is-empty' : '')} title={readout.text} aria-live="polite">
        {readout.text}
      </p>
      <form
        className="ctrl-holding-row"
        onSubmit={event => {
          event.preventDefault();
          void pinTopic(draft).then(pinned => { if (pinned) setDraft(''); });
        }}
      >
        <label className="ctrl-label" htmlFor="pinned-topic">pinned</label>
        <input
          id="pinned-topic"
          className="ctrl-holding-input"
          type="text"
          maxLength={PINNED_TOPIC_MAX}
          placeholder="A topic to put on stream"
          value={draft}
          onChange={event => setDraft(event.target.value)}
        />
        <button className="ctrl-scene-button" type="submit" disabled={busy || draft.trim() === ''}>
          pin topic
        </button>
        <button
          className="ctrl-scene-button"
          type="button"
          disabled={busy || !clearOffered(status, card !== null)}
          onClick={() => { void clear(); }}
        >
          clear
        </button>
      </form>
      <ControlProblem
        unreadable={liveValueProblem({ status, stale }, 'the pinned card')}
        error={null}
        onRetry={retry}
      />
    </div>
  );
}
