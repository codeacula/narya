import type express from 'express';
import type {
  ActionStepInput,
  AlertEventKind,
  AutomationTrigger,
  AutomationTriggerInput,
  AutomationTriggerKind,
  ChatPhraseMatch,
  ChatPhraseTriggerConfig,
  ConditionOp,
  DashboardSlashTriggerConfig,
  ManualTriggerConfig,
  RedisEventTriggerConfig,
  RewardTriggerConfig,
  SendChatPayload,
  SlashCommandRequest,
  TemplateContext,
  TriggerAction,
  TriggerCondition,
  TriggerGatesResponse,
  TriggerRole,
  TtsSpeakPayload,
  TwitchEventTriggerConfig,
  ViewerCommandTriggerConfig,
} from '../shared/api';
import { DEFAULT_GLOBAL_COOLDOWN_MS, DEFAULT_USER_COOLDOWN_MS } from '../shared/api';
import { normalizeProfileTag } from '../shared/viewerTags';
import { appExistsById, isDeclaredEvent } from './apps';
import { db, runOnce } from './db';
import { handle, HttpRouteError } from './http';
import { SEEDED_QUEUE_IDS } from './queues';
import { CONDITIONS_UNREADABLE } from './triggerConditions';
import type { TriggerDispatcher } from './triggerDispatcher';

const MAX_PHRASE_LENGTH = 200;
const MAX_LABEL_LENGTH = 120;
const MAX_ALIASES = 5;
const MAX_COOLDOWN_MS = 86_400_000; // 24h — a cooldown longer than a stream is a typo.
const MAX_REWARD_ID_LENGTH = 120;
// Mirrors the client's MAX_ACTIONS_PER_TRIGGER (src/client/pages/settings/automation.ts) —
// the client caps the editor UI, but the API must enforce the same limit independently.
const MAX_ACTIONS_PER_TRIGGER = 20;
const MAX_CONDITIONS = 10;

const TRIGGER_KINDS = new Set<AutomationTriggerKind>([
  'reward',
  'twitch_event',
  'chat_phrase',
  'viewer_command',
  'dashboard_slash',
  'manual',
  'module_activate',
  'module_deactivate',
  'redis_event',
]);
const PHRASE_MATCHES = new Set<ChatPhraseMatch>(['exact', 'contains', 'starts_with']);
const TRIGGER_ROLES = new Set<TriggerRole>(['broadcaster', 'mod', 'vip', 'sub', 'viewer']);
const EVENT_KINDS = new Set<AlertEventKind>(['sub', 'gift', 'cheer', 'raid', 'follow']);

/** A command word is one token: `!hype`, `/shoutout`. The prefix is added by normalizeCommand. */
const COMMAND_BODY_PATTERN = /^[a-z0-9_-]{1,49}$/;

type TriggerRow = {
  id: string;
  kind: string;
  name: string;
  actionId: string;
  moduleId: string | null;
  enabled: number;
  configJson: string;
  conditionsJson: string;
  globalCooldownMs: number;
  userCooldownMs: number;
  showInCommands: number;
  createdAt: string;
  updatedAt: string;
};

const TRIGGER_COLUMNS = `
  id,
  kind,
  name,
  action_id as actionId,
  module_id as moduleId,
  enabled,
  config_json as configJson,
  conditions_json as conditionsJson,
  global_cooldown_ms as globalCooldownMs,
  user_cooldown_ms as userCooldownMs,
  show_in_commands as showInCommands,
  created_at as createdAt,
  updated_at as updatedAt
`;

const listTriggerRows = db.prepare(`select ${TRIGGER_COLUMNS} from automation_triggers order by created_at asc`);
const getTriggerRow = db.prepare(`select ${TRIGGER_COLUMNS} from automation_triggers where id = ?`);
const listEnabledRowsOfKind = db.prepare(`
  select ${TRIGGER_COLUMNS} from automation_triggers
  where kind = ? and enabled = 1
  order by created_at asc
`);

const insertTriggerRow = db.prepare(`
  insert into automation_triggers
    (id, kind, name, action_id, module_id, enabled, config_json, conditions_json, global_cooldown_ms, user_cooldown_ms, show_in_commands, created_at, updated_at)
  values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`);

const updateTriggerRow = db.prepare(`
  update automation_triggers
  set kind = ?, name = ?, action_id = ?, module_id = ?, enabled = ?, config_json = ?, conditions_json = ?,
      global_cooldown_ms = ?, user_cooldown_ms = ?, show_in_commands = ?, updated_at = ?
  where id = ?
`);

const deleteTriggerRow = db.prepare('delete from automation_triggers where id = ?');
const actionExists = db.prepare('select 1 as present from actions where id = ?');
const moduleExists = db.prepare('select 1 as present from category_modules where id = ?');

// Phase B1: a trigger runs N ordered Actions. The join table is the source of truth for
// actions[]; automation_triggers.action_id stays as the legacy actions[0] pointer (see
// saveTriggerActions and the create/update transactions below).
const listTriggerActionRows = db.prepare(`
  select action_id as actionId, position, enabled from automation_trigger_actions
  where trigger_id = ? order by position asc
`);
const insertTriggerActionRow = db.prepare(`
  insert into automation_trigger_actions (trigger_id, action_id, position, enabled) values (?, ?, ?, ?)
`);
const deleteTriggerActionsForTrigger = db.prepare('delete from automation_trigger_actions where trigger_id = ?');

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? value as Record<string, unknown> : {};
}

function requireText(value: unknown, max: number, message: string): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) throw new HttpRouteError(400, message);
  if (text.length > max) throw new HttpRouteError(400, `${message.replace(/\.$/, '')} — ${max} characters or fewer.`);
  return text;
}

function normalizeCooldown(value: unknown, fallback: number): number {
  if (value === undefined || value === null) return fallback;
  const ms = Number(value);
  if (!Number.isFinite(ms) || ms < 0) {
    throw new HttpRouteError(400, 'Cooldowns must be zero or a positive number of milliseconds.');
  }
  return Math.min(Math.floor(ms), MAX_COOLDOWN_MS);
}

function normalizeRoles(value: unknown): TriggerRole[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new HttpRouteError(400, 'Trigger roles must be a list.');
  const roles: TriggerRole[] = [];
  for (const entry of value) {
    const role = typeof entry === 'string' ? entry.trim().toLowerCase() : '';
    if (!TRIGGER_ROLES.has(role as TriggerRole)) {
      throw new HttpRouteError(400, `Unsupported trigger role: ${role || 'unknown'}.`);
    }
    if (!roles.includes(role as TriggerRole)) roles.push(role as TriggerRole);
  }
  return roles;
}

/** Accepts `hype`, `!hype`, or `!HYPE` and always stores `!hype`. */
function normalizeCommand(value: unknown, prefix: '!' | '/'): string {
  const raw = typeof value === 'string' ? value.trim().toLowerCase() : '';
  const body = raw.startsWith(prefix) ? raw.slice(prefix.length) : raw;
  if (!COMMAND_BODY_PATTERN.test(body)) {
    throw new HttpRouteError(
      400,
      `Commands must start with ${prefix} and use only letters, numbers, underscores, or hyphens.`,
    );
  }
  return `${prefix}${body}`;
}

function normalizeAliases(value: unknown, prefix: '!' | '/', command: string): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new HttpRouteError(400, 'Command aliases must be a list.');
  if (value.length > MAX_ALIASES) throw new HttpRouteError(400, `A command can have at most ${MAX_ALIASES} aliases.`);
  const aliases: string[] = [];
  for (const entry of value) {
    const alias = normalizeCommand(entry, prefix);
    if (alias !== command && !aliases.includes(alias)) aliases.push(alias);
  }
  return aliases;
}

const MAX_GRID_POSITION = 100_000;

/** A manual button's place in the grid: absent (or null) = none; else a whole number from 0. */
function normalizeGridPosition(value: unknown): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new HttpRouteError(400, 'A button position must be a number.');
  }
  return Math.min(MAX_GRID_POSITION, Math.max(0, Math.round(value)));
}

function normalizeConfig(kind: AutomationTriggerKind, value: unknown): AutomationTriggerInput['config'] {
  const config = asRecord(value);

  switch (kind) {
    case 'reward': {
      const rewardId = requireText(config.rewardId, MAX_REWARD_ID_LENGTH, 'A reward trigger needs a reward id.');
      return { rewardId } satisfies RewardTriggerConfig;
    }

    case 'twitch_event': {
      const eventKind = typeof config.eventKind === 'string' ? config.eventKind.trim().toLowerCase() : '';
      if (!EVENT_KINDS.has(eventKind as AlertEventKind)) {
        throw new HttpRouteError(400, `Unsupported Twitch event kind: ${eventKind || 'unknown'}.`);
      }
      return { eventKind: eventKind as AlertEventKind } satisfies TwitchEventTriggerConfig;
    }

    case 'chat_phrase': {
      const phrase = requireText(config.phrase, MAX_PHRASE_LENGTH, 'A chat phrase trigger needs a phrase.');
      const match = typeof config.match === 'string' ? config.match.trim().toLowerCase() : '';
      if (!PHRASE_MATCHES.has(match as ChatPhraseMatch)) {
        throw new HttpRouteError(400, `Unsupported phrase match mode: ${match || 'unknown'}.`);
      }
      return { phrase, match: match as ChatPhraseMatch, roles: normalizeRoles(config.roles) } satisfies ChatPhraseTriggerConfig;
    }

    case 'viewer_command': {
      const command = normalizeCommand(config.command, '!');
      return {
        command,
        aliases: normalizeAliases(config.aliases, '!', command),
        roles: normalizeRoles(config.roles),
      } satisfies ViewerCommandTriggerConfig;
    }

    case 'dashboard_slash': {
      const command = normalizeCommand(config.command, '/');
      return {
        command,
        aliases: normalizeAliases(config.aliases, '/', command),
      } satisfies DashboardSlashTriggerConfig;
    }

    case 'manual': {
      const label = requireText(config.label, MAX_LABEL_LENGTH, 'A manual trigger needs a label.');
      const position = normalizeGridPosition(config.position);
      return (position === null ? { label } : { label, position }) satisfies ManualTriggerConfig;
    }

    case 'module_activate':
    case 'module_deactivate':
      return {};

    case 'redis_event': {
      const appId = requireText(config.appId, 64, 'A Redis-event trigger needs an app.');
      if (!appExistsById(appId)) throw new HttpRouteError(400, 'App not found.');
      const eventName = requireText(config.eventName, 64, 'A Redis-event trigger needs an event name.');
      if (!isDeclaredEvent(appId, eventName)) {
        throw new HttpRouteError(400, `"${eventName}" is not a declared event for that app.`);
      }
      return { appId, eventName } satisfies RedisEventTriggerConfig;
    }
  }
}

const CHAT_KINDS = new Set<AutomationTriggerKind>(['chat_phrase', 'viewer_command']);
// Comparison-op fields per kind (role_is/tag_has use field 'role'/'tags' and are gated separately).
const CONDITION_FIELDS: Record<AutomationTriggerKind, Set<string>> = {
  reward: new Set(['actor', 'login', 'input', 'rewardTitle']),
  twitch_event: new Set(['actor', 'login', 'amount', 'tier', 'months']),
  chat_phrase: new Set(['actor', 'login', 'message']),
  viewer_command: new Set(['actor', 'login', 'input', 'message']),
  dashboard_slash: new Set(['actor', 'login', 'input']),
  manual: new Set(['actor', 'login']),
  module_activate: new Set(['actor', 'login']),
  module_deactivate: new Set(['actor', 'login']),
  // data.* is additionally accepted by pattern (see DATA_CONDITION_FIELD below) — the
  // inbound {data.*} payload keys are not known at this layer, so they aren't listed here.
  redis_event: new Set(['actor', 'login']),
};
const COMPARISON_OPS = new Set(['eq', 'neq', 'contains', 'starts_with', 'gte', 'lte', 'in']);
// A redis_event trigger may filter on any inbound {data.*} key. Validated by PATTERN,
// never against the learned catalog: auto-learn (C1) lags a newly emitted key, so gating
// on the catalog would reject a legitimate condition for a key the app is about to start
// sending. The catalog only drives the editor's picker.
const DATA_CONDITION_FIELD = /^data\.[A-Za-z0-9_.-]+$/;

function normalizeConditions(kind: AutomationTriggerKind, value: unknown): TriggerCondition[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new HttpRouteError(400, 'conditions must be an array.');
  if (value.length > MAX_CONDITIONS) {
    throw new HttpRouteError(400, `A trigger can have at most ${MAX_CONDITIONS} conditions.`);
  }
  return value.map(raw => {
    const c = asRecord(raw);
    const op = c.op as ConditionOp;
    if (op === 'role_is' || op === 'tag_has') {
      if (!CHAT_KINDS.has(kind)) throw new HttpRouteError(400, `${op} is only available on chat triggers.`);
      if (op === 'role_is' && !['broadcaster', 'mod', 'vip', 'sub'].includes(String(c.value))) {
        throw new HttpRouteError(400, 'role_is needs a valid role.');
      }
      if (op === 'tag_has' && !normalizeProfileTag(String(c.value ?? ''))) {
        throw new HttpRouteError(400, 'tag_has needs a tag.');
      }
      return { field: op === 'role_is' ? 'role' : 'tags', op, value: String(c.value) };
    }
    if (!COMPARISON_OPS.has(String(c.op))) throw new HttpRouteError(400, `Unsupported condition op: ${c.op}.`);
    const field = typeof c.field === 'string' ? c.field : '';
    const isDataField = kind === 'redis_event' && DATA_CONDITION_FIELD.test(field);
    if (!isDataField && !CONDITION_FIELDS[kind]?.has(field)) {
      throw new HttpRouteError(400, `Field "${field}" is not available on a ${kind} trigger.`);
    }
    if (op === 'in') {
      if (!Array.isArray(c.value) || c.value.length === 0) throw new HttpRouteError(400, 'in needs a non-empty list.');
      return { field, op, value: c.value.map(String) };
    }
    if (op === 'gte' || op === 'lte') {
      // Number.isNaN alone is fail-open here: Number('1e999') / Number('Infinity')
      // are non-NaN, but JSON.stringify(Infinity) === 'null', so conditions_json
      // would persist "value":null and Number(null) === 0 on read-back — an "amount
      // gte <huge>" filter would silently become always-true. An empty/whitespace
      // value coerces to 0 the same way, so it must be rejected before coercion too.
      const rawIsBlank = typeof c.value === 'string' && c.value.trim() === '';
      const n = Number(c.value);
      if (rawIsBlank || !Number.isFinite(n)) throw new HttpRouteError(400, `${op} needs a finite number.`);
      return { field, op, value: n };
    }
    return { field, op, value: String(c.value ?? '') };
  });
}

export function normalizeAutomationTriggerInput(body: unknown): AutomationTriggerInput {
  const value = asRecord(body);

  const kind = typeof value.kind === 'string' ? value.kind.trim() : '';
  if (!TRIGGER_KINDS.has(kind as AutomationTriggerKind)) {
    throw new HttpRouteError(400, `Unsupported trigger kind: ${kind || 'unknown'}.`);
  }

  const name = requireText(value.name, MAX_LABEL_LENGTH, 'Name is required.');

  if (!Array.isArray(value.actions)) throw new HttpRouteError(400, 'actions must be an array.');
  const seen = new Set<string>();
  const actions: TriggerAction[] = value.actions.map((raw, index) => {
    const entry = asRecord(raw);
    const entryActionId = typeof entry.actionId === 'string' ? entry.actionId.trim() : '';
    if (!entryActionId || !actionExists.get(entryActionId)) throw new HttpRouteError(400, 'Action not found.');
    if (seen.has(entryActionId)) throw new HttpRouteError(400, 'An action may only be listed once per trigger.');
    seen.add(entryActionId);
    return {
      actionId: entryActionId,
      position: index,
      enabled: typeof entry.enabled === 'boolean' ? entry.enabled : true,
    };
  });
  if (actions.length === 0) throw new HttpRouteError(400, 'A trigger needs at least one action.');
  if (actions.length > MAX_ACTIONS_PER_TRIGGER) {
    throw new HttpRouteError(400, `A trigger can run at most ${MAX_ACTIONS_PER_TRIGGER} actions.`);
  }

  const moduleId = typeof value.moduleId === 'string' && value.moduleId.trim() ? value.moduleId.trim() : null;
  if (moduleId && !moduleExists.get(moduleId)) throw new HttpRouteError(400, 'Module not found.');
  // A null module on a lifecycle trigger is NOT a misconfiguration: it means "every
  // module", so one Action can announce any switch. See handleModuleLifecycle, which
  // scopes on the trigger's own moduleId rather than on what is currently live.

  return {
    kind,
    name,
    actions,
    conditions: normalizeConditions(kind as AutomationTriggerKind, value.conditions),
    moduleId,
    enabled: typeof value.enabled === 'boolean' ? value.enabled : true,
    globalCooldownMs: normalizeCooldown(value.globalCooldownMs, DEFAULT_GLOBAL_COOLDOWN_MS),
    userCooldownMs: normalizeCooldown(value.userCooldownMs, DEFAULT_USER_COOLDOWN_MS),
    config: normalizeConfig(kind as AutomationTriggerKind, value.config),
    ...(kind === 'viewer_command' ? { showInCommands: normalizeShowInCommands(value.showInCommands) } : {}),
  } as AutomationTriggerInput;
}

/**
 * "Show in !commands" defaults on: an older client (or a hand-written request) that
 * leaves it out keeps the command listed. Anything other than a boolean is a 400, so
 * a stray `"false"` cannot silently mean "shown".
 */
function normalizeShowInCommands(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  if (typeof value !== 'boolean') throw new HttpRouteError(400, 'showInCommands must be true or false.');
  return value;
}

type TriggerActionRow = { actionId: string; position: number; enabled: number };

function rowToTrigger(row: TriggerRow): AutomationTrigger {
  // config_json is written only after normalizeConfig validated it against this
  // row's kind, so the discriminated union stays sound on the way back out.
  let config: unknown = {};
  try {
    config = JSON.parse(row.configJson);
  } catch (error) {
    console.error(`Automation: trigger ${row.id} has unreadable config JSON:`, error);
  }

  const actions: TriggerAction[] = (listTriggerActionRows.all(row.id) as TriggerActionRow[]).map(action => ({
    actionId: action.actionId,
    position: action.position,
    enabled: action.enabled === 1,
  }));

  // conditions_json is written only after normalizeConditions validated it against this
  // row's kind. A parse failure OR a syntactically-valid-but-non-array value (e.g. `{}`
  // or `"x"` from manual DB tampering) both fail closed to CONDITIONS_UNREADABLE rather
  // than [] (which would mean "no filter" and fire unconditionally). A non-array would
  // also make evaluateConditions' `.every` throw — see triggerConditions.ts.
  let conditions: TriggerCondition[] = CONDITIONS_UNREADABLE;
  try {
    const parsed = JSON.parse(row.conditionsJson);
    if (Array.isArray(parsed)) conditions = parsed;
    else console.error(`Automation: trigger ${row.id} has non-array conditions JSON; failing closed.`);
  } catch (error) {
    console.error(`Automation: trigger ${row.id} has unreadable conditions JSON:`, error);
  }

  return {
    id: row.id,
    kind: row.kind as AutomationTriggerKind,
    name: row.name,
    actions,
    conditions,
    moduleId: row.moduleId,
    enabled: row.enabled === 1,
    globalCooldownMs: row.globalCooldownMs,
    userCooldownMs: row.userCooldownMs,
    config,
    // On the viewer_command shape only; the column is 1 and meaningless for other kinds.
    ...(row.kind === 'viewer_command' ? { showInCommands: row.showInCommands !== 0 } : {}),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  } as AutomationTrigger;
}

export function listAutomationTriggers(): AutomationTrigger[] {
  return (listTriggerRows.all() as TriggerRow[]).map(rowToTrigger);
}

export function getAutomationTrigger(id: string): AutomationTrigger | null {
  const row = getTriggerRow.get(id) as TriggerRow | null;
  return row ? rowToTrigger(row) : null;
}

/** The dispatcher's read path: only armed triggers of one kind, in creation order. */
export function listEnabledTriggersOfKind(kind: AutomationTriggerKind): AutomationTrigger[] {
  return (listEnabledRowsOfKind.all(kind) as TriggerRow[]).map(rowToTrigger);
}

/** Delete-all-then-reinsert-with-array-index-as-position — mirrors actions.ts's saveSteps. */
function saveTriggerActions(triggerId: string, actions: TriggerAction[]) {
  deleteTriggerActionsForTrigger.run(triggerId);
  actions.forEach((action, index) => {
    insertTriggerActionRow.run(triggerId, action.actionId, index, action.enabled ? 1 : 0);
  });
}

/** show_in_commands for a row: only a viewer_command can be hidden; every other kind stores 1. */
function showInCommandsColumn(input: AutomationTriggerInput): number {
  return input.kind === 'viewer_command' && !input.showInCommands ? 0 : 1;
}

const createTriggerRecord = db.transaction((input: AutomationTriggerInput) => {
  const now = new Date().toISOString();
  const id = crypto.randomUUID();
  insertTriggerRow.run(
    id,
    input.kind,
    input.name,
    input.actions[0]!.actionId,
    input.moduleId,
    input.enabled ? 1 : 0,
    JSON.stringify(input.config),
    JSON.stringify(input.conditions),
    input.globalCooldownMs,
    input.userCooldownMs,
    showInCommandsColumn(input),
    now,
    now,
  );
  saveTriggerActions(id, input.actions);
  return id;
});

const updateTriggerRecord = db.transaction((id: string, input: AutomationTriggerInput) => {
  updateTriggerRow.run(
    input.kind,
    input.name,
    input.actions[0]!.actionId,
    input.moduleId,
    input.enabled ? 1 : 0,
    JSON.stringify(input.config),
    JSON.stringify(input.conditions),
    input.globalCooldownMs,
    input.userCooldownMs,
    showInCommandsColumn(input),
    new Date().toISOString(),
    id,
  );
  saveTriggerActions(id, input.actions);
});

export function createAutomationTrigger(body: unknown): AutomationTrigger {
  const input = normalizeAutomationTriggerInput(body);
  const id = createTriggerRecord(input);
  const saved = getAutomationTrigger(id);
  if (!saved) throw new HttpRouteError(500, 'Trigger was not saved.');
  return saved;
}

export function updateAutomationTrigger(id: string, body: unknown): AutomationTrigger {
  if (!getTriggerRow.get(id)) throw new HttpRouteError(404, 'Trigger not found.');
  const input = normalizeAutomationTriggerInput(body);
  updateTriggerRecord(id, input);
  const saved = getAutomationTrigger(id);
  if (!saved) throw new HttpRouteError(500, 'Trigger was not saved.');
  return saved;
}

export function deleteAutomationTrigger(id: string): void {
  if (!getTriggerRow.get(id)) throw new HttpRouteError(404, 'Trigger not found.');
  deleteTriggerRow.run(id);
}

// --- Built-in dashboard slash commands ---------------------------------------

const insertSeedAction = db.prepare(`
  insert into actions (id, name, description, enabled, created_at, updated_at)
  values (?, ?, ?, 1, ?, ?)
`);
const insertSeedStep = db.prepare(`
  insert into action_steps (id, action_id, step_type, payload_json, delay_ms, enabled, position, created_at, updated_at)
  values (?, ?, ?, ?, 0, 1, 0, ?, ?)
`);
const actionNameTaken = db.prepare('select 1 as present from actions where name = ? collate nocase');

/** actions.name is unique; an operator may already own "Shoutout". Never fail the boot over it. */
function availableActionName(base: string): string {
  if (!actionNameTaken.get(base)) return base;
  for (let suffix = 2; suffix < 50; suffix += 1) {
    const candidate = `${base} (${suffix})`;
    if (!actionNameTaken.get(candidate)) return candidate;
  }
  return `${base} ${crypto.randomUUID().slice(0, 8)}`;
}

type SeedCommand = {
  name: string;
  description: string;
  command: string;
  aliases: string[];
  step: ActionStepInput;
};

/**
 * The four commands the dashboard chat bar used to parse by hand. They are seeded as
 * ordinary Action + trigger rows so the operator can edit or delete them like any other.
 *
 * `{arg1}` is the target, `{rest}` everything after it, `{rest2}` everything after the
 * second argument. Cooldowns are zero: an operator timing out two spammers in a row
 * must not be rate limited by their own tool.
 */
const SEED_COMMANDS: SeedCommand[] = [
  {
    name: 'Shoutout',
    description: 'Shout out a viewer from the dashboard chat bar.',
    command: '/shoutout',
    aliases: ['/so'],
    step: { type: 'twitch_shoutout', enabled: true, delayMs: 0, payload: { loginTemplate: '{arg1}' } },
  },
  {
    name: 'Whisper',
    description: 'Whisper a viewer. Usage: /whisper <user> <message>',
    command: '/whisper',
    aliases: ['/w'],
    step: {
      type: 'twitch_whisper',
      enabled: true,
      delayMs: 0,
      payload: { loginTemplate: '{arg1}', template: '{rest}' },
    },
  },
  {
    name: 'Timeout',
    description: 'Time a viewer out. Usage: /timeout <user> <seconds> [reason]',
    command: '/timeout',
    aliases: [],
    // The retired client parser guessed: if the second token was numeric it was the
    // duration, otherwise the whole remainder was the reason. Templates cannot express
    // that conditional, so the duration is now positional. A non-numeric or missing
    // {arg2} still lands the timeout at DEFAULT_TIMEOUT_SECONDS rather than failing.
    step: {
      type: 'twitch_timeout',
      enabled: true,
      delayMs: 0,
      payload: { loginTemplate: '{arg1}', secondsTemplate: '{arg2}', reasonTemplate: '{rest2}' },
    },
  },
  {
    name: 'Ban',
    description: 'Ban a viewer. Usage: /ban <user> [reason]',
    command: '/ban',
    aliases: [],
    step: {
      type: 'twitch_ban',
      enabled: true,
      delayMs: 0,
      payload: { loginTemplate: '{arg1}', reasonTemplate: '{rest}' },
    },
  },
];

/**
 * `/clear` hides the chat on stream without deleting it (the clear_overlay_chat step).
 * Seeded under its own runOnce key, after the four above: their key has already run on
 * existing installs, so adding this to SEED_COMMANDS would never reach them. It does
 * NOT clear Twitch chat; that would be a different step the operator adds on purpose.
 */
const SEED_CLEAR_COMMAND: SeedCommand = {
  name: 'Clear screen chat',
  description: 'Hide the chat on stream (overlays only). Nothing is deleted, and Twitch chat is untouched. Usage: /clear',
  command: '/clear',
  aliases: [],
  step: { type: 'clear_overlay_chat', enabled: true, delayMs: 0, payload: {} },
};

const selectSlashConfigs = db.prepare("select config_json as configJson from automation_triggers where kind = 'dashboard_slash'");

/** Whether any dashboard command (enabled or not) already answers to `word`. */
function slashWordTaken(word: string): boolean {
  return (selectSlashConfigs.all() as { configJson: string }[]).some(row => {
    try {
      const config = JSON.parse(row.configJson) as { command?: unknown; aliases?: unknown };
      return config.command === word || (Array.isArray(config.aliases) && config.aliases.includes(word));
    } catch {
      return false;
    }
  });
}

function insertSeedCommand(seed: SeedCommand, now: string): void {
  const actionId = crypto.randomUUID();
  insertSeedAction.run(actionId, availableActionName(seed.name), seed.description, now, now);
  insertSeedStep.run(crypto.randomUUID(), actionId, seed.step.type, JSON.stringify(seed.step.payload), now, now);
  const triggerId = crypto.randomUUID();
  insertTriggerRow.run(
    triggerId,
    'dashboard_slash',
    seed.name,
    actionId,
    null,
    1,
    JSON.stringify({ command: seed.command, aliases: seed.aliases }),
    JSON.stringify([]),
    0,
    0,
    1,
    now,
    now,
  );
  insertTriggerActionRow.run(triggerId, actionId, 0, 1);
}

/** Idempotent via runOnce: the operator's later edits and deletions are never undone. */
export function seedBuiltInSlashCommands(): void {
  runOnce('seed-builtin-dashboard-slash-commands', () => {
    const now = new Date().toISOString();
    for (const seed of SEED_COMMANDS) insertSeedCommand(seed, now);
  });
  runOnce('seed-builtin-dashboard-slash-clear', () => {
    // An operator who already made their own /clear keeps it; a second trigger on the
    // same word would only shadow one or the other.
    if (slashWordTaken(SEED_CLEAR_COMMAND.command)) return;
    insertSeedCommand(SEED_CLEAR_COMMAND, new Date().toISOString());
  });
}

// --- Built-in viewer !commands --------------------------------------------------

/**
 * `!commands`: tells the viewer who typed it which chat commands they can run, through
 * the {commands} token (commandList.ts). An ordinary Action + trigger, so the operator
 * can reword the reply, change the cooldowns or delete it like anything else.
 *
 * Its own cooldowns, unlike the slash commands' zero: viewers type this, and a room
 * all asking at once must not flood chat. Per viewer 30 s, across the channel 5 s.
 * The Action has no queue: defaultQueueIdForAction gives a send_chat-only Action none,
 * and the seed writes queue_id null directly, so the reply goes out at once.
 */
export const SEED_COMMANDS_LIST = {
  actionName: 'Command list',
  description: 'Tell a viewer which chat commands they can use. Usage: !commands',
  triggerName: 'Commands',
  command: '!commands',
  template: '@{actor} you can use: {commands}',
  globalCooldownMs: 5_000,
  userCooldownMs: 30_000,
} as const;

export const SEED_COMMANDS_LIST_MIGRATION = 'seed-builtin-viewer-commands-list';

const selectViewerCommandConfigs = db.prepare("select config_json as configJson from automation_triggers where kind = 'viewer_command'");

/** Whether any viewer command (enabled or not) already answers to `word`, as its command or an alias. */
function viewerCommandWordTaken(word: string): boolean {
  return (selectViewerCommandConfigs.all() as { configJson: string }[]).some(row => {
    try {
      const config = JSON.parse(row.configJson) as { command?: unknown; aliases?: unknown };
      return config.command === word || (Array.isArray(config.aliases) && config.aliases.includes(word));
    } catch {
      return false;
    }
  });
}

/**
 * `!tts <text>`: a broadcaster, mod or VIP has Narya say a line. It used to be a branch
 * in chat.ts plus a one-off queue producer (queuedSpeech.ts), with no run history, no
 * editing, and no place in `!commands`. Now it is an ordinary trigger and Action, so
 * there is exactly one path that speaks it.
 *
 * Cooldowns 0/0, as the built-in had none; the operator can add some. "Show in
 * !commands" stays on, so mods and VIPs see it and plain viewers (whom the roles refuse)
 * do not. The Action waits its turn in the TTS queue; if that queue was deleted, it has
 * none and speaks at once, as the built-in did.
 */
export const SEED_TTS_COMMAND = {
  actionName: 'Speak',
  description: 'Say a line out loud through the speech engine. Usage: !tts <text>',
  triggerName: 'TTS',
  command: '!tts',
  template: '{input}',
  roles: ['broadcaster', 'mod', 'vip'] as TriggerRole[],
} as const;

export const SEED_TTS_COMMAND_MIGRATION = 'seed-builtin-viewer-command-tts';

const queueExists = db.prepare('select 1 as present from queues where id = ?');
const insertSeedActionWithQueue = db.prepare(`
  insert into actions (id, name, description, enabled, queue_id, created_at, updated_at)
  values (?, ?, ?, 1, ?, ?, ?)
`);

function seedTtsCommand(): void {
  const seed = SEED_TTS_COMMAND;
  // A viewer command already on !tts (the operator's own, enabled or not) would speak
  // every line twice next to this one.
  if (viewerCommandWordTaken(seed.command)) return;
  const now = new Date().toISOString();
  const actionId = crypto.randomUUID();
  const queueId = queueExists.get(SEEDED_QUEUE_IDS.tts) ? SEEDED_QUEUE_IDS.tts : null;
  insertSeedActionWithQueue.run(actionId, availableActionName(seed.actionName), seed.description, queueId, now, now);
  const payload: TtsSpeakPayload = { template: seed.template };
  insertSeedStep.run(crypto.randomUUID(), actionId, 'tts_speak', JSON.stringify(payload), now, now);
  const triggerId = crypto.randomUUID();
  insertTriggerRow.run(
    triggerId,
    'viewer_command',
    seed.triggerName,
    actionId,
    null,
    1,
    JSON.stringify({ command: seed.command, aliases: [], roles: [...seed.roles] } satisfies ViewerCommandTriggerConfig),
    JSON.stringify([]),
    0,
    0,
    1,
    now,
    now,
  );
  insertTriggerActionRow.run(triggerId, actionId, 0, 1);
}

/**
 * Idempotent via runOnce, and each command is skipped when a trigger already answers to
 * its word: an operator who built their own keeps it, and a second trigger on the same
 * word would answer it twice. Runs after the playback queues are seeded (index.ts).
 */
export function seedBuiltInViewerCommands(): void {
  runOnce(SEED_TTS_COMMAND_MIGRATION, seedTtsCommand);
  runOnce(SEED_COMMANDS_LIST_MIGRATION, () => {
    const seed = SEED_COMMANDS_LIST;
    if (viewerCommandWordTaken(seed.command)) return;
    const now = new Date().toISOString();
    const actionId = crypto.randomUUID();
    insertSeedAction.run(actionId, availableActionName(seed.actionName), seed.description, now, now);
    const payload: SendChatPayload = { template: seed.template, sender: 'bot' };
    insertSeedStep.run(crypto.randomUUID(), actionId, 'send_chat', JSON.stringify(payload), now, now);
    const triggerId = crypto.randomUUID();
    insertTriggerRow.run(
      triggerId,
      'viewer_command',
      seed.triggerName,
      actionId,
      null,
      1,
      JSON.stringify({ command: seed.command, aliases: [], roles: [] } satisfies ViewerCommandTriggerConfig),
      JSON.stringify([]),
      seed.globalCooldownMs,
      seed.userCooldownMs,
      1,
      now,
      now,
    );
    insertTriggerActionRow.run(triggerId, actionId, 0, 1);
  });
}

// --- Routes ------------------------------------------------------------------

function runContext(body: unknown): TemplateContext {
  const value = asRecord(body);
  return asRecord(value.context ?? value) as TemplateContext;
}

function slashInput(body: unknown): string {
  const value = asRecord(body) as Partial<SlashCommandRequest>;
  return typeof value.input === 'string' ? value.input : '';
}

/**
 * Operator-only: requireDashboardToken already gates /api. /api/automation/slash in
 * particular must never be reachable from an overlay browser source — it can ban.
 */
export function registerAutomationTriggerRoutes(app: express.Express, dispatcher: TriggerDispatcher) {
  app.get('/api/automation/triggers', (_request, response) => {
    response.json(listAutomationTriggers());
  });

  app.post('/api/automation/triggers', handle((request, response) => {
    response.status(201).json(createAutomationTrigger(request.body));
  }));

  app.put('/api/automation/triggers/:id', handle<{ id: string }>((request, response) => {
    response.json(updateAutomationTrigger(request.params.id, request.body));
  }));

  app.delete('/api/automation/triggers/:id', handle<{ id: string }>((request, response) => {
    deleteAutomationTrigger(request.params.id);
    response.status(204).end();
  }));

  // `{ test: true }` is the Settings Test button: placeholder values and dry-run steps
  // (see runTriggerManually). Without it this is a real run — Quick actions use it.
  app.post('/api/automation/triggers/:id/run', handle<{ id: string }>(async (request, response) => {
    const test = asRecord(request.body).test === true;
    response.json(await dispatcher.runTriggerManually(request.params.id, test ? {} : runContext(request.body), { test }));
  }));

  // Why the trigger recently matched but didn't run (cooldown, condition, module,
  // role, no enabled action, a redelivery). In memory, newest first.
  app.get('/api/automation/triggers/:id/gates', handle<{ id: string }>((request, response) => {
    if (!getAutomationTrigger(request.params.id)) throw new HttpRouteError(404, 'Trigger not found.');
    const body: TriggerGatesResponse = { gates: dispatcher.recentGates(request.params.id) };
    response.json(body);
  }));

  // Always 200: an unknown command is a normal `ok: false` outcome, not an HTTP error,
  // and it is answered here rather than forwarded anywhere.
  app.post('/api/automation/slash', handle(async (request, response) => {
    response.json(await dispatcher.handleSlashCommand(slashInput(request.body)));
  }));
}
