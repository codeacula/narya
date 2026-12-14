import type {
  ActionRunResult,
  ActionRunStatus,
  ActionStepType,
  AlertEventKind,
  AutomationRunStatus,
  AutomationTrigger,
  ChatMessage,
  ChatPhraseTriggerConfig,
  Counter,
  CounterAdjustMode,
  PlaybackQueueOutcome,
  SlashCommandResponse,
  TemplateContext,
  TriggerGate,
  TriggerGateReason,
  TriggerRole,
  TriggerRunResult,
  ViewerCommandTriggerConfig,
} from '../shared/api';
import { getRoleFromBadges, getViewerRolesFromBadges } from '../shared/roles';
import { getAutomationTrigger, listEnabledTriggersOfKind } from './automationTriggers';
import { evaluateConditions, roleAllowlistAdmits } from './triggerConditions';
import { resolveOverrideActionId } from './triggerOverrides';
import {
  adjustCounterByKey as adjustCounterByKeyRow,
  findCounterByKey as findCounterByKeyRow,
  normalizeCounterKey,
  parseCounterAmount,
} from './counters';
import { db, isUniqueConstraintError } from './db';
import { HttpRouteError } from './http';
import { getViewerTags } from './viewerIdentity';
import type { RunActionOptions } from './actionExecutor';
import { buildTestContext, isTestSkipDetail, type TestValues } from '../shared/testRun';
import { getResolvedTestValues } from './testValues';
import { enforcedCooldowns } from '../shared/triggerCooldowns';
import {
  openRedemption,
  partEndForOutcome,
  partEndForRun,
  type RedemptionPart,
  type RedemptionPort,
  type RedemptionTicket,
} from './redemptionStatus';

/**
 * The safe subset an inbound external event (a Redis trigger) is allowed to run:
 * only steps that produce local, non-destructive output. Moderation, shoutouts,
 * whispers, OBS, wind-down, quote mutation, and LLM calls are deliberately excluded,
 * so an Action bound to an external trigger can never reach them even if the operator
 * adds one later. This is an ALLOWLIST — any future step type is blocked until added here.
 */
export const REDIS_SAFE_STEP_TYPES: ReadonlySet<ActionStepType> = new Set([
  'show_text',
  'play_media',
  'tts_speak',
  'adjust_counter',
  'send_chat',
]);

export type TriggerDispatcherDeps = {
  runAction: (actionId: string, context: TemplateContext, options?: RunActionOptions) => Promise<ActionRunResult>;
  /** The operator's test-run placeholders (built-ins + overrides). Seam for tests. */
  loadTestValues?: () => TestValues;
  /** A module's display name, so a lifecycle trigger's test renders the real {module}. */
  getModuleName?: (moduleId: string) => string | null;
  /** Id of the module matching the live Twitch category, or null when none matches. */
  getActiveModuleId: () => string | null;
  /** Login of Narya's own bot identity, for loop prevention. */
  getBotLogin: () => string | null;
  now?: () => Date;
  /** Counters port, for the reserved /counter built-in. Seams for tests. */
  findCounterByKey?: (key: string) => Counter | null;
  adjustCounterByKey?: (key: string, mode: CounterAdjustMode, amount: number) => Counter | null;
  /**
   * Marks Narya's channel-point redemptions FULFILLED or CANCELED by how their run ended
   * (redemptionStatus.ts). Absent = no status is ever changed (the dispatcher's tests).
   */
  redemptions?: RedemptionPort;
};

/** One Twitch alert-shaped event. `eventId` is the EventSub message id — the dedupe key. */
export type TwitchEventSignal = {
  kind: AlertEventKind;
  eventId: string | null;
  actor: string;
  login?: string | null;
  /** Bits cheered, raid viewers, or gift count. */
  amount?: number;
  tier?: string;
  months?: number;
};

export type RewardRedemptionSignal = {
  eventId: string | null;
  rewardId: string;
  rewardTitle: string;
  actor: string;
  login?: string | null;
  userInput?: string;
  /** Twitch's redemption id (EventSub `event.id`): carried onto the run and queue item. */
  redemptionId?: string | null;
  /** EventSub `event.status`: `unfulfilled`, or `fulfilled` for a reward that skips the queue. */
  redemptionStatus?: string | null;
};

/**
 * One inbound event from an external app's Redis stream. `eventId` is the caller's
 * dedupe key (typically `${appId}:${appSuppliedId}`) — combined with the existing
 * per-trigger claim key `${trigger.id}:${eventId}`, a redelivery cannot fire twice.
 */
export type RedisEventSignal = {
  appId: string;
  eventName: string;
  eventId: string | null;
  actor?: string;
  login?: string | null;
  data: Record<string, unknown>;
};

export type ModuleLifecyclePhase = 'activate' | 'deactivate';

export type TriggerRunSummary = {
  triggerId: string;
  status: ActionRunStatus;
  actions: ActionRunResult[];
};

export type TriggerDispatcher = {
  handleChatMessage(message: ChatMessage): Promise<TriggerRunSummary[]>;
  handleTwitchEvent(signal: TwitchEventSignal): Promise<TriggerRunSummary[]>;
  handleRewardRedemption(signal: RewardRedemptionSignal): Promise<TriggerRunSummary[]>;
  handleRedisEvent(signal: RedisEventSignal): Promise<TriggerRunSummary[]>;
  handleSlashCommand(input: string): Promise<SlashCommandResponse>;
  handleModuleLifecycle(
    phase: ModuleLifecyclePhase,
    moduleId: string,
    moduleName?: string,
  ): Promise<TriggerRunSummary[]>;
  runTriggerManually(triggerId: string, context?: TemplateContext, options?: ManualRunOptions): Promise<TriggerRunResult>;
  /** Why the trigger recently matched but didn't run, newest first. In memory only. */
  recentGates(triggerId: string): TriggerGate[];
};

/**
 * `test` is a Settings "Test" press: the context is built from the test-value
 * placeholders for the trigger's kind (any passed context is ignored), only overlay
 * steps run for real, and no automation_runs row is written — so a test neither
 * shows up as a real invocation nor puts the real trigger on cooldown.
 */
export type ManualRunOptions = { test?: boolean };

const MAX_DETAIL_LENGTH = 500;

/**
 * How many "didn't run" reasons each trigger keeps. In memory, like queue history: it
 * answers "why didn't that play just now?", and a restart forgetting it is fine.
 */
export const GATE_HISTORY_PER_TRIGGER = 20;

/** "12 s" under two minutes, else whole minutes; rounded up so it never says "0 s left". */
export function formatRemaining(ms: number): string {
  const seconds = Math.max(1, Math.ceil(ms / 1000));
  if (seconds < 120) return `${seconds} s`;
  return `${Math.ceil(seconds / 60)} min`;
}

const insertRun = db.prepare(`
  insert into automation_runs (id, trigger_id, dedupe_key, actor_login, status, detail, ran_at, redemption_id)
  values (?, ?, ?, ?, ?, ?, ?, ?)
`);
const finishRun = db.prepare('update automation_runs set status = ?, detail = ?, queue_item_ids = ? where id = ?');
const lastRunAt = db.prepare('select ran_at as ranAt from automation_runs where trigger_id = ? order by ran_at desc limit 1');
const lastUserRunAt = db.prepare(`
  select ran_at as ranAt from automation_runs
  where trigger_id = ? and actor_login = ?
  order by ran_at desc limit 1
`);

/**
 * The run row is inserted BEFORE the Action executes: the partial unique index on
 * dedupe_key is what makes a redelivered event a no-op, and only an insert can win
 * that race (a check-then-insert cannot). The provisional status is therefore
 * `failed` — if the process dies mid-invocation the log keeps the truthful record
 * that the run never completed, rather than claiming it succeeded.
 */
const PROVISIONAL_STATUS: ActionRunStatus = 'failed';
const PROVISIONAL_DETAIL = 'Invocation did not complete.';

/**
 * automation_runs is both the invocation log and the dedupe table, so it grows on
 * every chat message that matches a trigger — unbounded, it would outgrow the rest
 * of the database on a busy stream.
 *
 * The retention window is what bounds it. It must comfortably exceed both the
 * longest configurable cooldown (cooldowns are computed from this table, so pruning
 * a row inside its window would silently re-arm a trigger) and any realistic
 * EventSub redelivery gap (pruning a dedupe key lets a redelivery fire twice).
 * Twitch redelivers within minutes; a week is generous for both.
 */
const RUN_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const deleteOldRuns = db.prepare('delete from automation_runs where ran_at < ?');

export function pruneAutomationRuns(now: Date = new Date()): number {
  const cutoff = new Date(now.getTime() - RUN_RETENTION_MS).toISOString();
  return (deleteOldRuns.run(cutoff) as { changes: number }).changes;
}

function isUniqueViolation(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const code = (error as { code?: string }).code ?? '';
  return code.startsWith('SQLITE_CONSTRAINT') || isUniqueConstraintError(error);
}

function errorText(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return String(error);
}

function detailOf(result: ActionRunResult): string {
  const problems = result.steps
    .filter(step => step.status !== 'succeeded' && step.detail)
    .map(step => step.detail)
    .join('; ');
  return problems.slice(0, MAX_DETAIL_LENGTH);
}

/**
 * The trigger-level roll-up across its N action runs — the SAME 4-way logic
 * actionExecutor.rollUp applies across a single Action's steps. A skipped run
 * broadcast nothing, so it does not count against the others; an all-skipped
 * fan-out is itself skipped.
 */
function rollUpActions(results: ActionRunResult[]): ActionRunStatus {
  const ran = results.filter(result => result.status !== 'skipped');
  if (ran.length === 0) return 'skipped';
  if (ran.every(result => result.status === 'succeeded')) return 'succeeded';
  if (ran.every(result => result.status === 'failed')) return 'failed';
  return 'partial';
}

/** Joins each run's own problem detail — the multi-action analogue of detailOf. */
function summarizeResults(results: ActionRunResult[]): string {
  return results.map(detailOf).filter(Boolean).join('; ').slice(0, MAX_DETAIL_LENGTH);
}

/** What succeeded steps reported (most report nothing), for a slash command's reply. */
function successDetails(results: ActionRunResult[]): string {
  return results
    .flatMap(result => result.steps)
    .filter(step => step.status === 'succeeded' && step.detail)
    .map(step => step.detail)
    .join(' ')
    .slice(0, MAX_DETAIL_LENGTH);
}

function tokenize(text: string): string[] {
  return text.split(/\s+/).filter(Boolean);
}

/**
 * One Action of a run, as the run row tracks it: its result once runAction returns, and,
 * for a queued one, its item (the latest id after a Stop all requeue) and how that item
 * left its queue once it has. The item can settle before runAction's caller has the
 * other Actions' results (a quick alert beside a slow LLM reply), so the slot holds the
 * outcome until the row is written.
 */
type RunSlot = {
  result: ActionRunResult | null;
  itemId: string | null;
  outcome: PlaybackQueueOutcome | null;
  error: string | null;
};

const OUTCOME_WORDS: Record<PlaybackQueueOutcome, string> = {
  played: 'played',
  timed_out: 'timed out (no overlay reported it)',
  skipped: 'skipped',
  removed: 'removed from its queue',
  cleared: 'cleared from its queue',
  stopped: 'dropped with its deleted queue',
  failed: 'failed',
  partial: 'partly played',
  dropped: 'dropped',
};

function queuedSlots(slots: readonly RunSlot[]): RunSlot[] {
  return slots.filter(slot => slot.result?.queued);
}

/**
 * The run row's status (AutomationRunStatus): the Actions' roll-up when none queued;
 * `queued` while an item still waits or plays; then how the item(s) left. A queued
 * outcome beside Actions that ran at once and succeeded (or skipped) is that outcome;
 * anything more mixed is `partial`, with each part in the detail.
 */
function runRowStatus(slots: readonly RunSlot[]): AutomationRunStatus {
  const results = slots.flatMap(slot => (slot.result ? [slot.result] : []));
  const queued = queuedSlots(slots);
  if (queued.length === 0) return rollUpActions(results);
  if (queued.some(slot => slot.outcome === null)) return 'queued';
  const outcomes = new Set(queued.map(slot => slot.outcome!));
  const others = slots.filter(slot => slot.result && !slot.result.queued).map(slot => slot.result!.status);
  if (outcomes.size === 1 && others.every(status => status === 'succeeded' || status === 'skipped')) return [...outcomes][0]!;
  return 'partial';
}

/** The run row's detail: queue-time problems, where each item waits, and how it left. */
function runRowDetail(slots: readonly RunSlot[], prefix: string): string {
  const results = slots.flatMap(slot => (slot.result ? [slot.result] : []));
  const notes = queuedSlots(slots).map(slot => {
    const queueName = slot.result!.queued!.queueName;
    if (slot.outcome === null) return `Queued in ${queueName}.`;
    if (slot.outcome === 'played') return '';
    return `${queueName}: ${OUTCOME_WORDS[slot.outcome]}${slot.error ? ` (${slot.error})` : ''}.`;
  });
  return [prefix.trim(), summarizeResults(results), ...notes].filter(Boolean).join(' ').slice(0, MAX_DETAIL_LENGTH);
}

function runItemIds(slots: readonly RunSlot[]): string | null {
  const ids = slots.flatMap(slot => (slot.itemId ? [slot.itemId] : []));
  return ids.length > 0 ? ids.join(',') : null;
}

/** Logins are typed with an @ as often as not. */
function stripAt(value: string): string {
  return value.replace(/^@+/, '');
}

/** Everyone is a viewer, so a `viewer` allowlist admits the whole channel. */
function passesRoleFilter(allowed: TriggerRole[], badges: Record<string, string> | null): boolean {
  return roleAllowlistAdmits(allowed, getViewerRolesFromBadges(badges));
}

function phraseMatch(config: ChatPhraseTriggerConfig, message: string): { hit: boolean; remainder: string } {
  const text = message.trim();
  const haystack = text.toLowerCase();
  const needle = config.phrase.trim().toLowerCase();
  if (!needle) return { hit: false, remainder: '' };

  switch (config.match) {
    case 'exact':
      return { hit: haystack === needle, remainder: '' };
    case 'starts_with':
      return haystack.startsWith(needle)
        ? { hit: true, remainder: text.slice(needle.length).trim() }
        : { hit: false, remainder: '' };
    case 'contains':
      return { hit: haystack.includes(needle), remainder: text };
  }
}

function commandMatch(config: ViewerCommandTriggerConfig, word: string): boolean {
  const candidate = word.toLowerCase();
  return candidate === config.command || config.aliases.includes(candidate);
}

export function createTriggerDispatcher(deps: TriggerDispatcherDeps): TriggerDispatcher {
  const {
    runAction,
    getActiveModuleId,
    getBotLogin,
    now = () => new Date(),
    findCounterByKey = findCounterByKeyRow,
    adjustCounterByKey = adjustCounterByKeyRow,
    loadTestValues = getResolvedTestValues,
    getModuleName = () => null,
    redemptions,
  } = deps;

  /** A trigger with a moduleId is armed only while that module is the live one. */
  function isArmed(trigger: AutomationTrigger): boolean {
    return trigger.moduleId === null || trigger.moduleId === getActiveModuleId();
  }

  /**
   * Only the cooldowns the trigger's kind has (enforcedCooldowns): a stored value on a
   * Twitch event, reward, slash or redis trigger is ignored rather than rewritten, so a
   * second sub inside 30 s plays (through the Alerts queue) instead of being dropped.
   *
   * Reads automation_runs, which only ever holds runs that were claimed: a gated attempt
   * is recorded in memory (recordGate), never as a row, so it cannot extend a cooldown.
   */
  function cooldownGate(
    trigger: AutomationTrigger,
    actorLogin: string | null,
    at: Date,
  ): { reason: 'global_cooldown' | 'user_cooldown'; remainingMs: number } | null {
    const nowMs = at.getTime();
    const { globalMs, userMs } = enforcedCooldowns(trigger);

    if (globalMs > 0) {
      const last = lastRunAt.get(trigger.id) as { ranAt: string } | null;
      const elapsed = last ? nowMs - Date.parse(last.ranAt) : Infinity;
      if (elapsed < globalMs) return { reason: 'global_cooldown', remainingMs: globalMs - elapsed };
    }

    if (userMs > 0 && actorLogin) {
      const last = lastUserRunAt.get(trigger.id, actorLogin) as { ranAt: string } | null;
      const elapsed = last ? nowMs - Date.parse(last.ranAt) : Infinity;
      if (elapsed < userMs) return { reason: 'user_cooldown', remainingMs: userMs - elapsed };
    }

    return null;
  }

  // Per dispatcher (there is one in production, from automation.ts), newest first.
  const gateLog = new Map<string, TriggerGate[]>();

  function gateDetail(reason: TriggerGateReason, login: string | null, remainingMs: number | null, roles: TriggerRole[] = []): string {
    switch (reason) {
      case 'module_inactive': return "its module isn't active";
      case 'role': return `${login || 'this viewer'} isn't allowed to fire it (${roles.join(', ')} only)`;
      case 'condition': return "its conditions weren't met";
      case 'no_enabled_action': return 'none of its actions are enabled';
      case 'global_cooldown': return `global cooldown, ${formatRemaining(remainingMs ?? 0)} left`;
      case 'user_cooldown': return `per-viewer cooldown for ${login ?? 'this viewer'}, ${formatRemaining(remainingMs ?? 0)} left`;
      case 'duplicate': return 'this event was already handled (a redelivery)';
    }
  }

  function recordGate(
    trigger: AutomationTrigger,
    reason: TriggerGateReason,
    at: Date,
    login: string | null,
    extra: { remainingMs?: number; roles?: TriggerRole[] } = {},
  ): TriggerGate {
    const remainingMs = extra.remainingMs ?? null;
    const gate: TriggerGate = {
      at: at.toISOString(),
      reason,
      detail: gateDetail(reason, login, remainingMs, extra.roles),
      login,
      remainingMs,
    };
    const list = gateLog.get(trigger.id) ?? [];
    list.unshift(gate);
    if (list.length > GATE_HISTORY_PER_TRIGGER) list.length = GATE_HISTORY_PER_TRIGGER;
    gateLog.set(trigger.id, list);
    return gate;
  }

  function recentGates(triggerId: string): TriggerGate[] {
    return (gateLog.get(triggerId) ?? []).map(gate => ({ ...gate }));
  }

  /**
   * The dedupe key is scoped per trigger, not per event: several triggers may
   * legitimately match one chat message, and each must be allowed to claim the same
   * source event exactly once.
   */
  function claim(runId: string, trigger: AutomationTrigger, eventId: string | null, actorLogin: string | null, at: Date, redemptionId: string | null): boolean {
    const dedupeKey = eventId ? `${trigger.id}:${eventId}` : null;
    try {
      insertRun.run(runId, trigger.id, dedupeKey, actorLogin, PROVISIONAL_STATUS, PROVISIONAL_DETAIL, at.toISOString(), redemptionId);
      return true;
    } catch (error) {
      if (isUniqueViolation(error)) return false;
      throw error;
    }
  }

  type InvokeOptions = {
    eventId?: string | null;
    actorLogin?: string | null;
    /** Manual runs are an explicit operator action: they bypass cooldowns and arming. */
    enforceGates?: boolean;
    /**
     * The run-time safe subset for an external source (a Redis event). Forwarded to
     * the executor, which skips any step whose type is not in it. Undefined (every
     * internal source) is unrestricted.
     */
    allowedStepTypes?: ReadonlySet<ActionStepType>;
    /** A Settings test run: no run row, dry-run steps. See ManualRunOptions. */
    test?: boolean;
    /** The channel-point redemption this run serves: its id goes on the run row and the
     *  queue item, and each Action's ending counts toward its Twitch status. */
    redemption?: { id: string; ticket: RedemptionTicket | null } | null;
  };

  /** A matched trigger either ran (a summary) or was gated (why not). */
  type InvokeOutcome = { ran: TriggerRunSummary; gate?: undefined } | { ran?: undefined; gate: TriggerGate };

  async function invoke(
    trigger: AutomationTrigger,
    context: TemplateContext,
    options: InvokeOptions = {},
  ): Promise<InvokeOutcome> {
    const { eventId = null, actorLogin = null, enforceGates = true, allowedStepTypes, test = false } = options;
    // The source a queued item shows in the queue panel: which trigger, of what kind.
    const source = trigger.name ? `${trigger.name} (${trigger.kind})` : trigger.kind;
    const runOptions: RunActionOptions = test
      ? { allowedStepTypes, test }
      : { allowedStepTypes, source, trigger: { name: trigger.name || trigger.kind, kind: trigger.kind } };
    const at = now();
    // Every gate below returns before the claim, so none writes a run row: a gated
    // attempt neither shows up as an invocation nor extends a cooldown. A Settings test
    // is not a real attempt, so it records nothing.
    const gated = (reason: TriggerGateReason, extra?: { remainingMs?: number }): InvokeOutcome => {
      const gate = test
        ? { at: at.toISOString(), reason, detail: gateDetail(reason, actorLogin, extra?.remainingMs ?? null), login: actorLogin, remainingMs: extra?.remainingMs ?? null }
        : recordGate(trigger, reason, at, actorLogin, extra);
      return { gate };
    };

    if (enforceGates && !isArmed(trigger)) return gated('module_inactive');

    // Conditions gate BEFORE the enabled-actions skip, the cooldown, and the claim: a
    // non-matching event must consume no run row and burn no cooldown. evaluateConditions
    // fails closed on the unreadable sentinel and on any non-array, so a tampered
    // conditions_json cannot fire. Manual runs (enforceGates: false) bypass conditions.
    if (enforceGates && !evaluateConditions(trigger.conditions, context)) return gated('condition');

    // The enabled actions, in stored order. A trigger with none enabled is inert: it
    // skips entirely BEFORE the cooldown check and the claim, so it neither records a
    // run row nor consumes its cooldown. (The schema keeps >=1 stored action per
    // trigger; every one of them being disabled is the deliberate "do nothing" state.)
    const enabled = trigger.actions
      .filter(action => action.enabled)
      .sort((a, b) => a.position - b.position);
    if (enabled.length === 0) return gated('no_enabled_action');

    const cooling = enforceGates ? cooldownGate(trigger, actorLogin, at) : null;
    if (cooling) return gated(cooling.reason, { remainingMs: cooling.remainingMs });

    const runId = crypto.randomUUID();
    const redemption = test ? null : options.redemption ?? null;
    const ticket = redemption?.ticket ?? null;
    // A test writes no run row: automation_runs is the cooldown source, so a test
    // press would otherwise put the real trigger on cooldown with a fake viewer.
    if (!test && !claim(runId, trigger, eventId, actorLogin, at, redemption?.id ?? null)) return gated('duplicate');
    const finish = (status: AutomationRunStatus, detail: string, itemIds: string | null = null) => {
      if (!test) finishRun.run(status, detail.slice(0, MAX_DETAIL_LENGTH), itemIds, runId);
    };

    // Per-viewer substitution: the override decides WHICH Action(s) this one claimed
    // invocation runs — never whether a second one runs. An override resolves to a
    // single Action id and replaces the whole enabled list. See triggerOverrides.ts.
    const overrideActionId = actorLogin ? resolveOverrideActionId(trigger.id, actorLogin) : null;
    const list = overrideActionId ? [overrideActionId] : enabled.map(action => action.actionId);
    let detailPrefix = '';

    // The run's Actions, as its row tracks them. A queued Action's item reports back
    // when it leaves its queue (queueHooks), so the row moves from `queued` to how it
    // ended; until `results` are final, a report is only recorded (written below). Each
    // Action is also one part of the redemption, if this run serves one.
    let slots: Array<RunSlot & { part: RedemptionPart | null }> = [];
    let written = false;
    const writeRow = () => {
      finish(runRowStatus(slots), runRowDetail(slots, detailPrefix), runItemIds(slots));
    };
    const runOne = (actionId: string): Promise<ActionRunResult> => {
      const part = ticket?.part() ?? null;
      const slot = { result: null, itemId: null, outcome: null, error: null, part } as RunSlot & { part: RedemptionPart | null };
      slots.push(slot);
      const options: RunActionOptions = test ? runOptions : {
        ...runOptions,
        runId,
        ...(redemption ? { redemption: ticket?.view ?? { id: redemption.id, status: 'untouched', detail: null } } : {}),
        queueHooks: {
          settled: (itemId, outcome, error) => {
            slot.itemId = itemId;
            slot.outcome = outcome;
            slot.error = error;
            part?.item(itemId);
            part?.end(partEndForOutcome(outcome));
            if (written && slots.includes(slot)) writeRow();
          },
          requeued: (_previousId, itemId) => {
            // Stop all: the item is held and will play, so the redemption waits for it.
            slot.itemId = itemId;
            part?.item(itemId);
            if (written && slots.includes(slot)) writeRow();
          },
        },
      };
      return runAction(actionId, context, options).then(result => {
        slot.result = result;
        if (result.queued && slot.itemId === null) slot.itemId = result.queued.itemId;
        if (result.queued) part?.item(slot.itemId!);
        // Ran at once (no queue), or skipped before it was ever queued.
        else part?.end(partEndForRun(result.status));
        return result;
      }, (error: unknown) => {
        part?.end('refund');
        throw error;
      });
    };

    let results: ActionRunResult[];
    let status: ActionRunStatus;
    try {
      // Concurrent, mirroring the executor's own Promise.all over an Action's steps:
      // the trigger's actions all start together rather than queueing behind each other.
      results = await Promise.all(list.map(runOne));
      status = rollUpActions(results);

      // In a test, an override that only "skipped" because its steps were dry runs
      // would really have run, so it must not fall back to the base actions.
      const skippedForTest = test && results.some(result => result.steps.some(step => isTestSkipDetail(step.detail)));
      if (overrideActionId && status === 'skipped' && !skippedForTest) {
        // A skipped run broadcast nothing (executor invariant), so the base actions can
        // still deliver the generic alert — the viewer gets fallback, not silence, once.
        // Capture the override run's own skip reason before `results` is overwritten by
        // the fallback: it is the diagnostic signal for why a personalized alert
        // silently degraded to the generic one.
        const skipReason = detailOf(results[0]!);
        detailPrefix = `Override for ${actorLogin} skipped${skipReason ? ` (${skipReason})` : ''}; ran the base actions. `;
        // The skipped override queued nothing, so only the fallback's Actions count.
        for (const slot of slots) slot.part?.discard();
        slots = [];
        results = await Promise.all(enabled.map(action => runOne(action.actionId)));
        status = rollUpActions(results);
      }
    } catch (error) {
      const detail = errorText(error);
      console.error(`Automation: trigger ${trigger.id} failed:`, error);
      finish('failed', `${detailPrefix}${detail}`);
      const failed: ActionRunResult[] = list.map(id => ({ actionId: id, status: 'failed', steps: [], ranAt: at.toISOString() }));
      return { ran: { triggerId: trigger.id, status: 'failed', actions: failed } };
    }

    written = true;
    writeRow();
    return { ran: { triggerId: trigger.id, status, actions: results } };
  }

  async function invokeAll(
    candidates: Array<{ trigger: AutomationTrigger; context: TemplateContext }>,
    options: InvokeOptions,
  ): Promise<TriggerRunSummary[]> {
    const summaries: TriggerRunSummary[] = [];
    for (const candidate of candidates) {
      const outcome = await invoke(candidate.trigger, candidate.context, options);
      if (outcome.ran) summaries.push(outcome.ran);
    }
    return summaries;
  }

  async function handleChatMessage(message: ChatMessage): Promise<TriggerRunSummary[]> {
    // Loop guard: without this, a send_chat step whose text contains its own phrase
    // would re-trigger itself forever.
    const botLogin = getBotLogin()?.trim().toLowerCase() ?? '';
    const login = message.username.trim().toLowerCase();
    if (botLogin && login === botLogin) return [];

    const text = message.message ?? '';
    const actor = message.displayName || message.username;
    const word = tokenize(text)[0] ?? '';
    // Resolved once per message rather than per candidate trigger: one chat line can
    // legitimately fire several Actions, and they all describe the same speaker.
    const role = getRoleFromBadges(message.badges);
    const tags = login ? getViewerTags(login) : [];

    const candidates: Array<{ trigger: AutomationTrigger; context: TemplateContext }> = [];

    // Every matching phrase trigger fires — one message legitimately drives several
    // Actions (a sound, a banner, a chat reply), and cooldowns are the throttle. The
    // phrase is matched before the role filter, so a refused viewer is recorded only
    // when they actually said it.
    for (const trigger of listEnabledTriggersOfKind('chat_phrase')) {
      if (trigger.kind !== 'chat_phrase') continue;
      const { hit, remainder } = phraseMatch(trigger.config, text);
      if (!hit) continue;
      if (!passesRoleFilter(trigger.config.roles, message.badges)) {
        recordGate(trigger, 'role', now(), login || null, { roles: trigger.config.roles });
        continue;
      }
      candidates.push({
        trigger,
        context: { actor, login, role, roles: getViewerRolesFromBadges(message.badges), tags, message: text, messageId: message.id, input: remainder, args: tokenize(remainder) },
      });
    }

    if (word) {
      for (const trigger of listEnabledTriggersOfKind('viewer_command')) {
        if (trigger.kind !== 'viewer_command') continue;
        if (!commandMatch(trigger.config, word)) continue;
        if (!passesRoleFilter(trigger.config.roles, message.badges)) {
          recordGate(trigger, 'role', now(), login || null, { roles: trigger.config.roles });
          continue;
        }
        const input = text.trim().slice(word.length).trim();
        candidates.push({
          trigger,
          context: { actor, login, role, roles: getViewerRolesFromBadges(message.badges), tags, message: text, messageId: message.id, input, args: tokenize(input) },
        });
      }
    }

    return invokeAll(candidates, { eventId: message.id || null, actorLogin: login || null });
  }

  async function handleTwitchEvent(signal: TwitchEventSignal): Promise<TriggerRunSummary[]> {
    const login = signal.login?.trim().toLowerCase() ?? '';
    const context: TemplateContext = {
      actor: signal.actor,
      login,
      ...(signal.amount === undefined ? {} : { amount: signal.amount }),
      ...(signal.tier === undefined ? {} : { tier: signal.tier }),
      ...(signal.months === undefined ? {} : { months: signal.months }),
    };

    const candidates = listEnabledTriggersOfKind('twitch_event')
      .filter(trigger => trigger.kind === 'twitch_event' && trigger.config.eventKind === signal.kind)
      .map(trigger => ({ trigger, context }));

    return invokeAll(candidates, { eventId: signal.eventId, actorLogin: login || null });
  }

  async function handleRedisEvent(signal: RedisEventSignal): Promise<TriggerRunSummary[]> {
    const login = signal.login?.trim().toLowerCase() ?? '';
    const context: TemplateContext = {
      ...(signal.actor === undefined ? {} : { actor: signal.actor }),
      ...(login ? { login } : {}),
      data: signal.data,
    };

    const candidates = listEnabledTriggersOfKind('redis_event')
      .filter(trigger => trigger.kind === 'redis_event' && trigger.config.appId === signal.appId && trigger.config.eventName === signal.eventName)
      .map(trigger => ({ trigger, context }));

    return invokeAll(candidates, { eventId: signal.eventId, actorLogin: login || null, allowedStepTypes: REDIS_SAFE_STEP_TYPES });
  }

  async function handleRewardRedemption(signal: RewardRedemptionSignal): Promise<TriggerRunSummary[]> {
    const login = signal.login?.trim().toLowerCase() ?? '';
    const input = signal.userInput?.trim() ?? '';
    const context: TemplateContext = {
      actor: signal.actor,
      login,
      rewardTitle: signal.rewardTitle,
      input,
      args: tokenize(input),
    };

    const candidates = listEnabledTriggersOfKind('reward')
      .filter(trigger => trigger.kind === 'reward' && trigger.config.rewardId === signal.rewardId)
      .map(trigger => ({ trigger, context }));

    // One ticket per redemption, across every trigger it fires: its Twitch status is
    // decided once every Action it ran (or queued) has ended (redemptionStatus.ts).
    const redemptionId = signal.redemptionId?.trim() || null;
    const ticket = redemptionId && redemptions && candidates.length > 0
      ? openRedemption({ redemptionId, rewardId: signal.rewardId }, signal.redemptionStatus, redemptions)
      : null;
    try {
      return await invokeAll(candidates, {
        eventId: signal.eventId,
        actorLogin: login || null,
        redemption: redemptionId ? { id: redemptionId, ticket } : null,
      });
    } finally {
      ticket?.close();
    }
  }

  async function handleModuleLifecycle(
    phase: ModuleLifecyclePhase,
    moduleId: string,
    moduleName?: string,
  ): Promise<TriggerRunSummary[]> {
    const kind = phase === 'activate' ? 'module_activate' : 'module_deactivate';
    const context: TemplateContext = moduleName ? { module: moduleName } : {};

    // A lifecycle trigger is scoped by its own moduleId (null = every module), not by
    // what is live: a deactivate trigger must still fire once its module has gone away.
    const candidates = listEnabledTriggersOfKind(kind)
      .filter(trigger => trigger.moduleId === null || trigger.moduleId === moduleId)
      .map(trigger => ({ trigger, context }));

    return invokeAll(candidates, { enforceGates: false });
  }

  /**
   * `/counter` is a reserved built-in rather than a seeded Action, because the
   * Action path cannot express it:
   *
   *  - a slash response's message is synthesized from the run *status*, so an
   *    Action's steps have no way to report a counter's value back; and
   *  - an adjust_counter step names one counter in one mode, so a single Action
   *    could never address whichever counter the operator typed.
   *
   * This is a deliberate exception to "chat commands are Actions — do not hard-code
   * one". That rule protects *viewer* commands from bypassing cooldowns, roles, and
   * dedup; this is operator-only and reachable solely through the dashboard's
   * command bar. The tradeoff it does carry: `+1` and `set` write, and a built-in
   * bypasses automation_runs entirely, so these adjustments leave no run log and no
   * dedup row. Reads are free of that concern.
   *
   * Returns null when this is not a counter command, so the caller falls through to
   * its normal unknown-command message.
   */
  function handleCounterCommand(word: string, args: string[]): SlashCommandResponse | null {
    if (word !== '/counter') return null;

    const key = normalizeCounterKey(args[0] ?? '');
    if (!key) {
      return { ok: false, message: 'Usage: /counter <key> [+1 | -1 | set <n>]', run: null };
    }

    const counter = findCounterByKey(key);
    if (!counter) {
      return { ok: false, message: `No counter with the key "${key}".`, run: null };
    }

    // No adjustment: report and change nothing.
    if (args.length < 2) {
      return { ok: true, message: `${counter.label}: ${counter.value}`, run: null };
    }

    const verb = (args[1] ?? '').toLowerCase();
    const mode: CounterAdjustMode = verb === 'set' ? 'set' : 'add';
    // "/counter deaths set 4" puts the number in arg 3; "/counter deaths +1" in arg 2.
    const rawAmount = (mode === 'set' ? args[2] : args[1]) ?? '';

    // A bare "/counter deaths 5" is rejected rather than guessed at. Read as an add
    // it silently makes the counter 5 higher; read as a set it silently discards the
    // count. Both are plausible intents and both are destructive when wrong, so the
    // sign (or the word "set") has to be explicit.
    if (mode === 'add' && !/^[+-]/.test(rawAmount)) {
      return {
        ok: false,
        message: `Did you mean "+${rawAmount}" or "set ${rawAmount}"? Usage: /counter ${key} [+1 | -1 | set <n>]`,
        run: null,
      };
    }

    const amount = parseCounterAmount(rawAmount);
    if (!rawAmount || amount === null) {
      return {
        ok: false,
        message: `"${rawAmount || verb}" is not a whole number. Usage: /counter ${key} [+1 | -1 | set <n>]`,
        run: null,
      };
    }

    const updated = adjustCounterByKey(key, mode, amount);
    if (!updated) {
      return { ok: false, message: `No counter with the key "${key}".`, run: null };
    }
    return {
      ok: true,
      message: `${updated.label}: ${counter.value} → ${updated.value}`,
      run: null,
    };
  }

  /**
   * A dashboard slash command never leaves the machine: it resolves to a local trigger
   * or it is rejected here. An unknown `/command` is answered with ok:false so an
   * operator's typo can never be forwarded to Twitch chat as a public message.
   *
   * Context convention (deliberate, and different from a viewer `!command`): a private
   * operator command is always `/command <target> <free text>`, so `{login}`/`{actor}`
   * are the TARGET and `{rest}` is the free text after it. `{input}` still holds
   * everything after the command word, which is what a targetless command should use.
   */
  async function handleSlashCommand(raw: string): Promise<SlashCommandResponse> {
    const text = (raw ?? '').trim();
    if (!text.startsWith('/')) {
      return { ok: false, message: 'Slash commands must start with /.', run: null };
    }

    const tokens = tokenize(text);
    const word = (tokens[0] ?? '').toLowerCase();
    if (word === '/' || word.length < 2) {
      return { ok: false, message: 'Type a command after the slash.', run: null };
    }

    const trigger = listEnabledTriggersOfKind('dashboard_slash').find(
      candidate => candidate.kind === 'dashboard_slash'
        && (candidate.config.command === word || candidate.config.aliases.includes(word)),
    );
    if (!trigger) {
      // Built-ins are checked only AFTER the trigger lookup, so an operator who
      // creates their own /counter trigger still wins over this one.
      const builtIn = handleCounterCommand(word, tokens.slice(1));
      if (builtIn) return builtIn;
      return { ok: false, message: `Unknown command ${word}.`, run: null };
    }
    if (!isArmed(trigger)) {
      recordGate(trigger, 'module_inactive', now(), null);
      return { ok: false, message: `${word} belongs to a module that is not active.`, run: null };
    }

    // Standard command context, identical in shape to viewer_command: `args` is
    // every argument after the command word, so {arg1} is the target and {rest}
    // is the remainder. `actor`/`login` are the target rather than the operator —
    // every seeded slash command acts *on* a viewer, and a per-user cooldown keyed
    // on the operator would be meaningless.
    const args = tokens.slice(1).map(stripAt);
    const target = args[0] ?? '';
    const context: TemplateContext = {
      actor: target,
      login: target.toLowerCase(),
      message: text,
      input: text.slice(word.length).trim(),
      args,
    };

    const outcome = await invoke(trigger, context, { actorLogin: target.toLowerCase() || null });
    if (outcome.gate) {
      // The real reason (a condition, no enabled action, …), not a blanket "cooling down".
      return { ok: false, message: `${word} didn't run: ${outcome.gate.detail}.`, run: null };
    }
    const summary = outcome.ran;

    const status = summary.status;
    const ok = status === 'succeeded' || status === 'partial';
    // A step that has something to say on success (/clear's "Cleared the on-screen
    // chat.", a counter's new value) is the reply; otherwise a plain "ran".
    // A skipped run means every step rendered empty — almost always a missing argument.
    const said = status === 'succeeded' ? successDetails(summary.actions) : '';
    const message = ok
      ? said || `${word} ran.`
      : status === 'skipped'
        ? `${word} did nothing — check the command's arguments.`
        : `${word} failed. ${summarizeResults(summary.actions)}`.trim();

    return { ok, message, run: { status: summary.status, actions: summary.actions } };
  }

  async function runTriggerManually(
    triggerId: string,
    context: TemplateContext = {},
    options: ManualRunOptions = {},
  ): Promise<TriggerRunResult> {
    const trigger = getAutomationTrigger(triggerId);
    if (!trigger) throw new HttpRouteError(404, 'Trigger not found.');

    if (options.test) {
      // Built here, not taken from the request: what a test renders is decided by the
      // trigger's kind and the stored test values, the same on every client.
      const testContext = buildTestContext(trigger, loadTestValues(), {
        moduleName: trigger.moduleId ? getModuleName(trigger.moduleId) : null,
      });
      const outcome = await invoke(trigger, testContext, {
        actorLogin: testContext.login || null,
        enforceGates: false,
        test: true,
      });
      if (!outcome.ran) return { status: 'skipped', actions: [], testContext };
      return { status: outcome.ran.status, actions: outcome.ran.actions, testContext };
    }

    const outcome = await invoke(trigger, context, {
      actorLogin: stripAt(context.login?.trim() ?? '').toLowerCase() || null,
      enforceGates: false,
    });
    // A manual run passes eventId: null, so the claim never collides — the only gate
    // left here is the zero-enabled-actions inert skip. That is a
    // benign no-op, not a failure: an operator clicking run on a trigger whose
    // actions are all disabled should see "did nothing", not an error toast.
    if (!outcome.ran) return { status: 'skipped', actions: [] };
    return { status: outcome.ran.status, actions: outcome.ran.actions };
  }

  return {
    handleChatMessage,
    handleTwitchEvent,
    handleRewardRedemption,
    handleRedisEvent,
    handleSlashCommand,
    handleModuleLifecycle,
    runTriggerManually,
    recentGates,
  };
}
