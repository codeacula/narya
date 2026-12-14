import { useCallback, useEffect, useMemo, useState } from 'react';
import { useConfirm } from '../../ui/confirm';
import type {
  Action,
  AlertEventKind,
  App,
  AppEvent,
  AppEventDataKey,
  AppEventDataKeyType,
  AutomationTrigger,
  AutomationTriggerKind,
  CategoryModule,
  ChatPhraseMatch,
  ConditionOp,
  Counter,
  DiscoveredMediaResponse,
  MediaAsset,
  RedisEventTriggerConfig,
  TriggerCondition,
  TriggerOverride,
  TriggerOverrideInput,
  TriggerRole,
  TriggerAction,
  TriggerRunResult,
  ViewerReward,
} from '../../../shared/api';
import { DEFAULT_GLOBAL_COOLDOWN_MS, DEFAULT_USER_COOLDOWN_MS } from '../../../shared/api';
import { cooldownFields, hasCooldowns } from '../../../shared/triggerCooldowns';
import {
  createAction,
  createAutomationTrigger,
  createMediaAsset,
  deleteAutomationTrigger,
  deleteTriggerOverride,
  getActions,
  getAppEvents,
  getApps,
  getAutomationTriggers,
  getCategoryModules,
  getCounters,
  getDiscoveredMedia,
  getMediaAssets,
  getTriggerOverrides,
  getViewerRewards,
  testAutomationTrigger,
  saveTriggerOverride,
  updateAutomationTrigger,
} from '../../services/dashboard';
import { ListUnavailable, SettingsAnnouncer, SettingsStatus } from './shared';
import { asSentence, listFace, pickerConfirmedEmpty, PICKER_LOADING, type PickerLoad } from './listState';
import { useDirtyGuard, useDraft, useLeaveGuard } from '../../ui/dirtyGuard';
import { errorMessage } from '../../errors';
import { newClientId } from '../../clientId';
import { createPad, quickMediaOptions, quickMediaQueueFor, resolveQuickMedia, type QuickMediaOption } from './quickMedia';
import { pendingOverrideRows, removePendingOverride, upsertPendingOverride } from './pendingOverrides';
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
import { useOpenRequest, useSettingsNav } from './settingsNav';
import { ActionStepsPreview } from './ActionStepsPreview';
import {
  ALERT_EVENT_KINDS,
  ALERT_EVENT_LABELS,
  CHAT_PHRASE_MATCHES,
  CHAT_PHRASE_MATCH_LABELS,
  CONDITION_OP_LABELS,
  CONDITION_ROLE_VALUES,
  MAX_ACTIONS_PER_TRIGGER,
  MAX_CONDITIONS,
  TRIGGER_KINDS,
  TRIGGER_KIND_HINTS,
  TRIGGER_KIND_LABELS,
  TRIGGER_ROLES,
  conditionFieldLabel,
  conditionFieldsForKind,
  describeTriggerConfig,
  eventNameMismatch,
  formatCooldown,
  isGlobalTrigger,
  listInertReason,
  moveStep,
  normalizeCommandName,
  opsForField,
  redisUnsafeStepWarning,
  removeStep,
  triggerToInput,
  parseAliases,
  isLifecycleKind,
  readyTrigger,
  runResultTone,
  summarizeRunResult,
  testValuesPreview,
  COOLDOWN_DROPS_NOTE,
  describeCooldowns,
  rewardLimitFacts,
  supportsOverrides,
  triggerScopeLabel,
  validateTrigger,
  type TriggerDraft,
} from './automation';
import { EmptyState } from '../../ui/emptyState';
import { SettingsLink } from '../../ui/settingsLink';
import { settingsSection } from './sections';
import { Icon } from '../../ui/icons';
import type { TestValueOverrides } from '../../../shared/testRun';
import { RunStepList, TestValuesSection, TestValuesUsed } from './TestRunView';
import { TriggerGatesSection } from './TriggerGates';

/**
 * A blank trigger of the given kind, with the right config shape for the union. A kind
 * whose source is picked from a drop-down (reward, Twitch event, app event) starts with
 * nothing picked, so Save refuses until the operator chooses one.
 */
export function newTrigger(kind: AutomationTriggerKind): TriggerDraft {
  const base = {
    name: '',
    // Legacy single-Action pointer, additive alongside actions[].
    // The server derives it from actions[0] and never reads it from the request body,
    // so an empty placeholder here is fine — validateTrigger blocks submit until at
    // least one entry is added to actions[].
    actionId: '',
    actions: [] as TriggerAction[],
    conditions: [] as TriggerCondition[],
    moduleId: null,
    enabled: true,
    // Every kind starts with no cooldown (Code's call); he adds one where he wants it.
    globalCooldownMs: DEFAULT_GLOBAL_COOLDOWN_MS,
    userCooldownMs: DEFAULT_USER_COOLDOWN_MS,
  };

  switch (kind) {
    case 'reward':
      return { ...base, kind, config: { rewardId: '' } };
    case 'twitch_event':
      return { ...base, kind, config: { eventKind: '' } };
    case 'chat_phrase':
      return { ...base, kind, config: { phrase: '', match: 'contains', roles: [] } };
    case 'viewer_command':
      return { ...base, kind, config: { command: '', aliases: [], roles: [] }, showInCommands: true };
    case 'dashboard_slash':
      return { ...base, kind, config: { command: '', aliases: [] } };
    case 'manual':
      return { ...base, kind, config: { label: '' } };
    case 'module_activate':
      return { ...base, kind, config: {} };
    case 'module_deactivate':
      return { ...base, kind, config: {} };
    case 'redis_event':
      return { ...base, kind, config: { appId: '', eventName: '' } };
  }
}

function RoleAllowlist({
  roles,
  disabled,
  onChange,
}: {
  roles: TriggerRole[];
  disabled: boolean;
  onChange: (next: TriggerRole[]) => void;
}) {
  const toggle = (role: TriggerRole) => {
    onChange(roles.includes(role) ? roles.filter(entry => entry !== role) : [...roles, role]);
  };

  return (
    <div className="field settings-wide-field">
      <span>Who can fire it</span>
      <div className="trigger-role-list">
        {TRIGGER_ROLES.map(role => (
          <label className="trigger-role" key={role}>
            <input type="checkbox" checked={roles.includes(role)} disabled={disabled} onChange={() => toggle(role)} />
            <span>{role}</span>
          </label>
        ))}
      </div>
      <small className="action-hint">
        {roles.length === 0
          ? 'No roles selected — everyone can fire it.'
          : `Only ${roles.join(', ')} can fire it.`}
      </small>
    </div>
  );
}

/**
 * Only the fields the trigger's kind has (cooldownFields, the same rule the dispatcher
 * enforces). A kind without them shows a line saying what limits it instead, so the
 * operator never edits a number that does nothing.
 */
export function CooldownFields({
  draft,
  disabled,
  onChange,
}: {
  draft: TriggerDraft;
  disabled: boolean;
  onChange: (next: TriggerDraft) => void;
}) {
  const fields = cooldownFields(draft);
  const isFollow = draft.kind === 'twitch_event' && draft.config.eventKind === 'follow';
  return (
    <>
      {fields.global && (
        <label className="field">
          <span>Global cooldown (seconds)</span>
          <input
            type="number"
            min={0}
            step={1}
            value={draft.globalCooldownMs / 1000}
            disabled={disabled}
            onChange={event => onChange({ ...draft, globalCooldownMs: Math.max(0, Math.round(Number(event.target.value) * 1000)) })}
          />
          <small className="action-hint">
            {draft.globalCooldownMs === 0
              ? 'Zero disables this cooldown — anyone can fire it back to back.'
              : `One firing per ${formatCooldown(draft.globalCooldownMs)} across the whole channel.`}
          </small>
        </label>
      )}
      {fields.perViewer && (
        <label className="field">
          <span>{isFollow ? 'Per-viewer limit (seconds)' : 'Per-viewer cooldown (seconds)'}</span>
          <input
            type="number"
            min={0}
            step={1}
            value={draft.userCooldownMs / 1000}
            disabled={disabled}
            onChange={event => onChange({ ...draft, userCooldownMs: Math.max(0, Math.round(Number(event.target.value) * 1000)) })}
          />
          <small className="action-hint">
            {isFollow
              ? draft.userCooldownMs === 0
                ? 'Zero: every follow alerts, even a viewer who unfollows and follows again.'
                : `A viewer who follows again within ${formatCooldown(draft.userCooldownMs)} gets no second alert.`
              : draft.userCooldownMs === 0
                ? 'Zero disables this cooldown — one viewer can fire it repeatedly.'
                : `One firing per viewer per ${formatCooldown(draft.userCooldownMs)}.`}
          </small>
        </label>
      )}
      {(fields.global || fields.perViewer) && (
        <p className="action-hint settings-wide-field trigger-cooldown-note">{COOLDOWN_DROPS_NOTE}</p>
      )}
      {!fields.global && !fields.perViewer && draft.kind === 'twitch_event' && (
        <p className="action-hint settings-wide-field trigger-cooldown-note">
          No cooldown: every event alerts. If its action has a queue, the alerts play one at a time, in order.
        </p>
      )}
    </>
  );
}

/**
 * A reward's limits live on Twitch, which stops a redeem before the points are spent.
 * Shown read-only here so the operator sees them where the trigger is, and changes them
 * in Viewer rewards.
 */
function RewardTwitchLimits({ reward }: { reward: ViewerReward }) {
  const limits = rewardLimitFacts(reward);
  return (
    <div className="field settings-wide-field trigger-reward-limits">
      <span>Twitch limits</span>
      <dl className="trigger-reward-limit-list">
        {limits.map(limit => (
          <div key={limit.label} className="trigger-reward-limit">
            <dt>{limit.label}</dt>
            <dd>{limit.value}</dd>
          </div>
        ))}
      </dl>
      <small className="action-hint">
        Twitch enforces these before a viewer spends points, so Narya adds no cooldown of its own.
        Change them in <SettingsLink section="rewards" />.
      </small>
    </div>
  );
}

/**
 * Loads (and reloads on appId change) the declared events for a redis_event
 * trigger's chosen app. Lifted out of RedisEventConfigFields so both the event
 * picker and ConditionsEditor (which needs the selected event's dataKeys for the
 * {data.*} condition picker) share this one fetch instead of each keeping its own
 * copy — TriggerEditor calls this once and passes the result down to both.
 *
 * `eventsAppId` is the app id `events` actually belongs to, and is set ONLY once a
 * fetch for that exact id has resolved — never optimistically, never on the id
 * that is merely being requested. That is deliberate: on the very first render
 * after `appId` changes to a new app B, this hook's own effect has not run yet, so
 * it still returns the PREVIOUS commit's `events`/`loadingEvents` (React flushes a
 * commit's passive effects before reacting to state scheduled during that flush).
 * A caller gating on `loadingEvents === false` alone would misread that stale
 * render as "B's events, loaded, and empty" and show a false "won't fire" badge.
 * Comparing `eventsAppId` (still A, or '') against the
 * caller's own `appId` (B) catches that mismatch even though both were read from
 * the same stale render, because they're set together. `eventsError` mirrors this
 * for a failed fetch, so a network blip is never conflated with "confirmed empty
 * event list" the way a bare `events.length === 0` would read it.
 */
function useAppEvents(appId: string): {
  events: AppEvent[];
  loadingEvents: boolean;
  eventsAppId: string;
  eventsError: boolean;
} {
  const [events, setEvents] = useState<AppEvent[]>([]);
  const [loadingEvents, setLoadingEvents] = useState(false);
  const [eventsAppId, setEventsAppId] = useState('');
  const [eventsError, setEventsError] = useState(false);

  useEffect(() => {
    if (!appId) {
      setEvents([]);
      setEventsAppId('');
      setEventsError(false);
      setLoadingEvents(false);
      return;
    }
    let cancelled = false;
    // Clear the previous app's options before B's fetch resolves, so A's events are never
    // selectable while loading B (the eventName reset on app change already dropped the value).
    // eventsAppId is cleared here too (not set to appId until the fetch actually settles),
    // so "loaded for THIS app" stays false for the whole in-flight window, not just while
    // loadingEvents happens to already be true.
    setEvents([]);
    setEventsAppId('');
    setEventsError(false);
    setLoadingEvents(true);
    void getAppEvents(appId)
      .then(next => {
        if (cancelled) return;
        setEvents(next);
        setEventsAppId(appId);
      })
      .catch(() => {
        if (cancelled) return;
        setEvents([]);
        setEventsError(true);
      })
      .finally(() => { if (!cancelled) setLoadingEvents(false); });
    return () => { cancelled = true; };
  }, [appId]);

  return { events, loadingEvents, eventsAppId, eventsError };
}

/**
 * App + declared-event pickers for a redis_event trigger, plus the advisory
 * safe-subset warning. `events`/`loadingEvents` come from TriggerEditor's
 * useAppEvents call — picking a different app also clears eventName, since a
 * declared event name from the old app has no meaning under the new one.
 */
function RedisEventConfigFields({
  config,
  apps,
  appsLoaded,
  appsError,
  actions,
  triggerActions,
  events,
  eventsLoaded,
  loadingEvents,
  inertReason,
  disabled,
  onChange,
}: {
  config: RedisEventTriggerConfig;
  apps: App[];
  /** Whether the app roster's GET has actually resolved — `apps` is `[]` both before
   *  it resolves and forever after a failed one, so every string below that would
   *  otherwise state "this app does not exist" as fact is gated on this. Same
   *  conflation the inert badge already fixed via listInertReason. */
  appsLoaded: boolean;
  /** Why the app roster did not load, or null. Said beside the picker, since an
   *  empty picker on its own reads as "no apps registered". */
  appsError: string | null;
  actions: Action[];
  triggerActions: TriggerAction[];
  events: AppEvent[];
  /** Whether `events` genuinely belongs to config.appId (see useAppEvents' eventsAppId).
   *  False for the whole in-flight window and for a failed fetch — the event strings
   *  below must not call a declared event "(undeclared)" on either. */
  eventsLoaded: boolean;
  loadingEvents: boolean;
  /** Computed by listInertReason — null while the trigger would
   *  actually fire. Advisory: rendered here so the operator sees it right next to
   *  the App/Event pickers they would fix, same placement idea as `warning` below. */
  inertReason: string | null;
  disabled: boolean;
  onChange: (next: RedisEventTriggerConfig) => void;
}) {
  const warning = redisUnsafeStepWarning(triggerActions, actions);
  // Reuses the `events` prop TriggerEditor already loaded via useAppEvents — no
  // second fetch. Undefined while the bound event is still loading/undeclared;
  // `dataKeys` is [] on an event nobody has ever sent yet, and both render the
  // same "not learned yet" hint below.
  const selectedEventDataKeys = events.find(entry => entry.eventName === config.eventName)?.dataKeys;

  return (
    <>
      {inertReason && (
        <div className="settings-wide-field">
          <span className="media-asset-tag media-asset-tag--off">{inertReason}</span>
        </div>
      )}

      <label className="field settings-wide-field">
        <span>App</span>
        <select
          value={config.appId}
          disabled={disabled}
          onChange={event => onChange({ appId: event.target.value, eventName: '' })}
        >
          <option value="">Select an app…</option>
          {/* An app this operator can no longer see (deleted from under it) still has to
              stay selected, or saving would silently re-point the trigger. The option is
              therefore rendered whether or not `apps` has loaded — but it only CLAIMS the
              app is unknown once the roster has actually resolved. */}
          {config.appId && !apps.some(app => app.id === config.appId) && (
            <option value={config.appId}>{config.appId}{appsLoaded ? ' (unknown app)' : ''}</option>
          )}
          {apps.filter(app => !app.disabledAt).map(app => (
            <option key={app.id} value={app.id}>{app.name}</option>
          ))}
        </select>
        {appsLoaded && apps.length === 0 && (
          <small className="action-hint">No apps registered. Register one in <SettingsLink section="apps" />.</small>
        )}
        {appsError && (
          <small className="action-hint" role="alert">
            Could not load the registered apps: {asSentence(appsError)}{config.appId ? ' The chosen app stays selected.' : ''}
          </small>
        )}
      </label>

      <label className="field settings-wide-field">
        <span>Event</span>
        <select
          value={config.eventName}
          disabled={disabled || !config.appId}
          onChange={event => onChange({ ...config, eventName: event.target.value })}
        >
          <option value="">
            {!config.appId ? 'Pick an app first…' : loadingEvents ? 'Loading…' : 'Select an event…'}
          </option>
          {/* Same rule as the app fallback above: the option must exist so the saved
              event stays selected, but "(undeclared)" is a claim about the server's
              state and is only made once this app's event list has actually resolved. */}
          {config.eventName && !events.some(entry => entry.eventName === config.eventName) && (
            <option value={config.eventName}>{config.eventName}{eventsLoaded ? ' (undeclared)' : ''}</option>
          )}
          {events.map(entry => (
            <option key={entry.eventName} value={entry.eventName}>{entry.eventName}</option>
          ))}
        </select>
        {config.appId && eventsLoaded && !loadingEvents && events.length === 0 && (
          <small className="action-hint">
            No events declared for this app yet. Declare one in <SettingsLink section="apps" />.
          </small>
        )}
      </label>

      {/* Advisory reference only — never validated against the bound
          Actions' step templates. An Action is reusable across triggers and kinds
          (one bound to a `reward` trigger has no `data` at all), so checking one
          Action's template against one event's catalog would be wrong; this is
          display-only, to tell the operator what they CAN type. */}
      {config.appId && config.eventName && !loadingEvents && (
        <div className="field settings-wide-field">
          <span>{'{data.*}'} reference</span>
          {selectedEventDataKeys && selectedEventDataKeys.length > 0 ? (
            <small className="action-hint">
              {selectedEventDataKeys.map(key => `{data.${key.name}} (${key.type})`).join('  ')}
            </small>
          ) : (
            <small className="action-hint">
              No keys learned yet. They appear here once this app sends its first "{config.eventName}" event.
            </small>
          )}
          <small className="action-hint">
            Usable in the bound Actions' text steps (e.g. Show text, Send chat).
          </small>
        </div>
      )}

      {/* Advisory only — the server is the authority that skips a blocked step at
          dispatch time. This never blocks Save; a mixed Action is legal here. */}
      {warning && <small className="action-hint">{warning}</small>}
    </>
  );
}

/**
 * "· fires on Follow": a Twitch-event trigger's event in plain words, beside its name in
 * the list and the editor head, so a "Raid" that fires on follows is visible at a glance.
 */
export function TriggerFiresOn({ eventKind }: { eventKind: AlertEventKind | '' }) {
  return (
    <span className="trigger-fires-on">
      {' · '}
      {eventKind
        ? <>fires on <strong>{ALERT_EVENT_LABELS[eventKind]}</strong></>
        : <em>no event picked</em>}
    </span>
  );
}

export function TriggerConfigFields({
  draft,
  rewards,
  rewardsLoad,
  apps,
  appsLoaded,
  appsError,
  actions,
  events,
  eventsLoaded,
  loadingEvents,
  redisInertReason,
  disabled,
  onChange,
}: {
  draft: TriggerDraft;
  rewards: ViewerReward[];
  rewardsLoad: PickerLoad;
  apps: App[];
  appsLoaded: boolean;
  appsError: string | null;
  actions: Action[];
  events: AppEvent[];
  eventsLoaded: boolean;
  loadingEvents: boolean;
  redisInertReason: string | null;
  disabled: boolean;
  onChange: (next: TriggerDraft) => void;
}) {
  switch (draft.kind) {
    case 'reward': {
      const bound = rewards.find(reward => reward.id === draft.config.rewardId);
      return (
        <>
          <label className="field settings-wide-field">
            <span>Channel-point reward</span>
            <select
              value={draft.config.rewardId}
              disabled={disabled}
              onChange={event => onChange({ ...draft, config: { rewardId: event.target.value } })}
            >
              <option value="">Select a reward…</option>
              {/* A reward this app cannot see (deleted, or owned by another app) still
                  has to stay selected, or saving would silently re-point the trigger. */}
              {/* "(unknown reward)" is a claim about Twitch, so it waits for the list to load. */}
              {draft.config.rewardId && !bound && (
                <option value={draft.config.rewardId}>
                  {draft.config.rewardId}{rewardsLoad.status === 'loaded' ? ' (unknown reward)' : ''}
                </option>
              )}
              {rewards.map(reward => (
                <option key={reward.id} value={reward.id}>{reward.title}</option>
              ))}
            </select>
            {pickerConfirmedEmpty(rewardsLoad, rewards.length) && (
              <small className="action-hint">No rewards yet. Create one in <SettingsLink section="rewards" />.</small>
            )}
            {rewardsLoad.status === 'failed' && (
              <small className="action-hint" role="alert">
                Could not load rewards from Twitch: {asSentence(rewardsLoad.error)}
                {draft.config.rewardId ? ' The chosen reward stays selected.' : ''}
              </small>
            )}
          </label>
          {bound ? <RewardTwitchLimits reward={bound} /> : null}
        </>
      );
    }

    case 'twitch_event': {
      const mismatch = eventNameMismatch(draft.name, draft.config.eventKind);
      return (
        <label className="field settings-wide-field">
          <span>Twitch event</span>
          <select
            value={draft.config.eventKind}
            disabled={disabled}
            onChange={event => onChange({ ...draft, config: { eventKind: event.target.value as AlertEventKind } })}
          >
            {/* Nothing is picked for the operator: a default event is how a trigger
                named "Raid" ended up firing on follows. */}
            <option value="" disabled>Pick an event…</option>
            {ALERT_EVENT_KINDS.map(kind => <option key={kind} value={kind}>{ALERT_EVENT_LABELS[kind]}</option>)}
          </select>
          {mismatch ? <small className="action-hint action-hint--warn" role="status">{mismatch}</small> : null}
        </label>
      );
    }

    case 'chat_phrase':
      return (
        <>
          <label className="field">
            <span>Phrase</span>
            <input
              value={draft.config.phrase}
              disabled={disabled}
              maxLength={200}
              placeholder="gg"
              onChange={event => onChange({ ...draft, config: { ...draft.config, phrase: event.target.value } })}
            />
          </label>
          <label className="field">
            <span>Match</span>
            <select
              value={draft.config.match}
              disabled={disabled}
              onChange={event => onChange({ ...draft, config: { ...draft.config, match: event.target.value as ChatPhraseMatch } })}
            >
              {CHAT_PHRASE_MATCHES.map(match => (
                <option key={match} value={match}>{CHAT_PHRASE_MATCH_LABELS[match]}</option>
              ))}
            </select>
          </label>
          <RoleAllowlist
            roles={draft.config.roles}
            disabled={disabled}
            onChange={roles => onChange({ ...draft, config: { ...draft.config, roles } })}
          />
        </>
      );

    case 'viewer_command':
      return (
        <>
          <label className="field">
            <span>Command</span>
            <input
              value={draft.config.command}
              disabled={disabled}
              maxLength={40}
              placeholder="hype"
              onChange={event => onChange({ ...draft, config: { ...draft.config, command: normalizeCommandName(event.target.value) } })}
            />
            <small className="action-hint">Viewers type !{draft.config.command || 'command'} in chat.</small>
          </label>
          <label className="field">
            <span>Aliases</span>
            <input
              defaultValue={draft.config.aliases.join(', ')}
              disabled={disabled}
              maxLength={200}
              placeholder="h, hy"
              onBlur={event => onChange({ ...draft, config: { ...draft.config, aliases: parseAliases(event.target.value) } })}
            />
            <small className="action-hint">Comma-separated. Saved without the !.</small>
          </label>
          <RoleAllowlist
            roles={draft.config.roles}
            disabled={disabled}
            onChange={roles => onChange({ ...draft, config: { ...draft.config, roles } })}
          />
          <div className="field settings-wide-field trigger-show-in-commands">
            <span>Show in !commands</span>
            <div className="trigger-role-list">
              <label className="trigger-role">
                <input
                  type="checkbox"
                  checked={draft.showInCommands !== false}
                  disabled={disabled}
                  onChange={event => onChange({ ...draft, showInCommands: event.target.checked })}
                />
                <span>List it when a viewer asks</span>
              </label>
            </div>
            <small className="action-hint">
              {draft.showInCommands !== false
                ? `{commands} lists !${draft.config.command || 'command'} to the viewers who can fire it.`
                : `Hidden: {commands} never lists it, but it still works for anyone who types it.`}
            </small>
          </div>
        </>
      );

    case 'dashboard_slash':
      return (
        <>
          <label className="field">
            <span>Command</span>
            <input
              value={draft.config.command}
              disabled={disabled}
              maxLength={40}
              placeholder="brb"
              onChange={event => onChange({ ...draft, config: { ...draft.config, command: normalizeCommandName(event.target.value) } })}
            />
            <small className="action-hint">
              You type /{draft.config.command || 'command'} in the dashboard. Never sent to Twitch chat.
            </small>
          </label>
          <label className="field">
            <span>Aliases</span>
            <input
              defaultValue={draft.config.aliases.join(', ')}
              disabled={disabled}
              maxLength={200}
              onBlur={event => onChange({ ...draft, config: { ...draft.config, aliases: parseAliases(event.target.value) } })}
            />
            <small className="action-hint">Comma-separated. Saved without the /.</small>
          </label>
        </>
      );

    case 'manual':
      return (
        <label className="field settings-wide-field">
          <span>Button label</span>
          <input
            value={draft.config.label}
            disabled={disabled}
            maxLength={60}
            placeholder="Hype train"
            // Spread: a button's grid position rides along in config and must survive a rename.
            onChange={event => onChange({ ...draft, config: { ...draft.config, label: event.target.value } })}
          />
          <small className="action-hint">Appears as a button on the dashboard and tablet Quick actions panel.</small>
        </label>
      );

    case 'module_activate':
    case 'module_deactivate':
      return (
        <div className="field settings-wide-field">
          <small className="action-hint">
            Fires when the selected module {draft.kind === 'module_activate' ? 'becomes' : 'stops being'} the active one.
            Nothing else to configure.
          </small>
        </div>
      );

    case 'redis_event':
      return (
        <RedisEventConfigFields
          config={draft.config}
          apps={apps}
          appsLoaded={appsLoaded}
          appsError={appsError}
          actions={actions}
          triggerActions={draft.actions}
          events={events}
          eventsLoaded={eventsLoaded}
          loadingEvents={loadingEvents}
          inertReason={redisInertReason}
          disabled={disabled}
          onChange={config => onChange({ ...draft, config })}
        />
      );
  }
}

/**
 * The ordered list of actions a trigger runs, modelled on ActionsPage's step-list
 * editor: per-row enable checkbox + Up/Down/Remove, plus an add-select that excludes
 * actions already on the trigger. Position always mirrors array order — the server
 * re-derives `position` from that order on save (see normalizeAutomationTriggerInput),
 * so nothing here needs to keep a client-computed number in sync with anything.
 */
function TriggerActionsEditor({
  triggerActions,
  actions,
  disabled,
  onChange,
  usage,
  assets,
  counters,
  onOpenAction,
  mediaOptions,
  mediaBusy = false,
  onPickMedia,
}: {
  triggerActions: TriggerAction[];
  actions: Action[];
  disabled: boolean;
  onChange: (next: TriggerAction[]) => void;
  /** How many saved triggers run each action, by action id. */
  usage: Record<string, number>;
  assets?: MediaAsset[];
  counters?: Counter[];
  onOpenAction: (actionId: string) => void;
  /** The "Play a clip or sound" shortcut (quickMedia.ts). Undefined until the media lists load. */
  mediaOptions?: QuickMediaOption[];
  mediaBusy?: boolean;
  onPickMedia?: (option: QuickMediaOption) => void;
}) {
  const actionName = (id: string) => actions.find(action => action.id === id)?.name;
  const available = actions.filter(action => !triggerActions.some(entry => entry.actionId === action.id));
  const allDisabled = triggerActions.length > 0 && triggerActions.every(entry => !entry.enabled);
  const atLimit = triggerActions.length >= MAX_ACTIONS_PER_TRIGGER;

  // Position is display/run order (array index) — reassign it after every
  // reorder/add/remove so a saved draft's `position` never drifts from where the row
  // actually sits, even though the server would re-derive it anyway.
  const reindex = (next: TriggerAction[]): TriggerAction[] =>
    next.map((entry, index) => ({ ...entry, position: index }));

  return (
    <div className="field settings-wide-field">
      <span>Runs these actions</span>
      <div className="action-steps">
        {triggerActions.map((entry, index) => (
          <div key={entry.actionId} className={'action-step' + (entry.enabled ? '' : ' action-step--off')}>
            <div className="action-step-head">
              <span className="action-step-index">{index + 1}</span>
              <span className="action-step-name">
                {actionName(entry.actionId) ?? 'unknown action'}
              </span>
              <label className="command-enabled">
                <input
                  type="checkbox"
                  checked={entry.enabled}
                  disabled={disabled}
                  onChange={event => onChange(
                    triggerActions.map((item, i) => (i === index ? { ...item, enabled: event.target.checked } : item)),
                  )}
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
                  onClick={() => onChange(reindex(moveStep(triggerActions, index, index - 1)))}
                >
                  <Icon name="arrow-up" size={13} />
                </button>
                <button
                  className="modbtn"
                  type="button"
                  title="Move down"
                  aria-label="Move down"
                  disabled={disabled || index === triggerActions.length - 1}
                  onClick={() => onChange(reindex(moveStep(triggerActions, index, index + 1)))}
                >
                  <Icon name="arrow-down" size={13} />
                </button>
                <button
                  className="modbtn danger"
                  type="button"
                  title={triggerActions.length === 1 ? 'A trigger needs at least one action' : 'Remove'}
                  disabled={disabled || triggerActions.length === 1}
                  onClick={() => onChange(reindex(removeStep(triggerActions, index)))}
                >
                  Remove
                </button>
              </div>
            </div>
            {(() => {
              const linked = actions.find(action => action.id === entry.actionId);
              return linked ? (
                <ActionStepsPreview
                  action={linked}
                  usedBy={Math.max(1, usage[linked.id] ?? 0)}
                  assets={assets}
                  counters={counters}
                  onOpen={() => onOpenAction(linked.id)}
                />
              ) : (
                <p className="action-preview-empty">This action no longer exists. Remove it, or add another below.</p>
              );
            })()}
          </div>
        ))}
        {triggerActions.length === 0 && <div className="command-empty">No actions yet. Add one below.</div>}
      </div>

      {allDisabled && <small className="action-hint">Won't fire — all actions are disabled.</small>}

      <select
        value=""
        disabled={disabled || atLimit || available.length === 0}
        onChange={event => {
          const actionId = event.target.value;
          if (!actionId) return;
          onChange(reindex([...triggerActions, { actionId, position: triggerActions.length, enabled: true }]));
        }}
      >
        <option value="">
          {atLimit
            ? `Action limit reached (${MAX_ACTIONS_PER_TRIGGER})`
            : available.length === 0
              ? 'All actions already added'
              : 'Add an action…'}
        </option>
        {available.map(action => (
          <option key={action.id} value={action.id}>
            {action.name}{action.enabled ? '' : ' (disabled)'}
          </option>
        ))}
      </select>

      {onPickMedia ? (
        <QuickMediaSelect
          options={mediaOptions}
          busy={mediaBusy}
          disabled={disabled || atLimit}
          onPick={onPickMedia}
        />
      ) : null}
    </div>
  );
}

/**
 * The shortcut beside "Add an action…": pick a clip or sound and it lands on the trigger
 * as a one-step "Play: <name>" Action, adding the file to the media library first if it
 * is not there yet. That Action is an ordinary one; open it to add more steps later.
 */
function QuickMediaSelect({ options, busy, disabled, onPick }: {
  options: QuickMediaOption[] | undefined;
  busy: boolean;
  disabled: boolean;
  onPick: (option: QuickMediaOption) => void;
}) {
  const library = options?.filter(option => option.source === 'library') ?? [];
  const files = options?.filter(option => option.source === 'file') ?? [];
  const kindWord = (option: QuickMediaOption) => (option.kind === 'audio' ? 'sound' : 'clip');
  const placeholder = busy
    ? 'Setting it up…'
    : options === undefined
      ? 'Loading clips and sounds…'
      : options.length === 0
        ? 'No clips or sounds (add files to public/clips or public/sounds)'
        : 'Play a clip or sound…';
  return (
    <>
      <select
        aria-label="Play a clip or sound"
        value=""
        disabled={disabled || busy || !options || options.length === 0}
        onChange={event => {
          const picked = options?.find(option => option.key === event.target.value);
          if (picked) onPick(picked);
        }}
      >
        <option value="">{placeholder}</option>
        {library.length > 0 ? (
          <optgroup label="Media library">
            {library.map(option => <option key={option.key} value={option.key}>{option.label} · {kindWord(option)}</option>)}
          </optgroup>
        ) : null}
        {files.length > 0 ? (
          <optgroup label="New files (added to the library when picked)">
            {files.map(option => <option key={option.key} value={option.key}>{option.label} · {kindWord(option)}</option>)}
          </optgroup>
        ) : null}
      </select>
      <small className="action-hint">
        Makes a one-step &quot;Play: …&quot; action, or reuses one. Open it from the list above to add more steps later.
      </small>
    </>
  );
}

/**
 * "New pad": one pick of a clip or sound makes a whole button for the dashboard and
 * tablet grid (createPad in quickMedia.ts): the library asset if needed, a one-step
 * "Play: …" Action with no queue, and the Manual button trigger at the end of the grid.
 */
function NewPadSelect({ options, busy, disabled, onPick }: {
  options: QuickMediaOption[] | undefined;
  busy: boolean;
  disabled: boolean;
  onPick: (option: QuickMediaOption) => void;
}) {
  const library = options?.filter(option => option.source === 'library') ?? [];
  const files = options?.filter(option => option.source === 'file') ?? [];
  const kindWord = (option: QuickMediaOption) => (option.kind === 'audio' ? 'sound' : 'clip');
  const placeholder = busy
    ? 'Making the pad…'
    : options === undefined
      ? 'Loading clips and sounds…'
      : options.length === 0
        ? 'No clips or sounds to make a pad from'
        : '+ New pad: pick a clip or sound…';
  return (
    <div className="new-pad">
      <select
        aria-label="New pad: pick a clip or sound"
        className="new-pad-select"
        value=""
        disabled={disabled || busy || !options || options.length === 0}
        onChange={event => {
          const picked = options?.find(option => option.key === event.target.value);
          if (picked) onPick(picked);
        }}
      >
        <option value="">{placeholder}</option>
        {library.length > 0 ? (
          <optgroup label="Media library">
            {library.map(option => <option key={option.key} value={option.key}>{option.label} · {kindWord(option)}</option>)}
          </optgroup>
        ) : null}
        {files.length > 0 ? (
          <optgroup label="New files (added to the library when picked)">
            {files.map(option => <option key={option.key} value={option.key}>{option.label} · {kindWord(option)}</option>)}
          </optgroup>
        ) : null}
      </select>
      <small className="action-hint">A button on the dashboard and tablet that plays it at once, even while the Media queue is paused.</small>
    </div>
  );
}

/** A fresh value of the right shape for a newly chosen op, so switching ops never
 *  leaves a value of the wrong type behind (a leftover string[] under `eq`, or a
 *  leftover string under `in`). */
function defaultConditionValue(op: ConditionOp): TriggerCondition['value'] {
  switch (op) {
    case 'in': return [];
    case 'gte':
    case 'lte': return 0;
    case 'role_is': return CONDITION_ROLE_VALUES[0] ?? 'broadcaster';
    default: return '';
  }
}

/** A blank condition for this trigger kind: its first available field, that field's
 *  first available op, and a value of the right shape for that op. */
function newCondition(kind: AutomationTriggerKind): TriggerCondition {
  const field = conditionFieldsForKind(kind)[0] ?? 'actor';
  const op = opsForField(kind, field)[0] ?? 'eq';
  return { field, op, value: defaultConditionValue(op) };
}

/**
 * The `in` op's value editor, kept as its OWN component rather than inline JSX in
 * ConditionValueInput. React tells rows apart by element TYPE at a given tree
 * position, not by which `if` branch produced them — a plain `<input>` reused
 * across an op switch (e.g. `contains` → `in`) is the SAME DOM node to React, so an
 * uncontrolled `defaultValue` on it keeps whatever the browser last had typed into
 * it. Giving `in` its own component type forces React to unmount the old node and
 * mount this one fresh whenever a row's op becomes (or stops being) `in`, so its
 * `useState` initializer reliably reseeds from the row's current value.
 *
 * The text is kept in local state and reparsed on every keystroke — rather than a
 * fully-controlled `value={list.join(', ')}` — because immediately rejoining the
 * parsed array back into the displayed string would eat a trailing comma the
 * instant it is typed (`"a,"` → parses to `["a"]` → redisplays as `"a"`), making it
 * impossible to ever start a second entry.
 */
function InListValueInput({
  value,
  disabled,
  onChange,
}: {
  value: string[];
  disabled: boolean;
  onChange: (next: string[]) => void;
}) {
  const [text, setText] = useState(() => value.join(', '));

  return (
    <input
      type="text"
      value={text}
      disabled={disabled}
      placeholder="value1, value2"
      onChange={event => {
        setText(event.target.value);
        onChange(event.target.value.split(',').map(entry => entry.trim()).filter(Boolean));
      }}
    />
  );
}

/** The value editor for one condition row, typed by its op: a role picker for
 *  role_is, a single tag field for tag_has, a number field for gte/lte, a
 *  comma-separated list for `in`, and plain text otherwise. */
function ConditionValueInput({
  condition,
  disabled,
  onChange,
}: {
  condition: TriggerCondition;
  disabled: boolean;
  onChange: (value: TriggerCondition['value']) => void;
}) {
  if (condition.op === 'role_is') {
    return (
      <select value={String(condition.value)} disabled={disabled} onChange={event => onChange(event.target.value)}>
        {CONDITION_ROLE_VALUES.map(role => <option key={role} value={role}>{role}</option>)}
      </select>
    );
  }

  if (condition.op === 'tag_has') {
    return (
      <input
        type="text"
        value={typeof condition.value === 'string' ? condition.value : ''}
        disabled={disabled}
        placeholder="tag"
        onChange={event => onChange(event.target.value)}
      />
    );
  }

  if (condition.op === 'in') {
    const listValue = Array.isArray(condition.value) ? condition.value : [];
    return <InListValueInput value={listValue} disabled={disabled} onChange={onChange} />;
  }

  if (condition.op === 'gte' || condition.op === 'lte') {
    // Controlled directly off the stored value rather than through `Number(...) ||
    // 0`: coercing a NaN-producing value to 0 would silently rewrite what the
    // operator typed. validateConditions already flags a non-numeric gte/lte inline
    // — this input's job is to preserve exactly what was typed for that message to
    // refer to, not to sanitize it.
    return (
      <input
        type="number"
        value={typeof condition.value === 'number' || typeof condition.value === 'string' ? condition.value : ''}
        disabled={disabled}
        onChange={event => onChange(event.target.value)}
      />
    );
  }

  return (
    <input
      type="text"
      value={typeof condition.value === 'string' ? condition.value : ''}
      disabled={disabled}
      onChange={event => onChange(event.target.value)}
    />
  );
}

/**
 * The trigger's optional AND-only event filter: a list of (field, op, value) rows,
 * kind-aware in both the field and op vocabulary (mirrors the server's
 * normalizeConditions — see automation.ts). An empty list is the normal case and
 * means no extra filter, so it is never presented as a problem.
 */
function ConditionsEditor({
  kind,
  conditions,
  dataKeys,
  disabled,
  onChange,
}: {
  kind: AutomationTriggerKind;
  conditions: TriggerCondition[];
  /** The bound redis_event's auto-learned {data.*} catalog, when known.
   *  Undefined on every other kind, and on a redis_event trigger before an event is
   *  picked or before its dataKeys have loaded — the picker just shows fewer options. */
  dataKeys?: AppEventDataKey[];
  disabled: boolean;
  onChange: (next: TriggerCondition[]) => void;
}) {
  const atLimit = conditions.length >= MAX_CONDITIONS;
  const fieldOptions = conditionFieldsForKind(kind, dataKeys);

  // A data.* field's op set is type-aware (numeric vs. text) when the catalog knows
  // the key's type — a UI convenience only, never a validation gate: a field absent
  // from the catalog (auto-learn lag, or hand-typed via the "(undeclared)" fallback
  // some day) still resolves to the text op set rather than being blocked.
  const dataKeyTypeForField = (field: string): AppEventDataKeyType | undefined => {
    if (!field.startsWith('data.')) return undefined;
    return dataKeys?.find(entry => `data.${entry.name}` === field)?.type;
  };

  // Conditions are plain {field,op,value} objects with no id of their own — and none
  // is added to the wire format sent to the server. A client-only id is generated once
  // per row here and kept in lockstep with add/remove, so each row's DOM subtree (in
  // particular an `in` row's InListValueInput local state) stays keyed to the SAME row
  // across a reorder rather than to an array index. Without this, removing row 2 of 3
  // shifts row 3 into row 2's old index-keyed slot, and if that shifted-in row is also
  // an `in` condition, it would inherit row 2's still-mounted typed text instead of
  // its own. The parent keys this whole component by which trigger is being edited
  // (see TriggerEditor), so switching triggers gets a fresh id list for free.
  const [rowIds, setRowIds] = useState<string[]>(() => conditions.map(() => newClientId()));

  const updateAt = (index: number, next: TriggerCondition) => {
    onChange(conditions.map((entry, i) => (i === index ? next : entry)));
  };

  const addRow = () => {
    setRowIds(ids => [...ids, newClientId()]);
    onChange([...conditions, newCondition(kind)]);
  };

  const removeRow = (index: number) => {
    setRowIds(ids => ids.filter((_, i) => i !== index));
    onChange(removeStep(conditions, index));
  };

  return (
    <div className="field settings-wide-field">
      <span>Conditions</span>
      <div className="action-steps">
        {conditions.map((condition, index) => (
          <div className="action-step" key={rowIds[index] ?? index}>
            <div className="action-step-head">
              <select
                value={condition.field}
                disabled={disabled}
                onChange={event => {
                  const field = event.target.value;
                  const op = opsForField(kind, field, dataKeyTypeForField(field))[0] ?? 'eq';
                  updateAt(index, { field, op, value: defaultConditionValue(op) });
                }}
              >
                {/* A saved data.* field whose key isn't in `fieldOptions` — the catalog
                    hasn't loaded, the fetch failed, or auto-learn hasn't seen the key yet
                    — still has to appear, or the select falls back to rendering the FIRST
                    option ("Actor") as selected while state actually holds `data.wave`.
                    Editing only the op would then silently edit data.wave under a label
                    saying Actor. Same fallback the App and Event pickers above use, and
                    it changes nothing about validity: a data.* field is validated by
                    pattern, never against the catalog. */}
                {!fieldOptions.includes(condition.field) && (
                  <option value={condition.field}>{conditionFieldLabel(condition.field)} (unlisted)</option>
                )}
                {fieldOptions.map(field => (
                  <option key={field} value={field}>{conditionFieldLabel(field)}</option>
                ))}
              </select>
              <select
                value={condition.op}
                disabled={disabled}
                onChange={event => {
                  const op = event.target.value as ConditionOp;
                  updateAt(index, { field: condition.field, op, value: defaultConditionValue(op) });
                }}
              >
                {opsForField(kind, condition.field, dataKeyTypeForField(condition.field)).map(op => (
                  <option key={op} value={op}>{CONDITION_OP_LABELS[op]}</option>
                ))}
              </select>
              <ConditionValueInput
                condition={condition}
                disabled={disabled}
                onChange={value => updateAt(index, { ...condition, value })}
              />
              <div className="command-row-actions">
                <button
                  className="modbtn danger"
                  type="button"
                  disabled={disabled}
                  onClick={() => removeRow(index)}
                >
                  Remove
                </button>
              </div>
            </div>
          </div>
        ))}
        {conditions.length === 0 && (
          <div className="command-empty">No conditions — fires on every match.</div>
        )}
      </div>

      <div className="settings-wide-field">
        <button
          className="modbtn"
          type="button"
          disabled={disabled || atLimit}
          onClick={addRow}
        >
          {atLimit ? `Condition limit reached (${MAX_CONDITIONS})` : 'Add condition'}
        </button>
      </div>
      <small className="action-hint">
        All conditions must match (AND). An empty list is normal — it just means no extra filter.
      </small>
    </div>
  );
}

/**
 * Per-viewer overrides for one saved trigger. Rows save immediately via their own
 * endpoint — they are separate resources, deliberately outside the trigger form's
 * draft/save cycle so an override edit cannot be lost to an unsaved trigger draft.
 */
export function TriggerOverridesSection({
  triggerId,
  overrides,
  actions,
  disabled,
  sharesCooldowns,
  onSave,
  onDelete,
  pending = false,
}: {
  triggerId: string;
  overrides: TriggerOverride[];
  actions: Action[];
  disabled: boolean;
  /** The trigger's kind has cooldowns (hasCooldowns), so an override run counts against them. */
  sharesCooldowns: boolean;
  onSave: (triggerId: string, input: TriggerOverrideInput) => Promise<boolean>;
  onDelete: (id: string) => Promise<boolean>;
  /** A trigger not saved yet: rows are held in the draft and saved with it, so Remove
   *  just drops a row instead of deleting anything, and does not ask. */
  pending?: boolean;
}) {
  const confirm = useConfirm();
  const [newLogin, setNewLogin] = useState('');
  const [newActionId, setNewActionId] = useState('');
  // A half-filled add row is unsaved work like any other field on the trigger.
  useDirtyGuard(newLogin.trim() !== '' || newActionId !== '', 'the new viewer override');

  const addProblem = (() => {
    if (!newLogin.trim()) return null; // untouched: no nagging
    const login = newLogin.trim().replace(/^@+/, '').toLowerCase();
    if (!/^[a-z0-9_]{1,25}$/.test(login)) return 'Logins use letters, numbers, or underscores.';
    if (overrides.some(existing => existing.login === login)) return `${login} already has an override on this trigger.`;
    return null;
  })();

  const add = async () => {
    if (addProblem || !newLogin.trim() || !newActionId) return;
    const saved = await onSave(triggerId, {
      login: newLogin.trim().replace(/^@+/, '').toLowerCase(),
      actionId: newActionId,
      enabled: true,
      note: '',
    });
    // Only clear on a confirmed save: a failed one must leave the operator's typed
    // input in place next to the error banner rather than silently discarding it.
    if (!saved) return;
    setNewLogin('');
    setNewActionId('');
  };

  // An override is a choice the operator made about one viewer, and Remove deletes it
  // at once with no undo — the same one-click risk as deleting a trigger, so it asks.
  const remove = async (override: TriggerOverride) => {
    if (pending) { await onDelete(override.id); return; }
    const actionName = actions.find(action => action.id === override.actionId)?.name;
    const ok = await confirm({
      title: `Remove the override for ${override.login}?`,
      body: `${override.login} gets this trigger's normal action again${actionName ? ` instead of "${actionName}"` : ''}. `
        + 'The override is deleted straight away.',
      confirmLabel: 'Remove override',
      tone: 'danger',
    });
    if (ok) await onDelete(override.id);
  };

  return (
    <div className="field">
      <span>Per-viewer overrides</span>
      {overrides.map(override => (
        <div className="command-row-actions" key={override.id}>
          <code>{override.login}</code>
          <select
            value={override.actionId}
            disabled={disabled}
            onChange={event => onSave(triggerId, {
              login: override.login, actionId: event.target.value, enabled: override.enabled, note: override.note,
            })}
          >
            {actions.map(action => (
              <option key={action.id} value={action.id}>
                {action.name}{action.enabled ? '' : ' (disabled)'}
              </option>
            ))}
          </select>
          <label className="command-enabled">
            <input
              type="checkbox"
              checked={override.enabled}
              disabled={disabled}
              onChange={event => onSave(triggerId, {
                login: override.login, actionId: override.actionId, enabled: event.target.checked, note: override.note,
              })}
            />
            <span>On</span>
          </label>
          <button className="modbtn danger" type="button" disabled={disabled} onClick={() => void remove(override)}>
            Remove
          </button>
        </div>
      ))}
      <div className="command-row-actions">
        <input
          type="text"
          value={newLogin}
          maxLength={26}
          placeholder="viewer login"
          disabled={disabled}
          onChange={event => setNewLogin(event.target.value)}
        />
        <select value={newActionId} disabled={disabled} onChange={event => setNewActionId(event.target.value)}>
          <option value="">Runs this action instead…</option>
          {actions.map(action => (
            <option key={action.id} value={action.id}>
              {action.name}{action.enabled ? '' : ' (disabled)'}
            </option>
          ))}
        </select>
        <button
          className="modbtn"
          type="button"
          disabled={disabled || Boolean(addProblem) || !newLogin.trim() || !newActionId}
          onClick={() => void add()}
        >
          Add
        </button>
      </div>
      {addProblem && <small className="action-hint">{addProblem}</small>}
      <small className="action-hint">
        {pending ? 'Saved together with the trigger. ' : ''}
        If the override's action can't run (skipped), the trigger's normal action plays
        instead.{sharesCooldowns ? ' Cooldowns are shared with this trigger.' : ''}
      </small>
    </div>
  );
}

function TriggerEditor({
  formId,
  draft,
  editingId,
  openCount,
  actions,
  modules,
  rewards,
  rewardsLoad,
  apps,
  appsLoaded,
  appsError,
  redisEvents,
  redisLoadingEvents,
  redisEventsLoaded,
  saving,
  overrides,
  overrideBusy,
  onChange,
  onSubmit,
  onSaveOverride,
  onDeleteOverride,
  actionUsage,
  assets,
  counters,
  onOpenAction,
  mediaOptions,
  mediaBusy,
  onPickMedia,
  pendingOverrides,
  onPendingOverrides,
}: {
  /** The id the action bar's Save submits by. */
  formId: string;
  draft: TriggerDraft;
  editingId: string | null;
  /** Bumped each time a trigger is opened, created or closed. It keys the override
   *  add row, so a half-typed row the operator agreed to discard really is discarded,
   *  even when the same trigger is opened again. */
  openCount: number;
  actions: Action[];
  modules: CategoryModule[];
  rewards: ViewerReward[];
  rewardsLoad: PickerLoad;
  apps: App[];
  appsError: string | null;
  /** Whether the app roster's GET has actually resolved at least once — `apps`
   *  starts (and stays, on a failed fetch) as `[]`, which is indistinguishable
   *  from "no apps exist" without this. See listInertReason. */
  appsLoaded: boolean;
  /** The bound app's declared events for a redis_event draft (empty for every other
   *  kind). Lifted up to AutomationSettingsPage — not fetched here — so the trigger
   *  LIST can reuse the same load to badge every redis_event row it covers, rather
   *  than each editor instance keeping its own private copy. */
  redisEvents: AppEvent[];
  redisLoadingEvents: boolean;
  /** True only once `redisEvents` genuinely belongs to draft.config.appId — see
   *  useAppEvents' eventsAppId. False for the entire in-flight window AND for a
   *  failed fetch, not merely while redisLoadingEvents happens to already be true. */
  redisEventsLoaded: boolean;
  saving: boolean;
  overrides: TriggerOverride[];
  overrideBusy: boolean;
  onChange: (next: TriggerDraft) => void;
  onSubmit: () => void;
  onSaveOverride: (triggerId: string, input: TriggerOverrideInput) => Promise<boolean>;
  onDeleteOverride: (id: string) => Promise<boolean>;
  /** How many triggers run each action, counting this one (its draft, not its save). */
  actionUsage: Record<string, number>;
  assets?: MediaAsset[];
  counters?: Counter[];
  onOpenAction: (actionId: string) => void;
  mediaOptions?: QuickMediaOption[];
  mediaBusy?: boolean;
  onPickMedia?: (option: QuickMediaOption) => void;
  /** Overrides typed into a trigger that has not been saved yet (pendingOverrides.ts). */
  pendingOverrides: TriggerOverrideInput[];
  onPendingOverrides: (next: TriggerOverrideInput[]) => void;
}) {
  const problem = validateTrigger(draft);
  const lifecycle = isLifecycleKind(draft.kind);

  const redisDataKeys = draft.kind === 'redis_event'
    ? redisEvents.find(entry => entry.eventName === draft.config.eventName)?.dataKeys
    : undefined;
  // Computed fresh from the just-loaded apps + events on every render — nothing is
  // persisted. Gated on both fields being picked: a brand-new, not-yet-configured
  // draft has an empty appId, which would otherwise resolve to "app removed" (no app
  // has an empty id) before the operator has chosen one — validateTrigger's own
  // "pick an app"/"pick an event" messages already cover that state. listInertReason
  // itself handles the apps-not-loaded and events-not-loaded-for-this-app gates.
  const redisInertReason = draft.kind === 'redis_event' && draft.config.appId && draft.config.eventName
    ? listInertReason({
        config: draft.config,
        apps,
        appsLoaded,
        events: redisEventsLoaded ? redisEvents : undefined,
      })
    : null;

  return (
    <form
      id={formId}
      className="settings-editor-section trigger-editor"
      onSubmit={event => { event.preventDefault(); if (!problem) onSubmit(); }}
    >
      <div className="settings-mini-form">
        <label className="field">
          <span>Name</span>
          <input
            type="text"
            value={draft.name}
            disabled={saving}
            placeholder="What is this trigger for?"
            onChange={event => onChange({ ...draft, name: event.target.value })}
          />
        </label>

        <TriggerActionsEditor
          triggerActions={draft.actions}
          actions={actions}
          disabled={saving}
          onChange={next => onChange({ ...draft, actions: next })}
          usage={actionUsage}
          assets={assets}
          counters={counters}
          onOpenAction={onOpenAction}
          mediaOptions={mediaOptions}
          mediaBusy={mediaBusy}
          onPickMedia={onPickMedia}
        />

        <ConditionsEditor
          // Keyed by which trigger is open (not by `draft.kind` — the kind is fixed
          // per trigger, so this is equivalent to keying by identity): TriggerEditor
          // itself never unmounts as the operator clicks between triggers in the list
          // (see AutomationSettingsPage), so without this key ConditionsEditor's row
          // ids would carry over from whichever trigger was open a moment ago.
          key={editingId ?? 'new'}
          kind={draft.kind}
          conditions={draft.conditions}
          dataKeys={redisDataKeys}
          disabled={saving}
          onChange={next => onChange({ ...draft, conditions: next })}
        />

        <label className="field">
          <span>Scope</span>
          <select
            value={draft.moduleId ?? ''}
            disabled={saving}
            onChange={event => onChange({ ...draft, moduleId: event.target.value || null })}
          >
            {/* On a lifecycle trigger, no module means "every module" — one Action can
                announce any switch. On the other kinds it means "always armed". */}
            <option value="">{lifecycle ? 'Every module' : 'Global — always armed'}</option>
            {modules.map(module => (
              <option key={module.id} value={module.id}>{module.name}</option>
            ))}
          </select>
          <small className="action-hint">
            {lifecycle
              ? draft.moduleId
                ? 'Fires only when this module switches.'
                : 'Fires whenever any module switches.'
              : draft.moduleId
                ? 'Only fires while this module is the active one.'
                : 'Armed whatever category you are streaming.'}
          </small>
        </label>

        <label className="command-enabled">
          <input
            type="checkbox"
            checked={draft.enabled}
            disabled={saving}
            onChange={event => onChange({ ...draft, enabled: event.target.checked })}
          />
          <span>Enabled</span>
        </label>

        <TriggerConfigFields
          draft={draft}
          rewards={rewards}
          rewardsLoad={rewardsLoad}
          apps={apps}
          appsLoaded={appsLoaded}
          appsError={appsError}
          actions={actions}
          events={redisEvents}
          eventsLoaded={redisEventsLoaded}
          loadingEvents={redisLoadingEvents}
          redisInertReason={redisInertReason}
          disabled={saving}
          onChange={onChange}
        />

        <CooldownFields draft={draft} disabled={saving} onChange={onChange} />

        {supportsOverrides(draft.kind) && (
          editingId ? (
            <TriggerOverridesSection
              // Keyed per opening, not just per trigger: TriggerEditor stays mounted as
              // the operator moves between triggers, so without it a typed login would
              // follow them onto the next trigger's override row.
              key={`${editingId}:${openCount}`}
              triggerId={editingId}
              overrides={overrides}
              actions={actions}
              disabled={saving || overrideBusy}
              sharesCooldowns={hasCooldowns(draft)}
              onSave={onSaveOverride}
              onDelete={onDeleteOverride}
            />
          ) : (
            <TriggerOverridesSection
              key={`new:${openCount}`}
              triggerId=""
              overrides={pendingOverrideRows(pendingOverrides)}
              actions={actions}
              disabled={saving}
              sharesCooldowns={hasCooldowns(draft)}
              pending
              onSave={async (_triggerId, input) => { onPendingOverrides(upsertPendingOverride(pendingOverrides, input)); return true; }}
              onDelete={async id => { onPendingOverrides(removePendingOverride(pendingOverrides, id)); return true; }}
            />
          )
        )}
      </div>
    </form>
  );
}

export function AutomationSettingsPage() {
  const confirm = useConfirm();
  const nav = useSettingsNav();
  const [triggers, setTriggers] = useState<AutomationTrigger[]>([]);
  const [actions, setActions] = useState<Action[]>([]);
  const [modules, setModules] = useState<CategoryModule[]>([]);
  const [rewards, setRewards] = useState<ViewerReward[]>([]);
  const [apps, setApps] = useState<App[]>([]);
  const [overrides, setOverrides] = useState<TriggerOverride[]>([]);
  const { draft, setDraft, baseline, resetDraft, dirty } = useDraft<TriggerDraft | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [openCount, setOpenCount] = useState(0);
  // Overrides for a trigger that does not exist yet, saved right after it is created.
  const [pendingOverrides, setPendingOverrides] = useState<TriggerOverrideInput[]>([]);
  useEffect(() => { setPendingOverrides([]); }, [openCount]);
  const [runs, setRuns] = useState<Record<string, TriggerRunResult>>({});
  // The saved test-value overrides, fed by TestValuesSection, for the Test preview line.
  const [testOverrides, setTestOverrides] = useState<TestValueOverrides>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  // Gates the override rows while a PUT/DELETE is in flight, so a fast double-toggle
  // cannot race two saves into a last-response-wins overwrite.
  const [overrideBusy, setOverrideBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // A failed load is not "no triggers yet" or "no actions exist" (listState.ts). Any
  // later successful load — after a save, a delete, a Retry — clears it.
  const [loadFailed, setLoadFailed] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);

  const load = useCallback(async () => {
    const [nextTriggers, nextActions, nextModules, nextOverrides] = await Promise.all([
      getAutomationTriggers(),
      getActions(),
      getCategoryModules(),
      getTriggerOverrides(),
    ]);
    setTriggers(nextTriggers);
    setActions(nextActions);
    setModules(nextModules.modules);
    setOverrides(nextOverrides);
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
        setError(errorMessage(caught, 'Could not load triggers'));
      })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [load, loadAttempt]);

  // Rewards need a live Twitch connection; without them the page still works, and the
  // reward picker says the list failed rather than that there are no rewards.
  const [rewardsLoad, setRewardsLoad] = useState<PickerLoad>(PICKER_LOADING);
  useEffect(() => {
    let cancelled = false;
    void getViewerRewards()
      .then(response => {
        if (cancelled) return;
        setRewards(response.rewards);
        setRewardsLoad({ status: 'loaded' });
      })
      .catch(caught => {
        if (!cancelled) setRewardsLoad({ status: 'failed', error: errorMessage(caught, 'Twitch did not answer.') });
      });
    return () => { cancelled = true; };
  }, []);

  // The redis_event app picker's option list; without it the picker just has
  // nothing to offer, same as the reward picker above. appsLoaded flips true only
  // on a SUCCESSFUL fetch (never in a .finally) — apps stays `[]` on a failed one,
  // which is indistinguishable from "no apps exist" without a separate flag, and a
  // 500/slow response must not read as "every app was removed" for the rest of the
  // visit (see listInertReason, which returns null — no badge — while this is false).
  const [appsLoaded, setAppsLoaded] = useState(false);
  const [appsError, setAppsError] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    void getApps()
      .then(next => {
        if (cancelled) return;
        setApps(next);
        setAppsLoaded(true);
      })
      .catch(caught => {
        if (!cancelled) setAppsError(errorMessage(caught, 'Narya did not answer.'));
      });
    return () => { cancelled = true; };
  }, []);

  // Loaded once here (not inside TriggerEditor) so the trigger LIST and the editor
  // share the same fetch — the list needs a redis_event row's app's events to badge
  // it, and the editor needs them for the event picker and the {data.*} condition
  // picker. appId is '' for every non-redis_event kind (or no draft open), which
  // useAppEvents already treats as "no events".
  const redisAppId = draft?.kind === 'redis_event' ? draft.config.appId : '';
  const {
    events: redisEvents,
    loadingEvents: redisLoadingEvents,
    eventsAppId: redisEventsAppId,
    eventsError: redisEventsError,
  } = useAppEvents(redisAppId);

  // True only once `redisEvents` genuinely belongs to `redisAppId` — see
  // useAppEvents' eventsAppId/eventsError. False for the ENTIRE in-flight window
  // (not just while redisLoadingEvents happens to already be true on the render
  // where redisAppId just changed — that render still carries the previous app's
  // stale, already-resolved state) and false on a failed fetch, so neither a race
  // nor a network blip can be read as "this app's events, confirmed".
  const redisEventsLoaded = Boolean(redisAppId) && redisEventsAppId === redisAppId && !redisEventsError;

  // Accumulates by app id as the operator opens redis_event triggers, so a trigger
  // list row keeps its inert badge even after the editor moves on to a different
  // app — cleared only by a fresh page load, never by navigating within it. Only
  // ever written from a settled, successful fetch that belongs to redisAppId
  // (redisEventsLoaded) — never from a stale render, an in-flight fetch, or a
  // failed one, any of which would poison the cache with a false-empty list.
  const [appEventsCache, setAppEventsCache] = useState<Record<string, AppEvent[]>>({});
  useEffect(() => {
    if (!redisEventsLoaded) return;
    setAppEventsCache(cache => ({ ...cache, [redisAppId]: redisEvents }));
  }, [redisAppId, redisEvents, redisEventsLoaded]);

  const rewardTitles = useMemo(() => {
    const titles: Record<string, string> = {};
    for (const reward of rewards) titles[reward.id] = reward.title;
    return titles;
  }, [rewards]);

  const actionNames = useMemo(() => {
    const names: Record<string, string> = {};
    for (const action of actions) names[action.id] = action.name;
    return names;
  }, [actions]);

  // For the inline step lists: media and counter names. Both are a convenience — a
  // failed load leaves them undefined, and the step line says "2 assets" instead.
  const [assets, setAssets] = useState<MediaAsset[] | undefined>(undefined);
  const [counters, setCounters] = useState<Counter[] | undefined>(undefined);
  // Files in public/ not yet in the library, for "Play a clip or sound". Optional like
  // the rest: a failed read just leaves the shortcut showing library assets only.
  const [discovered, setDiscovered] = useState<DiscoveredMediaResponse | null | undefined>(undefined);
  useEffect(() => {
    let cancelled = false;
    void getMediaAssets().then(next => { if (!cancelled) setAssets(next); }, () => undefined);
    void getDiscoveredMedia().then(
      next => { if (!cancelled) setDiscovered(next); },
      () => { if (!cancelled) setDiscovered(null); },
    );
    void getCounters().then(next => { if (!cancelled) setCounters(next.counters); }, () => undefined);
    return () => { cancelled = true; };
  }, []);

  const mediaOptions = useMemo(
    () => (assets === undefined || discovered === undefined
      ? undefined
      : quickMediaOptions(assets, discovered?.files ?? [], discovered?.configuredSrcs ?? [])),
    [assets, discovered],
  );
  const [mediaBusy, setMediaBusy] = useState(false);

  // One pick: library asset (made if needed) → one-step play Action (made or reused) →
  // onto the open trigger's draft. The asset and Action are saved right away; the
  // trigger itself still waits for Save like any other edit.
  const pickQuickMedia = useCallback(async (option: QuickMediaOption) => {
    setMediaBusy(true);
    setMessage(null);
    setError(null);
    try {
      const result = await resolveQuickMedia(option, actions, { createMediaAsset, createAction }, draft ? quickMediaQueueFor(draft.kind) : undefined);
      const created = result.createdAsset;
      if (created) {
        setAssets(current => (current ? [...current, created] : [created]));
        setDiscovered(current => (current ? { ...current, configuredSrcs: [...current.configuredSrcs, created.src] } : current));
      }
      if (result.createdAction) setActions(current => [...current, result.action]);
      const alreadyThere = Boolean(draft?.actions.some(entry => entry.actionId === result.action.id));
      setDraft(current => (!current || current.actions.some(entry => entry.actionId === result.action.id)
        ? current
        : {
          ...current,
          actions: [...current.actions, { actionId: result.action.id, position: current.actions.length, enabled: true }],
        }));
      setMessage(alreadyThere
        ? `"${result.action.name}" is already on this trigger.`
        : `Added "${result.action.name}"${result.createdAction ? ' (new action)' : ''}. Save the trigger to keep it.`);
    } catch (caught) {
      setError(errorMessage(caught, 'Could not set up that clip'));
    } finally {
      setMediaBusy(false);
    }
  }, [actions, draft, setDraft]);

  // "used by N triggers": every other saved trigger, plus the one open (as drafted).
  const actionUsage = useMemo(() => {
    const usage: Record<string, number> = {};
    const count = (ids: string[]) => { for (const id of new Set(ids)) usage[id] = (usage[id] ?? 0) + 1; };
    for (const trigger of triggers) {
      if (trigger.id !== editingId) count(trigger.actions.map(entry => entry.actionId));
    }
    if (draft) count(draft.actions.map(entry => entry.actionId));
    return usage;
  }, [triggers, editingId, draft]);

  /**
   * The list's version of the editor's redisInertReason: `appEventsCache` supplies
   * `undefined` (not-loaded) on a miss for exactly the same reasons the editor's own
   * `redisEventsLoaded` gate exists — an app never opened in the editor yet, or one
   * whose only fetch is still in flight or failed, reports null (no badge) rather
   * than a false "not declared". listInertReason owns the apps-not-loaded gate and
   * the app-missing/disabled precedence.
   */
  const redisInertReasonForList = useCallback((config: RedisEventTriggerConfig): string | null => {
    return listInertReason({ config, apps, appsLoaded, events: appEventsCache[config.appId] });
  }, [apps, appsLoaded, appEventsCache]);

  const busy = loading || saving;
  const triggerFace = listFace({ loading, loadFailed, count: triggers.length });

  useDirtyGuard(
    dirty || (!editingId && pendingOverrides.length > 0),
    editingId ? `the trigger "${baseline?.name || 'Untitled trigger'}"` : 'the new trigger',
  );
  // Switching or closing the editor also throws away the viewer-override add row, which
  // registers with the guard on its own — so the switch asks about every dirty editor,
  // not only this page's trigger draft.
  const { discardAllThen } = useLeaveGuard();

  const startCreate = (kind: AutomationTriggerKind) => discardAllThen(() => {
    setEditingId(null);
    setOpenCount(count => count + 1);
    resetDraft(newTrigger(kind));
    setMessage(null);
    setError(null);
  });

  const startEdit = (trigger: AutomationTrigger) => discardAllThen(() => {
    setEditingId(trigger.id);
    setOpenCount(count => count + 1);
    resetDraft(triggerToInput(trigger));
    setMessage(null);
    setError(null);
  });

  // A trigger link from another section (Viewer rewards → On redeem) lands here with that
  // trigger open.
  useOpenRequest('automation', !loading, id => {
    const trigger = triggers.find(entry => entry.id === id);
    if (trigger) startEdit(trigger);
  });

  // "New pad": the one pick saves the asset (if needed), the no-queue play Action and
  // the Manual button, then opens that button here. An unsaved edit is asked about first.
  const [padBusy, setPadBusy] = useState(false);
  const startNewPad = (option: QuickMediaOption) => discardAllThen(() => {
    setPadBusy(true);
    setMessage(null);
    setError(null);
    void createPad(option, { actions, triggers }, { createMediaAsset, createAction, createAutomationTrigger })
      .then(async result => {
        const created = result.createdAsset;
        if (created) {
          setAssets(current => (current ? [...current, created] : [created]));
          setDiscovered(current => (current ? { ...current, configuredSrcs: [...current.configuredSrcs, created.src] } : current));
        }
        await load();
        setEditingId(result.trigger.id);
        setOpenCount(count => count + 1);
        resetDraft(triggerToInput(result.trigger));
        setMessage(`Made the pad "${result.trigger.name}". It plays at once, even while the Media queue is paused. To make it wait its turn, pick a queue on its action.`);
        nav.refreshRail();
      })
      .catch(caught => setError(errorMessage(caught, 'Could not make the pad')))
      .finally(() => setPadBusy(false));
  });

  const closeEditor = () => {
    setEditingId(null);
    setOpenCount(count => count + 1);
    resetDraft(null);
  };

  const handleSubmit = () => {
    const input = draft ? readyTrigger(draft) : null;
    if (!input) return;
    setSaving(true);
    setMessage(null);
    setError(null);

    const request = editingId ? updateAutomationTrigger(editingId, input) : createAutomationTrigger(input);
    void request
      .then(async saved => {
        // A new trigger's overrides can only be saved once it has an id. One failing
        // does not undo the trigger; it is named so it can be added again.
        const failed: string[] = [];
        if (!editingId) {
          for (const override of pendingOverrides) {
            try { await saveTriggerOverride(saved.id, override); } catch { failed.push(override.login); }
          }
          setPendingOverrides([]);
          setOverrides(await getTriggerOverrides().catch(() => overrides));
        }
        if (failed.length > 0) setError(`Trigger saved, but the override for ${failed.join(', ')} could not be saved. Add it again below.`);
        await load();
        // Stay on what was just saved rather than closing: the editor is the right pane
        // now, so closing it would blank the half of the screen you are working in — and
        // after a create, a second Save would otherwise add a duplicate trigger.
        setEditingId(saved.id);
        resetDraft(triggerToInput(saved));
        setMessage('Trigger saved');
        nav.refreshRail();
      })
      .catch(caught => setError(errorMessage(caught, 'Could not save the trigger')))
      .finally(() => setSaving(false));
  };

  const handleDelete = async (trigger: AutomationTrigger) => {
    const ok = await confirm({
      title: `Delete the trigger "${trigger.name}"?`,
      body: 'It stops firing, and its per-viewer overrides are removed with it. This cannot be undone.',
      confirmLabel: 'Delete trigger',
      tone: 'danger',
    });
    if (!ok) return;
    setSaving(true);
    setMessage(null);
    setError(null);
    void deleteAutomationTrigger(trigger.id)
      .then(() => load())
      .then(() => {
        if (editingId === trigger.id) closeEditor();
        setMessage('Trigger deleted');
        nav.refreshRail();
      })
      .catch(caught => setError(errorMessage(caught, 'Could not delete the trigger')))
      .finally(() => setSaving(false));
  };

  const handleRun = (trigger: AutomationTrigger) => {
    setBusyId(trigger.id);
    setMessage(null);
    setError(null);
    void testAutomationTrigger(trigger.id)
      .then(result => setRuns(current => ({ ...current, [trigger.id]: result })))
      .catch(caught => setError(errorMessage(caught, 'Could not run the trigger')))
      .finally(() => setBusyId(null));
  };

  // Both report success back to the caller: the add row must only clear its inputs
  // once the save actually landed, not merely once the request was fired.
  const saveOverride = useCallback(async (triggerId: string, input: TriggerOverrideInput) => {
    setOverrideBusy(true);
    try {
      await saveTriggerOverride(triggerId, input);
      setOverrides(await getTriggerOverrides());
      setError(null);
      return true;
    } catch (caught) {
      setError(errorMessage(caught, 'Could not save the override.'));
      return false;
    } finally {
      setOverrideBusy(false);
    }
  }, []);

  const removeOverride = useCallback(async (id: string) => {
    setOverrideBusy(true);
    try {
      await deleteTriggerOverride(id);
      setOverrides(await getTriggerOverrides());
      setError(null);
      return true;
    } catch (caught) {
      setError(errorMessage(caught, 'Could not remove the override.'));
      return false;
    } finally {
      setOverrideBusy(false);
    }
  }, []);

  const overrideCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const override of overrides) counts[override.triggerId] = (counts[override.triggerId] ?? 0) + 1;
    return counts;
  }, [overrides]);

  // One line per trigger, grouped by what fires it (TRIGGER_KINDS order). The filter
  // matches the name, the kind, what fires it, its scope and the actions it runs.
  const [filter, setFilter] = useState('');
  const groups = useMemo(() => groupRows(triggers, {
    groups: TRIGGER_KINDS.map(kind => ({ key: kind, label: TRIGGER_KIND_LABELS[kind] })),
    groupOf: trigger => trigger.kind,
    text: trigger => [
      trigger.name,
      TRIGGER_KIND_LABELS[trigger.kind],
      describeTriggerConfig(trigger, rewardTitles),
      triggerScopeLabel(trigger, modules),
      ...trigger.actions.map(entry => actionNames[entry.actionId]),
    ],
    query: filter,
  }), [triggers, filter, rewardTitles, modules, actionNames]);

  // Test and Delete act on the saved trigger, so they only exist while one is open.
  const editingTrigger = editingId ? triggers.find(trigger => trigger.id === editingId) ?? null : null;
  const editingRun = editingId ? runs[editingId] ?? null : null;
  // From the SAVED trigger, like the Test button itself: an unsaved phrase edit is not
  // what the server will run.
  const editingPreview = editingTrigger
    ? testValuesPreview(
        editingTrigger,
        testOverrides,
        editingTrigger.moduleId ? modules.find(module => module.id === editingTrigger.moduleId)?.name ?? null : null,
      )
    : undefined;

  const problem = draft ? validateTrigger(draft) : null;
  const bar = actionBarState({
    isNew: editingId === null,
    changes: changedFieldCount(draft, baseline),
    saving,
    problem,
    savedNote: message,
  });
  const noActions = actions.length === 0 && !loading && !loadFailed;

  // The kind is fixed at creation — it decides which config fields exist — so New is a
  // kind picker rather than a button, one entry point for every kind.
  const newPicker = (
    <select
      aria-label="New trigger"
      className="split-new-select"
      value=""
      disabled={busy || actions.length === 0}
      title={noActions ? 'Make an action first: a trigger has to run one.' : undefined}
      onChange={event => {
        const kind = event.target.value as AutomationTriggerKind;
        if (kind) startCreate(kind);
      }}
    >
      <option value="">+ New…</option>
      {TRIGGER_KINDS.map(kind => (
        <option key={kind} value={kind}>{TRIGGER_KIND_LABELS[kind]}</option>
      ))}
    </select>
  );

  const noActionsNote = noActions ? (
    <p className="wb-note">
      No actions exist yet, and a trigger has to run one.{' '}
      <button type="button" className="wb-link" onClick={() => nav.goTo('actions')}>Make one in {settingsSection('actions').label} →</button>
    </p>
  ) : null;

  // Needs no existing Action: it makes its own.
  const newPad = (
    <NewPadSelect options={mediaOptions} busy={padBusy} disabled={busy} onPick={startNewPad} />
  );

  if (triggerFace === 'empty' && !draft) {
    return (
      <>
        <SettingsAnnouncer message={message} error={error} />
        <WorkbenchEmpty section="automation" title="No triggers yet" action={newPicker} message={message} error={error}>
          A trigger fires an action when something happens: a channel-point reward, a chat command, a
          Twitch event, a button on the tablet. Pick what fires it from New.
          {noActionsNote}
          {newPad}
        </WorkbenchEmpty>
      </>
    );
  }

  const list = (
    <WorkbenchList
      title="Triggers"
      count={triggerFace === 'items' ? triggers.length : undefined}
      filter={filter}
      onFilter={setFilter}
      filterLabel={triggerFace === 'items' ? `Filter ${triggers.length} triggers` : 'Filter triggers'}
      newControl={newPicker}
      top={<>{noActionsNote}{newPad}</>}
    >
      {triggerFace === 'loading' ? (
        <EmptyState size="compact" title="Loading triggers…" />
      ) : triggerFace === 'unavailable' ? (
        <ListUnavailable size="compact" title="Triggers unavailable" onRetry={() => setLoadAttempt(n => n + 1)} retrying={loading} />
      ) : groups.length === 0 ? (
        <WorkbenchNoMatch query={filter} noun="triggers" />
      ) : groups.map(group => (
        <WorkbenchGroup key={group.key} label={group.label} count={group.items.length}>
          {group.items.map(trigger => {
            const selected = editingId === trigger.id;
            const actionLabel = trigger.actions.length === 0
              ? 'no actions'
              : trigger.actions.map(entry => actionNames[entry.actionId] ?? 'unknown action').join(', ');
            const missingAction = trigger.actions.some(entry => !actionNames[entry.actionId]);
            const allActionsDisabled = trigger.actions.length > 0 && trigger.actions.every(entry => !entry.enabled);
            const redisInert = trigger.kind === 'redis_event' ? redisInertReasonForList(trigger.config) : null;
            const overrideCount = overrideCounts[trigger.id] ?? 0;
            const cooldown = hasCooldowns(trigger)
              ? ` · ${describeCooldowns(trigger)}`
              : '';
            const overrideNote = overrideCount > 0
              ? ` · ${overrideCount} viewer override${overrideCount === 1 ? '' : 's'}`
              : '';
            return (
              <WorkbenchRow
                key={trigger.id}
                selected={selected}
                muted={!trigger.enabled}
                title={`${describeTriggerConfig(trigger, rewardTitles)} → ${actionLabel}${cooldown}${overrideNote}`}
                onClick={() => startEdit(trigger)}
                name={trigger.kind === 'twitch_event'
                  ? <>{trigger.name || 'Untitled trigger'}<TriggerFiresOn eventKind={trigger.config.eventKind} /></>
                  : trigger.name || 'Untitled trigger'}
                chips={<>
                  {selected && dirty ? <Chip tone="gold">unsaved</Chip> : null}
                  {missingAction ? <Chip tone="bad">action missing</Chip> : null}
                  {allActionsDisabled ? <Chip tone="off" title="Won't fire: all of its actions are disabled.">won't fire</Chip> : null}
                  {redisInert ? <Chip tone="off" title={redisInert}>inert</Chip> : null}
                  {!trigger.enabled ? <Chip tone="off">disabled</Chip> : null}
                  <Chip tone={isGlobalTrigger(trigger) ? 'plain' : 'note'}>{triggerScopeLabel(trigger, modules).toLowerCase()}</Chip>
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
            section="automation"
            message={message}
            error={error}
            hint="Pick a trigger on the left to see what fires it, which actions it runs, and its cooldowns. New adds one."
          >
            <TestValuesSection onConfirmed={setTestOverrides} />
          </WorkbenchIdle>
        ) : (
          <WorkbenchEditor
            eyebrow={`trigger · ${TRIGGER_KIND_LABELS[draft.kind].toLowerCase()}`}
            title={draft.kind === 'twitch_event'
              ? <>{draft.name.trim() || (editingId ? 'Untitled trigger' : 'New trigger')}<TriggerFiresOn eventKind={draft.config.eventKind} /></>
              : draft.name.trim() || (editingId ? 'Untitled trigger' : 'New trigger')}
            chips={<>
              {!draft.enabled ? <Chip tone="off">disabled</Chip> : null}
              {editingTrigger ? (
                <Chip tone={draft.moduleId ? 'note' : 'plain'}>
                  {draft.moduleId
                    ? modules.find(module => module.id === draft.moduleId)?.name ?? 'Unknown module'
                    : isLifecycleKind(draft.kind) ? 'every module' : 'global'}
                </Chip>
              ) : <Chip tone="gold">new</Chip>}
            </>}
            headActions={
              <button className="modbtn" type="button" disabled={saving} onClick={() => discardAllThen(closeEditor)}>Close</button>
            }
            bar={
              <EditorActionBar
                formId="trigger-editor-form"
                noun="trigger"
                state={bar}
                saving={saving}
                onDelete={editingTrigger ? () => void handleDelete(editingTrigger) : undefined}
                onTest={editingTrigger ? () => handleRun(editingTrigger) : undefined}
                testing={editingId !== null && busyId === editingId}
                testTitle={editingPreview
                  ? `Fills ${editingPreview}. Overlay steps run; the rest are dry runs.${dirty ? ' Tests the saved version: save first to test your edits.' : ''}`
                  : undefined}
                onDiscard={() => {
                  setMessage(null);
                  if (editingId) setDraft(baseline);
                  else closeEditor();
                }}
              />
            }
          >
            <p className="wb-editor-sub">{TRIGGER_KIND_HINTS[draft.kind]}</p>
            <SettingsStatus error={error} announce={false} />
            {/* A saved trigger that no longer validates (its action was deleted) says why
                here; while it has edits, the action bar says it instead. */}
            {problem && bar.tone !== 'invalid' ? <SettingsStatus error={problem} announce={false} /> : null}
            {editingRun && (
              <div className={`action-run-result action-run-result--${runResultTone(editingRun)}`}>
                <div className="action-run-head">
                  <span className={`action-run-status action-run-status--${runResultTone(editingRun)}`}>
                    {editingRun.testContext ? 'test' : editingRun.status}
                  </span>
                  <span>{summarizeRunResult(editingRun)}</span>
                </div>
                {editingRun.testContext && <TestValuesUsed context={editingRun.testContext} />}
                <RunStepList steps={editingRun.actions.flatMap(action => action.steps)} />
              </div>
            )}
            {editingPreview && (
              <div className="test-values-preview" id="trigger-test-preview">
                <span className="test-values-used-label">Test fills</span>
                <code>{editingPreview}</code>
              </div>
            )}
            <TriggerEditor
              formId="trigger-editor-form"
              draft={draft}
              editingId={editingId}
              openCount={openCount}
              actions={actions}
              modules={modules}
              rewards={rewards}
              rewardsLoad={rewardsLoad}
              apps={apps}
              appsLoaded={appsLoaded}
              appsError={appsError}
              redisEvents={redisEvents}
              redisLoadingEvents={redisLoadingEvents}
              redisEventsLoaded={redisEventsLoaded}
              saving={saving}
              overrides={editingId ? overrides.filter(o => o.triggerId === editingId) : []}
              overrideBusy={overrideBusy}
              onChange={next => { setMessage(null); setDraft(next); }}
              onSubmit={handleSubmit}
              onSaveOverride={saveOverride}
              onDeleteOverride={removeOverride}
              actionUsage={actionUsage}
              assets={assets}
              counters={counters}
              onOpenAction={actionId => nav.openIn('actions', actionId)}
              mediaOptions={mediaOptions}
              mediaBusy={mediaBusy}
              onPickMedia={option => { void pickQuickMedia(option); }}
              pendingOverrides={pendingOverrides}
              onPendingOverrides={setPendingOverrides}
            />
            {/* Keyed per opening, so reopening a trigger fetches its skips afresh. */}
            {editingId ? <TriggerGatesSection key={`${editingId}:${openCount}`} triggerId={editingId} /> : null}
            <TestValuesSection onConfirmed={setTestOverrides} />
          </WorkbenchEditor>
        )}
      </Workbench>
    </>
  );
}
