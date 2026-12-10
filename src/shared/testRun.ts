import type { ActionStepType, AutomationTrigger, TemplateContext } from './api';

/**
 * Settings → Triggers / Actions "Test" runs.
 *
 * A test fills the invocation with obviously fake placeholder values (test_viewer,
 * 100 bits, …) so the templates render the way a real event would. Because those
 * values are fake, a test must never reach Twitch or change anything stored: only
 * the steps you need to see or hear (overlay text, media, TTS) run for real, and
 * every other step is a dry run that reports what it WOULD have done.
 *
 * Pure and shared: the server builds the context it actually runs with, and the
 * client builds the same one to preview it next to the Test button.
 */

// --- Step classification -------------------------------------------------------

/**
 * `live` runs for real in a test; `dry_run` is skipped with a "Skipped in test: …"
 * line. The rule: a step runs live ONLY when its whole effect is transient output on
 * the overlays (seeing and hearing it is the point of a test). Anything that calls
 * Twitch, OBS, Discord or an LLM, or that writes stored state, is a dry run — even
 * when it is visual (clear_overlay_chat persists a watermark that blanks the live
 * chat overlay; set_pinned_topic replaces the card on stream).
 *
 * A Record, not a Set, so a new ActionStepType fails the typecheck until it is
 * classified here; testRun.test.ts also checks it against both step-type lists.
 */
export const STEP_TEST_BEHAVIOR: Record<ActionStepType, 'live' | 'dry_run'> = {
  show_text: 'live',
  play_media: 'live',
  tts_speak: 'live',
  send_chat: 'dry_run',
  llm_response: 'dry_run',
  obs_scene: 'dry_run',
  obs_transition: 'dry_run',
  twitch_shoutout: 'dry_run',
  twitch_whisper: 'dry_run',
  twitch_timeout: 'dry_run',
  twitch_ban: 'dry_run',
  set_wind_down: 'dry_run',
  set_pinned_topic: 'dry_run',
  clear_pinned_card: 'dry_run',
  clear_overlay_chat: 'dry_run',
  twitch_clear_chat: 'dry_run',
  adjust_counter: 'dry_run',
  quote_add: 'dry_run',
  quote_show: 'dry_run',
};

/** Every dry-run step's detail starts with this, so a result can be read back. */
export const TEST_SKIP_PREFIX = 'Skipped in test: ';

export function isTestSkipDetail(detail: string): boolean {
  return detail.startsWith(TEST_SKIP_PREFIX);
}

// --- Placeholder values --------------------------------------------------------

export const TEST_VALUE_KEYS = [
  'displayName',
  'login',
  'chatMessage',
  'commandArgs',
  'redeemInput',
  'rewardTitle',
  'bits',
  'raidViewers',
  'giftCount',
  'subMonths',
  'subTier',
  'moduleName',
] as const;

export type TestValueKey = typeof TEST_VALUE_KEYS[number];
export type TestValues = Record<TestValueKey, string>;
/** What is stored: only the keys the operator changed. Blank = use the built-in. */
export type TestValueOverrides = Partial<TestValues>;

/** Obviously fake, so nobody mistakes a test banner for a real viewer on stream. */
export const BUILT_IN_TEST_VALUES: TestValues = {
  displayName: 'TestViewer',
  login: 'test_viewer',
  chatMessage: 'This is a test message',
  commandArgs: 'test_viewer 60 testing',
  redeemInput: 'This is a test',
  rewardTitle: 'Test Reward',
  bits: '100',
  raidViewers: '25',
  giftCount: '5',
  subMonths: '3',
  // What a real sub renders: eventsub.ts maps Twitch's "1000" to "Tier 1".
  subTier: 'Tier 1',
  moduleName: 'Test Module',
};

export const TEST_VALUE_LABELS: Record<TestValueKey, { label: string; token: string }> = {
  displayName: { label: 'Display name', token: '{actor}' },
  login: { label: 'Login', token: '{login}' },
  chatMessage: { label: 'Chat message', token: '{message}' },
  commandArgs: { label: 'Command arguments', token: '{args} {arg1} {rest}' },
  redeemInput: { label: 'Redeem input', token: '{input}' },
  rewardTitle: { label: 'Reward title', token: '{rewardTitle}' },
  bits: { label: 'Bits cheered', token: '{amount}' },
  raidViewers: { label: 'Raid viewers', token: '{amount}' },
  giftCount: { label: 'Gifted subs', token: '{amount}' },
  subMonths: { label: 'Sub months', token: '{months}' },
  subTier: { label: 'Sub tier', token: '{tier}' },
  moduleName: { label: 'Module name', token: '{module}' },
};

/** Keys whose value becomes a number in the context ({amount}, {months}). */
export const NUMERIC_TEST_VALUE_KEYS: ReadonlySet<TestValueKey> = new Set([
  'bits',
  'raidViewers',
  'giftCount',
  'subMonths',
]);

export const MAX_TEST_VALUE_LENGTH = 200;
/** Sanity cap for the numeric placeholders; a test does not need more. */
export const MAX_TEST_NUMBER = 1_000_000;

export function isTestValueKey(value: string): value is TestValueKey {
  return (TEST_VALUE_KEYS as readonly string[]).includes(value);
}

/** Overrides win; a blank or missing override means the built-in. */
export function resolveTestValues(overrides: TestValueOverrides = {}): TestValues {
  const values = { ...BUILT_IN_TEST_VALUES };
  for (const key of TEST_VALUE_KEYS) {
    const override = overrides[key]?.trim();
    if (override) values[key] = override;
  }
  return values;
}

function tokenize(text: string): string[] {
  return text.split(/\s+/).filter(Boolean);
}

function toNumber(value: string, fallback: string): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : Number(fallback);
}

/**
 * The trigger fields that shape a test context. A full AutomationTrigger (or a draft)
 * fits. Distributive, so `kind` still narrows `config`.
 */
export type TestContextTrigger = AutomationTrigger extends infer T
  ? T extends AutomationTrigger ? Pick<T, 'kind' | 'config'> : never
  : never;

export type TestContextExtras = {
  /** The real name of the trigger's module, for module lifecycle triggers. */
  moduleName?: string | null;
};

/**
 * The context a real event of this trigger's kind would carry, filled with test
 * values. Mirrors what triggerDispatcher.ts builds per source, field for field, so
 * a test renders the templates the way the real event will. `null` builds a generic
 * context for running a bare Action, which may be bound to anything, so it fills
 * every common token.
 */
export function buildTestContext(
  trigger: TestContextTrigger | null,
  values: TestValues = BUILT_IN_TEST_VALUES,
  extras: TestContextExtras = {},
): TemplateContext {
  const actor = values.displayName;
  const login = values.login.replace(/^@+/, '').toLowerCase();
  const num = (key: TestValueKey) => toNumber(values[key], BUILT_IN_TEST_VALUES[key]);
  const commandInput = values.commandArgs;
  const moduleName = extras.moduleName?.trim() || values.moduleName;

  if (!trigger) {
    return {
      actor,
      login,
      message: values.chatMessage,
      input: commandInput,
      args: tokenize(commandInput),
      rewardTitle: values.rewardTitle,
      amount: num('bits'),
      tier: values.subTier,
      months: num('subMonths'),
      module: moduleName,
    };
  }

  // The chat dispatcher stamps these on every chat-sourced context.
  const chatViewer = { actor, login, role: 'regular', roles: [], tags: [] } satisfies TemplateContext;

  switch (trigger.kind) {
    case 'reward': {
      const input = values.redeemInput;
      return { actor, login, rewardTitle: values.rewardTitle, input, args: tokenize(input) };
    }

    case 'twitch_event':
      switch (trigger.config.eventKind) {
        case 'follow': return { actor, login };
        case 'sub': return { actor, login, tier: values.subTier, months: num('subMonths') };
        case 'gift': return { actor, login, amount: num('giftCount') };
        case 'cheer': return { actor, login, amount: num('bits') };
        case 'raid': return { actor, login, amount: num('raidViewers') };
      }
      return { actor, login };

    case 'chat_phrase': {
      const phrase = trigger.config.phrase.trim();
      const extra = values.chatMessage;
      // Same remainder rule as phraseMatch(): exact has none, starts_with keeps what
      // follows the phrase, contains hands over the whole line.
      if (trigger.config.match === 'exact') {
        return { ...chatViewer, message: phrase, input: '', args: [] };
      }
      if (trigger.config.match === 'starts_with') {
        const message = `${phrase} ${extra}`.trim();
        return { ...chatViewer, message, input: extra, args: tokenize(extra) };
      }
      const message = `${extra} ${phrase}`.trim();
      return { ...chatViewer, message, input: message, args: tokenize(message) };
    }

    case 'viewer_command':
      return {
        ...chatViewer,
        message: `${trigger.config.command} ${commandInput}`.trim(),
        input: commandInput,
        args: tokenize(commandInput),
      };

    case 'dashboard_slash': {
      // The slash convention: {actor}/{login} are the TARGET (the first argument).
      const args = tokenize(commandInput).map(arg => arg.replace(/^@+/, ''));
      const target = args[0] ?? '';
      return {
        actor: target,
        login: target.toLowerCase(),
        message: `${trigger.config.command} ${commandInput}`.trim(),
        input: commandInput,
        args,
      };
    }

    case 'manual':
      // A real manual run (a Quick actions button) carries no viewer at all.
      return {};

    case 'module_activate':
    case 'module_deactivate':
      return { module: moduleName };

    case 'redis_event':
      return { actor, login, data: {} };
  }
}

/** Template tokens in the order a one-line preview lists them. */
const PREVIEW_FIELDS: Array<[keyof TemplateContext, string]> = [
  ['actor', 'actor'],
  ['login', 'login'],
  ['rewardTitle', 'rewardTitle'],
  ['input', 'input'],
  ['message', 'message'],
  ['amount', 'amount'],
  ['tier', 'tier'],
  ['months', 'months'],
  ['module', 'module'],
];

/**
 * A compact "{actor}=TestViewer · {amount}=100" line of what a test fills in, for
 * the Test button and the run result. Empty when the context has nothing to show.
 */
export function describeTestContext(context: TemplateContext): string {
  const parts: string[] = [];
  for (const [field, token] of PREVIEW_FIELDS) {
    const value = context[field];
    if (value === undefined || value === '') continue;
    parts.push(`{${token}}=${String(value)}`);
  }
  if (context.args && context.args.length > 0 && context.input !== context.args.join(' ')) {
    parts.push(`{args}=${context.args.join(' ')}`);
  }
  return parts.join(' · ');
}
