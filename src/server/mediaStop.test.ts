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
const { SEEDED_QUEUE_IDS, getPlaybackEngine } = await import('./queues');

beforeEach(() => {
  emitted.length = 0;
});

describe('stop all media', () => {
  test('broadcasts media:stop with only the time it was sent', () => {
    const payload = stopAllMedia(Date.parse('2026-12-11T20:42:00.000Z'));
    expect(payload).toEqual({ stoppedAt: '2026-12-11T20:42:00.000Z' });
    expect(emitted).toEqual([{ event: 'media:stop', payload: { stoppedAt: '2026-12-11T20:42:00.000Z' } }]);
  });

  // Stop all means everything: what is playing in every queue ends (and is told to stop),
  // and nothing waiting starts afterwards.
  test('ends what is playing and clears what is waiting in every queue', () => {
    const engine = getPlaybackEngine();
    const started: string[] = [];
    const stopped: string[] = [];
    const item = (label: string, video = false) => ({
      label,
      kind: 'clip' as const,
      video,
      run: () => { started.push(label); },
      stop: () => { stopped.push(label); },
    });
    engine.enqueue(SEEDED_QUEUE_IDS.alerts, item('raid alert', true));
    engine.enqueue(SEEDED_QUEUE_IDS.alerts, item('sub alert'));
    const dinosaur = engine.enqueue(SEEDED_QUEUE_IDS.media, item('dinosaur'));
    engine.enqueue(SEEDED_QUEUE_IDS.media, item('quack'));
    const hello = engine.enqueue(SEEDED_QUEUE_IDS.tts, item('hello chat'));
    const raid = engine.snapshot().queues.find(queue => queue.id === SEEDED_QUEUE_IDS.alerts)!.current!.id;
    emitted.length = 0;

    stopAllMedia(Date.parse('2026-12-11T20:42:00.000Z'));

    expect(started).toEqual(['raid alert', 'dinosaur', 'hello chat']);
    expect(stopped.sort()).toEqual(['dinosaur', 'hello chat', 'raid alert']);
    for (const queue of engine.snapshot().queues) {
      expect(queue.current).toBeNull();
      expect(queue.waiting).toEqual([]);
    }
    // The overlays still get the stop, and operators see the emptied queues. Each item
    // that was playing is also stopped by id (playback:stop), the same event a Skip sends.
    expect(emitted.map(entry => entry.event).sort()).toEqual(['media:stop', 'playback:stop', 'playback:stop', 'playback:stop', 'queues:updated']);
    expect(emitted.filter(entry => entry.event === 'playback:stop').map(entry => (entry.payload as { itemId: string }).itemId).sort())
      .toEqual([raid, dinosaur, hello].sort());
    expect(emitted.filter(entry => entry.event === 'playback:stop').every(entry => Object.keys(entry.payload as object).join() === 'itemId')).toBe(true);
    const updated = emitted.find(entry => entry.event === 'queues:updated')!.payload as { queues: unknown[] };
    expect(updated).toEqual(engine.snapshot());
  });

  // Without this the event would never reach /overlay/sounds or /overlay/clips, which
  // connect with the overlay token.
  test('its event is one an overlay connection may receive', () => {
    expect(isOverlayEvent('media:stop')).toBe(true);
    expect(isOverlayEvent('playback:stop')).toBe(true);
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
