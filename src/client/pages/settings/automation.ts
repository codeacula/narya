// Pure helpers behind the Actions, Automation, and Modules settings pages.
// Kept free of React and fetch so the step/trigger rules can be tested directly.
import { OBS_OFFLINE } from '../../obsNotice';
import type {
  Action,
  AlertEventKind,
  ActionRunResult,
  ActionStep,
  ActionStepResult,
  ActionStepInput,
  ActionStepType,
  ActionUpsert,
  App,
  AppEvent,
  AppEventDataKey,
  AppEventDataKeyType,
  AutomationTrigger,
  AutomationTriggerInput,
  AutomationTriggerKind,
  CategoryModule,
  ChatPhraseMatch,
  ConditionOp,
  Counter,
  MediaAsset,
  RedisEventTriggerConfig,
  TriggerAction,
  TriggerCondition,
  TriggerRole,
  TriggerRunResult,
  ViewerReward,
} from '../../../shared/api';
import { cooldownFields, enforcedCooldowns } from '../../../shared/triggerCooldowns';
import {
  MAX_LLM_CHAT_HISTORY_LINES,
  MAX_LLM_EXAMPLE_LENGTH,
  MAX_LLM_EXAMPLES,
  MAX_LLM_INTERACTION_HISTORY,
  MAX_LLM_SYSTEM_PROMPT_LENGTH,
} from '../../../shared/api';
import {
  buildTestContext,
  describeTestContext,
  isTestSkipDetail,
  resolveTestValues,
  STEP_TEST_BEHAVIOR,
  TEST_SKIP_PREFIX,
  type TestContextTrigger,
  type TestValueOverrides,
} from '../../../shared/testRun';
import { normalizeProfileTag } from '../../../shared/viewerTags';
import type { PickerLoad } from './listState';

// Mirrors of the server's limits in src/server/actions.ts. Duplicated deliberately:
// validating here turns a 400 round-trip into an inline message, but the server
// stays the authority.
export const MAX_STEPS = 20;
export const MAX_ACTIONS_PER_TRIGGER = 20;
export const MAX_ASSETS_PER_STEP = 25;
export const MAX_DELAY_MS = 600_000;
export const MIN_TEXT_DURATION_MS = 1_000;
export const MAX_TEXT_DURATION_MS = 60_000;
export const MAX_TIMEOUT_SECONDS = 1_209_600; // Twitch's ceiling: 14 days.
export const MAX_TEMPLATE_LENGTH = 500;
export const MAX_ACTION_NAME_LENGTH = 120;

export const STEP_TYPES: ActionStepType[] = [
  'show_text',
  'play_media',
  'tts_speak',
  'send_chat',
  'llm_response',
  'obs_scene',
  'obs_transition',
  'twitch_shoutout',
  'twitch_whisper',
  'twitch_timeout',
  'twitch_ban',
  'set_wind_down',
  'set_pinned_topic',
  'clear_pinned_card',
  'clear_overlay_chat',
  'twitch_clear_chat',
  'adjust_counter',
  'quote_add',
  'quote_show',
];

export const STEP_TYPE_LABELS: Record<ActionStepType, string> = {
  show_text: 'Show overlay text',
  play_media: 'Play media',
  tts_speak: 'Speak (TTS)',
  send_chat: 'Send chat message',
  llm_response: 'LLM response',
  obs_scene: 'Switch OBS scene',
  obs_transition: 'OBS transition',
  twitch_shoutout: 'Twitch shoutout',
  twitch_whisper: 'Twitch whisper',
  twitch_timeout: 'Twitch timeout',
  twitch_ban: 'Twitch ban',
  set_wind_down: 'Set wind-down mode',
  set_pinned_topic: 'Pin a topic',
  clear_pinned_card: 'Clear the pinned card',
  clear_overlay_chat: 'Clear chat on screen',
  twitch_clear_chat: 'Clear Twitch chat (everyone)',
  adjust_counter: 'Adjust counter',
  quote_add: 'Save a quote',
  quote_show: 'Announce a quote',
};

/**
 * Mirrors the server's REDIS_SAFE_STEP_TYPES (src/server/triggerDispatcher.ts) — the
 * allowlist a redis_event trigger's bound Actions are restricted to at dispatch time.
 * Duplicated deliberately, same as the other server mirrors in this file: drift here
 * only produces a wrong or missing advisory warning below, never a security hole —
 * the server is still the sole authority that actually skips a blocked step for an
 * inbound run.
 */
export const REDIS_SAFE_STEP_TYPES: ReadonlySet<ActionStepType> = new Set([
  'show_text',
  'play_media',
  'tts_speak',
  'adjust_counter',
  'send_chat',
]);

/**
 * Advisory only, never a submit gate: names the step types on this redis_event
 * trigger's bound and ENABLED Actions that fall outside REDIS_SAFE_STEP_TYPES, or
 * null when every bound step is safe. A disabled TriggerAction entry never runs at
 * all (from any source), so it is excluded rather than flagged. Returns null (no
 * warning) for an action id the trigger references but that no longer exists —
 * that is a "missing action" problem the editor already surfaces elsewhere.
 */
export function redisUnsafeStepWarning(triggerActions: TriggerAction[], actions: Action[]): string | null {
  const unsafeTypes = new Set<ActionStepType>();
  for (const entry of triggerActions) {
    if (!entry.enabled) continue;
    const action = actions.find(candidate => candidate.id === entry.actionId);
    if (!action) continue;
    for (const step of action.steps) {
      if (!REDIS_SAFE_STEP_TYPES.has(step.type)) unsafeTypes.add(step.type);
    }
  }
  if (unsafeTypes.size === 0) return null;
  const labels = [...unsafeTypes].map(type => STEP_TYPE_LABELS[type]).join(', ');
  return `${labels} won't run when this trigger fires from an external event — only the safe step `
    + `subset (show text, play media, speak, adjust counter, send chat) runs inbound.`;
}

/**
 * Computed, never persisted: whether a redis_event trigger is currently inert,
 * given the FRESHLY loaded app roster and (when known) that app's declared events.
 * The inbound consumer already drops an event whose name is no longer
 * declared and skips a disabled app entirely, so a trigger failing one of these
 * checks is ALREADY doing nothing at runtime — this only surfaces that fact in the
 * editor. There is no stored flag: re-declaring the event or re-enabling the app
 * clears the reason on the next load, with no write anywhere.
 *
 * Precedence is deliberate and matters: de-registering (or deleting) an app
 * cascade-deletes its declared events, so for a trigger bound to a REMOVED app,
 * "app missing" and "event undeclared" are simultaneously true. The app checks run
 * first, so the operator is told the app was removed rather than the more
 * misleading "this event isn't declared" (which reads as fixable by re-declaring
 * the event alone).
 */
export function redisTriggerInertReason(
  config: RedisEventTriggerConfig,
  apps: App[],
  events: AppEvent[],
): string | null {
  const app = apps.find(candidate => candidate.id === config.appId);
  if (!app) {
    return "This trigger's app has been removed — it can never fire again.";
  }
  if (app.disabledAt) {
    return "This trigger's app is disabled — it won't fire until the app is re-enabled.";
  }
  const declared = events.some(event => event.appId === config.appId && event.eventName === config.eventName);
  if (!declared) {
    return "This trigger's event is no longer declared — it won't fire until it is re-declared.";
  }
  return null;
}

/**
 * The badge decision an in-flight (or failed, or stale) fetch must never drive:
 * wraps redisTriggerInertReason with the "have we actually loaded this yet"
 * gate the caller's fetch state answers. Returns null — no badge — whenever an
 * input isn't loaded, rather than letting an empty placeholder (`apps: []`
 * before the GET resolves, `events: []` mid-fetch or on a failed fetch) read as
 * a confirmed "removed"/"undeclared" fact. Never changes redisTriggerInertReason's
 * own logic or precedence (app missing → app disabled → event undeclared); it only
 * decides whether that helper is trustworthy to call at all yet.
 *
 * `events: undefined` means "not loaded for THIS app" — a cache keyed by app id
 * naturally produces that on a lookup miss, so a stale entry left over from a
 * different app (or a still-in-flight/errored fetch a caller hasn't cached yet)
 * is indistinguishable from "never fetched", which is exactly the safe reading.
 *
 * The app-missing/app-disabled checks don't need `events` at all (mirrors the
 * precedence inside redisTriggerInertReason itself), so those still resolve as
 * soon as `apps` has loaded even if this particular app's events have not.
 */
export function listInertReason(input: {
  config: RedisEventTriggerConfig;
  apps: App[];
  appsLoaded: boolean;
  /** undefined = events not yet loaded for config.appId specifically. */
  events: AppEvent[] | undefined;
}): string | null {
  if (!input.appsLoaded) return null;
  const app = input.apps.find(candidate => candidate.id === input.config.appId);
  if (!app || app.disabledAt) {
    return redisTriggerInertReason(input.config, input.apps, input.events ?? []);
  }
  if (input.events === undefined) return null;
  return redisTriggerInertReason(input.config, input.apps, input.events);
}

export const TRIGGER_KINDS: AutomationTriggerKind[] = [
  'reward',
  'twitch_event',
  'chat_phrase',
  'viewer_command',
  'dashboard_slash',
  'manual',
  'module_activate',
  'module_deactivate',
  'redis_event',
];

export const TRIGGER_KIND_LABELS: Record<AutomationTriggerKind, string> = {
  reward: 'Channel point reward',
  twitch_event: 'Twitch event',
  chat_phrase: 'Chat phrase',
  viewer_command: 'Viewer !command',
  dashboard_slash: 'Dashboard /command',
  manual: 'Manual button',
  module_activate: 'Module activated',
  module_deactivate: 'Module deactivated',
  redis_event: 'External app event',
};

export const TRIGGER_KIND_HINTS: Record<AutomationTriggerKind, string> = {
  reward: 'Fires when a viewer redeems this channel-point reward.',
  twitch_event: 'Fires on a Twitch event delivered over EventSub.',
  chat_phrase: 'Fires when a chat message matches the phrase.',
  viewer_command: 'A public !command any allowed viewer can type in chat.',
  dashboard_slash: 'A private /command you type in the dashboard. Never sent to Twitch chat.',
  manual: 'A button on the dashboard and tablet Quick actions panel.',
  module_activate: 'Fires when its module becomes the active one (you switched to one of its categories).',
  module_deactivate: 'Fires when its module stops being active.',
  redis_event: 'Fires when a declared event arrives from a connected external app.',
};

export const TRIGGER_ROLES: TriggerRole[] = ['broadcaster', 'mod', 'vip', 'sub', 'viewer'];

export const CHAT_PHRASE_MATCHES: ChatPhraseMatch[] = ['exact', 'contains', 'starts_with'];

export const CHAT_PHRASE_MATCH_LABELS: Record<ChatPhraseMatch, string> = {
  exact: 'Exact message',
  contains: 'Contains',
  starts_with: 'Starts with',
};

/** Lifecycle kinds, whose null module means "every module" rather than "global". */
export function isLifecycleKind(kind: AutomationTriggerKind): boolean {
  return kind === 'module_activate' || kind === 'module_deactivate';
}

/**
 * Said under every cooldown field: a repeat inside the window is dropped, not held for
 * later the way a paused queue holds a run.
 */
export const COOLDOWN_DROPS_NOTE = "A cooldown drops a repeat; it doesn't queue it. Nothing plays or replies for it later.";

/** The list row's cooldown text: only the fields the kind has, as the dispatcher enforces them. */
export function describeCooldowns(trigger: Pick<AutomationTrigger, 'kind' | 'config' | 'globalCooldownMs' | 'userCooldownMs'>): string {
  const fields = cooldownFields(trigger);
  const { globalMs, userMs } = enforcedCooldowns(trigger);
  const parts: string[] = [];
  if (fields.global) parts.push(`cooldown ${formatCooldown(globalMs)}`);
  if (fields.perViewer) parts.push(`${formatCooldown(userMs)} per viewer`);
  return parts.join(', ');
}

/** A bound reward's own Twitch limits, read-only, in the trigger editor. */
export function rewardLimitFacts(reward: Pick<ViewerReward, 'globalCooldown' | 'maxPerStream' | 'maxPerUserPerStream'>): Array<{ label: string; value: string }> {
  return [
    {
      label: 'Global cooldown',
      value: reward.globalCooldown.enabled && reward.globalCooldown.seconds > 0
        ? formatCooldown(reward.globalCooldown.seconds * 1000)
        : 'Off',
    },
    {
      label: 'Max per stream',
      value: reward.maxPerStream.enabled && reward.maxPerStream.max > 0 ? String(reward.maxPerStream.max) : 'No limit',
    },
    {
      label: 'Max per viewer per stream',
      value: reward.maxPerUserPerStream.enabled && reward.maxPerUserPerStream.max > 0 ? String(reward.maxPerUserPerStream.max) : 'No limit',
    },
  ];
}

/** Kinds where a real viewer arrives on the signal, so a per-viewer override can match. */
export function supportsOverrides(kind: AutomationTriggerKind): boolean {
  return kind === 'reward' || kind === 'twitch_event' || kind === 'chat_phrase' || kind === 'viewer_command';
}

// --- Trigger conditions --------------------------------------------------------
// Mirrors the server's normalizeConditions (src/server/automationTriggers.ts): validating
// here turns a 400 round-trip into an inline message, but the server stays the authority.

/** Mirrors the server's MAX_CONDITIONS. */
export const MAX_CONDITIONS = 10;

/** Kinds where a real chat message carries the actor's resolved roles/tags, so
 *  role_is/tag_has have something to compare against. Mirrors the server's CHAT_KINDS. */
const CHAT_CONDITION_KINDS = new Set<AutomationTriggerKind>(['chat_phrase', 'viewer_command']);

/**
 * Comparison-op fields per kind — mirrors the server's CONDITION_FIELDS exactly.
 * `role_is`/`tag_has` are gated separately below and use their own pseudo-fields
 * ('role'/'tags') rather than living in this map, the same way the server keeps
 * them out of CONDITION_FIELDS.
 */
export const CONDITION_FIELDS_BY_KIND: Record<AutomationTriggerKind, string[]> = {
  reward: ['actor', 'login', 'input', 'rewardTitle'],
  twitch_event: ['actor', 'login', 'amount', 'tier', 'months'],
  chat_phrase: ['actor', 'login', 'message'],
  viewer_command: ['actor', 'login', 'input', 'message'],
  dashboard_slash: ['actor', 'login', 'input'],
  manual: ['actor', 'login'],
  module_activate: ['actor', 'login'],
  module_deactivate: ['actor', 'login'],
  // data.* is additionally accepted by pattern (see DATA_CONDITION_FIELD_PATTERN below,
  // and conditionFieldsForKind) — the inbound {data.*} payload keys aren't known at this
  // layer, so they can't be listed here the way the fixed fields above are.
  redis_event: ['actor', 'login'],
};

/** Fields whose values are numbers, so the editor offers gte/lte alongside eq/neq/in
 *  instead of contains/starts_with. */
const NUMERIC_CONDITION_FIELDS = new Set(['amount', 'months']);

/** The two op sets a field can offer — named once so opsForField's numeric/text
 *  branches (fixed fields and data.* alike) share the same array instances rather
 *  than each spelling the literal out again. */
const NUMERIC_COMPARISON_OPS: ConditionOp[] = ['eq', 'neq', 'gte', 'lte', 'in'];
const TEXT_COMPARISON_OPS: ConditionOp[] = ['eq', 'neq', 'contains', 'starts_with', 'in'];

/** Mirrors the server's DATA_CONDITION_FIELD (src/server/automationTriggers.ts): a
 *  redis_event condition may target any inbound {data.*} key, validated by pattern
 *  rather than against the learned catalog — see validateConditions. */
const DATA_CONDITION_FIELD_PATTERN = /^data\.[A-Za-z0-9_.-]+$/;

/** Human labels for the field picker. 'role'/'tags' are the chat-only pseudo-fields
 *  that map to the role_is/tag_has ops. */
export const CONDITION_FIELD_LABELS: Record<string, string> = {
  actor: 'Actor (display name)',
  login: 'Login',
  input: 'Input',
  rewardTitle: 'Reward title',
  amount: 'Amount',
  tier: 'Tier',
  months: 'Months',
  message: 'Message',
  role: 'Role',
  tags: 'Tag',
};

export const CONDITION_OP_LABELS: Record<ConditionOp, string> = {
  eq: 'is',
  neq: 'is not',
  contains: 'contains',
  starts_with: 'starts with',
  gte: 'is at least',
  lte: 'is at most',
  in: 'is one of',
  role_is: 'has role',
  tag_has: 'has tag',
};

/** role_is only matches these — the same asymmetry the server enforces: a plain
 *  viewer never satisfies role_is, because "has an elevated role" cannot be true
 *  of everyone. */
export const CONDITION_ROLE_VALUES: TriggerRole[] = ['broadcaster', 'mod', 'vip', 'sub'];

const COMPARISON_CONDITION_OPS = new Set<ConditionOp>(['eq', 'neq', 'contains', 'starts_with', 'gte', 'lte', 'in']);

/**
 * The fields selectable in the editor for this kind, including the chat-only
 * role/tags pseudo-fields — they map to the role_is/tag_has ops rather than a
 * comparison op, so they are appended here rather than folded into
 * CONDITION_FIELDS_BY_KIND (which mirrors the server's comparison-only map).
 *
 * `dataKeys` is the auto-learned {data.*} catalog for the trigger's selected app +
 * event — advisory only, so callers that don't have it yet (or kinds
 * other than redis_event) get the same field list as before.
 */
export function conditionFieldsForKind(kind: AutomationTriggerKind, dataKeys?: AppEventDataKey[]): string[] {
  const fields = [...CONDITION_FIELDS_BY_KIND[kind]];
  if (CHAT_CONDITION_KINDS.has(kind)) fields.push('role', 'tags');
  if (kind === 'redis_event' && dataKeys) fields.push(...dataKeys.map(key => `data.${key.name}`));
  return fields;
}

/**
 * The ops valid for a given field on a given kind. 'role'/'tags' are single-op
 * pseudo-fields available only on chat kinds; a numeric field offers gte/lte, a
 * text field offers contains/starts_with instead — both offer eq/neq/in either way.
 * A `data.*` field (redis_event only) follows the catalog's resolved type when known
 * (`dataKeyType`), and falls back to the text set for an unrecognized key — the same
 * "field absent from the catalog is still usable" rule validateConditions enforces.
 */
export function opsForField(kind: AutomationTriggerKind, field: string, dataKeyType?: AppEventDataKeyType): ConditionOp[] {
  if (field === 'role') return CHAT_CONDITION_KINDS.has(kind) ? ['role_is'] : [];
  if (field === 'tags') return CHAT_CONDITION_KINDS.has(kind) ? ['tag_has'] : [];
  if (field.startsWith('data.')) return dataKeyType === 'number' ? NUMERIC_COMPARISON_OPS : TEXT_COMPARISON_OPS;
  if (NUMERIC_CONDITION_FIELDS.has(field)) return NUMERIC_COMPARISON_OPS;
  return TEXT_COMPARISON_OPS;
}

/**
 * The field picker's display label. `data.*` fields come from the auto-learned
 * catalog (dynamic, per app/event) rather than the fixed CONDITION_FIELD_LABELS map,
 * so they render as their bare key name instead of getting a static entry each.
 */
export function conditionFieldLabel(field: string): string {
  if (field.startsWith('data.')) return `Data: ${field.slice('data.'.length)}`;
  return CONDITION_FIELD_LABELS[field] ?? field;
}

/**
 * The first problem that would make the server reject these conditions, or null.
 * Mirrors normalizeConditions in src/server/automationTriggers.ts exactly: the
 * op/kind gate for role_is/tag_has runs before the field check (they are not in
 * CONDITION_FIELDS_BY_KIND at all), gte/lte only checks that the VALUE is numeric
 * (not that the field is a "numeric" one — opsForField is a UI convenience, the
 * server has no such restriction), and `in` needs a non-empty array. A redis_event
 * field matching DATA_CONDITION_FIELD_PATTERN skips the CONDITION_FIELDS_BY_KIND
 * membership check the same way the server's isDataField does — validated by
 * pattern, never against the (possibly lagging) auto-learned catalog.
 */
export function validateConditions(kind: AutomationTriggerKind, conditions: TriggerCondition[]): string | null {
  if (conditions.length > MAX_CONDITIONS) {
    return `A trigger can have at most ${MAX_CONDITIONS} conditions.`;
  }

  for (const condition of conditions) {
    const { field, op, value } = condition;

    if (op === 'role_is' || op === 'tag_has') {
      if (!CHAT_CONDITION_KINDS.has(kind)) {
        return `"${CONDITION_OP_LABELS[op]}" is only available on chat triggers.`;
      }
      if (op === 'role_is' && !CONDITION_ROLE_VALUES.includes(String(value) as TriggerRole)) {
        return '"Has role" needs a valid role.';
      }
      // normalizeProfileTag (not a bare trim) matches the server's check exactly: a
      // value that is only a '#' or over-length trims down to empty there too.
      if (op === 'tag_has' && !normalizeProfileTag(String(value ?? ''))) return '"Has tag" needs a tag.';
      continue;
    }

    if (!COMPARISON_CONDITION_OPS.has(op)) return `Unsupported condition op: ${op}.`;
    const isDataField = kind === 'redis_event' && DATA_CONDITION_FIELD_PATTERN.test(field);
    if (!isDataField && !CONDITION_FIELDS_BY_KIND[kind].includes(field)) {
      return `Field "${CONDITION_FIELD_LABELS[field] ?? field}" is not available on a ${TRIGGER_KIND_LABELS[kind].toLowerCase()} trigger.`;
    }

    if (op === 'in') {
      if (!Array.isArray(value) || value.length === 0) return '"Is one of" needs at least one value.';
      continue;
    }
    if (op === 'gte' || op === 'lte') {
      // Mirrors the server's normalizeConditions exactly: Number.isNaN alone lets
      // '1e999'/'Infinity' through (they coerce to Infinity, which the server would
      // then store as JSON null and read back as 0 — an always-true filter), and an
      // empty/whitespace value coerces to 0 the same way, so both are rejected here
      // before the server ever sees them.
      const rawIsBlank = typeof value === 'string' && value.trim() === '';
      if (rawIsBlank || !Number.isFinite(Number(value))) {
        return `"${CONDITION_OP_LABELS[op]}" needs a finite number.`;
      }
    }
  }
  return null;
}

// --- Step editing ------------------------------------------------------------

/**
 * Moves the step at `from` to index `to`, shifting the rest. Out-of-range indices
 * return the list untouched so a click on a disabled Up/Down arrow is a no-op
 * rather than a silent reshuffle. Position is array order, so this IS the reorder.
 */
export function moveStep<T>(steps: T[], from: number, to: number): T[] {
  if (from === to) return steps;
  if (from < 0 || from >= steps.length) return steps;
  if (to < 0 || to >= steps.length) return steps;
  const next = [...steps];
  const moved = next.splice(from, 1);
  next.splice(to, 0, ...moved);
  return next;
}

export function removeStep<T>(steps: T[], index: number): T[] {
  if (index < 0 || index >= steps.length) return steps;
  return steps.filter((_, i) => i !== index);
}

/** A valid, minimal step of the given type. Payload shape is per-type, so the union stays sound. */
export function newStep(type: ActionStepType): ActionStepInput {
  switch (type) {
    case 'show_text':
      return { type, enabled: true, delayMs: 0, payload: { template: '', durationMs: 5_000, style: 'banner' } };
    case 'play_media':
      return { type, enabled: true, delayMs: 0, payload: { assetIds: [], selection: 'first' } };
    case 'tts_speak':
      return { type, enabled: true, delayMs: 0, payload: { template: '' } };
    case 'send_chat':
      return { type, enabled: true, delayMs: 0, payload: { template: '', sender: 'bot' } };
    case 'llm_response':
      return {
        type,
        enabled: true,
        delayMs: 0,
        payload: {
          template: '',
          systemPrompt: '',
          systemPromptMode: 'enhance',
          chatHistoryLines: 0,
          interactionHistory: 0,
          examples: [],
          allowTags: [],
          denyTags: [],
          allowDecline: false,
          // Matches the stored default: every existing step mentions today.
          mention: true,
        },
      };
    case 'obs_scene':
      return { type, enabled: true, delayMs: 0, payload: { sceneName: '' } };
    case 'obs_transition':
      return { type, enabled: true, delayMs: 0, payload: {} };
    case 'twitch_shoutout':
      return { type, enabled: true, delayMs: 0, payload: { loginTemplate: '{login}' } };
    case 'twitch_whisper':
      return { type, enabled: true, delayMs: 0, payload: { loginTemplate: '{login}', template: '' } };
    case 'twitch_timeout':
      return { type, enabled: true, delayMs: 0, payload: { loginTemplate: '{login}', secondsTemplate: '600', reasonTemplate: '' } };
    case 'twitch_ban':
      return { type, enabled: true, delayMs: 0, payload: { loginTemplate: '{login}', reasonTemplate: '' } };
    case 'set_wind_down':
      return { type, enabled: true, delayMs: 0, payload: { active: true } };
    case 'set_pinned_topic':
      return { type, enabled: true, delayMs: 0, payload: { template: '' } };
    case 'clear_pinned_card':
    case 'clear_overlay_chat':
    case 'twitch_clear_chat':
      return { type, enabled: true, delayMs: 0, payload: {} };
    // Defaults to the common case: bump the chosen counter by one.
    case 'adjust_counter':
      return { type, enabled: true, delayMs: 0, payload: { counterId: '', mode: 'add', amountTemplate: '1' } };
    case 'quote_add':
      return {
        type,
        enabled: true,
        delayMs: 0,
        payload: {
          textTemplate: '{input}',
          slugTemplate: '',
          replyTemplate: 'Saved quote {quoteNumber}.',
        },
      };
    case 'quote_show':
      return {
        type,
        enabled: true,
        delayMs: 0,
        payload: {
          // Empty renders to "any quote", so a bare !quote picks a random one.
          queryTemplate: '{input}',
          messageTemplate: 'Quote {quoteNumber}: {quoteText}',
        },
      };
  }
}

/** Strips a saved step's id/position back to the input shape the server re-derives from array order. */
export function stepToInput(step: ActionStep): ActionStepInput {
  const { id: _id, position: _position, ...input } = step;
  return input as ActionStepInput;
}

export function actionToUpsert(action: Action): ActionUpsert {
  return {
    name: action.name,
    description: action.description,
    enabled: action.enabled,
    // Sent back as it is, so the editor's Queue picker shows it and a save keeps it.
    queueId: action.queueId,
    steps: action.steps.map(stepToInput),
  };
}

// --- Formatting --------------------------------------------------------------

/** Zero disables a cooldown entirely — say so rather than printing "0s". */
export function formatCooldown(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return 'Off';
  if (ms < 1_000) return `${Math.round(ms)}ms`;
  const seconds = ms / 1_000;
  if (seconds < 60) return `${Number(seconds.toFixed(seconds % 1 === 0 ? 0 : 1))}s`;
  const minutes = seconds / 60;
  if (minutes < 60) return `${Number(minutes.toFixed(minutes % 1 === 0 ? 0 : 1))}m`;
  const hours = minutes / 60;
  return `${Number(hours.toFixed(hours % 1 === 0 ? 0 : 1))}h`;
}

export function formatDelay(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return 'immediately';
  return `+${formatCooldown(ms)}`;
}

/** Empty role list means everyone — the server treats [] as "all viewers". */
export function formatRoles(roles: TriggerRole[]): string {
  if (roles.length === 0) return 'everyone';
  return roles.join(', ');
}

/** A one-line summary of a step for the collapsed list row. */
export function describeStep(step: ActionStepInput, assets: MediaAsset[] = [], counters: Counter[] = []): string {
  switch (step.type) {
    case 'show_text':
      return step.payload.template || '(no text)';
    case 'play_media': {
      const labels = step.payload.assetIds.map(id => assets.find(asset => asset.id === id)?.label ?? 'unknown asset');
      if (labels.length === 0) return '(no assets)';
      if (labels.length === 1) return labels[0] ?? '(no assets)';
      return `${labels.length} assets, ${step.payload.selection}: ${labels.join(', ')}`;
    }
    case 'tts_speak':
      return step.payload.template || '(empty)';
    case 'llm_response': {
      const parts = [step.payload.template || '(empty)'];
      if (step.payload.systemPromptMode === 'override') parts.push('override persona');
      if (step.payload.chatHistoryLines > 0) parts.push(`${step.payload.chatHistoryLines} chat lines`);
      if (step.payload.interactionHistory > 0) parts.push(`${step.payload.interactionHistory} prior turns`);
      if (step.payload.denyTags.length > 0) parts.push(`deny: ${step.payload.denyTags.join(', ')}`);
      if (step.payload.allowTags.length > 0) parts.push(`allow: ${step.payload.allowTags.join(', ')}`);
      if (step.payload.allowDecline) parts.push('may decline');
      return parts.join(' · ');
    }
    case 'send_chat':
      return `as ${step.payload.sender}: ${step.payload.template || '(empty)'}`;
    case 'obs_scene':
      return step.payload.sceneName || '(no scene)';
    case 'obs_transition':
      return 'studio-mode transition';
    case 'twitch_shoutout':
      return step.payload.loginTemplate;
    case 'twitch_whisper':
      return `${step.payload.loginTemplate}: ${step.payload.template || '(empty)'}`;
    case 'twitch_timeout':
      return `${step.payload.loginTemplate} for ${step.payload.secondsTemplate}s`;
    case 'twitch_ban':
      return step.payload.loginTemplate;
    case 'set_wind_down':
      return step.payload.active ? 'turn wind-down on' : 'turn wind-down off';
    case 'set_pinned_topic':
      return step.payload.template || '(empty)';
    case 'clear_pinned_card':
      return 'clear the pinned card';
    case 'clear_overlay_chat':
      return 'hide chat on the overlays';
    case 'twitch_clear_chat':
      return 'clear Twitch chat for everyone';
    case 'adjust_counter': {
      const counter = counters.find(entry => entry.id === step.payload.counterId);
      const name = counter?.label ?? 'unknown counter';
      const amount = step.payload.amountTemplate;
      if (step.payload.mode === 'set') return `set ${name} to ${amount}`;
      // A leading sign already reads as a direction, so "+1" must not become "by +1".
      return /^[+-]/.test(amount) ? `${name} ${amount}` : `${name} by ${amount}`;
    }
    case 'quote_add':
      return `save ${step.payload.textTemplate || '(nothing)'}`;
    case 'quote_show':
      return step.payload.queryTemplate || 'random quote';
  }
}

/**
 * What a step does when the operator presses Test (dry run), as the tag the trigger
 * editor's inline step list shows. Read straight from STEP_TEST_BEHAVIOR, so a step
 * newly classified there is tagged correctly here with nothing else to change. A step
 * switched off does not run in a test or for real, and says that instead.
 */
export type StepTestTag = { label: 'runs in test' | 'dry run in test' | 'off'; tone: 'ok' | 'gold' | 'off'; title: string };

export function stepTestTag(step: Pick<ActionStepInput, 'type' | 'enabled'>): StepTestTag {
  if (!step.enabled) return { label: 'off', tone: 'off', title: 'This step is switched off in its action. It never runs.' };
  return STEP_TEST_BEHAVIOR[step.type] === 'live'
    ? { label: 'runs in test', tone: 'ok', title: 'A test runs this step for real: it only puts something on the overlays.' }
    : { label: 'dry run in test', tone: 'gold', title: 'A test skips this step and reports what it would have done.' };
}

/**
 * The step's one-line summary for a read-only list, without claiming more than is
 * known: until the asset or counter list has loaded, a media step says how many assets
 * it plays rather than calling each one "unknown".
 */
export function inlineStepLine(step: ActionStepInput, assets?: MediaAsset[], counters?: Counter[]): string {
  if (step.type === 'play_media' && !assets) {
    const count = step.payload.assetIds.length;
    return count === 0 ? '(no assets)' : `${count} asset${count === 1 ? '' : 's'}`;
  }
  if (step.type === 'adjust_counter' && !counters) {
    return step.payload.mode === 'set' ? `set a counter to ${step.payload.amountTemplate}` : `a counter by ${step.payload.amountTemplate}`;
  }
  return describeStep(step, assets ?? [], counters ?? []);
}

/** The assets a play_media step references that would refuse to play right now. */
export function unplayableAssetIds(step: ActionStepInput, assets: MediaAsset[]): string[] {
  if (step.type !== 'play_media') return [];
  return step.payload.assetIds.filter(id => {
    const asset = assets.find(entry => entry.id === id);
    return !asset || !asset.enabled || !asset.available;
  });
}

export function describeTriggerConfig(trigger: AutomationTrigger, rewardTitles: Record<string, string> = {}): string {
  switch (trigger.kind) {
    case 'reward':
      return rewardTitles[trigger.config.rewardId] ?? trigger.config.rewardId ?? '(no reward)';
    case 'twitch_event':
      return ALERT_EVENT_LABELS[trigger.config.eventKind] ?? trigger.config.eventKind;
    case 'chat_phrase':
      return `${CHAT_PHRASE_MATCH_LABELS[trigger.config.match].toLowerCase()} "${trigger.config.phrase}" · ${formatRoles(trigger.config.roles)}`;
    // The server's normalizeCommand stores the sigil, so command and aliases already
    // read "!lurk" / "/ban". Prefixing again here rendered "!!lurk" and "//ban".
    case 'viewer_command': {
      const aliases = trigger.config.aliases.length > 0 ? ` (${trigger.config.aliases.join(', ')})` : '';
      const hidden = trigger.showInCommands === false ? ' · hidden from !commands' : '';
      return `${trigger.config.command}${aliases} · ${formatRoles(trigger.config.roles)}${hidden}`;
    }
    case 'dashboard_slash': {
      const aliases = trigger.config.aliases.length > 0 ? ` (${trigger.config.aliases.join(', ')})` : '';
      return `${trigger.config.command}${aliases}`;
    }
    case 'manual':
      return trigger.config.label || '(unlabelled button)';
    case 'module_activate':
      return 'on activate';
    case 'module_deactivate':
      return 'on deactivate';
    case 'redis_event':
      return `${trigger.config.appId} · ${trigger.config.eventName}`;
  }
}

/**
 * A trigger with no module is global: always armed, whatever category is live.
 * A module-scoped one only fires while its module is the active one.
 */
export function triggerScopeLabel(trigger: AutomationTrigger, modules: CategoryModule[]): string {
  // On a lifecycle trigger a null module means "fires for every module", which is not
  // the same claim as a global chat trigger being armed regardless of category.
  if (!trigger.moduleId) return isLifecycleKind(trigger.kind) ? 'Every module' : 'Global';
  return modules.find(module => module.id === trigger.moduleId)?.name ?? 'Unknown module';
}

export function isGlobalTrigger(trigger: AutomationTrigger): boolean {
  return trigger.moduleId === null;
}

// --- Run results -------------------------------------------------------------

/**
 * `partial` must never read like success: at least one step failed. Callers use the
 * tone to pick the status class, so a partial run stays visibly distinct.
 *
 * This is the single-Action variant — ActionsPage runs a bare Action (one
 * ActionRunResult with its own `.steps`), never a trigger. `runResultTone`/
 * `summarizeRunResult` below are the trigger (N-action) variant; keep both call
 * sites on their own helper rather than collapsing them, since the shapes genuinely
 * differ (steps vs. actions).
 */
export function actionRunResultTone(result: ActionRunResult): 'ok' | 'warn' | 'error' {
  if (result.testContext) return testRunTone(result.steps);
  if (result.status === 'succeeded') return 'ok';
  if (result.status === 'failed') return 'error';
  return 'warn'; // partial and skipped both need explaining, neither is a clean success.
}

export function summarizeActionRunResult(result: ActionRunResult): string {
  if (result.testContext) return summarizeTestSteps(result.steps);
  const failed = result.steps.filter(step => step.status === 'failed').length;
  const skipped = result.steps.filter(step => step.status === 'skipped').length;
  const succeeded = result.steps.filter(step => step.status === 'succeeded').length;

  // The queue already held its max waiting: nothing will play.
  if (result.queued?.dropped) return `Dropped: ${result.queued.dropped}. Nothing will play.`;
  switch (result.status) {
    case 'succeeded':
      if (result.queued) return `Queued in ${result.queued.queueName}: ${succeeded} step${succeeded === 1 ? '' : 's'} will play when it comes up.`;
      return `Ran ${succeeded} step${succeeded === 1 ? '' : 's'}.`;
    case 'partial':
      return `Partial: ${succeeded} step${succeeded === 1 ? '' : 's'} ran, ${failed} failed${skipped > 0 ? `, ${skipped} skipped` : ''}.`;
    case 'failed':
      return `Failed: ${failed} step${failed === 1 ? '' : 's'} failed.`;
    case 'skipped':
      return 'Skipped: nothing ran. The action or every step is disabled, or every asset it plays is unavailable.';
  }
}

/**
 * The trigger (N-action) variant. `result.status` is already the rolled-up status
 * across every action the trigger ran (see the server's `rollUpActions`), so the
 * tone logic is identical to the single-Action case — only the summary needs to
 * walk `.actions` instead of `.steps`.
 */
export function runResultTone(result: TriggerRunResult): 'ok' | 'warn' | 'error' {
  if (result.testContext) return testRunTone(result.actions.flatMap(action => action.steps));
  if (result.status === 'succeeded') return 'ok';
  if (result.status === 'failed') return 'error';
  return 'warn'; // partial and skipped both need explaining, neither is a clean success.
}

export function summarizeRunResult(result: TriggerRunResult): string {
  if (result.testContext) {
    if (result.actions.length === 0) return 'Test: nothing ran. Every action on this trigger is disabled.';
    return summarizeTestSteps(result.actions.flatMap(action => action.steps));
  }
  const failed = result.actions.filter(action => action.status === 'failed').length;
  const skipped = result.actions.filter(action => action.status === 'skipped').length;
  const partial = result.actions.filter(action => action.status === 'partial').length;
  const succeeded = result.actions.filter(action => action.status === 'succeeded').length;

  // Every Action went to a full queue: nothing will play.
  const dropped = result.actions.map(action => action.queued?.dropped);
  if (dropped.length > 0 && dropped.every(Boolean)) return `Dropped: ${dropped[0]}. Nothing will play.`;
  switch (result.status) {
    case 'succeeded':
      return `Ran ${succeeded} action${succeeded === 1 ? '' : 's'}.`;
    case 'partial': {
      const parts = [`${succeeded} succeeded`, `${failed} failed`];
      if (partial > 0) parts.push(`${partial} partial`);
      if (skipped > 0) parts.push(`${skipped} skipped`);
      return `Partial: ${parts.join(', ')}.`;
    }
    case 'failed':
      return `Failed: ${failed} action${failed === 1 ? '' : 's'} failed.`;
    case 'skipped':
      return 'Skipped: nothing ran. Every action is disabled, or every asset it plays is unavailable.';
  }
}

// --- Test runs ---------------------------------------------------------------

/**
 * A test run skips every outward step on purpose ("Skipped in test: …"), so those
 * skips are not problems: a test is clean unless a step actually failed, or a live
 * step skipped for a real reason (an empty template, missing media).
 */
export function testRunTone(steps: ActionStepResult[]): 'ok' | 'warn' | 'error' {
  if (steps.some(step => step.status === 'failed')) return 'error';
  if (steps.some(step => step.status === 'skipped' && !isTestSkipDetail(step.detail))) return 'warn';
  return 'ok';
}

export function summarizeTestSteps(steps: ActionStepResult[]): string {
  const ran = steps.filter(step => step.status === 'succeeded').length;
  const dry = steps.filter(step => step.status === 'skipped' && isTestSkipDetail(step.detail)).length;
  const skipped = steps.filter(step => step.status === 'skipped' && !isTestSkipDetail(step.detail)).length;
  const failed = steps.filter(step => step.status === 'failed').length;
  const parts = [`${ran} step${ran === 1 ? '' : 's'} ran for real`];
  if (dry > 0) parts.push(`${dry} dry run${dry === 1 ? '' : 's'} (not sent)`);
  if (skipped > 0) parts.push(`${skipped} skipped`);
  if (failed > 0) parts.push(`${failed} failed`);
  return `Test: ${parts.join(', ')}.`;
}

export type RunStepLine = { key: string; label: string; status: string; tone: 'dry' | 'skipped' | 'failed'; detail: string };

/**
 * The lines a run result lists: every step that did not simply succeed. A test's
 * dry runs read "dry run" with the "would …" text, minus the prefix the status
 * already says.
 */
export function runStepLines(steps: ActionStepResult[]): RunStepLine[] {
  return steps
    .filter(step => step.status !== 'succeeded')
    .map(step => {
      const dry = step.status === 'skipped' && isTestSkipDetail(step.detail);
      return {
        key: step.stepId,
        label: STEP_TYPE_LABELS[step.type],
        status: dry ? 'dry run' : step.status,
        tone: dry ? 'dry' : step.status === 'failed' ? 'failed' : 'skipped',
        detail: dry ? step.detail.slice(TEST_SKIP_PREFIX.length) : step.detail || 'No detail given.',
      };
    });
}

/** The compact "what will this test fill in" line shown next to the Test button. */
export function testValuesPreview(
  trigger: TestContextTrigger | null,
  overrides: TestValueOverrides,
  moduleName?: string | null,
): string {
  const line = describeTestContext(buildTestContext(trigger, resolveTestValues(overrides), { moduleName }));
  return line || 'no viewer values: a real run of this kind carries none';
}

// --- Validation --------------------------------------------------------------

function templateMissing(value: string): boolean {
  return value.trim().length === 0;
}

/** The first problem that would make the server reject this step, or null. */
export function validateStep(step: ActionStepInput, index: number): string | null {
  const where = `Step ${index + 1} (${STEP_TYPE_LABELS[step.type]})`;

  if (step.delayMs < 0 || step.delayMs > MAX_DELAY_MS) {
    return `${where}: delay must be between 0 and ${MAX_DELAY_MS / 1000}s.`;
  }

  switch (step.type) {
    case 'show_text':
      if (templateMissing(step.payload.template)) return `${where}: needs text to show.`;
      if (step.payload.durationMs < MIN_TEXT_DURATION_MS || step.payload.durationMs > MAX_TEXT_DURATION_MS) {
        return `${where}: duration must be between ${MIN_TEXT_DURATION_MS / 1000}s and ${MAX_TEXT_DURATION_MS / 1000}s.`;
      }
      return null;
    case 'play_media':
      if (step.payload.assetIds.length === 0) return `${where}: pick at least one media asset.`;
      if (step.payload.assetIds.length > MAX_ASSETS_PER_STEP) {
        return `${where}: at most ${MAX_ASSETS_PER_STEP} assets.`;
      }
      return null;
    case 'tts_speak':
      if (templateMissing(step.payload.template)) return `${where}: needs something to say.`;
      return null;
    case 'send_chat':
      if (templateMissing(step.payload.template)) return `${where}: needs a message.`;
      return null;
    case 'llm_response': {
      if (templateMissing(step.payload.template)) return `${where}: needs a prompt.`;
      if (step.payload.systemPrompt.length > MAX_LLM_SYSTEM_PROMPT_LENGTH) {
        return `${where}: the system prompt must be ${MAX_LLM_SYSTEM_PROMPT_LENGTH} characters or fewer.`;
      }
      if (step.payload.chatHistoryLines < 0 || step.payload.chatHistoryLines > MAX_LLM_CHAT_HISTORY_LINES) {
        return `${where}: chat history must be between 0 and ${MAX_LLM_CHAT_HISTORY_LINES} lines.`;
      }
      if (step.payload.interactionHistory < 0 || step.payload.interactionHistory > MAX_LLM_INTERACTION_HISTORY) {
        return `${where}: interaction history must be between 0 and ${MAX_LLM_INTERACTION_HISTORY}.`;
      }
      if (step.payload.examples.length > MAX_LLM_EXAMPLES) {
        return `${where}: at most ${MAX_LLM_EXAMPLES} examples.`;
      }
      if (step.payload.examples.some(pair => !pair.input.trim() || !pair.output.trim())) {
        return `${where}: every example needs both an input and an output.`;
      }
      if (step.payload.examples.some(pair =>
        pair.input.length > MAX_LLM_EXAMPLE_LENGTH || pair.output.length > MAX_LLM_EXAMPLE_LENGTH)) {
        return `${where}: example text must be ${MAX_LLM_EXAMPLE_LENGTH} characters or fewer.`;
      }
      return null;
    }
    case 'obs_scene':
      if (templateMissing(step.payload.sceneName)) return `${where}: needs a scene name.`;
      return null;
    case 'obs_transition':
      return null;
    case 'twitch_shoutout':
      if (templateMissing(step.payload.loginTemplate)) return `${where}: needs a target login.`;
      return null;
    case 'twitch_whisper':
      if (templateMissing(step.payload.loginTemplate)) return `${where}: needs a target login.`;
      if (templateMissing(step.payload.template)) return `${where}: needs a message.`;
      return null;
    case 'twitch_timeout': {
      if (templateMissing(step.payload.loginTemplate)) return `${where}: needs a target login.`;
      const duration = step.payload.secondsTemplate.trim();
      if (!duration) return `${where}: needs a duration.`;
      // A templated duration ("{arg2}") can only be range-checked once it renders, in
      // the executor. Only a literal is checkable here.
      if (!duration.includes('{')) {
        const literal = Number(duration);
        if (!Number.isFinite(literal) || literal < 1 || literal > MAX_TIMEOUT_SECONDS) {
          return `${where}: duration must be between 1 second and 14 days.`;
        }
      }
      return null;
    }
    case 'twitch_ban':
      if (templateMissing(step.payload.loginTemplate)) return `${where}: needs a target login.`;
      return null;
    case 'set_wind_down':
    case 'clear_pinned_card':
    case 'clear_overlay_chat':
    case 'twitch_clear_chat':
      return null;
    case 'set_pinned_topic':
      return templateMissing(step.payload.template) ? `${where}: needs a topic.` : null;
    case 'adjust_counter': {
      if (templateMissing(step.payload.counterId)) return `${where}: pick a counter.`;
      const amount = step.payload.amountTemplate.trim();
      if (!amount) return `${where}: needs an amount.`;
      // A templated amount ("{arg1}") can only be checked once it renders, in the
      // executor — which skips rather than guessing. Only a literal is checkable here.
      if (!amount.includes('{')) {
        const literal = Number(amount);
        if (!Number.isFinite(literal) || !Number.isSafeInteger(Math.round(literal))) {
          return `${where}: amount must be a whole number.`;
        }
      }
      return null;
    }
    case 'quote_add':
      if (templateMissing(step.payload.textTemplate)) return `${where}: needs the text to save.`;
      return null;
    case 'quote_show':
      // queryTemplate is deliberately optional — empty means "any quote".
      if (templateMissing(step.payload.messageTemplate)) return `${where}: needs a message to announce.`;
      return null;
  }
}


/** The first problem that would make the server reject this Action, or null. */
export function validateAction(action: ActionUpsert): string | null {
  if (templateMissing(action.name)) return 'Name is required.';
  if (action.name.length > MAX_ACTION_NAME_LENGTH) {
    return `Name must be ${MAX_ACTION_NAME_LENGTH} characters or fewer.`;
  }
  if (action.steps.length === 0) return 'Add at least one step.';
  if (action.steps.length > MAX_STEPS) return `An action can have at most ${MAX_STEPS} steps.`;

  for (const [index, step] of action.steps.entries()) {
    const problem = validateStep(step, index);
    if (problem) return problem;
  }
  return null;
}

// --- Twitch-event triggers ----------------------------------------------------

/** The Twitch events a twitch_event trigger can fire on, in the picker's order. */
export const ALERT_EVENT_KINDS: AlertEventKind[] = ['sub', 'gift', 'cheer', 'raid', 'follow'];

/** Each event in plain words: the picker, the list row, the editor head, the tooltip. */
export const ALERT_EVENT_LABELS: Record<AlertEventKind, string> = {
  follow: 'Follow',
  sub: 'Sub',
  gift: 'Gift sub',
  cheer: 'Cheer',
  raid: 'Raid',
};

/** A twitch_event draft's config: `''` until the operator picks an event. */
export type TwitchEventDraftConfig = { eventKind: AlertEventKind | '' };

type TwitchEventInput = Extract<AutomationTriggerInput, { kind: 'twitch_event' }>;

/**
 * The trigger editor's working copy. It is an `AutomationTriggerInput` except that a
 * Twitch-event draft may have no event yet. A new trigger used to start on `follow`,
 * so one named "Raid" and saved untouched fired on follows and raids got no alert.
 * Now nothing is picked for the operator: validateTrigger refuses `''` and
 * readyTrigger is the only way from a draft to a request body.
 */
export type TriggerDraft =
  | Exclude<AutomationTriggerInput, { kind: 'twitch_event' }>
  | (Omit<TwitchEventInput, 'config'> & { config: TwitchEventDraftConfig });

/** The draft as a request body, or null while it would not validate. */
export function readyTrigger(draft: TriggerDraft): AutomationTriggerInput | null {
  if (validateTrigger(draft) !== null) return null;
  if (draft.kind === 'twitch_event') {
    const { eventKind } = draft.config;
    return eventKind ? { ...draft, config: { eventKind } } : null;
  }
  return draft;
}

// Words in a trigger's name that say which event it is for. Whole words with the usual
// endings, so "Raiders" counts and "Submarine" does not.
const EVENT_NAME_WORDS: Record<AlertEventKind, RegExp> = {
  follow: /\bfollow(?:s|ed|er|ers|ing)?\b/i,
  sub: /\b(?:re)?sub(?:s|bed|scribe|scribed|scriber|scribers|scription|scriptions)?\b/i,
  gift: /\bgift(?:s|ed|er|ers|ing)?\b/i,
  cheer: /\b(?:cheer(?:s|ed|er|ers|ing)?|bits)\b/i,
  raid: /\braid(?:s|ed|er|ers|ing)?\b/i,
};

/** The events a trigger's name talks about. "Gift sub" is the gift event, not a sub. */
export function eventsNamedIn(name: string): AlertEventKind[] {
  const named = ALERT_EVENT_KINDS.filter(kind => EVENT_NAME_WORDS[kind].test(name));
  return named.includes('gift') ? named.filter(kind => kind !== 'sub') : named;
}

/**
 * A non-blocking warning when the name says one event and the trigger fires on
 * another ("Raid" on Follow). Null when the name names no event, names the picked
 * one, or nothing is picked yet (validateTrigger already says so).
 */
export function eventNameMismatch(name: string, eventKind: AlertEventKind | ''): string | null {
  if (!eventKind) return null;
  const named = eventsNamedIn(name);
  if (named.length === 0 || named.includes(eventKind)) return null;
  const said = named.map(kind => ALERT_EVENT_LABELS[kind]).join(' / ');
  return `The name says ${said}, but this fires on ${ALERT_EVENT_LABELS[eventKind]}.`;
}

/** The first problem that would make the server reject this trigger, or null. */
export function validateTrigger(trigger: TriggerDraft): string | null {
  if (trigger.actions.length === 0) return 'Add at least one action.';
  if (trigger.actions.length > MAX_ACTIONS_PER_TRIGGER) {
    return `A trigger can run at most ${MAX_ACTIONS_PER_TRIGGER} actions.`;
  }
  if (trigger.globalCooldownMs < 0 || trigger.userCooldownMs < 0) {
    return 'Cooldowns cannot be negative. Use 0 to disable one.';
  }
  const conditionsProblem = validateConditions(trigger.kind, trigger.conditions);
  if (conditionsProblem) return conditionsProblem;

  switch (trigger.kind) {
    case 'reward':
      if (!trigger.config.rewardId) return 'Pick the channel-point reward that fires this.';
      return null;
    case 'twitch_event':
      if (!trigger.config.eventKind) return 'Pick the Twitch event that fires this.';
      return null;
    case 'chat_phrase':
      if (templateMissing(trigger.config.phrase)) return 'Enter the phrase to match.';
      return null;
    case 'viewer_command':
      if (templateMissing(trigger.config.command)) return 'Enter the command name, without the !.';
      return null;
    case 'dashboard_slash':
      if (templateMissing(trigger.config.command)) return 'Enter the command name, without the /.';
      return null;
    case 'manual':
      if (templateMissing(trigger.config.label)) return 'Give the button a label.';
      return null;
    case 'module_activate':
    case 'module_deactivate':
      return null;
    case 'redis_event':
      if (!trigger.config.appId) return 'Pick the app that fires this.';
      if (!trigger.config.eventName) return 'Pick the declared event that fires this.';
      return null;
  }
}

/**
 * The bare name the editor works in. Commands are **stored with their prefix**
 * (`!quack`, `/shoutout`) — that is the literal word the dispatcher compares against
 * chat — and the server adds it on write. The editor strips it so the field holds a name
 * and the hint can render the prefix itself.
 */
export function normalizeCommandName(value: string): string {
  return value.trim().replace(/^[!/]+/, '').toLowerCase();
}

/** Splits the comma-separated alias field into stored alias names. */
export function parseAliases(value: string): string[] {
  const seen = new Set<string>();
  for (const raw of value.split(',')) {
    const alias = normalizeCommandName(raw);
    if (alias) seen.add(alias);
  }
  return [...seen];
}

/**
 * A stored trigger, as the editor's draft.
 *
 * Command triggers need the prefix stripped: the field strips `!` as you type and the
 * hint renders the `!` itself, so loading the stored `!quack` raw showed "Viewers type
 * !!quack" and the field rewrote itself to `quack` on the first keystroke. The server
 * re-adds the prefix on save, so a bare name is what round-trips.
 */
export function triggerToInput(trigger: AutomationTrigger): AutomationTriggerInput {
  const { id: _id, createdAt: _createdAt, updatedAt: _updatedAt, ...input } = trigger;
  if (input.kind === 'viewer_command' || input.kind === 'dashboard_slash') {
    return {
      ...input,
      config: {
        ...input.config,
        command: normalizeCommandName(input.config.command),
        aliases: input.config.aliases.map(normalizeCommandName),
      },
    } as AutomationTriggerInput;
  }
  return input as AutomationTriggerInput;
}

/**
 * The line under an "OBS scene" step's name field. It says "offline" in the words
 * every other surface uses (OBS_OFFLINE) and only when OBS is known to be offline:
 * a connected OBS with no scenes, or a status Narya never got, is not "offline".
 * `connected` is null while the status is loading or after it failed.
 */
export function obsSceneHint(sceneCount: number, connected: boolean | null): string {
  if (sceneCount > 0) return 'Scenes read from the connected OBS.';
  if (connected === true) return 'OBS has no scenes to offer — the name is saved as typed.';
  if (connected === false) return `${OBS_OFFLINE} — the name is saved as typed.`;
  return 'The name is saved as typed.';
}

/**
 * What a step's saved counter reference amounts to, given the counter list as loaded.
 * Only a list that actually loaded can say a counter was deleted: a failed or pending
 * load is `unknown`, which used to be drawn as "deleted counter" on every saved step.
 */
export function counterReference(
  counterId: string,
  counters: readonly Counter[],
  load: PickerLoad,
): 'none' | 'found' | 'deleted' | 'unknown' {
  if (!counterId) return 'none';
  if (counters.some(counter => counter.id === counterId)) return 'found';
  return load.status === 'loaded' ? 'deleted' : 'unknown';
}
