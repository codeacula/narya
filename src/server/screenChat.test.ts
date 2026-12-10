import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from 'bun:test';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

// Spy on broadcast (static imports are hoisted, so the modules under test are imported
// dynamically after the mock is installed) — the same pattern as flushBroadcasts.test.ts.
const emitted: Array<{ event: string; payload: unknown }> = [];
const realtime = await import('./realtime');
mock.module('./realtime', () => ({
  ...realtime,
  broadcast: (event: string, payload: unknown) => { emitted.push({ event, payload }); },
}));

const { default: express } = await import('express');
const { db } = await import('./db');
const { config } = await import('./config');
const { getOverlayToken, isOverlayEvent, requireDashboardToken } = await import('./auth');
const { clearScreenChat, getScreenChatCleared, registerScreenChatRoutes } = await import('./screenChat');
const { seedBuiltInSlashCommands } = await import('./automationTriggers');
const { createActionExecutor } = await import('./actionExecutor');
const { createTriggerDispatcher } = await import('./triggerDispatcher');
const { RuntimeState } = await import('./runtime');

function seedMessage(id: string, receivedAt: string) {
  db.prepare(`
    insert into chat_messages (id, channel, username, display_name, message, received_at)
    values (?, 'codeacula', 'quietorbit', 'QuietOrbit', 'hi', ?)
  `).run(id, receivedAt);
}

function deletedRows(): number {
  return (db.prepare('select count(*) as n from chat_messages where deleted_at is not null or deleted_reason is not null').get() as { n: number }).n;
}

beforeEach(() => {
  db.exec('delete from screen_chat_clear');
  db.exec('delete from chat_messages');
  emitted.length = 0;
});

// Test files share one in-memory database; a watermark left at "now" would hide every
// other file's chat fixtures.
afterAll(() => {
  db.exec('delete from screen_chat_clear');
  db.exec('delete from chat_messages');
});

describe('the screen chat watermark', () => {
  test('is null until the screen is first cleared', () => {
    expect(getScreenChatCleared()).toEqual({ clearedAt: null });
  });

  test('clearing records the time and tells every source, with only the timestamp', () => {
    const state = clearScreenChat(Date.parse('2026-12-10T20:42:00.000Z'));
    expect(state).toEqual({ clearedAt: '2026-12-10T20:42:00.000Z' });
    expect(getScreenChatCleared()).toEqual(state);
    expect(emitted).toEqual([{ event: 'overlay:chat-cleared', payload: { clearedAt: '2026-12-10T20:42:00.000Z' } }]);
  });

  test('a later clear moves the watermark forward', () => {
    clearScreenChat(Date.parse('2026-12-10T20:00:00.000Z'));
    clearScreenChat(Date.parse('2026-12-10T21:00:00.000Z'));
    expect(getScreenChatCleared().clearedAt).toBe('2026-12-10T21:00:00.000Z');
    expect((db.prepare('select count(*) as n from screen_chat_clear').get() as { n: number }).n).toBe(1);
  });

  // Hide-only: nothing is deleted or moderated, so the dashboard keeps every message.
  test('changes no chat row and sends no moderation event', () => {
    seedMessage('before-1', '2026-12-10T20:41:00.000Z');
    seedMessage('before-2', '2026-12-10T20:41:30.000Z');
    clearScreenChat(Date.parse('2026-12-10T20:42:00.000Z'));
    expect(deletedRows()).toBe(0);
    expect((db.prepare('select count(*) as n from chat_messages').get() as { n: number }).n).toBe(2);
    expect(emitted.some(e => e.event === 'chat:moderated')).toBe(false);
  });

  // A restart is a fresh process reading the same file: the module holds no copy of its
  // own, so what is in the table is what every reader gets.
  test('is read back from the database, so it survives a restart', () => {
    db.prepare("insert into screen_chat_clear (id, cleared_at) values (1, '2026-12-09T03:15:00.000Z')").run();
    expect(getScreenChatCleared()).toEqual({ clearedAt: '2026-12-09T03:15:00.000Z' });

    clearScreenChat(Date.parse('2026-12-10T20:42:00.000Z'));
    const stored = db.prepare('select cleared_at as clearedAt from screen_chat_clear where id = 1').get();
    expect(stored).toEqual({ clearedAt: '2026-12-10T20:42:00.000Z' });
  });

  test('its event is one an overlay connection may receive', () => {
    expect(isOverlayEvent('overlay:chat-cleared')).toBe(true);
  });
});

describe('the watermark routes', () => {
  const OPERATOR = 'operator-secret-token';
  let server: Server;
  let base = '';
  let savedToken = '';

  beforeAll(async () => {
    savedToken = config.dashboardToken;
    config.dashboardToken = OPERATOR;
    const app = express();
    app.use(express.json());
    app.use('/api', requireDashboardToken);
    registerScreenChatRoutes(app);
    server = app.listen(0);
    await new Promise<void>(resolve => server.once('listening', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/overlay/chat-cleared`;
  });

  afterAll(async () => {
    config.dashboardToken = savedToken;
    await new Promise<void>(resolve => server.close(() => resolve()));
  });

  test('the overlay token can read the watermark, so a refreshed source seeds itself', async () => {
    clearScreenChat(Date.parse('2026-12-10T20:42:00.000Z'));
    const response = await fetch(`${base}?token=${getOverlayToken()}`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ clearedAt: '2026-12-10T20:42:00.000Z' });
  });

  test('the overlay token cannot clear the screen', async () => {
    const response = await fetch(`${base}?token=${getOverlayToken()}`, { method: 'POST' });
    expect(response.status).toBe(403);
    expect(getScreenChatCleared()).toEqual({ clearedAt: null });
    expect(emitted).toEqual([]);
  });

  test('no token cannot read or clear it', async () => {
    expect((await fetch(base)).status).toBe(401);
    expect((await fetch(base, { method: 'POST' })).status).toBe(401);
    expect(getScreenChatCleared()).toEqual({ clearedAt: null });
  });

  test('the operator can clear it', async () => {
    const response = await fetch(base, { method: 'POST', headers: { Authorization: `Bearer ${OPERATOR}` } });
    expect(response.status).toBe(200);
    const body = await response.json() as { clearedAt: string | null };
    expect(body.clearedAt).not.toBeNull();
    expect(getScreenChatCleared()).toEqual(body);
  });
});

describe('/clear from the dashboard command bar', () => {
  beforeEach(() => {
    db.exec("delete from schema_migrations where id like 'seed-builtin%'");
    db.exec("delete from automation_triggers where kind = 'dashboard_slash'");
  });

  function dispatcher() {
    const executor = createActionExecutor({ resolveMedia: () => null, state: new RuntimeState() });
    return createTriggerDispatcher({
      runAction: (actionId, context, options) => executor.runAction(actionId, context, options),
      getActiveModuleId: () => null,
      getBotLogin: () => null,
    });
  }

  test('the seeded /clear sets the watermark, deletes nothing, and says so', async () => {
    seedMessage('on-screen', new Date(Date.now() - 60_000).toISOString());
    seedBuiltInSlashCommands();

    const before = Date.now();
    const result = await dispatcher().handleSlashCommand('/clear');

    expect(result).toMatchObject({ ok: true, message: 'Cleared the on-screen chat.' });
    const clearedAt = getScreenChatCleared().clearedAt;
    expect(clearedAt).not.toBeNull();
    expect(Date.parse(clearedAt!)).toBeGreaterThanOrEqual(before - 1000);
    expect(emitted.filter(e => e.event === 'overlay:chat-cleared')).toHaveLength(1);
    expect(deletedRows()).toBe(0);
  });
});
