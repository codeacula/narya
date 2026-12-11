import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from 'bun:test';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

// Spy on broadcast (static imports are hoisted, so the modules under test are imported
// dynamically after the mock is installed) — the same pattern as screenChat.test.ts.
const emitted: Array<{ event: string; payload: unknown }> = [];
const realtime = await import('./realtime');
mock.module('./realtime', () => ({
  ...realtime,
  broadcast: (event: string, payload: unknown) => { emitted.push({ event, payload }); },
}));

const { default: express } = await import('express');
const { config } = await import('./config');
const { getOverlayToken, isOverlayEvent, requireDashboardToken } = await import('./auth');
const { registerMediaStopRoutes, stopAllMedia } = await import('./mediaStop');

beforeEach(() => {
  emitted.length = 0;
});

describe('stop all media', () => {
  test('broadcasts media:stop with only the time it was sent', () => {
    const payload = stopAllMedia(Date.parse('2026-12-11T20:42:00.000Z'));
    expect(payload).toEqual({ stoppedAt: '2026-12-11T20:42:00.000Z' });
    expect(emitted).toEqual([{ event: 'media:stop', payload: { stoppedAt: '2026-12-11T20:42:00.000Z' } }]);
  });

  // Without this the event would never reach /overlay/sounds or /overlay/clips, which
  // connect with the overlay token.
  test('its event is one an overlay connection may receive', () => {
    expect(isOverlayEvent('media:stop')).toBe(true);
  });
});

describe('POST /api/media/stop', () => {
  const OPERATOR = 'operator-secret-token';
  let server: Server;
  let url = '';
  let savedToken = '';

  beforeAll(async () => {
    savedToken = config.dashboardToken;
    config.dashboardToken = OPERATOR;
    const app = express();
    app.use(express.json());
    app.use('/api', requireDashboardToken);
    registerMediaStopRoutes(app);
    server = app.listen(0);
    await new Promise<void>(resolve => server.once('listening', resolve));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/media/stop`;
  });

  afterAll(async () => {
    config.dashboardToken = savedToken;
    await new Promise<void>(resolve => server.close(() => resolve()));
  });

  test('the operator can stop everything', async () => {
    const response = await fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${OPERATOR}` } });
    expect(response.status).toBe(200);
    const body = await response.json() as { stoppedAt: string };
    expect(Number.isFinite(Date.parse(body.stoppedAt))).toBe(true);
    expect(emitted).toEqual([{ event: 'media:stop', payload: body }]);
  });

  // A browser source URL is a long-lived credential in OBS's config: it may obey a stop,
  // never send one.
  test('the overlay token cannot send a stop', async () => {
    const response = await fetch(`${url}?token=${getOverlayToken()}`, { method: 'POST' });
    expect(response.status).toBe(403);
    expect(emitted).toEqual([]);
  });

  test('no token cannot send a stop', async () => {
    const response = await fetch(url, { method: 'POST' });
    expect(response.status).toBe(401);
    expect(emitted).toEqual([]);
  });
});
