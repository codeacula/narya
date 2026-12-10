import { describe, expect, test } from 'bun:test';
import type { ChatMessage, ChatModerationEvent } from '../shared/api';
import { applyModeration, chatAfterScreenClear, chatForStream, overlayChatRowClass, overlayChatRows } from './chat';

function message(id: string, username: string): ChatMessage {
  return { id, username, message: 'hi', deletedAt: null, deletedReason: null } as unknown as ChatMessage;
}

const base = { channel: 'c', deletedAt: '2026-11-14T12:00:00.000Z', deletedReason: 'r' };

describe('applyModeration', () => {
  const rows = [message('1', 'Quiet'), message('2', 'other')];

  test('a user-scoped event (ban, flush) hides every row from that user, case-insensitively', () => {
    const next = applyModeration(rows, { ...base, type: 'user.ban', username: 'quiet' } as ChatModerationEvent);
    expect(next.map(m => Boolean(m.deletedAt))).toEqual([true, false]);
  });

  test('a message event hides only that row', () => {
    const next = applyModeration(rows, { ...base, type: 'message.deleted', messageId: '2' } as ChatModerationEvent);
    expect(next.map(m => Boolean(m.deletedAt))).toEqual([false, true]);
  });
});

describe('overlay chat rows', () => {
  const row = (id: string, extra: Partial<ChatMessage> = {}) =>
    ({ ...message(id, 'u'), ...extra }) as ChatMessage;

  test('a moderated message is dropped from the overlay, not marked', () => {
    const rows = overlayChatRows([row('1'), row('2', { deletedAt: '2026-11-14T12:00:00.000Z' }), row('3')]);
    expect(rows.map(m => m.id)).toEqual(['3', '1']);
  });

  test('rows come out newest first for the column-reverse layout, without mutating the input', () => {
    const input = [row('1'), row('2'), row('3')];
    expect(overlayChatRows(input).map(m => m.id)).toEqual(['3', '2', '1']);
    expect(input.map(m => m.id)).toEqual(['1', '2', '3']);
  });

  test('row classes carry only the signals the overlay styles', () => {
    expect(overlayChatRowClass(row('1'), false)).toBe('chat-message');
    expect(overlayChatRowClass(row('1', { isFirstTimer: true, isExiting: true }), true))
      .toBe('chat-message first-time mention exiting');
    // A moderated row never reaches the overlay, so it never gets a "moderated" class.
    expect(overlayChatRowClass(row('1', { deletedAt: '2026-11-14T12:00:00.000Z' }), false)).toBe('chat-message');
  });
});

describe('chatAfterScreenClear', () => {
  const at = (id: string, receivedAt: string) => ({ ...message(id, 'v'), receivedAt }) as ChatMessage;
  const rows = [
    at('before', '2026-12-10T20:41:59.999Z'),
    at('same-ms', '2026-12-10T20:42:00.000Z'),
    at('after', '2026-12-10T20:42:00.001Z'),
  ];

  test('/clear drops what was on screen and keeps what arrives after it', () => {
    expect(chatAfterScreenClear(rows, '2026-12-10T20:42:00.000Z').map(m => m.id)).toEqual(['after']);
  });

  test('never cleared, or an unreadable time, shows everything', () => {
    expect(chatAfterScreenClear(rows, null)).toEqual(rows);
    expect(chatAfterScreenClear(rows, 'garbage')).toEqual(rows);
  });

  // Hidden, not deleted: the rows come back untouched, with no moderation marks.
  test('marks nothing as deleted and leaves the input alone', () => {
    const shown = chatAfterScreenClear(rows, '2026-12-10T20:41:00.000Z');
    expect(shown.map(m => m.id)).toEqual(['before', 'same-ms', 'after']);
    expect(shown.every(m => m.deletedAt === null)).toBe(true);
    expect(rows).toHaveLength(3);
  });

  test('stacks on the live-stream scoping', () => {
    const scoped = chatForStream([at('last-stream', '2026-12-05T20:00:00.000Z'), ...rows], '2026-12-10T19:00:00Z');
    expect(chatAfterScreenClear(scoped, '2026-12-10T20:42:00.000Z').map(m => m.id)).toEqual(['after']);
  });
});

describe('chatForStream', () => {
  const at = (id: string, receivedAt: string) => ({ ...message(id, 'v'), receivedAt }) as ChatMessage;
  const rows = [at('last-stream', '2026-12-05T20:00:00.000Z'), at('now', '2026-12-10T19:00:00.400Z')];

  test('a stream starting drops chat from before it, keeping its first second', () => {
    expect(chatForStream(rows, '2026-12-10T19:00:00Z').map(m => m.id)).toEqual(['now']);
  });

  test('a stream ending clears the chat', () => {
    expect(chatForStream(rows, null)).toEqual([]);
  });

  test('an unreadable start time leaves the chat alone rather than blanking it', () => {
    expect(chatForStream(rows, 'not a date')).toEqual(rows);
  });
});
