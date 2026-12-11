import type { AttentionItem } from './attention';
import { KIND_PRESENTATION, kindTone } from './eventKinds';

/**
 * How each row of the "Needs you" queue reads and what it offers to do. Pure, so the
 * kind → actions mapping is tested without a renderer.
 */

export type AttentionAction = 'shoutout' | 'thank' | 'welcome' | 'pin' | 'allow' | 'deny' | 'done';

/** The kinds a thank-you line is written for: one template each. */
export type ThankKind = 'raid' | 'sub' | 'gift';
const THANK_KINDS: ReadonlySet<string> = new Set<ThankKind>(['raid', 'sub', 'gift']);

export function isThankKind(kind: string): kind is ThankKind {
  return THANK_KINDS.has(kind);
}

/**
 * What a row offers, left to right.
 *
 * - raid / sub / gift: Shout out (only with a login to shout out), Thank in chat, ✓.
 * - a mention or tagged chat: Pin on screen, ✓.
 * - a first-ever message: Welcome, ✓.
 * - an AutoMod hold: Allow and Deny, and no ✓ — only a decision clears a hold. The row
 *   draws Deny at the far edge with a gap before it.
 * - follow, cheer, redeem: ✓ only.
 *
 * A handled row (✓ pressed, or Dismiss all) offers nothing; the Shoutouts tab still
 * has everyone this stream.
 */
export function attentionActions(item: AttentionItem, opts: { handled: boolean; canShoutout: boolean }): AttentionAction[] {
  if (item.source === 'automod') return ['allow', 'deny'];
  if (opts.handled) return [];
  if (isThankKind(item.kind)) return [...(opts.canShoutout ? ['shoutout' as const] : []), 'thank', 'done'];
  if (item.kind === 'mention' || item.kind === 'chat') return ['pin', 'done'];
  if (item.kind === 'first') return ['welcome', 'done'];
  return ['done'];
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** The mono kind line over the name: "raid · 34 viewers", "first message ever". */
export function attentionLabel(item: AttentionItem): string {
  const amount = item.amount;
  switch (item.kind) {
    case 'raid': return amount != null ? `raid · ${plural(amount, 'viewer', 'viewers')}` : 'raid';
    case 'gift': return amount != null ? `gifted · ${plural(amount, 'sub', 'subs')}` : 'gifted subs';
    case 'cheer': return amount != null ? `cheer · ${plural(amount, 'bit', 'bits')}` : 'cheer';
    case 'sub': return item.detail.startsWith('resub') ? 'resub' : 'new sub';
    case 'mention': return item.detail.includes('?') ? 'question · mentions you' : 'mentions you';
    case 'first': return 'first message ever';
    case 'chat': return 'tagged chat';
    case 'automod': return 'AutoMod held';
    default: return KIND_PRESENTATION[item.kind]?.eyebrow ?? item.kind;
  }
}

/** The one line of context under the name: the event's detail, or the message itself. */
export function attentionContext(item: AttentionItem): string {
  // The kind line already says "new sub" / "resub"; the rest is the tier and months.
  if (item.kind === 'sub') return item.detail.replace(/^(?:new sub|resub) · /, '');
  if (item.source === 'event') return item.detail;
  return `“${item.detail}”`;
}

/** The alert-palette tone a row wears while it needs you. */
export function attentionTone(item: AttentionItem): string {
  switch (item.kind) {
    case 'mention': return 'info';
    case 'first': return 'success';
    case 'automod': return 'danger';
    default: return kindTone(item.kind);
  }
}

export const ATTENTION_ICON: Record<string, string> = {
  follow: 'sparkle',
  sub: 'planet',
  gift: 'gift',
  cheer: 'gem',
  raid: 'raid',
  redeem: 'star',
  chat: 'chat',
  mention: 'chat',
  first: 'heart',
  automod: 'alert',
};

/** Button faces: what the action is called, and what it says once it worked. */
export const ACTION_LABELS: Record<Exclude<AttentionAction, 'done'>, { idle: string; sent: string }> = {
  shoutout: { idle: 'shout out', sent: 'shouted out ✓' },
  thank: { idle: 'thank in chat', sent: 'thanked ✓' },
  welcome: { idle: 'welcome', sent: 'welcomed ✓' },
  pin: { idle: 'pin on screen', sent: 'pinned ✓' },
  allow: { idle: 'allow', sent: 'allowed' },
  deny: { idle: 'deny', sent: 'denied' },
};

// ---------------------------------------------------------------------------
// Chat lines: the Thank in chat and Welcome templates.

export type ChatLineTemplates = { raid: string; sub: string; gift: string; welcome: string };

export const DEFAULT_CHAT_LINES: ChatLineTemplates = {
  raid: 'Thank you for the raid, {name}!',
  sub: 'Thank you for the sub, {name}!',
  gift: 'Thank you for the gifted subs, {name}!',
  welcome: 'Welcome in, {name}! Glad you found us.',
};

/** Twitch rejects a chat message longer than this. */
const CHAT_MESSAGE_MAX = 500;

export type ChatLine = { ok: true; text: string } | { ok: false; reason: string };

/**
 * Fill a chat-line template. `{name}` becomes the viewer's display name; a blank
 * template means the default. A line starting with "/" is refused: slash commands are
 * the server's to run, from the chat box, never something a thank-you button sends.
 */
export function renderChatLine(template: string, fallback: string, name: string): ChatLine {
  const source = template.trim() === '' ? fallback : template;
  const text = source.replace(/\{name\}/g, name).trim();
  if (text === '') return { ok: false, reason: 'The chat line is empty.' };
  if (text.startsWith('/')) return { ok: false, reason: 'A chat line cannot start with “/”.' };
  if (text.length > CHAT_MESSAGE_MAX) return { ok: false, reason: `The chat line is over Twitch's ${CHAT_MESSAGE_MAX} characters.` };
  return { ok: true, text };
}

/** The template a row's chat line uses: its thank-you kind, or the welcome. */
export function chatLineFor(
  action: 'thank' | 'welcome',
  item: AttentionItem,
  templates: ChatLineTemplates,
): ChatLine {
  const key: keyof ChatLineTemplates = action === 'welcome' ? 'welcome' : isThankKind(item.kind) ? item.kind : 'raid';
  return renderChatLine(templates[key], DEFAULT_CHAT_LINES[key], item.actor);
}

// ---------------------------------------------------------------------------
// Running an action.

/** The calls a row's buttons make. Injected so a test can see which one fired. */
export type AttentionActionDeps = {
  shoutout: (login: string) => Promise<string | null>;
  sendChat: (text: string) => Promise<unknown>;
  pin: (messageId: string) => Promise<unknown>;
  allow: (holdId: string) => Promise<void>;
  deny: (holdId: string) => Promise<void>;
};

/**
 * Perform one of a row's outward actions. Resolves to the line to show in place when
 * it worked; rejects with the reason when it did not.
 */
export async function runAttentionAction(
  action: Exclude<AttentionAction, 'done'>,
  item: AttentionItem,
  ctx: { login: string | null; templates: ChatLineTemplates; deps: AttentionActionDeps },
): Promise<string | null> {
  const { deps } = ctx;
  switch (action) {
    case 'shoutout': {
      if (!ctx.login) throw new Error('No Twitch login to shout out.');
      return (await deps.shoutout(ctx.login)) ?? `Shout-out sent to ${item.actor}.`;
    }
    case 'thank':
    case 'welcome': {
      const line = chatLineFor(action, item, ctx.templates);
      if (!line.ok) throw new Error(line.reason);
      await deps.sendChat(line.text);
      return `Sent: ${line.text}`;
    }
    case 'pin': {
      if (!item.targetId) throw new Error('This row has no message to pin.');
      await deps.pin(item.targetId);
      return 'Pinned on screen.';
    }
    case 'allow':
    case 'deny': {
      if (!item.targetId) throw new Error('This row has no held message.');
      await (action === 'allow' ? deps.allow : deps.deny)(item.targetId);
      return action === 'allow' ? 'Allowed.' : 'Denied.';
    }
  }
}
