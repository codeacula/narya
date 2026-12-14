import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from 'bun:test';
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
const { SEEDED_QUEUE_IDS, getPlaybackEngine, registerQueueRoutes } = await import('./queues');

beforeEach(() => {
  emitted.length = 0;
});

// Stop all pauses the real seeded queues in the shared database: put them back.
afterEach(() => {
  const engine = getPlaybackEngine();
  engine.resumeAll();
  engine.dropAll();
  for (const queue of engine.snapshot().queues) engine.resume(queue.id);
});

describe('stop all media', () => {
  test('broadcasts media:stop with only the time it was sent', () => {
    const payload = stopAllMedia(Date.parse('2026-12-11T20:42:00.000Z'));
    expect(payload.stoppedAt).toBe('2026-12-11T20:42:00.000Z');
    expect(emitted.filter(entry => entry.event === 'media:stop'))
      .toEqual([{ event: 'media:stop', payload: { stoppedAt: '2026-12-11T20:42:00.000Z' } }]);
  });

  // Stop all is a hold (Code's rule, 2026-12): what is playing in every queue is cut (and
  // told to stop) and put back at the front of its queue, every queue is paused, and
  // nothing waiting starts. Resume all plays the cut items again, from the start.
  test('cuts what is playing, puts it back first in line, and pauses every queue', () => {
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

    const result = stopAllMedia(Date.parse('2026-12-11T20:42:00.000Z'));

    expect(started).toEqual(['raid alert', 'dinosaur', 'hello chat']);
    expect(stopped.sort()).toEqual(['dinosaur', 'hello chat', 'raid alert']);
    expect(result.held.sort()).toEqual([SEEDED_QUEUE_IDS.alerts, SEEDED_QUEUE_IDS.media, SEEDED_QUEUE_IDS.tts].sort());
    const waiting = (id: string) => engine.snapshot().queues.find(queue => queue.id === id)!.waiting.map(entry => entry.label);
    for (const queue of engine.snapshot().queues) {
      expect(queue.current).toBeNull();
      expect(queue.paused).toBe(true);
      expect(queue.heldByStopAll).toBe(true);
    }
    expect(waiting(SEEDED_QUEUE_IDS.alerts)).toEqual(['raid alert', 'sub alert']);
    expect(waiting(SEEDED_QUEUE_IDS.media)).toEqual(['dinosaur', 'quack']);
    expect(waiting(SEEDED_QUEUE_IDS.tts)).toEqual(['hello chat']);
    expect(result.queues).toEqual(engine.snapshot());
    // The overlays still get the stop; each item that was playing is also stopped by id
    // (playback:stop), the same event a Skip sends; operators see the held queues.
    expect(emitted.map(entry => entry.event).sort()).toEqual(['media:stop', 'playback:stop', 'playback:stop', 'playback:stop', 'queues:updated']);
    expect(emitted.filter(entry => entry.event === 'playback:stop').map(entry => (entry.payload as { itemId: string }).itemId).sort())
      .toEqual([raid, dinosaur, hello].sort());
    expect(emitted.filter(entry => entry.event === 'playback:stop').every(entry => Object.keys(entry.payload as object).join() === 'itemId')).toBe(true);
    expect(emitted.find(entry => entry.event === 'media:stop')!.payload).toEqual({ stoppedAt: '2026-12-11T20:42:00.000Z' });

    // Resume all: the cut items play again, first in their queues.
    engine.resumeAll();
    expect(started).toEqual(['raid alert', 'dinosaur', 'hello chat', 'raid alert', 'dinosaur', 'hello chat']);
  });

  // Without this the event would never reach /overlay/sounds or /overlay/clips, which
  // connect with the overlay token.
  test('its event is one an overlay connection may receive', () => {
    expect(isOverlayEvent('media:stop')).toBe(true);
    expect(isOverlayEvent('playback:stop')).toBe(true);
  });
});

describe('POST /api/media/stop and POST /api/queues/resume-all', () => {
  const OPERATOR = 'operator-secret-token';
  let server: Server;
  let url = '';
  let base = '';
  let savedToken = '';

  beforeAll(async () => {
    savedToken = config.dashboardToken;
    config.dashboardToken = OPERATOR;
    const app = express();
    app.use(express.json());
    app.use('/api', requireDashboardToken);
    registerMediaStopRoutes(app);
    registerQueueRoutes(app);
    server = app.listen(0);
    await new Promise<void>(resolve => server.once('listening', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    url = `${base}/api/media/stop`;
  });

  afterAll(async () => {
    config.dashboardToken = savedToken;
    await new Promise<void>(resolve => server.close(() => resolve()));
  });

  test('the operator can stop everything, and Resume all resumes only what Stop all paused', async () => {
    const engine = getPlaybackEngine();
    engine.pause(SEEDED_QUEUE_IDS.tts); // the operator's own pause
    emitted.length = 0;
    const response = await fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${OPERATOR}` } });
    expect(response.status).toBe(200);
    const body = await response.json() as { stoppedAt: string; held: string[]; queues: { queues: Array<{ id: string; paused: boolean; heldByStopAll: boolean }> } };
    expect(Number.isFinite(Date.parse(body.stoppedAt))).toBe(true);
    expect(body.held.sort()).toEqual([SEEDED_QUEUE_IDS.alerts, SEEDED_QUEUE_IDS.media].sort());
    // The overlays get only the time, never the queue detail.
    expect(emitted.find(entry => entry.event === 'media:stop')!.payload).toEqual({ stoppedAt: body.stoppedAt });

    const resumed = await fetch(`${base}/api/queues/resume-all`, { method: 'POST', headers: { Authorization: `Bearer ${OPERATOR}` } });
    expect(resumed.status).toBe(200);
    const state = await resumed.json() as { queues: Array<{ id: string; paused: boolean; heldByStopAll: boolean }> };
    expect(state.queues.map(queue => [queue.id, queue.paused, queue.heldByStopAll])).toEqual([
      [SEEDED_QUEUE_IDS.alerts, false, false],
      [SEEDED_QUEUE_IDS.media, false, false],
      [SEEDED_QUEUE_IDS.tts, true, false],
    ]);
  });

  // A browser source URL is a long-lived credential in OBS's config: it may obey a stop,
  // never send one, nor resume.
  test('the overlay token cannot send a stop or a resume', async () => {
    const response = await fetch(`${url}?token=${getOverlayToken()}`, { method: 'POST' });
    expect(response.status).toBe(403);
    const resume = await fetch(`${base}/api/queues/resume-all?token=${getOverlayToken()}`, { method: 'POST' });
    expect(resume.status).toBe(403);
    expect(emitted).toEqual([]);
  });

  test('no token cannot send a stop', async () => {
    const response = await fetch(url, { method: 'POST' });
    expect(response.status).toBe(401);
    expect(emitted).toEqual([]);
  });
});
