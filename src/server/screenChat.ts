import type express from 'express';
import type { ScreenChatCleared } from '../shared/api';
import { db } from './db';
import { broadcast } from './realtime';

/**
 * "Clear the chat on screen": a watermark, not a moderation action.
 *
 * Every overlay chat surface shows only messages received after `cleared_at`, on top of
 * its live-stream scoping. No chat_messages row changes — nothing gets `deleted_at`, no
 * `chat:moderated` goes out — so the dashboard keeps the whole conversation and draws a
 * divider where the screen was cleared. Twitch's own /clear (handleChatClear in chat.ts)
 * is the moderation path and is unrelated.
 *
 * Read from the database on every call, never cached, so a restart or a refreshed
 * browser source sees exactly what was last written.
 */

const selectClearedAt = db.prepare('select cleared_at as clearedAt from screen_chat_clear where id = 1');
const writeClearedAt = db.prepare(`
  insert into screen_chat_clear (id, cleared_at) values (1, ?)
  on conflict(id) do update set cleared_at = excluded.cleared_at
`);

export function getScreenChatCleared(): ScreenChatCleared {
  const row = selectClearedAt.get() as { clearedAt: string } | null;
  return { clearedAt: row?.clearedAt ?? null };
}

/**
 * Clear the on-screen chat as of `nowMs` and tell every source. Operator-only: reached
 * from the clear_overlay_chat Action step and the operator POST below, never from the
 * overlay token (GET-only, see OVERLAY_PATHS in auth.ts).
 */
export function clearScreenChat(nowMs = Date.now()): ScreenChatCleared {
  writeClearedAt.run(new Date(nowMs).toISOString());
  const state = getScreenChatCleared();
  // Built field by field: this event is on OVERLAY_EVENTS, so only the timestamp rides.
  broadcast('overlay:chat-cleared', { clearedAt: state.clearedAt } satisfies ScreenChatCleared);
  return state;
}

export function registerScreenChatRoutes(app: express.Express) {
  // On OVERLAY_PATHS in auth.ts: a refreshed browser source seeds itself from it.
  app.get('/api/overlay/chat-cleared', (_request, response) => {
    response.json(getScreenChatCleared());
  });

  // Not reachable with the overlay token (it is GET-only), so a browser source cannot
  // blank the chat on every other source.
  app.post('/api/overlay/chat-cleared', (_request, response) => {
    response.json(clearScreenChat());
  });
}
