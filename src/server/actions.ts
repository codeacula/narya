import type express from 'express';
import type {
  Action,
  ActionStep,
  ActionStepInput,
  ActionStepType,
  ActionUpsert,
  ChatSender,
  CounterAdjustMode,
  LlmExample,
  LlmResponsePayload,
  LlmSystemPromptMode,
  MediaSelection,
  TemplateContext,
  TextStyle,
} from '../shared/api';
import {
  MAX_LLM_CHAT_HISTORY_LINES,
  MAX_LLM_EXAMPLE_LENGTH,
  MAX_LLM_EXAMPLES,
  MAX_LLM_GATE_TAGS,
  MAX_LLM_INTERACTION_HISTORY,
  MAX_LLM_SYSTEM_PROMPT_LENGTH,
  MAX_TIMEOUT_SECONDS,
} from '../shared/api';
import { buildTestContext } from '../shared/testRun';
import { normalizeProfileTag } from '../shared/viewerTags';
import type { ActionExecutor } from './actionExecutor';
import { getResolvedTestValues } from './testValues';
import { parseCounterAmount } from './counters';
import { db, isUniqueConstraintError } from './db';
import { handle, HttpRouteError } from './http';
import { clamp } from './numeric';
import { defaultQueueIdForAction, queueStore } from './queues';

const MAX_STEPS = 20;
const MAX_NAME_LENGTH = 120;
const MAX_DESCRIPTION_LENGTH = 500;
const MAX_TEMPLATE_LENGTH = 500;
const MAX_DELAY_MS = 600_000;
const MIN_TEXT_DURATION_MS = 1000;
const MAX_TEXT_DURATION_MS = 60_000;
const MAX_ASSETS_PER_STEP = 25;

// Exported for testRun.test.ts, which fails when a step type here has no test-run class.
export const STEP_TYPES = new Set<ActionStepType>([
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
]);
const COUNTER_MODES = new Set<CounterAdjustMode>(['add', 'set']);
const LLM_MODES = new Set<LlmSystemPromptMode>(['enhance', 'override']);

/**
 * rowToStep blind-casts parsed payload JSON to the step union, so a stored row that
 * predates a field yields `undefined` while the type claims otherwise. Filling the
 * gaps HERE keeps the union honest and puts the defaults in one place instead of
 * scattering `?? false` through the executor.
 */
export function withLlmPayloadDefaults(payload: unknown): LlmResponsePayload {
  const value = (payload ?? {}) as Partial<LlmResponsePayload>;
  const mode = typeof value.systemPromptMode === 'string' && LLM_MODES.has(value.systemPromptMode as LlmSystemPromptMode)
    ? value.systemPromptMode as LlmSystemPromptMode
    : 'enhance';
  const count = (raw: unknown): number =>
    typeof raw === 'number' && Number.isFinite(raw) ? Math.max(0, Math.round(raw)) : 0;
  const strings = (raw: unknown): string[] =>
    Array.isArray(raw) ? raw.filter((item): item is string => typeof item === 'string') : [];

  return {
    template: typeof value.template === 'string' ? value.template : '',
    systemPrompt: typeof value.systemPrompt === 'string' ? value.systemPrompt : '',
    systemPromptMode: mode,
    chatHistoryLines: count(value.chatHistoryLines),
    interactionHistory: count(value.interactionHistory),
    examples: Array.isArray(value.examples)
      ? value.examples.filter((item): item is LlmExample =>
          Boolean(item) && typeof (item as LlmExample).input === 'string' && typeof (item as LlmExample).output === 'string')
      : [],
    allowTags: strings(value.allowTags),
    denyTags: strings(value.denyTags),
    allowDecline: value.allowDecline === true,
    // TRUE, not false: preserves the retired formatPonderReply's always-mention behavior.
    mention: value.mention !== false,
  };
}
const TEXT_STYLES = new Set<TextStyle>(['banner', 'toast', 'centered']);
const MEDIA_SELECTIONS = new Set<MediaSelection>(['first', 'random']);
const CHAT_SENDERS = new Set<ChatSender>(['user', 'bot']);

type ActionRow = {
  id: string;
  name: string;
  description: string;
  enabled: number;
  quickDisable: number;
  queueId: string | null;
  createdAt: string;
  updatedAt: string;
};

type StepRow = {
  id: string;
  stepType: string;
  payloadJson: string;
  delayMs: number;
  enabled: number;
  position: number;
};

const listActionRows = db.prepare(`
  select id, name, description, enabled, quick_disable as quickDisable, queue_id as queueId, created_at as createdAt, updated_at as updatedAt
  from actions
  order by name collate nocase
`);

const getActionRow = db.prepare(`
  select id, name, description, enabled, quick_disable as quickDisable, queue_id as queueId, created_at as createdAt, updated_at as updatedAt
  from actions
  where id = ?
`);

const listStepRows = db.prepare(`
  select
    id,
    step_type as stepType,
    payload_json as payloadJson,
    delay_ms as delayMs,
    enabled,
    position
  from action_steps
  where action_id = ?
  order by position asc
`);

const insertActionRow = db.prepare(`
  insert into actions (id, name, description, enabled, quick_disable, queue_id, created_at, updated_at)
  values (?, ?, ?, ?, ?, ?, ?, ?)
`);

const updateActionRow = db.prepare(`
  update actions
  set name = ?, description = ?, enabled = ?, quick_disable = ?, queue_id = ?, updated_at = ?
  where id = ?
`);

const deleteActionRow = db.prepare('delete from actions where id = ?');
const deleteStepsForAction = db.prepare('delete from action_steps where action_id = ?');

/**
 * Every way a trigger can point at an Action: the join table (the source of truth
 * for its ordered list), the legacy action_id column that still tracks actions[0],
 * and a per-viewer override that substitutes this Action for one login. All three
 * columns cascade on delete, so any one of them left unchecked silently destroys
 * the trigger row when the Action goes.
 */
const selectTriggersReferencingAction = db.prepare(`
  select distinct name
  from automation_triggers
  where action_id = ?1
     or id in (select trigger_id from automation_trigger_actions where action_id = ?1)
     or id in (select trigger_id from trigger_overrides where action_id = ?1)
  order by name collate nocase
`);

const insertStepRow = db.prepare(`
  insert into action_steps
    (id, action_id, step_type, payload_json, delay_ms, enabled, position, created_at, updated_at)
  values (?, ?, ?, ?, ?, ?, ?, ?, ?)
`);

function requireTemplate(value: unknown, message: string): string {
  const template = typeof value === 'string' ? value.trim() : '';
  if (!template) throw new HttpRouteError(400, message);
  if (template.length > MAX_TEMPLATE_LENGTH) {
    throw new HttpRouteError(400, 'Templates must be 500 characters or fewer.');
  }
  return template;
}

function optionalTemplate(value: unknown): string {
  const template = typeof value === 'string' ? value.trim() : '';
  return template.slice(0, MAX_TEMPLATE_LENGTH);
}

function requireLoginTemplate(value: unknown, label: string): string {
  const template = typeof value === 'string' ? value.trim() : '';
  if (!template) throw new HttpRouteError(400, `${label} steps need a target login.`);
  if (template.length > MAX_TEMPLATE_LENGTH) {
    throw new HttpRouteError(400, 'Templates must be 500 characters or fewer.');
  }
  return template;
}

function normalizeStepPayload(type: ActionStepType, payload: unknown): ActionStepInput['payload'] {
  const value = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>;

  switch (type) {
    case 'show_text': {
      const template = requireTemplate(value.template, 'Text steps need a template.');
      const style = typeof value.style === 'string' ? value.style : '';
      if (!TEXT_STYLES.has(style as TextStyle)) {
        throw new HttpRouteError(400, `Unsupported text style: ${style || 'unknown'}.`);
      }
      const rawDuration = typeof value.durationMs === 'number' && Number.isFinite(value.durationMs)
        ? value.durationMs
        : MIN_TEXT_DURATION_MS;
      const durationMs = clamp(Math.round(rawDuration), MIN_TEXT_DURATION_MS, MAX_TEXT_DURATION_MS);
      const tone = typeof value.tone === 'string' && value.tone.trim() ? value.tone.trim().slice(0, 24) : undefined;
      return { template, durationMs, style: style as TextStyle, ...(tone ? { tone } : {}) };
    }

    case 'play_media': {
      const rawIds = Array.isArray(value.assetIds) ? value.assetIds : [];
      const assetIds = rawIds
        .filter((id): id is string => typeof id === 'string')
        .map(id => id.trim())
        .filter(Boolean);
      if (assetIds.length === 0) throw new HttpRouteError(400, 'Media steps need at least one asset.');
      if (assetIds.length > MAX_ASSETS_PER_STEP) {
        throw new HttpRouteError(400, `Media steps can reference at most ${MAX_ASSETS_PER_STEP} assets.`);
      }
      const selection = typeof value.selection === 'string' ? value.selection : '';
      if (!MEDIA_SELECTIONS.has(selection as MediaSelection)) {
        throw new HttpRouteError(400, `Unsupported media selection: ${selection || 'unknown'}.`);
      }
      // An absent volume means "use the asset's own volume", which is not the same
      // as an explicit 0, so it stays absent rather than defaulting.
      if (typeof value.volume !== 'number' || !Number.isFinite(value.volume)) {
        return { assetIds, selection: selection as MediaSelection };
      }
      return { assetIds, selection: selection as MediaSelection, volume: clamp(value.volume, 0, 1) };
    }

    case 'tts_speak':
      return { template: requireTemplate(value.template, 'TTS steps need a template.') };

    case 'send_chat': {
      const template = requireTemplate(value.template, 'Chat steps need a message.');
      const sender = typeof value.sender === 'string' ? value.sender : '';
      if (!CHAT_SENDERS.has(sender as ChatSender)) {
        throw new HttpRouteError(400, `Unsupported chat sender: ${sender || 'unknown'}.`);
      }
      return { template, sender: sender as ChatSender };
    }

    case 'llm_response': {
      const template = requireTemplate(value.template, 'LLM steps need a prompt.');
      const filled = withLlmPayloadDefaults({ ...value, template });

      if (filled.systemPrompt.length > MAX_LLM_SYSTEM_PROMPT_LENGTH) {
        throw new HttpRouteError(400, `LLM system prompts must be ${MAX_LLM_SYSTEM_PROMPT_LENGTH} characters or fewer.`);
      }
      if (filled.chatHistoryLines > MAX_LLM_CHAT_HISTORY_LINES) {
        throw new HttpRouteError(400, `LLM steps can include at most ${MAX_LLM_CHAT_HISTORY_LINES} chat lines.`);
      }
      if (filled.interactionHistory > MAX_LLM_INTERACTION_HISTORY) {
        throw new HttpRouteError(400, `LLM steps can replay at most ${MAX_LLM_INTERACTION_HISTORY} prior interactions.`);
      }
      if (filled.examples.length > MAX_LLM_EXAMPLES) {
        throw new HttpRouteError(400, `LLM steps can carry at most ${MAX_LLM_EXAMPLES} examples.`);
      }
      if (filled.examples.some(pair => pair.input.length > MAX_LLM_EXAMPLE_LENGTH || pair.output.length > MAX_LLM_EXAMPLE_LENGTH)) {
        throw new HttpRouteError(400, `LLM example text must be ${MAX_LLM_EXAMPLE_LENGTH} characters or fewer.`);
      }

      const gateTags = (tags: string[]): string[] => {
        const cleaned = tags.map(normalizeProfileTag).filter(Boolean);
        if (cleaned.length > MAX_LLM_GATE_TAGS) {
          throw new HttpRouteError(400, `LLM tag lists can hold at most ${MAX_LLM_GATE_TAGS} tags.`);
        }
        return cleaned;
      };

      return {
        ...filled,
        allowTags: gateTags(filled.allowTags),
        denyTags: gateTags(filled.denyTags),
      };
    }

    case 'obs_scene': {
      const sceneName = typeof value.sceneName === 'string' ? value.sceneName.trim() : '';
      if (!sceneName) throw new HttpRouteError(400, 'OBS scene steps need a scene name.');
      if (sceneName.length > 160) throw new HttpRouteError(400, 'OBS scene names must be 160 characters or fewer.');
      return { sceneName };
    }

    case 'obs_transition':
      return {};

    case 'twitch_shoutout':
      return { loginTemplate: requireLoginTemplate(value.loginTemplate, 'Shoutout') };

    case 'twitch_whisper':
      return {
        loginTemplate: requireLoginTemplate(value.loginTemplate, 'Whisper'),
        template: requireTemplate(value.template, 'Whisper steps need a message.'),
      };

    case 'twitch_timeout': {
      const loginTemplate = requireLoginTemplate(value.loginTemplate, 'Timeout');
      // A template, so `/timeout bob 300 spam` can bind the duration per invocation.
      // A literal duration ("600") still validates here; anything templated can only
      // be range-checked at render time, in the executor.
      const secondsTemplate = typeof value.secondsTemplate === 'string' ? value.secondsTemplate.trim() : '';
      if (!secondsTemplate) throw new HttpRouteError(400, 'Timeout steps need a duration.');
      if (!/\{/.test(secondsTemplate)) {
        const literal = Number(secondsTemplate);
        if (!Number.isFinite(literal) || literal < 1 || literal > MAX_TIMEOUT_SECONDS) {
          throw new HttpRouteError(400, 'Timeout duration must be between 1 second and 14 days.');
        }
      }
      return { loginTemplate, secondsTemplate, reasonTemplate: optionalTemplate(value.reasonTemplate) };
    }

    case 'twitch_ban':
      return {
        loginTemplate: requireLoginTemplate(value.loginTemplate, 'Ban'),
        reasonTemplate: optionalTemplate(value.reasonTemplate),
      };

    case 'set_wind_down':
      return { active: value.active === true };

    case 'set_pinned_topic':
      return { template: requireTemplate(value.template, 'Pinned topic steps need a template.') };

    case 'clear_pinned_card':
    case 'clear_overlay_chat':
    case 'twitch_clear_chat':
      return {};

    case 'adjust_counter': {
      const counterId = typeof value.counterId === 'string' ? value.counterId.trim() : '';
      if (!counterId) throw new HttpRouteError(400, 'Counter steps need a counter.');

      const mode = typeof value.mode === 'string' ? value.mode : '';
      if (!COUNTER_MODES.has(mode as CounterAdjustMode)) {
        throw new HttpRouteError(400, `Unsupported counter mode: ${mode || 'unknown'}.`);
      }

      // A template, so `!death 3` can bind the amount per invocation. A literal is
      // range-checked here; anything templated can only be checked at render time,
      // in the executor — which skips rather than guessing a number to write.
      const amountTemplate = typeof value.amountTemplate === 'string' ? value.amountTemplate.trim() : '';
      if (!amountTemplate) throw new HttpRouteError(400, 'Counter steps need an amount.');
      if (!/\{/.test(amountTemplate) && parseCounterAmount(amountTemplate) === null) {
        throw new HttpRouteError(400, 'Counter amount must be a whole number.');
      }
      return { counterId, mode: mode as CounterAdjustMode, amountTemplate };
    }
    case 'quote_add':
      return {
        textTemplate: requireTemplate(value.textTemplate, 'Quote steps need the text to save.'),
        slugTemplate: optionalTemplate(value.slugTemplate),
        replyTemplate: optionalTemplate(value.replyTemplate),
      };

    case 'quote_show':
      return {
        // Deliberately optional: a template that renders empty means "any quote", which
        // is what makes a bare `!quote` pick a random one.
        queryTemplate: optionalTemplate(value.queryTemplate),
        messageTemplate: requireTemplate(value.messageTemplate, 'Quote steps need a message to announce.'),
      };
  }
}

/** Test seam: normalizeStepPayload is module-private but its limits need direct cover. */
export const normalizeStepPayloadForTest = normalizeStepPayload;

function normalizeSteps(value: unknown): ActionStepInput[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new HttpRouteError(400, 'At least one step is required.');
  }
  if (value.length > MAX_STEPS) {
    throw new HttpRouteError(400, `Actions can have at most ${MAX_STEPS} steps.`);
  }

  return value.map((item) => {
    const raw = (item && typeof item === 'object' ? item : {}) as Partial<ActionStepInput> & { delayMs?: unknown };
    const type = typeof raw.type === 'string' ? raw.type : '';
    if (!STEP_TYPES.has(type as ActionStepType)) {
      throw new HttpRouteError(400, `Unsupported action step: ${type || 'unknown'}.`);
    }
    const stepType = type as ActionStepType;

    const rawDelay = typeof raw.delayMs === 'number' && Number.isFinite(raw.delayMs) ? raw.delayMs : 0;
    const delayMs = Math.round(rawDelay);
    if (delayMs < 0 || delayMs > MAX_DELAY_MS) {
      throw new HttpRouteError(400, `Step delay must be between 0 and ${MAX_DELAY_MS} ms.`);
    }

    return {
      type: stepType,
      enabled: typeof raw.enabled === 'boolean' ? raw.enabled : true,
      delayMs,
      payload: normalizeStepPayload(stepType, raw.payload),
    } as ActionStepInput;
  });
}

/**
 * `queueId`: absent stays absent (create picks the default, update keeps the current
 * queue), null is "no queue", and a string must name a queue that exists.
 */
function normalizeQueueId(value: unknown): { queueId?: string | null } {
  if (value === undefined) return {};
  if (value === null) return { queueId: null };
  if (typeof value !== 'string') throw new HttpRouteError(400, 'queueId must be a queue id or null.');
  const queueId = value.trim();
  if (!queueId || !queueStore.get(queueId)) throw new HttpRouteError(400, `Unknown queue: ${queueId || '(empty)'}.`);
  return { queueId };
}

export function normalizeActionUpsert(body: unknown): ActionUpsert {
  const value = (body && typeof body === 'object' ? body : {}) as Partial<ActionUpsert>;

  const name = typeof value.name === 'string' ? value.name.trim() : '';
  if (!name) throw new HttpRouteError(400, 'Action name is required.');
  if (name.length > MAX_NAME_LENGTH) {
    throw new HttpRouteError(400, `Action names must be ${MAX_NAME_LENGTH} characters or fewer.`);
  }

  const description = typeof value.description === 'string'
    ? value.description.trim().slice(0, MAX_DESCRIPTION_LENGTH)
    : '';

  return {
    name,
    description,
    enabled: typeof value.enabled === 'boolean' ? value.enabled : true,
    quickDisable: typeof value.quickDisable === 'boolean' ? value.quickDisable : false,
    ...normalizeQueueId(value.queueId),
    steps: normalizeSteps(value.steps),
  };
}

function saveSteps(actionId: string, steps: ActionStepInput[], now: string) {
  deleteStepsForAction.run(actionId);
  steps.forEach((step, index) => {
    insertStepRow.run(
      crypto.randomUUID(),
      actionId,
      step.type,
      JSON.stringify(step.payload),
      step.delayMs,
      step.enabled ? 1 : 0,
      index,
      now,
      now,
    );
  });
}

const createActionRecord = db.transaction((settings: ActionUpsert) => {
  const now = new Date().toISOString();
  const id = crypto.randomUUID();
  // No queue named: the same default the migration gave existing Actions, so a new
  // "Play: X" lands in Media and a new alert in Alerts.
  const queueId = settings.queueId !== undefined
    ? settings.queueId
    : defaultQueueIdForAction(settings.steps, settings.quickDisable);
  insertActionRow.run(id, settings.name, settings.description, settings.enabled ? 1 : 0, settings.quickDisable ? 1 : 0, queueId, now, now);
  saveSteps(id, settings.steps, now);
  return id;
});

const updateActionRecord = db.transaction((id: string, settings: ActionUpsert, currentQueueId: string | null) => {
  const now = new Date().toISOString();
  // Absent = keep: an editor that does not send the field must not clear it on save.
  const queueId = settings.queueId !== undefined ? settings.queueId : currentQueueId;
  updateActionRow.run(settings.name, settings.description, settings.enabled ? 1 : 0, settings.quickDisable ? 1 : 0, queueId, now, id);
  saveSteps(id, settings.steps, now);
});

function rowToStep(row: StepRow): ActionStep {
  // payload_json is written only by saveSteps, after normalizeStepPayload validated
  // it against the row's step_type, so the union stays sound on the way back out.
  let payload: unknown = {};
  try {
    payload = JSON.parse(row.payloadJson);
  } catch (error) {
    console.error(`Actions: step ${row.id} has unreadable payload JSON:`, error);
  }

  // llm_response rows predate every field but `template`; fill them here so the
  // union the executor receives is complete.
  if (row.stepType === 'llm_response') payload = withLlmPayloadDefaults(payload);

  return {
    id: row.id,
    position: row.position,
    enabled: row.enabled === 1,
    delayMs: row.delayMs,
    type: row.stepType as ActionStepType,
    payload,
  } as ActionStep;
}

function rowToAction(row: ActionRow): Action {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    enabled: row.enabled === 1,
    quickDisable: row.quickDisable === 1,
    queueId: row.queueId ?? null,
    steps: (listStepRows.all(row.id) as StepRow[]).map(rowToStep),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function listActions(): Action[] {
  return (listActionRows.all() as ActionRow[]).map(rowToAction);
}

export function getActionById(id: string): Action | null {
  const row = getActionRow.get(id) as ActionRow | null;
  return row ? rowToAction(row) : null;
}

export function createAction(body: unknown): Action {
  const settings = normalizeActionUpsert(body);
  let id: string;
  try {
    id = createActionRecord(settings);
  } catch (error) {
    if (isUniqueConstraintError(error)) throw new HttpRouteError(409, `An action named "${settings.name}" already exists.`);
    throw error;
  }
  const saved = getActionById(id);
  if (!saved) throw new HttpRouteError(500, 'Action was not saved.');
  return saved;
}

export function updateAction(id: string, body: unknown): Action {
  const current = getActionRow.get(id) as ActionRow | null;
  if (!current) throw new HttpRouteError(404, 'Action not found.');
  const settings = normalizeActionUpsert(body);
  try {
    updateActionRecord(id, settings, current.queueId ?? null);
  } catch (error) {
    if (isUniqueConstraintError(error)) throw new HttpRouteError(409, `An action named "${settings.name}" already exists.`);
    throw error;
  }
  const saved = getActionById(id);
  if (!saved) throw new HttpRouteError(500, 'Action was not saved.');
  return saved;
}

/**
 * Deleting an Action a trigger still runs would cascade the trigger away with it,
 * and cascade again into that trigger's per-viewer overrides. The operator picked an
 * Action out of a list; nothing on screen said a trigger would go too. So a referenced
 * Action is refused, the same way a referenced media asset is (mediaAssets.ts).
 */
export function deleteAction(id: string) {
  if (!getActionRow.get(id)) throw new HttpRouteError(404, 'Action not found.');
  const names = (selectTriggersReferencingAction.all(id) as Array<{ name: string }>).map(row => row.name);
  if (names.length > 0) {
    const listed = names.slice(0, 3).map(name => `"${name}"`).join(', ');
    const rest = names.length > 3 ? ` and ${names.length - 3} more` : '';
    throw new HttpRouteError(409, `This Action is used by a trigger (${listed}${rest}). Remove it from the trigger before deleting it.`);
  }
  deleteActionRow.run(id);
}

function normalizeRunContext(body: unknown): TemplateContext {
  const value = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const context = (value.context && typeof value.context === 'object' ? value.context : value) as TemplateContext;
  return context;
}

/**
 * Every route here is operator-only: requireDashboardToken already gates /api, and
 * the manual-run route must never be reachable from an overlay browser source.
 */
export function registerActionRoutes(app: express.Express, executor: ActionExecutor) {
  app.get('/api/actions', (_request, response) => {
    response.json(listActions());
  });

  app.post('/api/actions', handle((request, response) => {
    response.status(201).json(createAction(request.body));
  }));

  app.put('/api/actions/:id', handle<{ id: string }>((request, response) => {
    response.json(updateAction(request.params.id, request.body));
  }));

  app.delete('/api/actions/:id', handle<{ id: string }>((request, response) => {
    deleteAction(request.params.id);
    response.status(204).end();
  }));

  app.post('/api/actions/:id/run', handle<{ id: string }>(async (request, response) => {
    const id = request.params.id;
    if (!getActionRow.get(id)) throw new HttpRouteError(404, 'Action not found.');
    // `{ test: true }` is the Settings Test button: a bare Action may be bound to any
    // trigger, so it gets the generic placeholder context, and only overlay steps
    // run for real (see src/shared/testRun.ts).
    const body = request.body && typeof request.body === 'object' ? request.body as Record<string, unknown> : {};
    if (body.test === true) {
      const testContext = buildTestContext(null, getResolvedTestValues());
      const result = await executor.runAction(id, testContext, { test: true });
      response.json({ ...result, testContext });
      return;
    }
    response.json(await executor.runAction(id, normalizeRunContext(request.body), {
      source: 'Manual run',
      trigger: { name: 'Manual run', kind: 'manual' },
    }));
  }));
}
