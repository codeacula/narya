import React from 'react';
import { CHECKLIST_ITEM_TEXT_MAX, type CategoryModulesResponse, type DashboardStatus, type HoldingScenesState, type ObsStatus } from '../../shared/api';
import { TabletChatPanel, useTabletLive, type TabletLive } from '../tabletChat';
import { useClipButtons } from '../clips';
import { useCountdown } from '../countdown';
import { useHoldingSceneControls } from '../holdingScenes';
import { usePinnedCardControls } from '../pinnedCard';
import { STREAM_STATUS_MAX_LENGTH, useStreamStatusEditor } from '../streamStatus';
import { activeChecklist, checklistProgress, checklistShowFace, renamedItemText, useChecklistControls } from '../checklists';
import { clearOffered, liveValueProblem, pinnedCardReadout } from '../controlFaces';
import { ControlProblem } from '../ui/controlProblem';
import { MEDIA_RESUME_LABEL, mediaPauseLabel, mediaPausedForBreak, mediaPausedLine, useMediaPause, type MediaPause } from '../mediaPause';
import { SettingsLink } from '../ui/settingsLink';
import { useSocket } from '../realtime';
import { useSoundButtons } from '../sounds';
import { sceneLabel, switchableScenes } from '../scenes';
import { holdingAct } from '../holdingDisclosure';
import { useLiveValueState } from '../liveValue';
import { useLoadOnce } from '../loadOnce';
import { EMPTY_OBS_STATUS } from '../dashboardStatus';
import {
  getCategoryModules,
  getMediaAssets,
  getObsStatus,
  pinChatMessage,
  playClipButton,
  playSoundButton,
  runPrerollAds,
  sendChatMessage,
  sendViewerShoutout,
  switchObsScene,
  triggerObsTransition,
} from '../services/dashboard';
import { errorMessage } from '../errors';
import { obsNotice } from '../obsNotice';
import { obsConnectionLabel } from '../connectionWords';
import { ListUnavailable, SettingsAnnouncer } from './settings/shared';
import { Icon } from '../ui/icons';
import { useStatBarModel } from '../ui/statBarModel';
import { categoryReading, tabletAdLine, UNKNOWN_VALUE } from '../ui/statBarText';
import { QuickActionsGrid } from '../ui/panels/QuickActionsGrid';
import { AttentionDismissAll, AttentionPanel } from '../ui/panels/AttentionPanel';
import { QueuesPanel } from '../ui/panels/QueuesPanel';
import { usePlaybackQueues, useStopAll, type PlaybackQueuesController } from '../playbackQueues';
import { useAttention, useAttentionSettings } from '../attention';
import type { AttentionActionDeps } from '../attentionRows';
import { useAutomodQueue, type AutomodQueueController } from '../automod';
import {
  buildPads,
  formatPadLength,
  padLengthMs,
  padPlayFace,
  stopAfterForSrc,
  useFileDurations,
  usePadPlayback,
  visiblePads,
  type Pad,
} from '../soundPads';
import {
  backScene,
  breakPauseOnSceneChange,
  breakNudge,
  loadBreakDefaults,
  loadBreakRecord,
  saveBreakDefaults,
  saveBreakRecord,
  startBreak,
  type BreakDefaults,
  type BreakMinutes,
  type BreakRecord,
} from '../breakPlan';
import { BreakCard, BreakSheet, breakStatusLine } from '../tabletBreak';

/**
 * The tablet (2026-12 redesign, docs/design/2026-12-redesign/tablet.html).
 *
 * Landscape (1368×912) never scrolls as a page: a 60px top bar, then the controls on the
 * left (scenes, quick actions, every sound and clip pad, a dock with the checklist and
 * the pinned card) and, on the right, "Needs you" over chat, each scrolling on its own.
 * Portrait (912×1368) stacks the same pieces: controls on top, Needs you and chat below.
 * Every control is at least 44px tall; AutoMod's Allow and Deny are 48px, apart.
 */

// Dropping focus after a tap keeps a tablet's on-screen button from staying
// visually "stuck" highlighted. Keyboard activation (Enter/Space) also fires
// onClick but reports an empty pointerType and detail 0 — leave that focus in
// place so keyboard navigation isn't disrupted.
function blurIfPointer(event: React.MouseEvent<HTMLButtonElement>): void {
  const { pointerType } = event.nativeEvent as PointerEvent;
  if (pointerType || event.detail > 0) event.currentTarget.blur();
}

function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = React.useState(() => typeof window !== 'undefined' && window.matchMedia(query).matches);
  React.useEffect(() => {
    const list = window.matchMedia(query);
    const update = () => setMatches(list.matches);
    update();
    list.addEventListener('change', update);
    return () => list.removeEventListener('change', update);
  }, [query]);
  return matches;
}

function useObsStatus() {
  const [obsStatus, setObsStatus] = React.useState<ObsStatus>(EMPTY_OBS_STATUS);
  const [error, setError] = React.useState<string | null>(null);
  // Until the first status lands, `EMPTY_OBS_STATUS` says "disconnected" — which is a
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

/* ---------------- Top bar ---------------- */

type StatBarModel = ReturnType<typeof useStatBarModel>;

/** The dashboard's status readings (uptime ticker, ad countdown, ad availability) for the tablet. */
function useTabletStatBarModel(status: DashboardStatus): StatBarModel {
  return useStatBarModel({
    clock24: false,
    // The tablet runs an ad only from the break sheet, which is its own confirmation;
    // the model's armed press is not used here.
    onRunPreroll: () => {},
    prerollBusy: false,
    twitchMissingScopes: status.twitchMissingScopes,
    streamActive: status.streamActive,
    uptimeSeconds: status.uptimeSeconds,
    uptimeSource: status.uptimeSource,
    viewerCount: status.viewerCount,
    bitrateKbps: status.bitrateKbps,
    congestion: status.congestion,
    totalFrames: status.totalFrames,
    droppedFrames: status.droppedFrames,
    laggedFrames: status.laggedFrames,
    adBreakEndsAt: status.adBreakEndsAt,
    adScheduleStatus: status.adScheduleStatus,
    adScheduleError: status.adScheduleError,
    nextAdAt: status.nextAdAt,
    adBreakDurationSeconds: status.adBreakDurationSeconds,
    prerollFreeTimeSeconds: status.prerollFreeTimeSeconds,
    snoozeCount: status.snoozeCount,
    obsConnected: status.obsConnected,
  });
}

function TabletTopBar({
  status,
  statusKnown,
  model,
  scene,
  category,
  media,
}: {
  status: DashboardStatus;
  statusKnown: boolean;
  model: StatBarModel;
  scene: string | null;
  category: string | null;
  media: MediaPause;
}) {
  const live = statusKnown ? status.streamActive : null;
  const ad = tabletAdLine(model.adCountdown);
  const paused = media.paused === true;

  return (
    <header className="tb-top">
      <span className={'tb-live' + (live === true ? ' is-live' : '')}>
        <span className={'live-dot' + (live === true ? '' : ' offline')} aria-hidden="true" />
        {live === true ? <>{model.uptime} <small>live</small></> : live === false ? <small>offline</small> : <small>—</small>}
      </span>
      {scene || category ? (
        <span className="tb-stat tb-stat--scene">
          {scene ? <b>{scene}</b> : null}
          {scene && category ? ' · ' : null}
          {category ?? null}
        </span>
      ) : null}
      {status.viewerCount !== null ? <span className="tb-stat"><b>{status.viewerCount}</b> viewers</span> : null}
      {ad ? <span className={'tb-stat' + (model.adCountdown?.mode === 'active' ? ' is-warning' : '')}>{ad}</span> : null}
      <span className="tb-top-spacer" />
      <button
        type="button"
        className={'tb-mediapause' + (paused ? ' is-on' : '')}
        disabled={media.busy || media.paused === null}
        onClick={event => { blurIfPointer(event); media.toggle(event.detail); }}
        title={paused
          ? `${mediaPausedLine(media.waiting)}. Media redeems wait there and play, in order, when you resume it.`
          : 'Pausing holds media redeems in the Media queue until you resume it. Nothing is dropped.'}
      >
        <span className="tb-mediapause-glyph" aria-hidden="true">{paused ? '▶' : '⏸'}</span>
        <span>{media.paused === null ? (media.status === 'loaded' ? 'No Media queue' : 'Media queue unknown') : mediaPauseLabel(paused)}</span>
        {paused && media.waiting > 0 ? <span className="tb-mediapause-count">{media.waiting} waiting</span> : null}
      </button>
      <a className="tb-iconlink" href="/">dashboard ↗</a>
    </header>
  );
}

/* ---------------- Scenes ---------------- */

/**
 * The small line under a scene button: its countdown (while it is on screen, or still
 * ahead), or "live" for the one on stream. A countdown left over from an earlier break
 * that has run out is not news on a button nobody is looking at.
 */
function SceneSub({ endsAt, isCurrent, fallback }: { endsAt: string | null; isCurrent: boolean; fallback: string | null }) {
  const reading = useCountdown(endsAt);
  const text = reading && (isCurrent || reading.msRemaining > 0) ? reading.label : fallback;
  return text ? <small>{text}</small> : null;
}

function TabletScenes({
  obsStatus,
  obsLoaded,
  streamActive,
  holding,
  pendingAction,
  notice,
  onSwitch,
  onBreak,
  onTransition,
}: {
  obsStatus: ObsStatus;
  obsLoaded: boolean;
  streamActive: boolean | null;
  holding: HoldingScenesState;
  pendingAction: string | null;
  notice: ReturnType<typeof obsNotice>;
  onSwitch: (scene: string) => void;
  /** The BRB scene's button opens the break sheet instead of switching at once. */
  onBreak: (scene: string) => void;
  onTransition: () => void;
}) {
  const scenes = switchableScenes(obsStatus.scenes, obsStatus.scenePrefix);
  const current = obsStatus.currentProgramScene;
  const controlsDisabled = !obsStatus.connected || Boolean(pendingAction);
  // The gold button marks the live scene, so the program is only named when it has no
  // button (a non-switchable scene).
  const programOffList = obsStatus.connected && current !== null && !scenes.includes(current);
  const aside = !obsLoaded ? null
    : !obsStatus.connected ? obsConnectionLabel(false)
      : obsStatus.studioMode ? `studio · preview ${obsStatus.currentPreviewScene ? sceneLabel(obsStatus.currentPreviewScene, obsStatus.scenePrefix) : 'none'}`
        : programOffList ? `program · ${current}`
          : obsConnectionLabel(true);

  return (
    <section className="tb-section" aria-label="Scenes">
      <div className="tb-eyebrow">
        <span>scene</span>
        {aside ? <span className="tb-chip">{aside}</span> : null}
      </div>
      {notice ? (
        <p className={'tb-note' + (notice.tone === 'offline' ? ' tb-note--warning' : ' tb-note--problem')} role="status" title={notice.detail ?? undefined}>
          {notice.message}
        </p>
      ) : null}
      {scenes.length > 0 ? (
        <div className="tb-scenes" role="group" aria-label="Switch OBS scene">
          {scenes.map(scene => {
            const isCurrent = scene === current;
            const act = holdingAct(scene, obsStatus.scenePrefix);
            const endsAt = act === 'starting' ? holding.startingEndsAt : act === 'brb' ? holding.brbEndsAt : null;
            const fallback = pendingAction === `scene:${scene}` ? 'switching…'
              : isCurrent ? (streamActive === true ? 'live' : 'current')
                : act === 'brb' ? 'pick a time' : null;
            return (
              <button
                key={scene}
                type="button"
                className={'tb-scene' + (isCurrent ? ' is-current' : '') + (act ? ` tb-scene--${act}` : '')}
                aria-pressed={isCurrent}
                aria-haspopup={act === 'brb' && !isCurrent ? 'dialog' : undefined}
                disabled={controlsDisabled || isCurrent}
                onClick={event => { blurIfPointer(event); if (act === 'brb') onBreak(scene); else onSwitch(scene); }}
              >
                <span>{sceneLabel(scene, obsStatus.scenePrefix)}</span>
                <SceneSub endsAt={endsAt} isCurrent={isCurrent} fallback={fallback} />
              </button>
            );
          })}
          {obsStatus.studioMode ? (
            <button type="button" className="tb-scene tb-scene--transition" disabled={controlsDisabled} onClick={onTransition}>
              <span>Transition</span>
              <small>{pendingAction === 'transition' ? 'running…' : 'preview → live'}</small>
            </button>
          ) : null}
        </div>
      ) : obsStatus.connected ? (
        <p className="tb-note">OBS reports no scenes to switch between.</p>
      ) : null}
    </section>
  );
}

/* ---------------- Pads ---------------- */

const SOUND_ACCENTS = ['var(--gold-500)', 'var(--danger-base)', 'var(--note-base)', 'var(--info-base)', 'var(--success-base)', 'var(--silver-400)'];
/** Portrait shows this many tiles of pads (the last one "more") before the stop-all tile. */
const PORTRAIT_PAD_SLOTS = 11;

function TabletPads({ portrait, dimmed, queues, onError }: { portrait: boolean; dimmed: boolean; queues: PlaybackQueuesController; onError: (message: string) => void }) {
  const sounds = useSoundButtons();
  const clips = useClipButtons();
  // Only for the stop-after lengths: without it the pads still play, they just show
  // fewer lengths, so a failed read stays quiet.
  const assets = useLoadOnce(getMediaAssets, 'Could not load the media library');
  const pads = React.useMemo(() => buildPads(sounds.items, clips.items), [sounds.items, clips.items]);
  const durations = useFileDurations(React.useMemo(() => pads.map(pad => pad.src), [pads]));
  const playback = usePadPlayback(durations);
  const [expanded, setExpanded] = React.useState(false);
  const hold = useStopAll(queues, onError);

  const lengthOf = (pad: Pad) => padLengthMs({ fileMs: durations.get(pad.src), stopAfterMs: stopAfterForSrc(assets.items, pad.src) });

  const play = (pad: Pad) => {
    const request = pad.kind === 'sound' ? playSoundButton(pad.id) : playClipButton(pad.id);
    void request.then(playback.note).catch((caught: unknown) => onError(errorMessage(caught, `Could not play ${pad.label}`)));
  };

  // Stop all is a hold (useStopAll): the pads' own progress bars stop with it.
  const stopAll = (detail: number) => {
    if (detail <= 1) playback.clear();
    hold.stopAll(detail);
  };

  const loading = (sounds.loading && sounds.items.length === 0 && !sounds.error) || (clips.loading && clips.items.length === 0 && !clips.error);
  const { shown, hidden } = visiblePads(pads, expanded || !portrait, PORTRAIT_PAD_SLOTS);
  const soundCount = sounds.items.length;
  const clipCount = clips.items.length;

  return (
    <section className={'tb-section tb-pads-section' + (dimmed ? ' is-dimmed' : '')} aria-label="Sounds and clips">
      <div className="tb-eyebrow">
        <span>sounds · {sounds.error ? '?' : soundCount}{dimmed ? ' · Media paused, pads still play' : ''}</span>
        <span>clips · {clips.error ? '?' : clipCount}</span>
      </div>
      {sounds.error ? <ListUnavailable size="note" title="Sounds unavailable" onRetry={sounds.retry} retrying={sounds.loading} /> : null}
      {clips.error ? <ListUnavailable size="note" title="Clips unavailable" onRetry={clips.retry} retrying={clips.loading} /> : null}
      {loading ? <p className="tb-note">Loading sounds and clips…</p> : null}
      {!loading && pads.length === 0 && !sounds.error && !clips.error ? (
        <p className="tb-note">No sounds or clips yet. Add sound and clip buttons in <SettingsLink section="content" />.</p>
      ) : null}
      <div className="tb-pads" role="group" aria-label="Pads">
        {shown.map((pad, index) => {
          const length = lengthOf(pad);
          const face = padPlayFace(playback.plays, pad.src, playback.now);
          const accent = pad.kind === 'clip' ? 'var(--note-fg)' : SOUND_ACCENTS[Math.floor(index / 2) % SOUND_ACCENTS.length];
          const tag = [pad.kind === 'clip' ? 'clip' : null, length !== null ? formatPadLength(length) : null].filter(Boolean).join(' ');
          return (
            <button
              key={pad.key}
              type="button"
              className={`tb-pad tb-pad--${pad.kind}` + (face.playing ? ' is-playing' : '')}
              style={{ '--pad-accent': accent } as React.CSSProperties}
              aria-label={`Play ${pad.kind === 'clip' ? 'clip ' : ''}${pad.label}${length !== null ? `, ${formatPadLength(length)}` : ''}`}
              onClick={event => { blurIfPointer(event); play(pad); }}
            >
              {tag ? <span className="tb-pad-len" aria-hidden="true">{tag}</span> : null}
              <span className="tb-pad-name">{pad.label}</span>
              {face.progress !== null ? (
                <span className="tb-pad-prog" aria-hidden="true" style={{ width: `${Math.round(face.progress * 1000) / 10}%` }} />
              ) : null}
            </button>
          );
        })}
        {hidden > 0 ? (
          <button type="button" className="tb-pad tb-pad--more" aria-expanded={false} onClick={() => setExpanded(true)}>
            <span className="tb-pad-name">more · {hidden}</span>
          </button>
        ) : portrait && expanded && pads.length > PORTRAIT_PAD_SLOTS ? (
          <button type="button" className="tb-pad tb-pad--more" aria-expanded={true} onClick={() => setExpanded(false)}>
            <span className="tb-pad-name">fewer</span>
          </button>
        ) : null}
        {/* Always shown: Stop all also holds the queues, so it matters with no pads. */}
        <button
          type="button"
          className="tb-pad tb-pad--stop"
          disabled={hold.stopping}
          onClick={event => { blurIfPointer(event); stopAll(event.detail); }}
          title="Stop every sound and clip on stream, put what each queue was playing back at its front, and pause the queues"
        >
          <span className="tb-pad-name"><span aria-hidden="true">■ </span>stop all</span>
        </button>
        {hold.held ? (
          <button
            type="button"
            className="tb-pad tb-pad--resume"
            disabled={hold.resuming}
            aria-label={`Resume all. ${hold.line ?? ''}`}
            onClick={event => { blurIfPointer(event); hold.resumeAll(event.detail); }}
            title={hold.line ?? 'Resume the queues Stop all paused'}
          >
            <span className="tb-pad-name"><span aria-hidden="true">▶ </span>resume all</span>
          </button>
        ) : null}
      </div>
      {hold.line ? <p className="tb-note" role="status">{hold.line}. What was cut plays again first.</p> : null}
    </section>
  );
}

/* ---------------- Dock: checklist and pinned card ---------------- */

/**
 * The active game checklist, for ticking goals off mid-game with a finger, with the
 * "show on stream" switch and a list picker. Items can be added, renamed and removed
 * here too: "add" opens a field that stays open for several in a row, and "edit" turns
 * each item into a name field with a remove button, so a stray tap mid-game ticks
 * rather than edits or deletes.
 * Renaming lists and reordering stay in Settings → Checklists and the dashboard.
 * Nothing is drawn as known before it is: an unread switch is not "off" and an
 * unread state is not "no list".
 */
function TabletChecklistCard({ onError }: { onError: (message: string) => void }) {
  const { state, status, stale, retry, busy, setActive, setShow, setDone, addItem, renameItem, removeItem } = useChecklistControls(onError);
  const known = status === 'loaded';
  const active = activeChecklist(state);
  const progress = active ? checklistProgress(active) : null;
  const show = checklistShowFace(status, state.showOnStream);
  const [mode, setMode] = React.useState<'view' | 'add' | 'edit'>('view');
  const [draft, setDraft] = React.useState('');
  const activeId = active?.id ?? null;
  // A different list (or none) starts fresh: an open field or edit mode belonged to the old one.
  React.useEffect(() => { setMode('view'); setDraft(''); }, [activeId]);
  const editing = mode === 'edit' && Boolean(active && active.items.length > 0);

  function submitAdd(event: React.FormEvent) {
    event.preventDefault();
    const text = draft.trim();
    if (!active || !text) return;
    void addItem(active.id, text).then(added => { if (added) setDraft(''); });
  }

  return (
    <section className={'tb-card tb-checklist' + (editing ? ' is-editing' : '')} aria-label="Checklist">
      <div className="tb-eyebrow">
        <span>checklist{active ? ` · ${active.title}` : ''}</span>
        <button
          type="button"
          className={'tb-chip-btn' + (show.pressed ? ' is-on' : '')}
          aria-pressed={show.pressed}
          disabled={busy || show.locked}
          onClick={event => { blurIfPointer(event); void setShow(!state.showOnStream); }}
          title="Whether /overlay/checklist draws the active list"
        >
          {progress ? `${progress.done}/${progress.total} · ` : ''}{show.label}
        </button>
      </div>
      {known && state.lists.length > 0 && (!active || state.lists.length > 1) ? (
        <select
          className="tb-select"
          aria-label="Active checklist"
          value={state.activeChecklistId ?? ''}
          disabled={busy}
          onChange={event => { void setActive(event.target.value || null); }}
        >
          <option value="">No list</option>
          {state.lists.map(list => <option key={list.id} value={list.id}>{list.title}</option>)}
        </select>
      ) : null}
      {known && state.lists.length === 0 ? <p className="tb-note">No checklists yet. Make one in <SettingsLink section="checklists" />.</p> : null}
      {known && active && active.items.length === 0 && mode !== 'add' ? <p className="tb-note">Nothing on this list yet. Tap add.</p> : null}
      {active && active.items.length > 0 ? (
        <ul className="tb-checks" aria-label={`${active.title} items`}>
          {active.items.map(item => (
            <li key={item.id}>
              {editing ? (
                <TabletChecklistEditRow
                  text={item.text}
                  done={item.done}
                  busy={busy}
                  onRename={text => renameItem(active.id, item.id, text)}
                  onRemove={() => { void removeItem(active.id, item.id); }}
                />
              ) : (
                <button
                  type="button"
                  className={'tb-check' + (item.done ? ' is-done' : '')}
                  aria-pressed={item.done}
                  disabled={busy}
                  onClick={event => { blurIfPointer(event); void setDone(active.id, item.id, !item.done); }}
                >
                  <span className="tb-check-box" aria-hidden="true">
                    {item.done ? <Icon name="check" size={16} aria-hidden="true" focusable="false" /> : null}
                  </span>
                  <span className="tb-check-text">{item.text}</span>
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : null}
      {known && active ? (
        mode === 'add' ? (
          <form className="tb-row tb-inline-form" onSubmit={submitAdd}>
            <input
              className="tb-input"
              aria-label={`New item for ${active.title}`}
              placeholder="New item"
              value={draft}
              maxLength={CHECKLIST_ITEM_TEXT_MAX}
              autoFocus
              enterKeyHint="done"
              onChange={event => setDraft(event.target.value)}
            />
            <button type="submit" className="tb-btn tb-btn--gold" disabled={busy || !draft.trim()}>add</button>
            <button type="button" className="tb-btn" onClick={() => { setMode('view'); setDraft(''); }}>done</button>
          </form>
        ) : (
          <div className="tb-row">
            {editing ? (
              <button type="button" className="tb-btn" onClick={event => { blurIfPointer(event); setMode('view'); }}>done</button>
            ) : (
              <>
                <button type="button" className="tb-btn" disabled={busy} onClick={() => setMode('add')}>
                  add
                </button>
                <button
                  type="button"
                  className="tb-btn"
                  disabled={busy || active.items.length === 0}
                  onClick={event => { blurIfPointer(event); setMode('edit'); }}
                >
                  edit
                </button>
              </>
            )}
          </div>
        )
      ) : null}
      <ControlProblem
        unreadable={liveValueProblem({ status, stale }, 'the checklists')}
        error={null}
        onRetry={retry}
        className="tb-note tb-note--problem"
      />
    </section>
  );
}

/**
 * One item in checklist edit mode: its name as a field, saved on Enter or when the
 * field loses focus (tapping "done" or another row), plus a remove button. An emptied
 * or unchanged name saves nothing; an empty field goes back to the current name.
 * The field follows the server's name until it is touched.
 */
function TabletChecklistEditRow({ text, done, busy, onRename, onRemove }: {
  text: string;
  done: boolean;
  busy: boolean;
  onRename: (text: string) => Promise<boolean>;
  onRemove: () => void;
}) {
  const [draft, setDraft] = React.useState(text);
  const touched = React.useRef(false);
  React.useEffect(() => { if (!touched.current) setDraft(text); }, [text]);

  function commit() {
    const next = renamedItemText(draft, text);
    touched.current = false;
    if (next === null) { setDraft(text); return; }
    void onRename(next).then(saved => { if (!saved) setDraft(text); });
  }

  return (
    <div className={'tb-check tb-check--edit' + (done ? ' is-done' : '')}>
      <input
        className="tb-input tb-check-name"
        aria-label={`Rename ${text}`}
        value={draft}
        maxLength={CHECKLIST_ITEM_TEXT_MAX}
        enterKeyHint="done"
        onChange={event => { touched.current = true; setDraft(event.target.value); }}
        onBlur={commit}
        onKeyDown={event => {
          if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur(); }
          // preventDefault: this Escape is the field's (sheetOwnsEscape leaves an open queue sheet be).
          if (event.key === 'Escape') { event.preventDefault(); touched.current = false; setDraft(text); event.currentTarget.blur(); }
        }}
      />
      <button
        type="button"
        className="tb-check-remove"
        aria-label={`Remove ${text}`}
        disabled={busy}
        onClick={event => { blurIfPointer(event); onRemove(); }}
      >
        <Icon name="x" size={16} aria-hidden="true" focusable="false" />
      </button>
    </div>
  );
}

/**
 * What the pinned card shows, with a clear button beside it. Only one thing is ever
 * pinned, so this stays a slim strip. Pinning a question is a button on a chat row or
 * a Needs-you row; topic entry stays on the dashboard.
 */
function TabletPinnedCard({ onError }: { onError: (message: string) => void }) {
  const { card, status, stale, retry, busy, clear } = usePinnedCardControls(onError);
  const readout = pinnedCardReadout(status, card);
  return (
    <section className="tb-card tb-pinned" aria-label="Pinned on screen">
      <div className="tb-eyebrow"><span>pinned on screen</span></div>
      <div className="tb-strip">
        <p className={'tb-pinned-text' + (readout.empty ? ' is-empty' : '')}>{readout.text}</p>
        <button
          type="button"
          className="tb-btn"
          disabled={busy || !clearOffered(status, card !== null)}
          onClick={event => { blurIfPointer(event); void clear(); }}
        >
          clear
        </button>
      </div>
      <ControlProblem
        unreadable={liveValueProblem({ status, stale }, 'the pinned card')}
        error={null}
        onRetry={retry}
        className="tb-note tb-note--problem"
      />
    </section>
  );
}

/**
 * The status line: the "now" slot on the bottom bar (and /overlay/status). Type and
 * set; clear empties it. Edits the raw text, so `{counter:deaths}` stays live.
 */
function TabletStatusCard({ onError }: { onError: (message: string) => void }) {
  const editor = useStreamStatusEditor(onError);
  const unknown = editor.saved === null;
  return (
    <section className="tb-card tb-status" aria-label="Stream status">
      <div className="tb-eyebrow"><span>status · bottom bar</span></div>
      <form
        className="tb-row tb-inline-form"
        onSubmit={event => { event.preventDefault(); if (editor.dirty) void editor.save(); }}
      >
        <input
          className="tb-input"
          aria-label="Stream status"
          placeholder={unknown ? (editor.failed ? 'Could not read the status' : 'Loading…') : 'What you are up to'}
          value={editor.draft}
          maxLength={STREAM_STATUS_MAX_LENGTH}
          disabled={unknown}
          enterKeyHint="done"
          onChange={event => editor.setDraft(event.target.value)}
        />
        <button type="submit" className={'tb-btn' + (editor.dirty ? ' tb-btn--gold' : '')} disabled={editor.busy || !editor.dirty}>
          set
        </button>
        <button
          type="button"
          className="tb-btn"
          disabled={editor.busy || unknown || (editor.saved === '' && editor.draft === '')}
          onClick={event => { blurIfPointer(event); void editor.clear(); }}
        >
          clear
        </button>
      </form>
      {editor.failed ? (
        <p className="tb-note tb-note--problem">
          Could not read the status. <button type="button" className="tb-btn" onClick={editor.retry}>Retry</button>
        </p>
      ) : null}
    </section>
  );
}

/* ---------------- Right column: Needs you ---------------- */

function TabletNeedsYou({ live, automod }: { live: TabletLive; automod: AutomodQueueController }) {
  const { settings } = useAttentionSettings();
  const attention = useAttention({
    events: live.events,
    chat: live.feed.chat,
    viewers: live.feed.viewers,
    tag: settings.tag,
    // The dashboard chimes for new rows; a second chime from the tablet beside it
    // would only double it. AutoMod holds still sound (useAutomodQueue).
    soundEnabled: false,
    currentSessionId: live.status.streamSessionId,
    channel: live.status.channel,
    automodHolds: automod.pending,
    seeded: live.seeded,
  });
  const { allow, deny } = automod;
  const deps = React.useMemo<AttentionActionDeps>(() => ({
    shoutout: async login => (await sendViewerShoutout(login)).message,
    sendChat: text => sendChatMessage(text, 'user'),
    pin: messageId => pinChatMessage(messageId),
    allow,
    deny,
  }), [allow, deny]);

  return (
    <section className="tb-needs" aria-label="Needs you">
      <div className="tb-rhead">
        <h2 className="tb-rhead-title">Needs you</h2>
        <span className="tb-count">{attention.unackedCount}</span>
        <span className="tb-rhead-spacer" />
        <AttentionDismissAll disabled={attention.dismissableCount === 0} onDismiss={attention.dismissAll} />
      </div>
      {automod.error ? (
        <p className="tb-note tb-note--problem tb-needs-note">
          <span>AutoMod queue unavailable: held messages may be missing here.</span>
          <button type="button" className="tb-btn" onClick={automod.retry} disabled={automod.refreshing}>Retry</button>
        </p>
      ) : null}
      {live.status.twitchMissingScopes.includes('moderator:manage:automod') ? (
        <p className="tb-note tb-needs-note">AutoMod holds are off: reconnect Twitch in <SettingsLink section="settings" /> to grant moderator:manage:automod.</p>
      ) : null}
      <div className="tb-needs-body">
        <AttentionPanel
          items={attention.items}
          acked={attention.acked}
          settings={settings}
          onAck={attention.ack}
          deps={deps}
          health={live.feed.feedHealth}
          onRetry={live.reload}
          snapRows
        />
      </div>
    </section>
  );
}

/* ---------------- Right column: playback queues ---------------- */

/**
 * The queues at touch size, a slim strip at the top of the right column: one 44px chip
 * per queue (▶ playing / ⏸ paused, its name, how many wait). A chip opens that queue
 * (now playing with Skip, the line with Remove and Clear, Pause/Resume, History) as a
 * sheet laid over Needs you and the top of chat. The sheet is positioned, not in the
 * flow, so chat keeps its height and the newest lines stay visible under it.
 */
function TabletQueuesCard({ queues }: { queues: PlaybackQueuesController }) {
  return (
    <section className="tb-queues" aria-label="Playback queues">
      <QueuesPanel controller={queues} variant="tablet" />
    </section>
  );
}

/* ---------------- Break (breakPlan.ts, tabletBreak.tsx) ---------------- */

/**
 * The remembered break and the sheet's defaults, plus the one effect that ends a break:
 * when the program scene leaves the break's scene, a Media queue the break paused is
 * resumed (and only that: one paused by hand before the break stays paused). See
 * breakPauseOnSceneChange.
 */
function useTabletBreak({
  obsStatus,
  obsLoaded,
  media,
  onError,
}: {
  obsStatus: ObsStatus;
  obsLoaded: boolean;
  media: MediaPause;
  onError: (message: string) => void;
}) {
  const [record, setRecord] = React.useState<BreakRecord | null>(loadBreakRecord);
  const remember = React.useCallback((next: BreakRecord | null) => {
    saveBreakRecord(next);
    setRecord(next);
  }, []);
  const [defaults, setDefaults] = React.useState<BreakDefaults>(loadBreakDefaults);
  const updateDefaults = React.useCallback((next: BreakDefaults) => {
    saveBreakDefaults(next);
    setDefaults(next);
  }, []);

  const pausedNow = mediaPausedForBreak(media);
  const { setPaused } = media;
  const sceneKnown = obsLoaded && obsStatus.connected;
  const program = obsStatus.currentProgramScene;
  React.useEffect(() => {
    const decision = breakPauseOnSceneChange(record, { known: sceneKnown, current: program }, pausedNow, Date.now());
    if (decision === 'arrived' && record) remember({ ...record, reached: true });
    else if (decision === 'forget') remember(null);
    else if (decision === 'resume') {
      // Forgotten first, so a failed resume is reported once rather than retried in a loop.
      remember(null);
      setPaused(false).catch((caught: unknown) => {
        onError(errorMessage(caught, `The break is over, but the Media queue could not be resumed. Press ${MEDIA_RESUME_LABEL} by hand.`));
      });
    }
  }, [record, sceneKnown, program, pausedNow, remember, setPaused, onError]);

  return { record, remember, defaults, updateDefaults };
}

/* ---------------- Page ---------------- */

export function TabletPage() {
  const live = useTabletLive();
  const automod = useAutomodQueue();
  const { obsStatus, setObsStatus, loaded: obsLoaded, error: statusError } = useObsStatus();
  // One queues controller for the page: the queue strip, the Media pause and the break.
  const queues = usePlaybackQueues();
  const media = useMediaPause(queues);
  const modules = useLiveValueState<CategoryModulesResponse | null>(getCategoryModules, 'category-modules:updated', null);
  const portrait = useMediaQuery('(orientation: portrait)');
  const model = useTabletStatBarModel(live.status);
  const [pendingAction, setPendingAction] = React.useState<string | null>(null);
  const [commandError, setCommandError] = React.useState<string | null>(null);
  const [problem, setProblem] = React.useState<string | null>(null);
  const reportProblem = React.useCallback((message: string) => setProblem(message), []);
  const holding = useHoldingSceneControls(reportProblem);
  const breakState = useTabletBreak({ obsStatus, obsLoaded, media, onError: reportProblem });
  // The BRB scene the open break sheet would switch to; null while the sheet is closed.
  const [sheetScene, setSheetScene] = React.useState<string | null>(null);

  const notice = obsNotice({ obsStatus, loaded: obsLoaded, statusError, commandError });
  // A failed press of Pause/Resume Media queue. A failed read is the queue strip's to show
  // (it has the Retry), and the top-bar button says "Media queue unknown" meanwhile.
  const mediaProblem = media.error;
  const activeModuleName = modules.value?.modules.find(module => module.id === modules.value?.activeModuleId)?.name ?? null;
  const category = categoryReading(modules.value, modules.status);
  const currentScene = obsStatus.connected ? obsStatus.currentProgramScene : null;
  const scenes = switchableScenes(obsStatus.scenes, obsStatus.scenePrefix);
  const onBreak = holdingAct(currentScene, obsStatus.scenePrefix) === 'brb';
  const pausedNow = mediaPausedForBreak(media);
  const returnTo = onBreak ? backScene(breakState.record, scenes, obsStatus.scenePrefix) : null;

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

  async function confirmBreak(minutes: BreakMinutes) {
    const brbScene = sheetScene;
    if (!brbScene) return;
    const defaults = { ...breakState.defaults, minutes };
    breakState.updateDefaults(defaults);
    setSheetScene(null);
    setPendingAction(`scene:${brbScene}`);
    setCommandError(null);
    const outcome = await startBreak({
      brbScene,
      currentScene,
      scenePrefix: obsStatus.scenePrefix,
      minutes,
      pauseWhileAway: defaults.pauseWhileAway,
      runAd: defaults.runAd,
      pausedNow,
      adAvailable: model.prerollAvailable,
      nowMs: Date.now(),
    }, {
      setCountdown: next => holding.setCountdown('brb', next),
      switchScene: async scene => {
        const result = await switchObsScene(scene);
        if (result.obsStatus) setObsStatus(result.obsStatus);
        return result.obsStatus?.currentProgramScene ?? null;
      },
      setPaused: media.setPaused,
      runAd: runPrerollAds,
      remember: breakState.remember,
    });
    setPendingAction(null);
    if (outcome.problems.length > 0) setProblem(outcome.problems.join(' · '));
  }

  function nudgeBreak(deltaMinutes: number) {
    const step = breakNudge(holding.state.brbEndsAt !== null, deltaMinutes);
    if (step?.kind === 'adjust') void holding.adjust('brb', step.deltaMinutes);
    else if (step?.kind === 'start') void holding.start('brb', step.minutes);
  }

  return (
    <main className={'tablet-shell tb-shell' + (portrait ? ' is-portrait' : '')}>
      <TabletTopBar
        status={live.status}
        statusKnown={live.statusKnown}
        model={model}
        scene={currentScene ? sceneLabel(currentScene, obsStatus.scenePrefix) : null}
        category={category.value === UNKNOWN_VALUE ? null : category.value}
        media={media}
      />
      <div className="tb-body">
        <div className="tb-left">
          <SettingsAnnouncer error={mediaProblem ?? problem} />
          {mediaProblem ? (
            <p className="tb-note tb-note--problem tb-banner" aria-hidden="true">
              <span>{mediaProblem}</span>
              <button type="button" className="tb-btn" onClick={media.clearError}>dismiss</button>
            </p>
          ) : null}
          {problem ? (
            <p className="tb-note tb-note--problem tb-banner" aria-hidden="true">
              <span>{problem}</span>
              <button type="button" className="tb-btn" onClick={() => setProblem(null)}>dismiss</button>
            </p>
          ) : null}
          {onBreak ? (
            <BreakCard
              endsAt={holding.state.brbEndsAt}
              countdownKnown={holding.status === 'loaded'}
              text={holding.state.text}
              statusLine={breakStatusLine({
                paused: media.paused,
                pausedForBreak: breakState.record?.brbScene === currentScene && breakState.record?.restorePausedTo === false,
                waiting: media.waiting,
                adRunning: model.adCountdown?.mode === 'active',
              })}
              backLabel={returnTo ? sceneLabel(returnTo, obsStatus.scenePrefix) : null}
              busy={holding.busy || Boolean(pendingAction) || !obsStatus.connected}
              onNudge={nudgeBreak}
              onBack={() => { if (returnTo) void runObsCommand(`scene:${returnTo}`, () => switchObsScene(returnTo)); }}
            />
          ) : null}
          <TabletScenes
            obsStatus={obsStatus}
            obsLoaded={obsLoaded}
            streamActive={live.statusKnown ? live.status.streamActive : null}
            holding={holding.state}
            pendingAction={pendingAction}
            notice={notice}
            onSwitch={scene => { void runObsCommand(`scene:${scene}`, () => switchObsScene(scene)); }}
            onBreak={scene => setSheetScene(scene)}
            onTransition={() => { void runObsCommand('transition', triggerObsTransition); }}
          />
          <section className="tb-section tb-qa" aria-label="Quick actions">
            <div className="tb-eyebrow">
              <span>quick actions</span>
              {activeModuleName ? <span>module · {activeModuleName}</span> : null}
            </div>
            <QuickActionsGrid mediaPaused={media.paused} />
          </section>
          <TabletPads portrait={portrait} dimmed={onBreak && pausedNow === true} queues={queues} onError={reportProblem} />
          <div className="tb-dock">
            <TabletChecklistCard onError={reportProblem} />
            <div className="tb-dock-side">
              <TabletPinnedCard onError={reportProblem} />
              <TabletStatusCard onError={reportProblem} />
            </div>
          </div>
        </div>
        <div className="tb-right">
          <TabletQueuesCard queues={queues} />
          <TabletNeedsYou live={live} automod={automod} />
          <TabletChatPanel live={live} />
        </div>
      </div>
      {sheetScene ? (
        <BreakSheet
          brbLabel={sceneLabel(sheetScene, obsStatus.scenePrefix)}
          defaults={breakState.defaults}
          onDefaults={breakState.updateDefaults}
          adAvailable={model.prerollAvailable}
          adUnavailableReason={model.prerollDisabledReason}
          busy={Boolean(pendingAction)}
          onConfirm={minutes => { void confirmBreak(minutes); }}
          onCancel={() => setSheetScene(null)}
        />
      ) : null}
    </main>
  );
}
