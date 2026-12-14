import type { TemplateContext } from '../shared/api';

// Tokens an Action template may interpolate. {arg1}, {arg2}… index into args and
// are handled separately because their names are open-ended.
//
// ':', '.', '_', and '-' are admitted for {counter:some-key} and {data.some_path}. Widening
// the class is safe by construction: neither '{' nor '}' is in it, so a match's extent
// is fixed by its opening brace and the next closing one, independent of what the class
// allows. Widening therefore cannot change an existing match's extent or let a new match
// cannibalize an old one — strings like {a-b} merely start *entering* the callback,
// where the unknown branch returns them verbatim.
//
// That identity holds ONLY because the unknown branch below returns `match` rather
// than ''. The widening and the leave-typos-visible rule are now coupled.
const TOKEN_PATTERN = /\{([A-Za-z][A-Za-z0-9:._-]*)\}/g;
// {counter:some-key}. The key grammar matches counters.ts's normalizeCounterKey.
const COUNTER_TOKEN_PATTERN = /^counter:([a-z0-9-]+)$/;
const ARG_TOKEN_PATTERN = /^arg([1-9][0-9]*)$/;
// {rest} / {restN}: every argument from position N onward, joined. {rest} is {rest1}.
// This is what makes "target and remainder" commands expressible — `/whisper bob hi
// there` binds {arg1} as the target and {rest1} as the message, where {args} would
// wrongly re-include the target.
const REST_TOKEN_PATTERN = /^rest([1-9][0-9]*)?$/;
// {data.foo}: a field out of the (attacker-controlled) inbound event payload.
const DATA_TOKEN_PATTERN = /^data\.([A-Za-z0-9_.-]+)$/;

function scalar(value: string | number | undefined): string | undefined {
  if (value === undefined) return undefined;
  return typeof value === 'number' ? String(value) : value;
}

function resolveToken(token: string, context: TemplateContext): string | undefined {
  switch (token) {
    case 'actor': return scalar(context.actor);
    case 'login': return scalar(context.login);
    case 'message': return scalar(context.message);
    case 'input': return scalar(context.input);
    case 'args': return context.args ? context.args.join(' ') : undefined;
    case 'rewardTitle': return scalar(context.rewardTitle);
    case 'amount': return scalar(context.amount);
    case 'tier': return scalar(context.tier);
    case 'months': return scalar(context.months);
    // The count with its word, so a new sub (months 1) reads "1 month", never "1 months".
    case 'monthsText':
      return context.months === undefined ? undefined : `${context.months} ${context.months === 1 ? 'month' : 'months'}`;
    case 'category': return scalar(context.category);
    case 'module': return scalar(context.module);
    case 'role': return scalar(context.role);
    // Joined like {args}: a list token renders as readable text, not "[object Object]".
    case 'tags': return context.tags ? context.tags.join(', ') : undefined;
    case 'quoteNumber': return scalar(context.quoteNumber);
    case 'quoteText': return scalar(context.quoteText);
    case 'quoteSlug': return scalar(context.quoteSlug);
    case 'quoteSubmitter': return scalar(context.quoteSubmitter);
    case 'quoteShownCount': return scalar(context.quoteShownCount);
    case 'quoteDate': return scalar(context.quoteDate);
    default: break;
  }

  const argMatch = ARG_TOKEN_PATTERN.exec(token);
  if (argMatch) {
    // Known-shaped but out of range still renders empty rather than the literal token.
    return context.args?.[Number(argMatch[1]) - 1] ?? '';
  }

  const restMatch = REST_TOKEN_PATTERN.exec(token);
  if (restMatch) {
    const from = Number(restMatch[1] ?? '1');
    return context.args ? context.args.slice(from).join(' ') : undefined;
  }

  const dataMatch = DATA_TOKEN_PATTERN.exec(token);
  if (dataMatch) {
    const value = context.data?.[dataMatch[1]!];
    if (value === undefined || value === null) return '';
    if (typeof value === 'string') return value;
    if (typeof value === 'number' || typeof value === 'boolean') return String(value);
    // Non-scalar (object/array): coerced to JSON rather than "[object Object]", and
    // capped so a huge inbound payload field can't blow up output.
    try { return JSON.stringify(value).slice(0, 500); } catch { return ''; }
  }

  return undefined;
}

/**
 * Looks up a counter's current value by key, or undefined when no such counter
 * exists.
 *
 * Injected rather than imported so this module stays free of the database and
 * unit-testable without one. It must be SYNCHRONOUS (a String.replace callback
 * cannot await) and it must be a live lookup rather than a snapshot map, because
 * an Action whose first step increments a counter and whose second step displays
 * it has to see the incremented value.
 */
export type CounterResolver = (key: string) => number | undefined;

/**
 * Lists the viewer `!commands` the invoking viewer could fire right now, for
 * {commands} (commandList.ts). Injected for the same reason as CounterResolver, and
 * synchronous for the same reason. Called with the invocation's context, so a queued
 * item that plays later still lists the commands of the viewer who invoked it.
 */
export type CommandsResolver = (context: TemplateContext) => string[];

/** Twitch's ceiling on one chat message; {commands} is cut to keep a message under it. */
export const TWITCH_MESSAGE_MAX_LENGTH = 500;

/**
 * `!a, !b, !c` in at most `budget` characters. When the whole list does not fit, whole
 * entries are cut from the end and the rest is counted: `!a, !b … and 3 more`. An empty
 * list is an empty string. If not even one entry fits, only the count is left.
 */
export function fitCommandList(commands: readonly string[], budget: number): string {
  const full = commands.join(', ');
  if (full.length <= budget) return full;
  for (let keep = commands.length - 1; keep > 0; keep -= 1) {
    const text = `${commands.slice(0, keep).join(', ')} … and ${commands.length - keep} more`;
    if (text.length <= budget) return text;
  }
  return `… and ${commands.length} more`;
}

/** Where {commands} goes in a render, filled once the rest of the message is known. */
const COMMANDS_SLOT = Symbol('commands');

/**
 * Expand ONLY {counter:key}, leaving every other brace expression exactly as
 * typed.
 *
 * For text that is not an Action template. The stream status line is freeform —
 * the operator, or an external system, may put anything in it — and it has no
 * invocation behind it. Running it through renderActionTemplate would resolve
 * {actor} and {amount} against an empty context and silently delete them, turning
 * "Shoutout to {actor}" into "Shoutout to ". The absent-field-renders-empty rule
 * earns its keep inside an Action, where a real context exists and a missing
 * field is genuinely missing; applied here it just eats the operator's text.
 */
export function renderCounterTokens(text: string, resolveCounter: CounterResolver): string {
  if (!text) return '';
  return text.replace(TOKEN_PATTERN, (match, token: string) => {
    const counterMatch = COUNTER_TOKEN_PATTERN.exec(token);
    if (!counterMatch) return match;
    const value = resolveCounter(counterMatch[1]!);
    return value === undefined ? match : String(value);
  });
}

/**
 * Interpolate a TemplateContext into an Action template.
 *
 * A *known* token whose field is absent renders as an empty string, never the
 * literal token, so a follow alert reusing a template with {months} degrades
 * quietly. An *unknown* token is left intact so an operator's typo stays visible.
 *
 * {counter:some-key} follows the *unknown-token* rule rather than the absent-field
 * one: a key with no counter behind it renders literally, because a silently empty
 * "Deaths: " on stream reads as a bug in the overlay rather than a missing counter.
 * Deleting a referenced counter is blocked in counters.ts so this stays rare.
 *
 * Single-pass: an interpolated value that itself contains "{actor}" — chat text is
 * attacker-controlled — is never re-expanded.
 *
 * {commands} renders after everything else, because it is the one token sized to the
 * message around it: the list is cut by whole entries so the whole rendered text stays
 * within TWITCH_MESSAGE_MAX_LENGTH (shared evenly if a template uses it twice). With no
 * resolver it renders empty, like any known-but-absent token.
 */
export function renderActionTemplate(
  template: string,
  context: TemplateContext,
  resolveCounter?: CounterResolver,
  resolveCommands?: CommandsResolver,
): string {
  if (!template) return '';
  // Rendered text, with a slot wherever {commands} goes. Slots are filled after the
  // pass, so nothing interpolated is ever scanned for tokens again.
  const parts: Array<string | typeof COMMANDS_SLOT> = [];
  let last = 0;
  template.replace(TOKEN_PATTERN, (match, token: string, offset: number) => {
    parts.push(template.slice(last, offset));
    parts.push(token === 'commands' ? COMMANDS_SLOT : renderToken(match, token, context, resolveCounter));
    last = offset + match.length;
    return match;
  });
  parts.push(template.slice(last));

  const slots = parts.filter(part => part === COMMANDS_SLOT).length;
  if (slots === 0) return parts.join('');
  const fixed = parts.reduce<number>((length, part) => length + (part === COMMANDS_SLOT ? 0 : part.length), 0);
  const commands = resolveCommands?.(context) ?? [];
  const list = fitCommandList(commands, Math.floor((TWITCH_MESSAGE_MAX_LENGTH - fixed) / slots));
  return parts.map(part => (part === COMMANDS_SLOT ? list : part)).join('');
}

function renderToken(match: string, token: string, context: TemplateContext, resolveCounter?: CounterResolver): string {
  const counterMatch = COUNTER_TOKEN_PATTERN.exec(token);
  if (counterMatch) {
    // Compared against undefined, not tested for truthiness: a counter legitimately
    // sits at 0 or below, and `value ? … : match` would put a literal
    // "{counter:deaths}" on the live stream at exactly zero deaths.
    const value = resolveCounter?.(counterMatch[1]!);
    return value === undefined ? match : String(value);
  }
  const known = isKnownToken(token);
  if (!known) return match;
  return resolveToken(token, context) ?? '';
}

function isKnownToken(token: string): boolean {
  switch (token) {
    case 'actor':
    case 'login':
    case 'message':
    case 'input':
    case 'args':
    case 'rest':
    case 'rewardTitle':
    case 'amount':
    case 'tier':
    case 'months':
    case 'monthsText':
    case 'category':
    case 'module':
    // Supplied by the chat dispatcher only. Known-but-absent renders empty, so a
    // reward or event Action reusing {role} degrades quietly like {months} does.
    case 'role':
    case 'tags':
    // Only a quote step supplies these. Known-but-absent renders empty, so a template
    // reusing {quoteText} outside a quote step degrades quietly like {months} does.
    case 'quoteNumber':
    case 'quoteText':
    case 'quoteSlug':
    case 'quoteSubmitter':
    case 'quoteShownCount':
    case 'quoteDate':
    // Rendered by renderActionTemplate itself (sized to the message), never by
    // resolveToken. Listed so the known/unknown split stays in one place.
    case 'commands':
      return true;
    default:
      return ARG_TOKEN_PATTERN.test(token) || REST_TOKEN_PATTERN.test(token) || DATA_TOKEN_PATTERN.test(token);
  }
}
