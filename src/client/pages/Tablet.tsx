import React from 'react';
import type { HoldingScene, ObsStatus } from '../../shared/api';
import { AutomodQuickActions } from '../automod';
import { TabletChatPanel } from '../tabletChat';
import { TabletQuickActions } from '../quickActions';
import { useClipButtons } from '../clips';
import { useCountdown } from '../countdown';
import { endsAtFor, useHoldingSceneControls } from '../holdingScenes';
import { usePinnedCardControls } from '../pinnedCard';
import { activeChecklist, checklistProgress, checklistShowFace, useChecklistControls } from '../checklists';
import { clearOffered, holdingReadoutText, liveValueProblem, pinnedCardReadout } from '../controlFaces';
import { ControlProblem } from '../ui/controlProblem';
import type { LiveValueStatus } from '../liveValue';
import { MEDIA_MUTE_LABEL, useMediaMute } from '../mediaMute';
import { useSocket } from '../realtime';
import { useSoundButtons } from '../sounds';
import { sceneLabel, switchableScenes } from '../scenes';
import {
  getObsStatus,
  playClipButton,
  playSoundButton,
  switchObsScene,
  triggerObsTransition,
} from '../services/dashboard';
import { errorMessage } from '../errors';
import { obsNotice } from '../obsNotice';
import { obsConnectionDot, obsConnectionLabel } from '../connectionWords';
import { EmptyState } from '../ui/emptyState';
import { ListUnavailable, SettingsAnnouncer } from './settings/shared';
import { listFace } from './settings/listState';
import { Icon } from '../ui/icons';

// Dropping focus after a tap keeps a tablet's on-screen button from staying
// visually "stuck" highlighted. Keyboard activation (Enter/Space) also fires
// onClick but reports an empty pointerType and detail 0 — leave that focus in
// place so keyboard navigation isn't disrupted.
function blurIfPointer(event: React.MouseEvent<HTMLButtonElement>): void {
  const { pointerType } = event.nativeEvent as PointerEvent;
  if (pointerType || event.detail > 0) event.currentTarget.blur();
}

const emptyObsStatus: ObsStatus = {
  connected: false,
  scenes: [],
  scenePrefix: '',
  currentProgramScene: null,
  currentPreviewScene: null,
  studioMode: false,
  lastError: null,
  updatedAt: new Date(0).toISOString(),
};

function useObsStatus() {
  const [obsStatus, setObsStatus] = React.useState<ObsStatus>(emptyObsStatus);
  const [error, setError] = React.useState<string | null>(null);
  // Until the first status lands, `emptyObsStatus` says "disconnected" — which is a
  // placeholder, not a fact, and must not be reported as OBS being down.
  const [loaded, setLoaded] = React.useState(false);

  React.useEffect(() => {
    getObsStatus()
      .then((status) => {
        setObsStatus(status);
        setLoaded(true);
        setError(null);
      })
      .catch((caught: unknown) => {
        setError(errorMessage(caught, 'Failed to load OBS status'));
      });
  }, []);

  useSocket<ObsStatus>(
    'obs:status',
    React.useCallback((nextStatus) => {
      setObsStatus(nextStatus);
      setLoaded(true);
      setError(null);
    }, []),
  );

  return { obsStatus, setObsStatus, loaded, error };
}

const HOLDING_PRESETS = [5, 10, 15] as const;
const HOLDING_SCENES: { scene: HoldingScene; label: string }[] = [
  { scene: 'starting', label: 'Starting soon' },
  { scene: 'brb', label: 'Be right back' },
];

function HoldingReadout({ endsAt, status }: { endsAt: string | null; status: LiveValueStatus }) {
  const reading = useCountdown(endsAt);
  // Never "no countdown" off a failed load: the scene may be counting down on stream.
  return <span className="holding-readout">{holdingReadoutText(status, reading ? reading.label : null, 'no countdown')}</span>;
}

/**
 * Set or clear the Starting soon and Be right back countdowns from the tablet. Fine
 * adjustment and the Ending scene's "next stream" line stay on the dashboard.
 */
function TabletHoldingScenes({ onError }: { onError: (message: string) => void }) {
  const { state, status, busy, start, clear } = useHoldingSceneControls(onError);
  return (
    <section className="tablet-panel holding-panel">
      <div className="tablet-panel-header">
        <div>
          <p className="eyebrow">Scenes</p>
          <h2>Countdowns</h2>
        </div>
      </div>
      {HOLDING_SCENES.map(({ scene, label }) => {
        const endsAt = endsAtFor(state, scene);
        return (
          <div className="media-group" key={scene}>
            <p className="media-group-label">{label} <HoldingReadout endsAt={endsAt} status={status} /></p>
            <div className="tablet-button-grid">
              {HOLDING_PRESETS.map(minutes => (
                <button
                  key={minutes}
                  disabled={busy}
                  onClick={event => { blurIfPointer(event); void start(scene, minutes); }}
                >
                  {minutes} min
                </button>
              ))}
              <button
                disabled={busy || !clearOffered(status, endsAt !== null)}
                onClick={event => { blurIfPointer(event); void clear(scene); }}
              >
                Clear
              </button>
            </div>
          </div>
        );
      })}
    </section>
  );
}

/**
 * What the pinned card shows and a clear button. Pinning a question is a button on a
 * chat row (the chat panel is on this surface too); topic entry stays on the dashboard.
 */
function TabletPinnedCard({ onError }: { onError: (message: string) => void }) {
  const { card, status, busy, clear } = usePinnedCardControls(onError);
  return (
    <section className="tablet-panel pinned-panel">
      <div className="tablet-panel-header">
        <div>
          <p className="eyebrow">On stream</p>
          <h2>Pinned card</h2>
        </div>
      </div>
      <p className="media-group-label">{pinnedCardReadout(status, card).text}</p>
      <div className="tablet-button-grid">
        <button
          disabled={busy || !clearOffered(status, card !== null)}
          onClick={event => { blurIfPointer(event); void clear(); }}
        >
          Clear
        </button>
      </div>
    </section>
  );
}

/**
 * The active game checklist, for ticking goals off mid-game with a finger: each item is
 * a full-width button, plus the "show on stream" switch and a list picker (a game with
 * a linked list picks its own; this is for the rest). Renaming, adding and reordering
 * stay in Settings → Checklists and the dashboard.
 *
 * Nothing is drawn as known before it is: an unread switch is not "off" and an unread
 * state is not "no list" (checklistShowFace, liveValueProblem).
 */
function TabletChecklist({ onError }: { onError: (message: string) => void }) {
  const { state, status, stale, retry, busy, setActive, setShow, setDone } = useChecklistControls(onError);
  const known = status === 'loaded';
  const active = activeChecklist(state);
  const progress = active ? checklistProgress(active) : null;
  const show = checklistShowFace(status, state.showOnStream);
  return (
    <section className="tablet-panel checklist-tablet-panel">
      <div className="tablet-panel-header">
        <div>
          <p className="eyebrow">Checklist{progress ? ` · ${progress.done}/${progress.total} done` : ''}</p>
          <h2>{active ? active.title : 'Checklist'}</h2>
        </div>
        <button
          type="button"
          className={'checklist-show-button' + (show.pressed ? ' active' : '')}
          aria-pressed={show.pressed}
          disabled={busy || show.locked}
          onClick={event => { blurIfPointer(event); void setShow(!state.showOnStream); }}
          title="Whether /overlay/checklist draws the active list"
        >
          {/* The words are the button's name and state; the glyph only repeats them. */}
          <Icon name="broadcast" size={18} aria-hidden="true" focusable="false" />
          <span>{show.label}</span>
        </button>
      </div>

      {known && state.lists.length > 0 ? (
        <select
          className="checklist-tablet-select"
          aria-label="Active checklist"
          value={state.activeChecklistId ?? ''}
          disabled={busy}
          onChange={event => { void setActive(event.target.value || null); }}
        >
          <option value="">No list</option>
          {state.lists.map(list => <option key={list.id} value={list.id}>{list.title}</option>)}
        </select>
      ) : null}

      {known && state.lists.length === 0 ? (
        <EmptyState size="note" title="No checklists yet">Make one in Settings → Checklists.</EmptyState>
      ) : null}
      {known && state.lists.length > 0 && !active ? (
        <p className="media-group-label checklist-tablet-note">No list active. Pick one above.</p>
      ) : null}
      {known && active && active.items.length === 0 ? (
        <p className="media-group-label checklist-tablet-note">Nothing on this list yet. Add items on the dashboard.</p>
      ) : null}

      {active && active.items.length > 0 ? (
        <ul className="checklist-tablet-items" aria-label={`${active.title} items`}>
          {active.items.map(item => (
            <li key={item.id}>
              <button
                type="button"
                className={'checklist-tablet-item' + (item.done ? ' is-done' : '')}
                aria-pressed={item.done}
                disabled={busy}
                onClick={event => { blurIfPointer(event); void setDone(active.id, item.id, !item.done); }}
              >
                <span className="checklist-tablet-box" aria-hidden="true">
                  {item.done ? <Icon name="check" size={18} aria-hidden="true" focusable="false" /> : null}
                </span>
                <span className="checklist-tablet-text">{item.text}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}

      <ControlProblem
        unreadable={liveValueProblem({ status, stale }, 'the checklists')}
        error={null}
        onRetry={retry}
        className="tablet-error tablet-error--action"
      />
    </section>
  );
}

/**
 * One soundboard group. A failed load is "unavailable" with a Retry, and a load still
 * in flight says so: both used to fall through to "No sounds yet" (see listFace).
 */
function MediaButtons({
  load,
  noun,
  empty,
  onPlay,
}: {
  load: { items: { id: string; label: string }[]; loading: boolean; error: string | null; retry: () => void };
  noun: string;
  empty: React.ReactNode;
  onPlay: (id: string) => void;
}) {
  const face = listFace({ loading: load.loading, loadFailed: load.error !== null, count: load.items.length });
  if (face === 'unavailable') {
    return <ListUnavailable size="note" title={`${noun} unavailable`} onRetry={load.retry} retrying={load.loading} />;
  }
  if (face === 'loading') return <EmptyState size="note" title={`Loading ${noun.toLowerCase()}…`} />;
  if (face === 'empty') return <>{empty}</>;
  return (
    <>
      {load.items.map(item => (
        <button key={item.id} onClick={event => { blurIfPointer(event); onPlay(item.id); }}>
          {item.label}
        </button>
      ))}
    </>
  );
}

export function TabletPage() {
  const { obsStatus, setObsStatus, loaded: obsLoaded, error: statusError } = useObsStatus();
  const sounds = useSoundButtons();
  const clips = useClipButtons();
  const media = useMediaMute();
  // Until the server has said, the button is neither lit nor dark as if it knew.
  const muteKnown = media.status === 'loaded';
  const muteProblem = media.error ?? (media.status === 'failed' ? 'Could not read whether commands are muted.' : null);
  const [pendingAction, setPendingAction] = React.useState<string | null>(null);
  const [commandError, setCommandError] = React.useState<string | null>(null);

  const scenes = switchableScenes(obsStatus.scenes, obsStatus.scenePrefix);
  const currentProgram = obsStatus.currentProgramScene;
  // The gold scene button already marks the live scene, so the Program readout is
  // only worth showing when the current program has no button (a non-switchable
  // scene, or nothing selected yet).
  const programOffList = currentProgram === null || !scenes.includes(currentProgram);
  const obsUnavailable = !obsStatus.connected;
  const hasScenes = scenes.length > 0;
  const controlsDisabled = obsUnavailable || Boolean(pendingAction);
  // Null until a status has arrived: `emptyObsStatus` says disconnected, which is a
  // placeholder, not something OBS or Narya reported.
  const obsConnected = obsLoaded ? obsStatus.connected : null;
  const connectionClass = 'tablet-status-dot ' + obsConnectionDot(obsConnected);
  const notice = obsNotice({ obsStatus, loaded: obsLoaded, statusError, commandError });

  async function runObsCommand(action: string, command: () => Promise<{ obsStatus?: ObsStatus }>) {
    setPendingAction(action);
    setCommandError(null);
    try {
      const result = await command();
      if (result.obsStatus) setObsStatus(result.obsStatus);
    } catch (caught: unknown) {
      setCommandError(errorMessage(caught, 'OBS command failed'));
    } finally {
      setPendingAction(null);
    }
  }

  function playSound(id: string) {
    void playSoundButton(id).catch((caught: unknown) => {
      setCommandError(errorMessage(caught, `Failed to play sound ${id}`));
    });
  }

  function playClip(id: string) {
    void playClipButton(id).catch((caught: unknown) => {
      setCommandError(errorMessage(caught, `Failed to play clip ${id}`));
    });
  }

  return (
    <main className="tablet-shell">
      <header>
        <div>
          <p className="eyebrow">Tablet Panel</p>
          <h1>Stream Controls</h1>
        </div>
        <a className="tablet-back-link" href="/">Dashboard</a>
      </header>

      <div className="tablet-control-grid">
        <div className="tablet-column">
          <section className="tablet-panel obsPanel">
            <div className="tablet-panel-header">
              <div>
                <p className="eyebrow">OBS</p>
                <h2>Scene Control</h2>
              </div>
              <div className="tablet-status-group">
                <span className="tablet-status">
                  <span className={connectionClass} />
                  {obsConnectionLabel(obsConnected)}
                </span>
                {/* Studio mode is something OBS reports. While OBS is unreachable the
                    server zeroes it, so "Studio off" would be a claim nobody made. */}
                {obsStatus.connected ? (
                  <span className="tablet-status">
                    <span className={'tablet-status-dot ' + (obsStatus.studioMode ? 'connected' : 'idle')} />
                    Studio {obsStatus.studioMode ? 'On' : 'Off'}
                  </span>
                ) : null}
              </div>
            </div>

            {/* Same reasoning for the Program readout: "None" while offline is not
                what is on stream, it is only what this page does not know. */}
            {obsStatus.connected && (programOffList || obsStatus.studioMode) ? (
              <div className="obs-scene-summary">
                {programOffList ? (
                  <div>
                    <span>Program</span>
                    <b>{currentProgram ?? 'None'}</b>
                  </div>
                ) : null}
                {obsStatus.studioMode ? (
                  <div>
                    <span>Preview</span>
                    <b>{obsStatus.currentPreviewScene ?? 'None'}</b>
                  </div>
                ) : null}
              </div>
            ) : null}

            {notice ? (
              <div
                className={'tablet-error' + (notice.tone === 'offline' ? ' tablet-error--offline' : '')}
                role="status"
                title={notice.detail ?? undefined}
              >
                <p>{notice.message}</p>
                {notice.detail ? <p className="tablet-error-detail">{notice.detail}</p> : null}
              </div>
            ) : null}

            {/* While OBS is offline the notice above already says the buttons come
                back on reconnect, so an empty grid says nothing more. A connected OBS
                with no scenes is the only case left to explain. */}
            {hasScenes ? (
              <div className="tablet-button-grid sceneGrid">
                {scenes.map(scene => {
                  const isCurrent = scene === obsStatus.currentProgramScene;
                  const className = isCurrent ? 'scene-button current' : 'scene-button';
                  const isPending = pendingAction === `scene:${scene}`;
                  return (
                    <button
                      className={className}
                      disabled={controlsDisabled || isCurrent}
                      key={scene}
                      onClick={() => {
                        void runObsCommand(`scene:${scene}`, () => switchObsScene(scene));
                      }}
                    >
                      <span>{sceneLabel(scene, obsStatus.scenePrefix)}</span>
                      {isPending ? <small>Switching</small> : null}
                    </button>
                  );
                })}
              </div>
            ) : obsStatus.connected ? (
              <EmptyState size="note" title="No scenes">OBS reports no scenes to switch between.</EmptyState>
            ) : null}

            {obsStatus.studioMode ? (
              <button
                className="transition-button"
                disabled={controlsDisabled}
                onClick={() => {
                  void runObsCommand('transition', triggerObsTransition);
                }}
              >
                <span>Transition</span>
                <small>{pendingAction === 'transition' ? 'Running' : 'Take preview live'}</small>
              </button>
            ) : null}
          </section>

          <TabletQuickActions />

          <TabletHoldingScenes onError={setCommandError} />

          <TabletPinnedCard onError={setCommandError} />

          <TabletChecklist onError={setCommandError} />

          <section className="tablet-panel media-panel">
            <div className="tablet-panel-header">
              <div>
                <p className="eyebrow">Soundboard</p>
                <h2>Media</h2>
              </div>
              <button
                type="button"
                className={'tablet-mute-button' + (muteKnown && media.muted ? ' active' : '')}
                aria-pressed={muteKnown ? media.muted : undefined}
                disabled={media.busy || !muteKnown}
                onClick={event => { blurIfPointer(event); media.toggle(!media.muted); }}
                title="Silences media commands (Actions marked Quick Disable). Redemptions on unflagged actions still play."
              >
                {/* The words are the button's name; the glyph only repeats them. */}
                <Icon name={muteKnown && media.muted ? 'speaker-off' : 'speaker'} size={18} aria-hidden="true" focusable="false" />
                <span>{!muteKnown ? 'Mute state unknown' : media.muted ? 'Media commands muted' : MEDIA_MUTE_LABEL}</span>
              </button>
            </div>

            <SettingsAnnouncer error={muteProblem} />
            {muteProblem ? (
              <div className="tablet-error tablet-error--action">
                <p aria-hidden="true">{muteProblem}</p>
                {!media.error ? (
                  <button type="button" className="modbtn" onClick={media.retry}>Retry</button>
                ) : null}
              </div>
            ) : null}

            <div className="media-group">
              <p className="media-group-label">Sounds</p>
              <div className="tablet-button-grid">
                <MediaButtons
                  load={sounds}
                  noun="Sounds"
                  empty={<EmptyState size="note" title="No sounds yet">Add sound buttons in Settings → Content.</EmptyState>}
                  onPlay={playSound}
                />
              </div>
            </div>

            <div className="media-group">
              <p className="media-group-label">Clips</p>
              <div className="tablet-button-grid">
                <MediaButtons
                  load={clips}
                  noun="Clips"
                  empty={<EmptyState size="note" title="No clips yet">Add clip buttons in Settings → Content.</EmptyState>}
                  onPlay={playClip}
                />
              </div>
            </div>
          </section>
        </div>

        <div className="tablet-column">
          <section className="tablet-panel automod-panel">
            <div className="tablet-panel-header">
              <div>
                <p className="eyebrow">Moderation</p>
                <h2>AutoMod Queue</h2>
              </div>
            </div>
            <AutomodQuickActions />
          </section>

          <TabletChatPanel />
        </div>
      </div>
    </main>
  );
}
