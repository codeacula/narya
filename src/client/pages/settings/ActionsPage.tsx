import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useConfirm } from '../../ui/confirm';
import type {
  Action,
  ActionRunResult,
  ActionStepInput,
  ActionStepType,
  ActionUpsert,
  AutomationTrigger,
  ChatSender,
  Counter,
  CounterAdjustMode,
  MediaAsset,
  MediaSelection,
  PlaybackQueuesState,
  PlaybackQueueView,
  TextStyle,
} from '../../../shared/api';
import {
  createAction,
  deleteAction,
  getActions,
  getAutomationTriggers,
  getCounters,
  getMediaAssets,
  getObsStatus,
  getPlaybackQueues,
  getTestValues,
  testAction,
  updateAction,
} from '../../services/dashboard';
import { useSocket } from '../../realtime';
import { LlmStepFields } from './LlmStepFields';
import { ListUnavailable, SettingsAnnouncer, SettingsStatus } from './shared';
import { asSentence, listFace, PICKER_LOADING, type PickerLoad } from './listState';
import { errorMessage } from '../../errors';
import {
  MAX_STEPS,
  STEP_TYPES,
  STEP_TYPE_LABELS,
  actionRunResultTone,
  actionToUpsert,
  formatDelay,
  moveStep,
  newStep,
  removeStep,
  obsSceneHint,
  summarizeActionRunResult,
  testValuesPreview,
  unplayableAssetIds,
  validateAction,
  counterReference,
} from './automation';
import { EmptyState } from '../../ui/emptyState';
import { SettingsLink } from '../../ui/settingsLink';
import { MEDIA_COMMAND_LABEL, MEDIA_MUTE_LABEL } from '../../mediaMute';
import { useDirtyGuard, useDraft } from '../../ui/dirtyGuard';
import { Icon } from '../../ui/icons';
import type { TestValueOverrides } from '../../../shared/testRun';
import { RunStepList, TestValuesUsed } from './TestRunView';
import { useOpenRequest, useSettingsNav } from './settingsNav';
import {
  Chip,
  EditorActionBar,
  Workbench,
  WorkbenchEditor,
  WorkbenchEmpty,
  WorkbenchGroup,
  WorkbenchIdle,
  WorkbenchList,
  WorkbenchNoMatch,
  WorkbenchRow,
} from './Workbench';
import { actionBarState, changedFieldCount, groupRows } from './workbenchLogic';
import { MediaAssetPicker } from './MediaAssetPicker';

const EMPTY_DRAFT: ActionUpsert = { name: '', description: '', enabled: true, quickDisable: false, steps: [] };

/** The tokens a template may interpolate. Absent ones render empty, never as literals. */
const TEMPLATE_HINT = 'Tokens: {actor} {login} {message} {input} {args} {arg1} {rest} {rewardTitle} {amount} {tier} {months} {category} {module}';

/** Quote tokens exist only inside a quote step, so they get their own hint. */
const QUOTE_TEMPLATE_HINT = `${TEMPLATE_HINT} — plus {quoteNumber} {quoteText} {quoteSlug} {quoteSubmitter} {quoteShownCount} {quoteDate}`;

// --- Per-type payload editors -------------------------------------------------

/**
 * The return type is declared so the switch is exhaustiveness-checked. Without it a
 * missing case returns undefined and React renders nothing — the operator gets a
 * step row with a type dropdown and no fields at all, and nothing errors.
 */
/** The counter list for adjust_counter steps, with how its load went. */
type CounterPicker = { list: Counter[]; load: PickerLoad; retry: () => void };

function StepPayloadFields({
  step,
  assets,
  scenes,
  sceneHint,
  counters,
  disabled,
  onChange,
}: {
  step: ActionStepInput;
  assets: MediaAsset[];
  scenes: string[];
  /** The line under the scene field (obsSceneHint). */
  sceneHint: string;
  counters: CounterPicker;
  disabled: boolean;
  onChange: (next: ActionStepInput) => void;
}): React.ReactElement {
  switch (step.type) {
    case 'show_text':
      return (
        <>
          <label className="field settings-wide-field">
            <span>Text</span>
            <input
              value={step.payload.template}
              disabled={disabled}
              maxLength={500}
              placeholder="{actor} just raided with {amount} viewers!"
              onChange={event => onChange({ ...step, payload: { ...step.payload, template: event.target.value } })}
            />
            <small className="action-hint">{TEMPLATE_HINT}</small>
          </label>
          <label className="field">
            <span>Style</span>
            <select
              value={step.payload.style}
              disabled={disabled}
              onChange={event => onChange({ ...step, payload: { ...step.payload, style: event.target.value as TextStyle } })}
            >
              <option value="banner">Banner</option>
              <option value="toast">Toast</option>
              <option value="centered">Centered</option>
            </select>
          </label>
          <label className="field">
            <span>On screen for (seconds)</span>
            <input
              type="number"
              min={1}
              max={60}
              step={0.5}
              value={step.payload.durationMs / 1000}
              disabled={disabled}
              onChange={event => onChange({
                ...step,
                payload: { ...step.payload, durationMs: Math.round(Number(event.target.value) * 1000) },
              })}
            />
          </label>
        </>
      );

    case 'play_media':
      return (
        <>
          <div className="field settings-wide-field">
            <span>Media assets</span>
            <MediaAssetPicker
              assetIds={step.payload.assetIds}
              assets={assets}
              disabled={disabled}
              onChange={assetIds => onChange({ ...step, payload: { ...step.payload, assetIds } })}
            />
            <small className="action-hint">
              Assets come from the configured catalog, never a raw file path. A disabled or missing asset never plays.
            </small>
          </div>
          <label className="field">
            <span>When several are picked</span>
            <select
              value={step.payload.selection}
              disabled={disabled}
              onChange={event => onChange({
                ...step,
                payload: { ...step.payload, selection: event.target.value as MediaSelection },
              })}
            >
              <option value="first">Play the first playable one</option>
              <option value="random">Play a random one</option>
            </select>
          </label>
          <label className="field">
            <span>Volume override</span>
            <select
              value={step.payload.volume === undefined ? 'asset' : 'custom'}
              disabled={disabled}
              onChange={event => onChange({
                ...step,
                payload: event.target.value === 'asset'
                  ? { assetIds: step.payload.assetIds, selection: step.payload.selection }
                  : { ...step.payload, volume: 0.8 },
              })}
            >
              <option value="asset">Use each asset's own volume</option>
              <option value="custom">Override</option>
            </select>
            {step.payload.volume !== undefined && (
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={step.payload.volume}
                disabled={disabled}
                onChange={event => onChange({
                  ...step,
                  payload: { ...step.payload, volume: Number(event.target.value) },
                })}
              />
            )}
          </label>
        </>
      );

    case 'tts_speak':
      return (
        <label className="field settings-wide-field">
          <span>Say</span>
          <input
            value={step.payload.template}
            disabled={disabled}
            maxLength={500}
            placeholder="{actor} says {input}"
            onChange={event => onChange({ ...step, payload: { ...step.payload, template: event.target.value } })}
          />
          <small className="action-hint">{TEMPLATE_HINT}</small>
        </label>
      );

    case 'llm_response':
      return <LlmStepFields step={step} disabled={disabled} onChange={onChange} />;

    case 'send_chat':
      return (
        <>
          <label className="field settings-wide-field">
            <span>Message</span>
            <input
              value={step.payload.template}
              disabled={disabled}
              maxLength={500}
              placeholder="Thanks for the raid, {actor}!"
              onChange={event => onChange({ ...step, payload: { ...step.payload, template: event.target.value } })}
            />
            <small className="action-hint">{TEMPLATE_HINT}</small>
          </label>
          <label className="field">
            <span>Send as</span>
            <select
              value={step.payload.sender}
              disabled={disabled}
              onChange={event => onChange({ ...step, payload: { ...step.payload, sender: event.target.value as ChatSender } })}
            >
              <option value="bot">Bot account</option>
              <option value="user">Broadcaster account</option>
            </select>
          </label>
        </>
      );

    case 'obs_scene':
      return (
        <label className="field settings-wide-field">
          <span>Scene</span>
          <input
            value={step.payload.sceneName}
            disabled={disabled}
            maxLength={160}
            list="action-obs-scenes"
            placeholder="Starting soon"
            onChange={event => onChange({ ...step, payload: { sceneName: event.target.value } })}
          />
          <datalist id="action-obs-scenes">
            {scenes.map(scene => <option key={scene} value={scene} />)}
          </datalist>
          <small className="action-hint">
            {sceneHint}
          </small>
        </label>
      );

    case 'obs_transition':
      return (
        <div className="field settings-wide-field">
          <small className="action-hint">Triggers the studio-mode transition. Nothing to configure.</small>
        </div>
      );

    case 'twitch_shoutout':
      return (
        <label className="field settings-wide-field">
          <span>Shout out</span>
          <input
            value={step.payload.loginTemplate}
            disabled={disabled}
            maxLength={500}
            placeholder="{login}"
            onChange={event => onChange({ ...step, payload: { loginTemplate: event.target.value } })}
          />
          <small className="action-hint">A Twitch login, or a token like {'{login}'} for whoever triggered this.</small>
        </label>
      );

    case 'twitch_whisper':
      return (
        <>
          <label className="field">
            <span>Whisper to</span>
            <input
              value={step.payload.loginTemplate}
              disabled={disabled}
              maxLength={500}
              placeholder="{login}"
              onChange={event => onChange({ ...step, payload: { ...step.payload, loginTemplate: event.target.value } })}
            />
          </label>
          <label className="field settings-wide-field">
            <span>Message</span>
            <input
              value={step.payload.template}
              disabled={disabled}
              maxLength={500}
              onChange={event => onChange({ ...step, payload: { ...step.payload, template: event.target.value } })}
            />
            <small className="action-hint">{TEMPLATE_HINT}</small>
          </label>
        </>
      );

    case 'twitch_timeout':
      return (
        <>
          <label className="field">
            <span>Time out</span>
            <input
              value={step.payload.loginTemplate}
              disabled={disabled}
              maxLength={500}
              placeholder="{login}"
              onChange={event => onChange({ ...step, payload: { ...step.payload, loginTemplate: event.target.value } })}
            />
          </label>
          <label className="field">
            <span>Seconds</span>
            <input
              type="text"
              value={step.payload.secondsTemplate}
              disabled={disabled}
              placeholder="600 or {arg2}"
              onChange={event => onChange({
                ...step,
                payload: { ...step.payload, secondsTemplate: event.target.value },
              })}
            />
            {/* Text, not number: the duration may be bound from the invocation
                ("/timeout bob 300 spam" → {arg2}) rather than fixed on the Action. */}
          </label>
          <label className="field">
            <span>Reason (optional)</span>
            <input
              value={step.payload.reasonTemplate}
              disabled={disabled}
              maxLength={500}
              onChange={event => onChange({ ...step, payload: { ...step.payload, reasonTemplate: event.target.value } })}
            />
          </label>
        </>
      );

    case 'twitch_ban':
      return (
        <>
          <label className="field">
            <span>Ban</span>
            <input
              value={step.payload.loginTemplate}
              disabled={disabled}
              maxLength={500}
              placeholder="{login}"
              onChange={event => onChange({ ...step, payload: { ...step.payload, loginTemplate: event.target.value } })}
            />
          </label>
          <label className="field settings-wide-field">
            <span>Reason (optional)</span>
            <input
              value={step.payload.reasonTemplate}
              disabled={disabled}
              maxLength={500}
              onChange={event => onChange({ ...step, payload: { ...step.payload, reasonTemplate: event.target.value } })}
            />
          </label>
        </>
      );

    case 'set_wind_down':
      return (
        <label className="field settings-wide-field">
          <span>Wind-down</span>
          <select
            value={step.payload.active ? 'on' : 'off'}
            disabled={disabled}
            onChange={event => onChange({ ...step, payload: { active: event.target.value === 'on' } })}
          >
            <option value="on">Turn wind-down on</option>
            <option value="off">Turn wind-down off</option>
          </select>
          <small className="action-hint">
            Adds or removes the ending-soon title suffix and the overlay countdown.
            Incoming raids are unaffected — Twitch has no API to block them.
          </small>
        </label>
      );

    case 'set_pinned_topic':
      return (
        <label className="field settings-wide-field">
          <span>Topic</span>
          <input
            value={step.payload.template}
            disabled={disabled}
            maxLength={500}
            placeholder="Working through {input}"
            onChange={event => onChange({ ...step, payload: { template: event.target.value } })}
          />
          <small className="action-hint">
            Replaces whatever is pinned. Capped at 200 characters after rendering; a template
            that renders empty does nothing. {TEMPLATE_HINT}
          </small>
        </label>
      );

    case 'clear_pinned_card':
      return <p className="action-hint">Takes down the pinned card, whether it is a question or a topic.</p>;

    case 'clear_overlay_chat':
      return (
        <p className="action-hint">
          Hides the chat that is on stream now, on every overlay. Nothing is deleted: the
          dashboard keeps every message and marks where the screen was cleared, and Twitch
          chat is untouched.
        </p>
      );

    case 'twitch_clear_chat':
      return (
        <p className="action-hint">
          Clears Twitch chat for every viewer, the same as typing /clear in Twitch chat. To
          only hide chat on stream, use "Clear chat on screen" instead. Needs Twitch
          re-authorized once (<SettingsLink section="settings" />) after this step was added.
        </p>
      );

    case 'adjust_counter': {
      const counterRef = counterReference(step.payload.counterId, counters.list, counters.load);
      return (
        <>
          <label className="field">
            <span>Counter</span>
            <select
              value={step.payload.counterId}
              disabled={disabled}
              onChange={event => onChange({ ...step, payload: { ...step.payload, counterId: event.target.value } })}
            >
              <option value="">Pick a counter…</option>
              {/* While the list is unknown the saved choice stays selected and visible,
                  so saving the action keeps it. */}
              {counterRef === 'unknown' && (
                <option value={step.payload.counterId}>Saved counter (list not loaded)</option>
              )}
              {counters.list.map(counter => (
                <option key={counter.id} value={counter.id}>{counter.label}</option>
              ))}
            </select>
            {/* A counter referenced by a saved step but since deleted would otherwise
                show as an empty select that silently reverts on the next save. Only a
                list that loaded can say so (counterReference). */}
            {counterRef === 'deleted' && (
              <span className="media-asset-tag media-asset-tag--broken">deleted counter</span>
            )}
            {counters.load.status === 'failed' && (
              <small className="error">
                {asSentence(counters.load.error)}{' '}
                <button type="button" className="stale-notice-retry" onClick={counters.retry}>Retry</button>
              </small>
            )}
          </label>
          <label className="field">
            <span>Mode</span>
            <select
              value={step.payload.mode}
              disabled={disabled}
              onChange={event => onChange({
                ...step,
                payload: { ...step.payload, mode: event.target.value as CounterAdjustMode },
              })}
            >
              <option value="add">Change by</option>
              <option value="set">Set to</option>
            </select>
          </label>
          <label className="field">
            <span>Amount</span>
            <input
              type="text"
              value={step.payload.amountTemplate}
              disabled={disabled}
              placeholder="1, -1, or {arg1}"
              onChange={event => onChange({
                ...step,
                payload: { ...step.payload, amountTemplate: event.target.value },
              })}
            />
            {/* Text, not number: the amount may be bound from the invocation
                ("!death 3" → {arg1}) rather than fixed on the Action. Reset is
                "Set to" 0. */}
          </label>
        </>
      );
    }

    case 'quote_add':
      return (
        <>
          <label className="field settings-wide-field">
            <span>Quote text</span>
            <input
              value={step.payload.textTemplate}
              disabled={disabled}
              maxLength={500}
              placeholder="{input}"
              onChange={event => onChange({ ...step, payload: { ...step.payload, textTemplate: event.target.value } })}
            />
            <small className="action-hint">{QUOTE_TEMPLATE_HINT}</small>
          </label>
          <label className="field">
            <span>Slug (optional)</span>
            <input
              value={step.payload.slugTemplate}
              disabled={disabled}
              maxLength={500}
              placeholder="{arg1}"
              onChange={event => onChange({ ...step, payload: { ...step.payload, slugTemplate: event.target.value } })}
            />
            <small className="action-hint">
              A keyword handle, so `!quote farts` finds it. Leave blank to save without one.
            </small>
          </label>
          <label className="field settings-wide-field">
            <span>Confirmation (optional)</span>
            <input
              value={step.payload.replyTemplate}
              disabled={disabled}
              maxLength={500}
              placeholder="Saved quote {quoteNumber}."
              onChange={event => onChange({ ...step, payload: { ...step.payload, replyTemplate: event.target.value } })}
            />
            <small className="action-hint">Leave blank to save the quote without announcing it.</small>
          </label>
        </>
      );

    case 'quote_show':
      return (
        <>
          <label className="field">
            <span>Which quote</span>
            <input
              value={step.payload.queryTemplate}
              disabled={disabled}
              maxLength={500}
              placeholder="{input}"
              onChange={event => onChange({ ...step, payload: { ...step.payload, queryTemplate: event.target.value } })}
            />
            <small className="action-hint">
              A number, a slug, or a keyword. Renders empty — as a bare `!quote` does — to pick a random quote.
            </small>
          </label>
          <label className="field settings-wide-field">
            <span>Message</span>
            <input
              value={step.payload.messageTemplate}
              disabled={disabled}
              maxLength={500}
              placeholder="Quote {quoteNumber}: {quoteText}"
              onChange={event => onChange({ ...step, payload: { ...step.payload, messageTemplate: event.target.value } })}
            />
            <small className="action-hint">{QUOTE_TEMPLATE_HINT}</small>
          </label>
        </>
      );
  }
}

// --- Step row -----------------------------------------------------------------

function StepRow({
  step,
  index,
  total,
  assets,
  scenes,
  sceneHint,
  counters,
  disabled,
  onChange,
  onMove,
  onRemove,
}: {
  step: ActionStepInput;
  index: number;
  total: number;
  assets: MediaAsset[];
  scenes: string[];
  sceneHint: string;
  counters: CounterPicker;
  disabled: boolean;
  onChange: (next: ActionStepInput) => void;
  onMove: (to: number) => void;
  onRemove: () => void;
}) {
  const broken = unplayableAssetIds(step, assets);

  return (
    <div className={'action-step' + (step.enabled ? '' : ' action-step--off')}>
      <div className="action-step-head">
        <span className="action-step-index">{index + 1}</span>

        <select
          className="action-step-type"
          value={step.type}
          disabled={disabled}
          // Switching type replaces the payload wholesale: the old one is not a
          // valid payload for the new type, so carrying it over would be unsound.
          onChange={event => onChange({
            ...newStep(event.target.value as ActionStepType),
            enabled: step.enabled,
            delayMs: step.delayMs,
          })}
        >
          {STEP_TYPES.map(type => (
            <option key={type} value={type}>{STEP_TYPE_LABELS[type]}</option>
          ))}
        </select>

        <label className="action-step-delay field">
          <span>Delay (s)</span>
          <input
            type="number"
            min={0}
            max={600}
            step={0.5}
            value={step.delayMs / 1000}
            disabled={disabled}
            onChange={event => onChange({ ...step, delayMs: Math.round(Number(event.target.value) * 1000) })}
          />
        </label>

        <label className="command-enabled">
          <input
            type="checkbox"
            checked={step.enabled}
            disabled={disabled}
            onChange={event => onChange({ ...step, enabled: event.target.checked })}
          />
          <span>On</span>
        </label>

        <div className="command-row-actions">
          <button
            className="modbtn"
            type="button"
            title="Move up"
            aria-label="Move up"
            disabled={disabled || index === 0}
            onClick={() => onMove(index - 1)}
          >
            <Icon name="arrow-up" size={13} />
          </button>
          <button
            className="modbtn"
            type="button"
            title="Move down"
            aria-label="Move down"
            disabled={disabled || index === total - 1}
            onClick={() => onMove(index + 1)}
          >
            <Icon name="arrow-down" size={13} />
          </button>
          <button className="modbtn danger" type="button" disabled={disabled} onClick={onRemove}>
            Remove
          </button>
        </div>
      </div>

      <div className="action-step-body">
        <StepPayloadFields step={step} assets={assets} scenes={scenes} sceneHint={sceneHint} counters={counters} disabled={disabled} onChange={onChange} />
      </div>

      <div className="action-step-foot">
        <span className="action-step-timing">Starts {formatDelay(step.delayMs)} after the action begins.</span>
        {broken.length > 0 && (
          <span className="media-asset-tag media-asset-tag--broken">
            {broken.length} asset{broken.length === 1 ? '' : 's'} will not play
          </span>
        )}
      </div>
    </div>
  );
}

// --- Run result ---------------------------------------------------------------

function RunResult({ result }: { result: ActionRunResult }) {
  const tone = actionRunResultTone(result);

  return (
    <div className={`action-run-result action-run-result--${tone}`}>
      <div className="action-run-head">
        <span className={`action-run-status action-run-status--${tone}`}>{result.testContext ? 'test' : result.status}</span>
        <span>{summarizeActionRunResult(result)}</span>
      </div>
      {result.testContext && <TestValuesUsed context={result.testContext} />}
      <RunStepList steps={result.steps} />
    </div>
  );
}

// --- Queue picker ---------------------------------------------------------------

/** Select values: a queue id, or one of these (a queue id is never empty or starts with "("). */
const QUEUE_NONE = '(none)';
const QUEUE_AUTO = '(auto)';

/**
 * Which playback queue the Action's runs wait in. `undefined` exists only on a new
 * Action: the server then picks the default for its steps when it is saved.
 */
function QueuePicker({
  value,
  queues,
  disabled,
  onChange,
}: {
  value: string | null | undefined;
  queues: ReadonlyArray<{ id: string; name: string }> | null;
  disabled: boolean;
  onChange: (queueId: string | null | undefined) => void;
}) {
  const selected = value === undefined ? QUEUE_AUTO : value === null ? QUEUE_NONE : value;
  const known = queues?.some(queue => queue.id === value) ?? false;
  return (
    <label className="field settings-wide-field action-queue-field">
      <span>Queue</span>
      <select
        value={selected}
        disabled={disabled || queues === null}
        onChange={event => {
          const next = event.target.value;
          onChange(next === QUEUE_AUTO ? undefined : next === QUEUE_NONE ? null : next);
        }}
      >
        {value === undefined ? <option value={QUEUE_AUTO}>Picked from its steps when saved</option> : null}
        <option value={QUEUE_NONE}>None</option>
        {(queues ?? []).map(queue => <option key={queue.id} value={queue.id}>{queue.name}</option>)}
        {typeof value === 'string' && queues !== null && !known ? <option value={value}>Unknown queue ({value})</option> : null}
      </select>
      <small className="action-hint">
        {queues === null
          ? 'Could not load the queues; the Action keeps the queue it has.'
          : 'None plays at once, alongside whatever is playing. A queue plays its items one at a time, in order.'}
      </small>
    </label>
  );
}

// --- Page ---------------------------------------------------------------------

export function ActionsSettingsPage() {
  const confirm = useConfirm();
  const nav = useSettingsNav();
  const [actions, setActions] = useState<Action[]>([]);
  const [assets, setAssets] = useState<MediaAsset[]>([]);
  const [scenes, setScenes] = useState<string[]>([]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const { draft, setDraft, baseline, resetDraft, dirty } = useDraft<ActionUpsert | null>(null);
  const [counters, setCounters] = useState<Counter[]>([]);
  const [countersLoad, setCountersLoad] = useState<PickerLoad>(PICKER_LOADING);
  const [countersAttempt, setCountersAttempt] = useState(0);
  const [runs, setRuns] = useState<Record<string, ActionRunResult>>({});
  // Only feeds the Test button's tooltip; a failed load just shows the built-ins.
  const [testOverrides, setTestOverrides] = useState<TestValueOverrides>({});
  useEffect(() => {
    let cancelled = false;
    void getTestValues()
      .then(response => { if (!cancelled) setTestOverrides(response.overrides as TestValueOverrides); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // A failed load is not an empty list (listState.ts); the next successful load clears it.
  const [loadFailed, setLoadFailed] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);

  const load = useCallback(async () => {
    const [nextActions, nextAssets] = await Promise.all([getActions(), getMediaAssets()]);
    setActions(nextActions);
    setAssets(nextAssets);
    setLoadFailed(false);
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    // Cleared so a retry that fails the same way still changes the alert, and is
    // announced again rather than leaving the reader with nothing.
    setError(null);
    void load()
      .then(() => { if (!cancelled) setError(null); })
      .catch(caught => {
        if (cancelled) return;
        setLoadFailed(true);
        setError(errorMessage(caught, 'Could not load actions'));
      })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [load, loadAttempt]);

  // OBS may be down; a scene list is a convenience, not a requirement. `obsConnected`
  // stays null when Narya did not answer, so the hint does not claim OBS is offline.
  const [obsConnected, setObsConnected] = useState<boolean | null>(null);
  useEffect(() => {
    void getObsStatus()
      .then(status => {
        setScenes(status.scenes);
        setObsConnected(status.connected);
      })
      .catch(() => setScenes([]));
  }, []);

  // Its own tolerant effect rather than part of `load`: a counters fetch that fails
  // should cost the operator the counter dropdown, not the whole Actions page.
  useEffect(() => {
    let cancelled = false;
    setCountersLoad(PICKER_LOADING);
    void getCounters()
      .then(response => {
        if (cancelled) return;
        setCounters(response.counters);
        setCountersLoad({ status: 'loaded' });
      })
      .catch(caught => {
        if (!cancelled) setCountersLoad({ status: 'failed', error: errorMessage(caught, 'Could not load counters') });
      });
    return () => { cancelled = true; };
  }, [countersAttempt]);
  const counterPicker = useMemo<CounterPicker>(
    () => ({ list: counters, load: countersLoad, retry: () => setCountersAttempt(n => n + 1) }),
    [counters, countersLoad],
  );

  // The Queue picker's choices. Tolerant like the counters: null = could not load, and
  // the picker then leaves the Action's queue as it is.
  const [queues, setQueues] = useState<PlaybackQueueView[] | null>(null);
  useEffect(() => {
    let cancelled = false;
    void getPlaybackQueues().then(
      next => { if (!cancelled) setQueues(next.queues); },
      () => { if (!cancelled) setQueues(null); },
    );
    return () => { cancelled = true; };
  }, []);
  useSocket<PlaybackQueuesState>('queues:updated', useCallback((next: PlaybackQueuesState) => setQueues(next.queues), []));


  const busy = loading || saving;
  const actionFace = listFace({ loading, loadFailed, count: actions.length });
  const problem = useMemo(() => (draft ? validateAction(draft) : null), [draft]);

  const { discardThen } = useDirtyGuard(
    dirty,
    editingId ? `the action "${baseline?.name || 'Untitled action'}"` : 'the new action',
  );

  const startCreate = () => discardThen(() => {
    setEditingId(null);
    resetDraft({ ...EMPTY_DRAFT, steps: [newStep('show_text')] });
    setMessage(null);
    setError(null);
  });

  const startEdit = (action: Action) => discardThen(() => {
    setEditingId(action.id);
    resetDraft(actionToUpsert(action));
    setMessage(null);
    setError(null);
  });

  const closeEditor = () => {
    setEditingId(null);
    resetDraft(null);
  };

  // "open action →" from a trigger's editor lands here with that action open.
  useOpenRequest('actions', !loading, id => {
    const action = actions.find(entry => entry.id === id);
    if (action) startEdit(action);
  });

  const handleSave = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!draft || problem) return;
    setSaving(true);
    setMessage(null);
    setError(null);

    const request = editingId ? updateAction(editingId, draft) : createAction(draft);
    void request
      .then(async saved => {
        await load();
        // Stay on the saved action so a follow-up Run targets what was just written.
        setEditingId(saved.id);
        resetDraft(actionToUpsert(saved));
        setMessage('Action saved');
        nav.refreshRail();
      })
      .catch(caught => setError(errorMessage(caught, 'Could not save the action')))
      .finally(() => setSaving(false));
  };

  const handleDelete = async (action: Action) => {
    // The server refuses to delete an Action a trigger still runs and names the trigger,
    // so this only has to cover the unreferenced case.
    const ok = await confirm({
      title: `Delete "${action.name}"?`,
      body: 'The action and all of its steps are removed. This cannot be undone.',
      confirmLabel: 'Delete action',
      tone: 'danger',
    });
    if (!ok) return;
    setSaving(true);
    setMessage(null);
    setError(null);
    void deleteAction(action.id)
      .then(() => load())
      .then(() => {
        if (editingId === action.id) closeEditor();
        setMessage('Action deleted');
        nav.refreshRail();
      })
      .catch(caught => setError(errorMessage(caught, 'Could not delete the action')))
      .finally(() => setSaving(false));
  };

  const handleRun = (action: Action) => {
    setBusyId(action.id);
    setMessage(null);
    setError(null);
    void testAction(action.id)
      .then(result => setRuns(current => ({ ...current, [action.id]: result })))
      .catch(caught => setError(errorMessage(caught, 'Could not run the action')))
      .finally(() => setBusyId(null));
  };

  const updateStep = (index: number, next: ActionStepInput) => {
    setMessage(null);
    setDraft(current => (current
      ? { ...current, steps: current.steps.map((step, i) => (i === index ? next : step)) }
      : current));
  };
  const editDraft = (change: (current: ActionUpsert) => ActionUpsert) => {
    setMessage(null);
    setDraft(current => (current ? change(current) : current));
  };

  // Which actions a trigger runs: the list's grouping. Tolerant — without it the list is
  // one plain group, never "not run by any trigger" off a failed load.
  const [triggers, setTriggers] = useState<AutomationTrigger[] | undefined>(undefined);
  useEffect(() => {
    let cancelled = false;
    void getAutomationTriggers().then(next => { if (!cancelled) setTriggers(next); }, () => undefined);
    return () => { cancelled = true; };
  }, [actions]);
  const usedBy = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const trigger of triggers ?? []) {
      for (const id of new Set(trigger.actions.map(entry => entry.actionId))) counts[id] = (counts[id] ?? 0) + 1;
    }
    return counts;
  }, [triggers]);

  const [filter, setFilter] = useState('');
  const groups = useMemo(() => groupRows(actions, {
    groups: triggers
      ? [{ key: 'used', label: 'Run by a trigger' }, { key: 'unused', label: 'Not run by any trigger' }]
      : [{ key: 'all', label: 'Actions' }],
    groupOf: action => (!triggers ? 'all' : usedBy[action.id] ? 'used' : 'unused'),
    text: action => [action.name, action.description, ...action.steps.map(step => STEP_TYPE_LABELS[step.type])],
    query: filter,
  }), [actions, triggers, usedBy, filter]);

  const editingAction = editingId ? actions.find(action => action.id === editingId) ?? null : null;
  const bar = actionBarState({
    isNew: editingId === null,
    changes: changedFieldCount(draft, baseline),
    saving,
    problem,
    savedNote: message,
  });

  const newButton = (
    <button className="modbtn gold" type="button" disabled={busy} onClick={startCreate}>+ New</button>
  );

  if (actionFace === 'empty' && !draft) {
    return (
      <>
        <SettingsAnnouncer message={message} error={error} />
        <WorkbenchEmpty section="actions" title="No actions yet" action={newButton} message={message} error={error}>
          An action is a list of steps: show text, play a sound, speak, reply in chat. Make one with New,
          then point a trigger at it.
        </WorkbenchEmpty>
      </>
    );
  }

  const list = (
    <WorkbenchList
      title="Actions"
      count={actionFace === 'items' ? actions.length : undefined}
      filter={filter}
      onFilter={setFilter}
      filterLabel={actionFace === 'items' ? `Filter ${actions.length} actions` : 'Filter actions'}
      newControl={newButton}
    >
      {actionFace === 'loading' ? (
        <EmptyState size="compact" title="Loading actions…" />
      ) : actionFace === 'unavailable' ? (
        <ListUnavailable size="compact" title="Actions unavailable" onRetry={() => setLoadAttempt(n => n + 1)} retrying={loading} />
      ) : groups.length === 0 ? (
        <WorkbenchNoMatch query={filter} noun="actions" />
      ) : groups.map(group => (
        <WorkbenchGroup key={group.key} label={group.label} count={group.items.length}>
          {group.items.map(action => {
            const selected = editingId === action.id;
            const brokenMedia = action.steps.some(step => unplayableAssetIds(step, assets).length > 0);
            const triggerCount = usedBy[action.id] ?? 0;
            return (
              <WorkbenchRow
                key={action.id}
                selected={selected}
                muted={!action.enabled}
                title={[
                  action.description,
                  action.steps.map(step => STEP_TYPE_LABELS[step.type]).join(' → ') || 'no steps',
                  triggers ? `run by ${triggerCount} trigger${triggerCount === 1 ? '' : 's'}` : '',
                ].filter(Boolean).join(' · ')}
                onClick={() => startEdit(action)}
                name={action.name || 'Untitled action'}
                chips={<>
                  {selected && dirty ? <Chip tone="gold">unsaved</Chip> : null}
                  {brokenMedia ? <Chip tone="bad" title="A media step points at an asset that will not play.">media missing</Chip> : null}
                  {!action.enabled ? <Chip tone="off">disabled</Chip> : null}
                  {action.quickDisable ? <Chip tone="note" title={`${MEDIA_MUTE_LABEL} skips this action while it is on.`}>{MEDIA_COMMAND_LABEL.toLowerCase()}</Chip> : null}
                  <Chip>{action.steps.length} step{action.steps.length === 1 ? '' : 's'}</Chip>
                </>}
              />
            );
          })}
        </WorkbenchGroup>
      ))}
    </WorkbenchList>
  );

  return (
    <>
      <SettingsAnnouncer message={message} error={error} />
      <Workbench list={list}>
        {!draft ? (
          <WorkbenchIdle
            section="actions"
            message={message}
            error={error}
            hint="Pick an action on the left to edit its steps, run it as a dry-run test, or delete it. New builds one from scratch."
          />
        ) : (
          <WorkbenchEditor
            eyebrow="action"
            title={draft.name.trim() || (editingId ? 'Untitled action' : 'New action')}
            chips={<>
              {!draft.enabled ? <Chip tone="off">disabled</Chip> : null}
              {editingId === null ? <Chip tone="gold">new</Chip> : null}
              {editingId && triggers ? (
                <Chip>run by {usedBy[editingId] ?? 0} trigger{(usedBy[editingId] ?? 0) === 1 ? '' : 's'}</Chip>
              ) : null}
            </>}
            headActions={
              <button className="modbtn" type="button" disabled={saving} onClick={() => discardThen(closeEditor)}>Close</button>
            }
            bar={
              <EditorActionBar
                formId="action-editor-form"
                noun="action"
                state={bar}
                saving={saving}
                deleteDisabled={busy}
                onDelete={editingAction ? () => void handleDelete(editingAction) : undefined}
                onTest={editingAction ? () => handleRun(editingAction) : undefined}
                testing={editingId !== null && busyId === editingId}
                testTitle={`Fills ${testValuesPreview(null, testOverrides)}. Overlay steps run; the rest are dry runs.${dirty ? ' Tests the saved version: save first to test your edits.' : ''}`}
                onDiscard={() => {
                  setMessage(null);
                  if (editingId) setDraft(baseline);
                  else closeEditor();
                }}
              />
            }
          >
            <p className="wb-editor-sub">Steps run in order. A step that fails does not stop the ones after it.</p>
            <SettingsStatus error={error} announce={false} />
            {problem && bar.tone !== 'invalid' ? <SettingsStatus error={problem} announce={false} /> : null}
            {editingId && runs[editingId] && <RunResult result={runs[editingId]} />}

            <form id="action-editor-form" className="settings-editor-section" onSubmit={handleSave}>
              <div className="settings-mini-form">
                <label className="field">
                  <span>Name</span>
                  <input
                    value={draft.name}
                    disabled={busy}
                    maxLength={120}
                    placeholder="Raid hype"
                    onChange={event => editDraft(current => ({ ...current, name: event.target.value }))}
                  />
                </label>
                <label className="field">
                  <span>Description</span>
                  <input
                    value={draft.description}
                    disabled={busy}
                    maxLength={500}
                    placeholder="Plays the horn and thanks the raider"
                    onChange={event => editDraft(current => ({ ...current, description: event.target.value }))}
                  />
                </label>
                <label className="command-enabled">
                  <input
                    type="checkbox"
                    checked={draft.enabled}
                    disabled={busy}
                    onChange={event => editDraft(current => ({ ...current, enabled: event.target.checked }))}
                  />
                  <span>Enabled</span>
                </label>
                <label className="command-enabled">
                  <input
                    type="checkbox"
                    checked={draft.quickDisable}
                    disabled={busy}
                    onChange={event => editDraft(current => ({ ...current, quickDisable: event.target.checked }))}
                  />
                  <span>{MEDIA_COMMAND_LABEL}</span>
                </label>
                <small className="action-hint">
                  While “{MEDIA_MUTE_LABEL}” is on (Live controls and the tablet), every media command is skipped,
                  this one included. Leave it off for an action that must always run.
                </small>
                <QueuePicker
                  value={draft.queueId}
                  queues={queues}
                  disabled={busy}
                  onChange={queueId => editDraft(current => ({ ...current, queueId }))}
                />
              </div>

              <div className="action-steps">
                {draft.steps.map((step, index) => (
                  <StepRow
                    key={index}
                    step={step}
                    index={index}
                    total={draft.steps.length}
                    assets={assets}
                    scenes={scenes}
                    sceneHint={obsSceneHint(scenes.length, obsConnected)}
                    counters={counterPicker}
                    disabled={busy}
                    onChange={next => updateStep(index, next)}
                    onMove={to => editDraft(current => ({ ...current, steps: moveStep(current.steps, index, to) }))}
                    onRemove={() => editDraft(current => ({ ...current, steps: removeStep(current.steps, index) }))}
                  />
                ))}
                {draft.steps.length === 0 && <div className="command-empty">No steps yet. Add one below.</div>}
              </div>

              <div className="action-add-step">
                <select
                  value=""
                  disabled={busy || draft.steps.length >= MAX_STEPS}
                  onChange={event => {
                    const type = event.target.value as ActionStepType;
                    if (!type) return;
                    editDraft(current => ({ ...current, steps: [...current.steps, newStep(type)] }));
                  }}
                >
                  <option value="">
                    {draft.steps.length >= MAX_STEPS ? `Step limit reached (${MAX_STEPS})` : 'Add a step…'}
                  </option>
                  {STEP_TYPES.map(type => (
                    <option key={type} value={type}>{STEP_TYPE_LABELS[type]}</option>
                  ))}
                </select>
              </div>
            </form>
          </WorkbenchEditor>
        )}
      </Workbench>
    </>
  );
}
