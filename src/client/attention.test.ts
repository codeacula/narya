import { beforeEach, describe, expect, test } from 'bun:test';
import type { AutomodHold, ChatEntry, StreamEvent, Viewer } from '../shared/api';

// bun's test runtime has no DOM, and these helpers only need get/set/clear.
const store = new Map<string, string>();
(globalThis as { localStorage?: unknown }).localStorage = {
  getItem: (key: string) => store.get(key) ?? null,
  setItem: (key: string, value: string) => { store.set(key, value); },
  removeItem: (key: string) => { store.delete(key); },
  clear: () => { store.clear(); },
};

import {
  DEFAULT_ATTENTION_TAG,
  findFirstHoldRow,
  isAttentionAcked,
  loadAckedIds,
  loadAttentionSettings,
  projectAttentionItems,
  saveAckedIds,
  saveAttentionSettings,
  shouldChime,
  type AttentionItem,
} from './attention';
import { DEFAULT_CHAT_LINES } from './attentionRows';

function viewer(login: string, tags: string[]): Viewer {
  return {
    login, display: login, color: '', realName: '', tags, roles: [],
    followed: '', subbed: '', seen: '', msgs: 0, accountAge: '', note: '', recent: [],
  };
}

function event(kind: StreamEvent['kind'], actor: string, at: string, sessionId: string | null = 'live'): StreamEvent {
  return { id: `${kind}-${actor}-${at}`, kind, actor, detail: `${kind} detail`, ago: '', tone: 'warning', receivedAt: at, sessionId };
}

function chatEntry(id: string, user: string, text: string, at: string, sessionId: string | null = 'live'): ChatEntry {
  return { id, user, text, time: '', at, sessionId };
}

describe('projectAttentionItems', () => {
  const viewers = {
    tagged: viewer('tagged', ['Notify', 'friend']),
    untagged: viewer('untagged', ['regular']),
  };

  test('includes thank-worthy event kinds and excludes ad breaks', () => {
    const events: StreamEvent[] = [
      event('sub', 'a', '2026-07-09T10:00:00Z'),
      event('cheer', 'b', '2026-07-09T10:01:00Z'),
      event('raid', 'c', '2026-07-09T10:02:00Z'),
      event('gift', 'd', '2026-07-09T10:03:00Z'),
      event('redeem', 'e', '2026-07-09T10:04:00Z'),
      event('follow', 'f', '2026-07-09T10:05:00Z'),
      event('ad_break', 'Twitch', '2026-07-09T10:06:00Z'),
    ];
    const items = projectAttentionItems({ events, chat: [], viewers, tag: DEFAULT_ATTENTION_TAG, currentSessionId: 'live' });
    expect(items.map(i => i.kind).sort()).toEqual(['cheer', 'follow', 'gift', 'raid', 'redeem', 'sub']);
  });

  test('includes chat only from viewers carrying the tag, case-insensitively', () => {
    const chat = [
      chatEntry('m1', 'tagged', 'hello', '2026-07-09T10:00:00Z'),
      chatEntry('m2', 'untagged', 'ignored', '2026-07-09T10:01:00Z'),
    ];
    const items = projectAttentionItems({ events: [], chat, viewers, tag: 'NOTIFY', currentSessionId: 'live' });
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ id: 'm1', source: 'chat', kind: 'chat', detail: 'hello' });
  });

  test('excludes a viewer once the tag is removed', () => {
    const chat = [chatEntry('m1', 'tagged', 'hello', '2026-07-09T10:00:00Z')];
    const untaggedViewers = { tagged: viewer('tagged', ['friend']) };
    expect(projectAttentionItems({ events: [], chat, viewers: untaggedViewers, tag: 'notify', currentSessionId: 'live' })).toEqual([]);
  });

  test('an empty tag routes no chat at all', () => {
    const chat = [chatEntry('m1', 'tagged', 'hello', '2026-07-09T10:00:00Z')];
    expect(projectAttentionItems({ events: [], chat, viewers, tag: '   ', currentSessionId: 'live' })).toEqual([]);
  });

  test('a tagged viewer\'s removed message does not route into the feed', () => {
    const chat: ChatEntry[] = [{ ...chatEntry('m1', 'tagged', 'oops', '2026-07-09T10:00:00Z'), deletedAt: '2026-07-09T10:00:05Z' }];
    expect(projectAttentionItems({ events: [], chat, viewers, tag: 'notify', currentSessionId: 'live' })).toEqual([]);
  });

  test('whispers never route into the feed', () => {
    const chat: ChatEntry[] = [{ ...chatEntry('w1', 'tagged', 'psst', '2026-07-09T10:00:00Z'), kind: 'whisper' }];
    expect(projectAttentionItems({ events: [], chat, viewers, tag: 'notify', currentSessionId: 'live' })).toEqual([]);
  });

  test('merges both sources newest-first', () => {
    const events = [event('sub', 'a', '2026-07-09T10:00:00Z')];
    const chat = [chatEntry('m1', 'tagged', 'later', '2026-07-09T10:05:00Z')];
    const items = projectAttentionItems({ events, chat, viewers, tag: 'notify', currentSessionId: 'live' });
    expect(items.map(i => i.id)).toEqual(['m1', 'sub-a-2026-07-09T10:00:00Z']);
  });

  test('excludes events from an earlier stream session', () => {
    const events = [
      event('sub', 'thisStream', '2026-07-09T10:00:00Z', 'live'),
      event('sub', 'lastStream', '2026-07-09T10:01:00Z', 'old-session'),
      event('sub', 'offStream', '2026-07-09T10:02:00Z', null),
    ];
    const items = projectAttentionItems({ events, chat: [], viewers, tag: 'notify', currentSessionId: 'live' });
    expect(items.map(i => i.actor)).toEqual(['thisStream']);
  });

  test('off-stream, no event is worth thanking', () => {
    const events = [
      event('sub', 'lastStream', '2026-07-09T10:00:00Z', 'old-session'),
      event('follow', 'offStream', '2026-07-09T10:01:00Z', null),
    ];
    const items = projectAttentionItems({ events, chat: [], viewers, tag: 'notify', currentSessionId: null });
    expect(items).toEqual([]);
  });

  test('off-stream, tagged chat sent off-stream still routes through', () => {
    const chat = [chatEntry('m1', 'tagged', 'hello', '2026-07-09T10:00:00Z', null)];
    const items = projectAttentionItems({ events: [], chat, viewers, tag: 'notify', currentSessionId: null });
    expect(items.map(i => i.id)).toEqual(['m1']);
  });

  // The chat backlog spans previous streams; a tagged viewer's day-old message
  // is not something waiting on you right now.
  test('excludes tagged chat from an earlier stream session', () => {
    const chat = [
      chatEntry('m1', 'tagged', 'today', '2026-07-09T10:00:00Z', 'live'),
      chatEntry('m2', 'tagged', 'yesterday', '2026-07-08T10:00:00Z', 'old-session'),
      chatEntry('m3', 'tagged', 'off-stream', '2026-07-08T20:00:00Z', null),
    ];
    const items = projectAttentionItems({ events: [], chat, viewers, tag: 'notify', currentSessionId: 'live' });
    expect(items.map(i => i.id)).toEqual(['m1']);
  });

  test('caps the feed at 30 items', () => {
    const events = Array.from({ length: 50 }, (_, i) =>
      event('sub', `a${i}`, `2026-07-09T10:${String(i).padStart(2, '0')}:00Z`));
    expect(projectAttentionItems({ events, chat: [], viewers, tag: 'notify', currentSessionId: 'live' })).toHaveLength(30);
  });

  test('an event row carries the login and count to act on', () => {
    const raid: StreamEvent = { ...event('raid', 'ネビュラ', '2026-07-09T10:00:00Z'), login: 'nebulanest', amount: 34 };
    const [item] = projectAttentionItems({ events: [raid], chat: [], viewers, tag: 'notify', currentSessionId: 'live' });
    expect(item).toMatchObject({ source: 'event', kind: 'raid', actor: 'ネビュラ', login: 'nebulanest', amount: 34, targetId: null });
  });

  test('an older event without login or count gives null, not undefined', () => {
    const [item] = projectAttentionItems({ events: [event('sub', 'a', '2026-07-09T10:00:00Z')], chat: [], viewers, tag: 'notify', currentSessionId: 'live' });
    expect(item).toMatchObject({ login: null, amount: null });
  });
});

describe('projectAttentionItems: mentions, first messages, AutoMod', () => {
  const viewers = { tagged: viewer('tagged', ['notify']), ore_n_more: { ...viewer('ore_n_more', []), display: 'Ore_N_More' } };
  const base = { events: [], viewers, tag: 'notify', currentSessionId: 'live', channel: 'Codeacula' };

  function hold(id: string, at: string): AutomodHold {
    return {
      id, channel: 'codeacula', username: 'halcyon_kid', displayName: 'Halcyon_Kid', message: 'link to my discord',
      category: 'spam', level: 2, heldAt: at, resolvedAt: null, resolution: null, resolvedBy: null,
    };
  }

  test('a message that @mentions the channel is a mention row, pinnable by its id', () => {
    const chat = [chatEntry('m1', 'ore_n_more', '@codeacula do you use LTN?', '2026-07-09T10:00:00Z')];
    const items = projectAttentionItems({ ...base, chat });
    expect(items).toEqual([{
      id: 'm1', source: 'chat', kind: 'mention', actor: 'Ore_N_More', login: 'ore_n_more',
      detail: '@codeacula do you use LTN?', at: '2026-07-09T10:00:00Z', amount: null, targetId: 'm1',
    }]);
  });

  test('a first-ever message is a first row, ahead of mention and tag', () => {
    const chat: ChatEntry[] = [
      { ...chatEntry('m1', 'tagged', 'hi codeacula, first time here', '2026-07-09T10:00:00Z'), highlight: 'first-ever' },
      { ...chatEntry('m2', 'nightjar_io', 'back from lurking', '2026-07-09T10:01:00Z'), highlight: 'first-ever' },
    ];
    const items = projectAttentionItems({ ...base, chat });
    expect(items.map(i => [i.id, i.kind])).toEqual([['m2', 'first'], ['m1', 'first']]);
  });

  test('a first-this-session message is not a first-ever row', () => {
    const chat: ChatEntry[] = [{ ...chatEntry('m1', 'regular', 'back again', '2026-07-09T10:00:00Z'), highlight: 'first-session' }];
    expect(projectAttentionItems({ ...base, chat })).toEqual([]);
  });

  test('a tagged viewer who mentions you reads as a mention; otherwise as tagged chat', () => {
    const chat = [
      chatEntry('m1', 'tagged', 'codeacula look', '2026-07-09T10:00:00Z'),
      chatEntry('m2', 'tagged', 'nice', '2026-07-09T10:01:00Z'),
    ];
    expect(projectAttentionItems({ ...base, chat }).map(i => [i.id, i.kind])).toEqual([['m2', 'chat'], ['m1', 'mention']]);
  });

  test('your own messages never route here, even tagged or first', () => {
    const chat: ChatEntry[] = [
      { ...chatEntry('m1', 'codeacula', 'codeacula here', '2026-07-09T10:00:00Z'), highlight: 'first-ever' },
    ];
    expect(projectAttentionItems({ ...base, chat })).toEqual([]);
  });

  test('mentions follow the session rule and skip removed messages and whispers', () => {
    const chat: ChatEntry[] = [
      chatEntry('m1', 'ore_n_more', '@codeacula old', '2026-07-08T10:00:00Z', 'old-session'),
      { ...chatEntry('m2', 'ore_n_more', '@codeacula removed', '2026-07-09T10:00:00Z'), deletedAt: '2026-07-09T10:00:01Z' },
      { ...chatEntry('m3', 'ore_n_more', '@codeacula psst', '2026-07-09T10:00:00Z'), kind: 'whisper' },
    ];
    expect(projectAttentionItems({ ...base, chat })).toEqual([]);
  });

  test('a pending AutoMod hold is an automod row, whatever the session', () => {
    const items = projectAttentionItems({ ...base, chat: [], currentSessionId: null, automodHolds: [hold('h1', '2026-07-09T10:00:00Z')] });
    expect(items).toEqual([{
      id: 'automod:h1', source: 'automod', kind: 'automod', actor: 'Halcyon_Kid', login: 'halcyon_kid',
      detail: 'link to my discord', at: '2026-07-09T10:00:00Z', amount: null, targetId: 'h1',
    }]);
  });

  // Needs you is the only place to Allow or Deny a hold, so the 30-row cap must never
  // push one out: a raid easily brings 30 first-time chatters.
  test('the 30-row cap never cuts a pending hold, however many newer rows arrive', () => {
    const chat: ChatEntry[] = Array.from({ length: 40 }, (_, i) => ({
      ...chatEntry(`c${i}`, `raider${i}`, `hello ${i}`, `2026-07-09T11:${String(i).padStart(2, '0')}:00Z`),
      highlight: 'first-ever' as const,
    }));
    const holds = [hold('h1', '2026-07-09T10:00:00Z'), hold('h2', '2026-07-09T10:05:00Z')];
    const items = projectAttentionItems({ ...base, chat, automodHolds: holds });
    // Every hold stays, and the cap still trims the chat rows to the newest 30.
    expect(items.filter(i => i.source === 'automod').map(i => i.id)).toEqual(['automod:h2', 'automod:h1']);
    const chatRows = items.filter(i => i.source === 'chat');
    expect(chatRows).toHaveLength(30);
    expect(chatRows[0]?.id).toBe('c39');
    expect(chatRows[29]?.id).toBe('c10');
    // Newest first, holds in their place by time (here, after the chat).
    expect(items.slice(-2).map(i => i.id)).toEqual(['automod:h2', 'automod:h1']);
  });

  test('a hold newer than the 30th row keeps its place among them', () => {
    const chat: ChatEntry[] = Array.from({ length: 35 }, (_, i) => ({
      ...chatEntry(`c${i}`, `raider${i}`, `hello ${i}`, `2026-07-09T11:${String(i).padStart(2, '0')}:00Z`),
      highlight: 'first-ever' as const,
    }));
    const items = projectAttentionItems({ ...base, chat, automodHolds: [hold('h1', '2026-07-09T11:30:30Z')] });
    expect(items).toHaveLength(31);
    expect(items.map(i => i.id).indexOf('automod:h1')).toBe(4);
  });
});

describe('findFirstHoldRow (the nav "N held" alert)', () => {
  function root(rows: Record<string, string>) {
    const asked: string[] = [];
    return { asked, querySelector: (selector: string) => { asked.push(selector); return rows[selector] ?? null; } };
  }
  const docked = '.panel[data-panel-id="attention"] .att-row--automod';
  const popped = '.popwin[data-pop-id="attention"] .att-row--automod';

  test('finds the hold in the docked Needs you', () => {
    expect(findFirstHoldRow(root({ [docked]: 'docked-row' }), false)).toBe('docked-row');
  });

  test('finds the hold in the popped-out Needs you window, not the docked ghost', () => {
    const r = root({ [popped]: 'popped-row' });
    expect(findFirstHoldRow(r, true)).toBe('popped-row');
    expect(r.asked).toEqual([popped]);
  });

  test('null when no hold row is rendered', () => {
    expect(findFirstHoldRow(root({}), false)).toBeNull();
  });
});

describe('isAttentionAcked and shouldChime', () => {
  const item = (id: string, kind: string, source: AttentionItem['source'] = 'chat'): AttentionItem => ({
    id, source, kind, actor: id, login: id, detail: '', at: '', amount: null, targetId: null,
  });

  test('✓ cannot clear an AutoMod hold; only Allow or Deny can', () => {
    const acked = new Set(['automod:h1', 'e1']);
    expect(isAttentionAcked(item('automod:h1', 'automod', 'automod'), acked)).toBe(false);
    expect(isAttentionAcked(item('e1', 'raid', 'event'), acked)).toBe(true);
  });

  test('a new unacked row chimes', () => {
    expect(shouldChime([item('e1', 'raid', 'event')], new Set(), new Set())).toBe(true);
    expect(shouldChime([item('f1', 'first')], new Set(), new Set())).toBe(true);
  });

  test('a mention or a hold does not chime: each already has its own sound', () => {
    expect(shouldChime([item('m1', 'mention'), item('automod:h1', 'automod', 'automod')], new Set(), new Set())).toBe(false);
  });

  test('rows already seen or already acked do not chime', () => {
    expect(shouldChime([item('e1', 'raid', 'event')], new Set(['e1']), new Set())).toBe(false);
    expect(shouldChime([item('e1', 'raid', 'event')], new Set(), new Set(['e1']))).toBe(false);
  });
});

describe('acked ids', () => {
  beforeEach(() => { localStorage.clear(); });

  test('round-trips through localStorage', () => {
    saveAckedIds(new Set(['a', 'b']));
    expect(loadAckedIds()).toEqual(new Set(['a', 'b']));
  });

  test('keeps only the newest ids once capped', () => {
    const many = new Set(Array.from({ length: 250 }, (_, i) => `id-${i}`));
    const saved = saveAckedIds(many);
    expect(saved.size).toBe(200);
    expect(saved.has('id-249')).toBe(true);
    expect(saved.has('id-0')).toBe(false);
  });

  test('returns an empty set when nothing is stored', () => {
    expect(loadAckedIds()).toEqual(new Set());
  });

  test('survives corrupt stored json', () => {
    localStorage.setItem('attentionAckedIds', 'not json');
    expect(loadAckedIds()).toEqual(new Set());
  });
});

describe('attention settings', () => {
  beforeEach(() => { localStorage.clear(); });

  const chatLines = { ...DEFAULT_CHAT_LINES };

  test('defaults to the notify tag with both sounds on and the default chat lines', () => {
    expect(loadAttentionSettings()).toEqual({ tag: 'notify', soundEnabled: true, mentionSoundEnabled: true, chatLines });
  });

  test('round-trips a custom tag and muted sounds', () => {
    saveAttentionSettings({ tag: 'vip', soundEnabled: false, mentionSoundEnabled: false, chatLines });
    expect(loadAttentionSettings()).toEqual({ tag: 'vip', soundEnabled: false, mentionSoundEnabled: false, chatLines });
  });

  test('the two sound toggles are independent', () => {
    saveAttentionSettings({ tag: 'notify', soundEnabled: false, mentionSoundEnabled: true, chatLines });
    expect(loadAttentionSettings().mentionSoundEnabled).toBe(true);
  });

  // Settings written before mention sound had its own toggle have no such key;
  // defaulting it off would silently take the ping away from existing operators.
  test('settings stored before the mention toggle existed keep the ping', () => {
    localStorage.setItem('attentionSettings', JSON.stringify({ tag: 'notify', soundEnabled: true }));
    expect(loadAttentionSettings().mentionSoundEnabled).toBe(true);
  });

  test('falls back to defaults on corrupt json', () => {
    localStorage.setItem('attentionSettings', '{{');
    expect(loadAttentionSettings()).toEqual({ tag: 'notify', soundEnabled: true, mentionSoundEnabled: true, chatLines });
  });

  test('settings stored before chat lines existed get the defaults', () => {
    localStorage.setItem('attentionSettings', JSON.stringify({ tag: 'vip', soundEnabled: true, mentionSoundEnabled: true }));
    expect(loadAttentionSettings().chatLines).toEqual(DEFAULT_CHAT_LINES);
  });

  test('a custom chat line round-trips; a junk one falls back alone', () => {
    localStorage.setItem('attentionSettings', JSON.stringify({
      tag: 'notify', soundEnabled: true, mentionSoundEnabled: true,
      chatLines: { raid: 'Raid hype, {name}!', sub: 42, welcome: '' },
    }));
    expect(loadAttentionSettings().chatLines).toEqual({
      raid: 'Raid hype, {name}!', sub: DEFAULT_CHAT_LINES.sub, gift: DEFAULT_CHAT_LINES.gift, welcome: '',
    });
  });
});
