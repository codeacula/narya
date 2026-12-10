import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test';
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { db } from './db';
import { registerCoreRoutes } from './routes';
import { RuntimeState } from './runtime';
import { endActiveStreamSession, getOrStartStreamSession } from './streamSession';

// GET /api/chat/recent seeds the overlays' chat. It must only ever return the live
// stream's chat, so the last stream's messages never come back on screen.

let server: Server;
let port = 0;

beforeAll(async () => {
  const app = express();
  registerCoreRoutes(app, new RuntimeState());
  server = app.listen(0);
  await new Promise<void>(resolve => server.once('listening', resolve));
  port = (server.address() as AddressInfo).port;
});

beforeEach(() => {
  db.exec('delete from screen_chat_clear');
  db.exec('delete from chat_messages');
  db.exec('delete from stream_session_chatters');
  db.exec('delete from stream_sessions');
});

afterAll(async () => {
  db.exec('delete from chat_messages');
  db.exec('delete from stream_session_chatters');
  db.exec('delete from stream_sessions');
  await new Promise<void>(resolve => server.close(() => resolve()));
});

function insertChat(id: string, receivedAt: string) {
  db.prepare(`insert into chat_messages (id, channel, username, display_name, message, received_at)
    values (?, 'test', 'viewer', 'Viewer', 'hi', ?)`).run(id, receivedAt);
}

async function recentIds(): Promise<string[]> {
  const response = await fetch(`http://127.0.0.1:${port}/api/chat/recent`);
  expect(response.status).toBe(200);
  return (await response.json() as Array<{ id: string }>).map(row => row.id);
}

test('off stream there is no chat to seed, even with old chat in the database', async () => {
  insertChat('old', '2026-12-05T20:00:00.000Z');
  expect(await recentIds()).toEqual([]);
});

test('during a stream only that stream\'s chat comes back, oldest first', async () => {
  insertChat('last-stream', '2026-12-05T20:00:00.000Z');
  insertChat('pre-stream', '2026-12-10T18:59:59.999Z');
  getOrStartStreamSession('twitch:recent-1', '2026-12-10T19:00:00Z');
  insertChat('a', '2026-12-10T19:05:00.000Z');
  insertChat('b', '2026-12-10T19:06:00.000Z');
  expect(await recentIds()).toEqual(['a', 'b']);
});

test('a message in the stream\'s first second is kept though Twitch\'s start has no milliseconds', async () => {
  getOrStartStreamSession('twitch:recent-2', '2026-12-10T19:00:00Z');
  insertChat('first-second', '2026-12-10T19:00:00.400Z');
  expect(await recentIds()).toEqual(['first-second']);
});

// /clear hides the chat on screen. A browser source refreshed after it must not seed the
// cleared rows back, and the rows themselves are left exactly as they were.
test('after /clear only chat received since the clear is seeded, and nothing is deleted', async () => {
  getOrStartStreamSession('twitch:recent-clear', '2026-12-10T19:00:00Z');
  insertChat('before', '2026-12-10T20:41:00.000Z');
  insertChat('at-the-clear', '2026-12-10T20:42:00.000Z');
  insertChat('after', '2026-12-10T20:43:00.000Z');
  db.prepare("insert into screen_chat_clear (id, cleared_at) values (1, '2026-12-10T20:42:00.000Z')").run();
  try {
    expect(await recentIds()).toEqual(['after']);
    const deleted = db.prepare('select count(*) as n from chat_messages where deleted_at is not null').get() as { n: number };
    expect(deleted.n).toBe(0);
  } finally {
    db.exec('delete from screen_chat_clear');
  }
});

test('a clear from before the stream started changes nothing', async () => {
  db.prepare("insert into screen_chat_clear (id, cleared_at) values (1, '2026-12-05T21:00:00.000Z')").run();
  try {
    getOrStartStreamSession('twitch:recent-old-clear', '2026-12-10T19:00:00Z');
    insertChat('a', '2026-12-10T19:05:00.000Z');
    expect(await recentIds()).toEqual(['a']);
  } finally {
    db.exec('delete from screen_chat_clear');
  }
});

test('once the stream ends its chat is no longer seeded', async () => {
  getOrStartStreamSession('twitch:recent-3', '2026-12-10T19:00:00Z');
  insertChat('a', '2026-12-10T19:05:00.000Z');
  endActiveStreamSession('2026-12-10T21:00:00.000Z');
  expect(await recentIds()).toEqual([]);
});
