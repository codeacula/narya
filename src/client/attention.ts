import React from 'react';
import type { AutomodHold, ChatEntry, StreamEvent, Viewer } from '../shared/api';
import { isMentionOf } from './chatText';
import { DEFAULT_CHAT_LINES, type ChatLineTemplates } from './attentionRows';
import { ATTENTION_EVENT_KINDS } from './eventKinds';
import { playAttentionChime } from './sounds';
import { loadStoredJson, saveStoredJson } from './storage';

/**
 * One row of the "Needs you" queue (the attention feed; the code keeps its name).
 *
 * - `event`: a thank-worthy stream event (`kind` is the event kind).
 * - `chat`: a chat message worth answering. `kind` is `first` (the sender's first
 *   message ever), `mention` (it @mentions the channel), or `chat` (the sender carries
 *   the attention tag), in that order of precedence: one row per message.
 * - `automod`: a message AutoMod is holding for review (`kind` is `automod`).
 */
export type AttentionItem = {
  id: string;
  source: 'event' | 'chat' | 'automod';
  kind: string;
  /** Display name. */
  actor: string;
  /** Twitch login to act on (shout-out, chat line), when known. */
  login: string | null;
  detail: string;
  at: string;
  /** Raid viewers, gifted subs or bits, when the event carried a count. */
  amount: number | null;
  /** The chat message to pin (chat rows) or the AutoMod hold to resolve (automod rows). */
  targetId: string | null;
};

/** Kinds that already make their own sound: the mention ping and the AutoMod alert. */
const OWN_SOUND_KINDS: ReadonlySet<string> = new Set(['mention', 'automod']);

export { ATTENTION_EVENT_KINDS };

const MAX_ITEMS = 30;
const MAX_ACKED_IDS = 200;
const ACK_KEY = 'attentionAckedIds';
const SETTINGS_KEY = 'attentionSettings';

export const DEFAULT_ATTENTION_TAG = 'notify';

export type AttentionSettings = {
  tag: string;
  soundEnabled: boolean;
  /**
   * Separate from soundEnabled: the attention chime is about the tagged-viewer
   * feed, while a mention is anyone in chat saying your name. Sharing one toggle
   * meant muting the feed also silenced every ping.
   */
  mentionSoundEnabled: boolean;
  /** What Thank in chat and Welcome send. `{name}` is the viewer; blank is the default. */
  chatLines: ChatLineTemplates;
};

export const DEFAULT_ATTENTION_SETTINGS: AttentionSettings = {
  tag: DEFAULT_ATTENTION_TAG,
  soundEnabled: true,
  mentionSoundEnabled: true,
  chatLines: { ...DEFAULT_CHAT_LINES },
};

function normalizeTag(tag: string): string {
  return tag.trim().toLowerCase();
}

/**
 * Merge the thank-worthy stream events, the chat worth answering, and the AutoMod
 * holds into one queue, newest first. Pure so it can be tested without a renderer.
 */
export function projectAttentionItems(input: {
  events: StreamEvent[];
  chat: ChatEntry[];
  viewers: Record<string, Viewer>;
  tag: string;
  /** Only events from this stream session are worth thanking. Null when off-stream. */
  currentSessionId: string | null;
  /** The channel login, for @mentions. Its own messages never route here. */
  channel?: string;
  /** AutoMod's pending holds. Each needs a decision whatever the session. */
  automodHolds?: AutomodHold[];
}): AttentionItem[] {
  const { events, chat, viewers, currentSessionId } = input;
  const tag = normalizeTag(input.tag);
  const channel = (input.channel ?? '').trim().toLowerCase();

  const items: AttentionItem[] = [];

  // Off-stream there is nobody to thank right now, so no event qualifies —
  // otherwise the feed would pulse over a resub from a previous stream.
  for (const event of currentSessionId === null ? [] : events) {
    if (!ATTENTION_EVENT_KINDS.has(event.kind)) continue;
    if (event.sessionId !== currentSessionId) continue;
    items.push({
      id: event.id,
      source: 'event',
      kind: event.kind,
      actor: event.actor,
      login: event.login ?? null,
      detail: event.kind === 'follow' ? 'followed' : event.detail,
      at: event.receivedAt ?? '',
      amount: event.amount ?? null,
      targetId: null,
    });
  }

  for (const entry of chat) {
    if (entry.kind === 'whisper') continue;
    // Removed by a moderator: nothing to thank or answer.
    if (entry.deletedAt) continue;
    // The chat backlog spans previous streams, so a day-old message would otherwise
    // pulse as something waiting on you right now. Off-stream (`currentSessionId`
    // null) only off-stream chat matches.
    if ((entry.sessionId ?? null) !== currentSessionId) continue;
    const login = entry.user.toLowerCase();
    // Your own messages say your name constantly and never need you.
    if (channel !== '' && login === channel) continue;
    const viewer = viewers[login];
    const kind = entry.highlight === 'first-ever'
      ? 'first'
      : isMentionOf(entry.text, channel)
        ? 'mention'
        : tag !== '' && viewer?.tags.some(t => normalizeTag(t) === tag)
          ? 'chat'
          : null;
    if (kind === null) continue;
    items.push({
      id: entry.id,
      source: 'chat',
      kind,
      actor: viewer?.display || entry.user,
      login,
      detail: entry.text,
      at: entry.at ?? '',
      amount: null,
      targetId: entry.id,
    });
  }

  for (const hold of input.automodHolds ?? []) {
    items.push({
      // Prefixed: a hold id comes from Twitch and shares nothing with event or chat ids.
      id: `automod:${hold.id}`,
      source: 'automod',
      kind: 'automod',
      actor: hold.displayName || hold.username,
      login: hold.username || null,
      detail: hold.message,
      at: hold.heldAt,
      amount: null,
      targetId: hold.id,
    });
  }

  items.sort((a, b) => b.at.localeCompare(a.at));
  // The cap trims only the event and chat rows. A pending AutoMod hold is never cut:
  // Needs you is the only place to Allow or Deny one, so a raid's worth of newer rows
  // must not push a hold out of reach.
  let kept = 0;
  return items.filter(item => item.source === 'automod' || kept++ < MAX_ITEMS);
}

/**
 * The row the nav's "N held" alert brings into view: the first AutoMod hold in Needs
 * you, in its popped-out window when it is popped out, else in the docked panel.
 * Null when no hold row is rendered.
 */
export function findFirstHoldRow<T>(
  root: { querySelector(selector: string): T | null },
  attentionPopped: boolean,
): T | null {
  return root.querySelector(
    attentionPopped
      ? '.popwin[data-pop-id="attention"] .att-row--automod'
      : '.panel[data-panel-id="attention"] .att-row--automod',
  );
}

/**
 * Whether a row has been dealt with. An AutoMod hold is dealt with by Allow or Deny,
 * which removes it from the queue; ✓ or Dismiss all cannot clear one.
 */
export function isAttentionAcked(item: AttentionItem, acked: ReadonlySet<string>): boolean {
  return item.source !== 'automod' && acked.has(item.id);
}

/**
 * Chime when a row arrived that is new since the last look and still unacked, unless
 * its kind already makes its own sound (the mention ping, the AutoMod alert): one
 * arrival, one sound.
 */
export function shouldChime(
  items: readonly AttentionItem[],
  seen: ReadonlySet<string>,
  acked: ReadonlySet<string>,
): boolean {
  return items.some(item => !seen.has(item.id) && !OWN_SOUND_KINDS.has(item.kind) && !isAttentionAcked(item, acked));
}

export function loadAckedIds(): Set<string> {
  return loadStoredJson(ACK_KEY, raw => new Set(raw as string[]), () => new Set<string>());
}

/** Keeps only the newest ids so a long stream can't grow this without bound. */
export function saveAckedIds(acked: Set<string>): Set<string> {
  const trimmed = [...acked].slice(-MAX_ACKED_IDS);
  saveStoredJson(ACK_KEY, trimmed);
  return new Set(trimmed);
}

export function loadAttentionSettings(): AttentionSettings {
  return loadStoredJson(
    SETTINGS_KEY,
    raw => {
      const parsed = raw as Partial<AttentionSettings>;
      return {
        tag: typeof parsed.tag === 'string' ? parsed.tag : DEFAULT_ATTENTION_TAG,
        soundEnabled: parsed.soundEnabled !== false,
        // Absent in settings stored before mention sound got its own toggle, so
        // an existing operator keeps the ping rather than silently losing it.
        mentionSoundEnabled: parsed.mentionSoundEnabled !== false,
        chatLines: parseChatLines(parsed.chatLines),
      };
    },
    () => ({ ...DEFAULT_ATTENTION_SETTINGS, chatLines: { ...DEFAULT_CHAT_LINES } }),
  );
}

/** Each template on its own: a missing or junk one falls back to its default alone. */
function parseChatLines(raw: unknown): ChatLineTemplates {
  const stored = (raw && typeof raw === 'object' ? raw : {}) as Partial<Record<keyof ChatLineTemplates, unknown>>;
  const pick = (key: keyof ChatLineTemplates) => {
    const value = stored[key];
    return typeof value === 'string' ? value : DEFAULT_CHAT_LINES[key];
  };
  return { raid: pick('raid'), sub: pick('sub'), gift: pick('gift'), welcome: pick('welcome') };
}

export function saveAttentionSettings(settings: AttentionSettings): void {
  saveStoredJson(SETTINGS_KEY, settings);
}

export function useAttentionSettings() {
  const [settings, setSettings] = React.useState<AttentionSettings>(() => loadAttentionSettings());

  const update = React.useCallback((patch: Partial<AttentionSettings>) => {
    setSettings(current => {
      const next = { ...current, ...patch };
      saveAttentionSettings(next);
      return next;
    });
  }, []);

  return { settings, update };
}

export function useAttention(input: {
  events: StreamEvent[];
  chat: ChatEntry[];
  viewers: Record<string, Viewer>;
  tag: string;
  soundEnabled: boolean;
  currentSessionId: string | null;
  channel: string;
  automodHolds: AutomodHold[];
  /** False until the REST backlog has landed, so loading it doesn't chime. */
  seeded: boolean;
}) {
  const { events, chat, viewers, tag, soundEnabled, currentSessionId, channel, automodHolds, seeded } = input;
  const [acked, setAcked] = React.useState<Set<string>>(() => loadAckedIds());

  const items = React.useMemo(
    () => projectAttentionItems({ events, chat, viewers, tag, currentSessionId, channel, automodHolds }),
    [events, chat, viewers, tag, currentSessionId, channel, automodHolds],
  );

  const seenIds = React.useRef<Set<string> | null>(null);

  React.useEffect(() => {
    // Before the seed lands the projection is empty. Latching it here would make
    // the backlog itself look new and ring a burst of dings on every page load.
    if (!seeded) return;
    const currentIds = new Set(items.map(item => item.id));
    // The first projection after seeding is the backlog, which is not new.
    if (seenIds.current === null) {
      seenIds.current = currentIds;
      return;
    }
    const chime = shouldChime(items, seenIds.current, acked);
    seenIds.current = currentIds;
    if (chime && soundEnabled) playAttentionChime();
  }, [items, acked, soundEnabled, seeded]);

  const ack = React.useCallback((id: string) => {
    setAcked(current => {
      if (current.has(id)) return current;
      return saveAckedIds(new Set(current).add(id));
    });
  }, []);

  const dismissAll = React.useCallback(() => {
    setAcked(current => {
      const next = new Set(current);
      for (const item of items) if (item.source !== 'automod') next.add(item.id);
      return saveAckedIds(next);
    });
  }, [items]);

  const unackedCount = React.useMemo(
    () => items.reduce((count, item) => count + (isAttentionAcked(item, acked) ? 0 : 1), 0),
    [items, acked],
  );
  // What Dismiss all can clear: everything unacked except AutoMod holds.
  const dismissableCount = React.useMemo(
    () => items.reduce((count, item) => count + (item.source === 'automod' || acked.has(item.id) ? 0 : 1), 0),
    [items, acked],
  );

  return { items, acked, unackedCount, dismissableCount, ack, dismissAll };
}
