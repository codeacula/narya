import { describe, expect, test } from 'bun:test';
import { PLAYBACK_QUEUE_HISTORY_LIMIT, type PlaybackQueueItemKind, type PlaybackQueuesState } from '../shared/api';
import {
  DEFAULT_ITEM_TIMEOUT_MS,
  ITEM_TIMEOUT_GRACE_MS,
  createPlaybackEngine,
  itemTimeoutMs,
  type PlaybackItem,
  type QueueRow,
  type QueueStore,
} from './playbackQueue';

/** An in-memory QueueStore, standing in for the SQLite one (queues.ts). */
function memoryStore(names: string[]): QueueStore & { rows: QueueRow[] } {
  const stamp = '2026-12-13T00:00:00.000Z';
  const rows: QueueRow[] = names.map((name, position) => ({
    id: name.toLowerCase(), name, position, paused: false, createdAt: stamp, updatedAt: stamp,
  }));
  return {
    rows,
    list: () => [...rows].sort((a, b) => a.position - b.position),
    get: id => rows.find(row => row.id === id) ?? null,
    setPaused: (id, paused) => {
      const row = rows.find(candidate => candidate.id === id);
      if (row) row.paused = paused;
      return row ?? null;
    },
  };
}

/** Manual timers: nothing fires until the test advances the clock. */
function fakeTimers() {
  let clock = 0;
  let nextHandle = 1;
  const pending = new Map<number, { at: number; fn: () => void; ms: number }>();
  return {
    port: {
      set: (fn: () => void, ms: number) => {
        const handle = nextHandle++;
        pending.set(handle, { at: clock + ms, fn, ms });
        return handle;
      },
      clear: (handle: unknown) => { pending.delete(handle as number); },
    },
    advance(ms: number) {
      clock += ms;
      for (;;) {
        const due = [...pending.entries()].filter(([, timer]) => timer.at <= clock).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) return;
        pending.delete(due[0]);
        due[1].fn();
      }
    },
    armed: () => [...pending.values()].map(timer => timer.ms),
  };
}

function setup(names = ['Alerts', 'Media', 'TTS']) {
  const store = memoryStore(names);
  const timers = fakeTimers();
  const started: string[] = [];
  const stopped: string[] = [];
  const changes: PlaybackQueuesState[] = [];
  let seq = 0;
  const engine = createPlaybackEngine({
    store,
    timers: timers.port,
    now: () => new Date(Date.UTC(2026, 11, 13, 0, 0, seq)),
    newId: () => `item-${++seq}`,
    onChange: state => { changes.push(state); },
    log: () => {},
  });
  function item(label: string, options: Partial<PlaybackItem> = {}): PlaybackItem {
    return {
      label,
      kind: 'clip' as PlaybackQueueItemKind,
      video: false,
      run: () => { started.push(label); },
      stop: () => { stopped.push(label); },
      ...options,
    };
  }
  const queue = (id: string) => engine.snapshot().queues.find(entry => entry.id === id)!;
  return { store, timers, engine, started, stopped, changes, item, queue };
}

describe('playback queue engine', () => {
  test('plays one item at a time per queue, in arrival order', () => {
    const { engine, started, item, queue } = setup();
    const first = engine.enqueue('media', item('one'));
    engine.enqueue('media', item('two'));
    engine.enqueue('media', item('three'));
    expect(started).toEqual(['one']);
    expect(queue('media').current?.label).toBe('one');
    expect(queue('media').waiting.map(entry => entry.label)).toEqual(['two', 'three']);

    expect(engine.finish(first)).toBe(true);
    expect(started).toEqual(['one', 'two']);
    engine.finish(queue('media').current!.id);
    expect(started).toEqual(['one', 'two', 'three']);
    engine.finish(queue('media').current!.id);
    expect(queue('media').current).toBeNull();
    expect(queue('media').waiting).toEqual([]);
  });

  test('two queues play at the same time', () => {
    const { engine, started, item, queue } = setup();
    engine.enqueue('alerts', item('sub alert', { kind: 'alert' }));
    engine.enqueue('media', item('dinosaur'));
    expect(started).toEqual(['sub alert', 'dinosaur']);
    expect(queue('alerts').current?.label).toBe('sub alert');
    expect(queue('media').current?.label).toBe('dinosaur');
  });

  test('a second video waits for the first, even from another queue', () => {
    const { engine, started, item, queue } = setup();
    const first = engine.enqueue('alerts', item('raid video', { video: true }));
    engine.enqueue('media', item('clip video', { video: true }));
    expect(started).toEqual(['raid video']);
    expect(queue('media').current).toBeNull();
    expect(queue('media').waitingForVideo).toBe(true);

    engine.finish(first);
    expect(started).toEqual(['raid video', 'clip video']);
    expect(queue('media').waitingForVideo).toBe(false);
  });

  test('audio in another queue does not wait for a video', () => {
    const { engine, started, item } = setup();
    engine.enqueue('media', item('clip video', { video: true }));
    engine.enqueue('alerts', item('follow sound', { kind: 'sound' }));
    engine.enqueue('tts', item('hello chat', { kind: 'tts' }));
    expect(started).toEqual(['clip video', 'follow sound', 'hello chat']);
  });

  test('a queue held behind a video keeps its order (audio behind it does not jump ahead)', () => {
    const { engine, started, item } = setup();
    const first = engine.enqueue('alerts', item('raid video', { video: true }));
    engine.enqueue('media', item('clip video', { video: true }));
    engine.enqueue('media', item('quack'));
    expect(started).toEqual(['raid video']);
    engine.finish(first);
    expect(started).toEqual(['raid video', 'clip video']);
  });

  test('waiting videos take the screen in the order they arrived', () => {
    const { engine, started, item } = setup();
    const first = engine.enqueue('tts', item('video A', { video: true }));
    engine.enqueue('media', item('video B', { video: true }));
    engine.enqueue('alerts', item('video C', { video: true }));
    engine.finish(first);
    expect(started).toEqual(['video A', 'video B']);
  });

  test('a paused queue holds what arrives and plays it in order on resume', () => {
    const { engine, started, item, queue } = setup();
    expect(engine.pause('media')).toBe(true);
    engine.enqueue('media', item('one'));
    engine.enqueue('media', item('two'));
    engine.enqueue('alerts', item('alert', { kind: 'alert' }));
    expect(started).toEqual(['alert']);
    expect(queue('media').paused).toBe(true);
    expect(queue('media').waiting.map(entry => entry.label)).toEqual(['one', 'two']);

    expect(engine.resume('media')).toBe(true);
    expect(started).toEqual(['alert', 'one']);
    engine.finish(queue('media').current!.id);
    expect(started).toEqual(['alert', 'one', 'two']);
  });

  test('pausing lets the playing item finish but starts nothing after it', () => {
    const { engine, started, item, queue } = setup();
    const first = engine.enqueue('media', item('one'));
    engine.enqueue('media', item('two'));
    engine.pause('media');
    expect(queue('media').current?.label).toBe('one');
    engine.finish(first);
    expect(started).toEqual(['one']);
    expect(queue('media').current).toBeNull();
    expect(queue('media').waiting.map(entry => entry.label)).toEqual(['two']);
  });

  test('pause and resume of an unknown queue report false', () => {
    const { engine } = setup();
    expect(engine.pause('nope')).toBe(false);
    expect(engine.resume('nope')).toBe(false);
  });

  test('skip ends the playing item (telling it to stop) and plays the next', () => {
    const { engine, started, stopped, item, queue } = setup();
    engine.enqueue('media', item('one'));
    engine.enqueue('media', item('two'));
    expect(engine.skip('media')).toBe(true);
    expect(stopped).toEqual(['one']);
    expect(started).toEqual(['one', 'two']);
    expect(queue('media').current?.label).toBe('two');
  });

  test('skip with nothing playing reports false', () => {
    const { engine } = setup();
    expect(engine.skip('media')).toBe(false);
  });

  // The overlays obey playback:stop, which the composition root sends from onCut. Only a
  // cut item is named: one that finished or timed out is already off the overlay (or is
  // a long clip the overlay is still allowed to finish).
  test('onCut names each item cut short (skip, Stop all, queue deleted), and nothing else', () => {
    const cut: string[] = [];
    const store = memoryStore(['Alerts', 'Media', 'TTS']);
    const timers = fakeTimers();
    let seq = 0;
    const engine = createPlaybackEngine({
      store,
      timers: timers.port,
      newId: () => `item-${++seq}`,
      onCut: itemId => { cut.push(itemId); },
      log: () => {},
    });
    const item = (label: string, options: Partial<PlaybackItem> = {}): PlaybackItem => ({ label, kind: 'clip', video: false, run: () => {}, ...options });

    const skipped = engine.enqueue('media', item('skipped clip'));
    const alert = engine.enqueue('alerts', item('alert'));
    engine.skip('media');
    expect(cut).toEqual([skipped]);

    engine.finish(alert);
    const timedOut = engine.enqueue('alerts', item('wedged', { durationMs: 1_000 }));
    timers.advance(1_000 + ITEM_TIMEOUT_GRACE_MS);
    expect(engine.snapshot().queues.find(queue => queue.id === 'alerts')!.current).toBeNull();
    expect(cut).toEqual([skipped]);
    expect(timedOut).toBe('item-3');

    const tts = engine.enqueue('tts', item('line'));
    const media = engine.enqueue('media', item('clip'));
    engine.enqueue('media', item('waiting clip'));
    engine.stopAll();
    expect(cut.slice(1).sort()).toEqual([media, tts].sort());
    // The replays Resume all starts are new items, not cuts.
    engine.resumeAll();

    const doomed = engine.enqueue('alerts', item('in a deleted queue'));
    store.rows.splice(store.rows.findIndex(row => row.id === 'alerts'), 1);
    engine.forgetQueue('alerts');
    expect(cut.at(-1)).toBe(doomed);
    expect(cut).toHaveLength(4);
  });

  test('a throwing onCut is logged and does not stop the queue moving on', () => {
    const logged: string[] = [];
    const started: string[] = [];
    const engine = createPlaybackEngine({
      store: memoryStore(['Media']),
      timers: fakeTimers().port,
      onCut: () => { throw new Error('socket down'); },
      log: message => { logged.push(message); },
    });
    const item = (label: string): PlaybackItem => ({ label, kind: 'clip', video: false, run: () => { started.push(label); } });
    engine.enqueue('media', item('one'));
    engine.enqueue('media', item('two'));
    expect(engine.skip('media')).toBe(true);
    expect(started).toEqual(['one', 'two']);
    expect(logged.some(message => message.includes('overlays to stop "one"'))).toBe(true);
  });

  test('remove drops a waiting item and refuses the playing one', () => {
    const { engine, started, item, queue } = setup();
    const playing = engine.enqueue('media', item('one'));
    const waiting = engine.enqueue('media', item('two'));
    engine.enqueue('media', item('three'));
    expect(engine.remove('media', waiting)).toBe('removed');
    expect(engine.remove('media', playing)).toBe('playing');
    expect(engine.remove('media', 'nope')).toBe('not_found');
    expect(engine.remove('alerts', waiting)).toBe('not_found');
    engine.finish(playing);
    expect(started).toEqual(['one', 'three']);
    expect(queue('media').waiting).toEqual([]);
  });

  test('clear drops every waiting item and leaves the playing one', () => {
    const { engine, started, stopped, item, queue } = setup();
    const playing = engine.enqueue('media', item('one'));
    engine.enqueue('media', item('two'));
    engine.enqueue('media', item('three'));
    expect(engine.clear('media')).toBe(2);
    expect(queue('media').current?.label).toBe('one');
    expect(queue('media').waiting).toEqual([]);
    expect(stopped).toEqual([]);
    engine.finish(playing);
    expect(started).toEqual(['one']);
  });

  test('a wedged item is freed by its timeout', () => {
    const { engine, started, timers, item, queue } = setup();
    engine.enqueue('media', item('never acked', { durationMs: 5_000 }));
    engine.enqueue('media', item('next'));
    timers.advance(5_000 + ITEM_TIMEOUT_GRACE_MS - 1);
    expect(started).toEqual(['never acked']);
    timers.advance(1);
    expect(started).toEqual(['never acked', 'next']);
    expect(queue('media').current?.label).toBe('next');
  });

  test('a timed-out video gives up the screen', () => {
    const { engine, started, timers, item } = setup();
    engine.enqueue('alerts', item('wedged video', { video: true }));
    engine.enqueue('media', item('next video', { video: true }));
    timers.advance(DEFAULT_ITEM_TIMEOUT_MS);
    expect(started).toEqual(['wedged video', 'next video']);
  });

  test('a finished item does not time out later and wrongly end its successor', () => {
    const { engine, started, timers, item, queue } = setup();
    const first = engine.enqueue('media', item('one', { durationMs: 1_000 }));
    engine.enqueue('media', item('two', { durationMs: 60_000 }));
    engine.finish(first);
    expect(timers.armed()).toEqual([60_000 + ITEM_TIMEOUT_GRACE_MS]);
    timers.advance(1_000 + ITEM_TIMEOUT_GRACE_MS);
    expect(queue('media').current?.label).toBe('two');
    expect(started).toEqual(['one', 'two']);
  });

  test('finish is idempotent and ignores ids that are not playing', () => {
    const { engine, started, item } = setup();
    const playing = engine.enqueue('media', item('one'));
    const waiting = engine.enqueue('media', item('two'));
    engine.enqueue('media', item('three'));
    // A waiting id was never handed to an overlay, so it cannot be finished.
    expect(engine.finish(waiting)).toBe(false);
    expect(engine.finish('never-issued')).toBe(false);
    expect(started).toEqual(['one']);
    expect(engine.finish(playing)).toBe(true);
    expect(engine.finish(playing)).toBe(false);
    expect(started).toEqual(['one', 'two']);
  });

  test('a run that throws frees its queue instead of wedging it', () => {
    const { engine, started, item, queue } = setup();
    // Queued behind a pause so both are waiting when the broken one starts: the next
    // must start in the same pass, not on some later, unrelated event.
    engine.pause('media');
    engine.enqueue('media', item('broken', { run: () => { throw new Error('boom'); } }));
    engine.enqueue('media', item('next'));
    engine.resume('media');
    expect(started).toEqual(['next']);
    expect(queue('media').current?.label).toBe('next');
  });

  test('a run that rejects frees its queue', async () => {
    const { engine, started, item, queue } = setup();
    engine.enqueue('media', item('broken', { run: () => Promise.reject(new Error('boom')) }));
    engine.enqueue('media', item('next'));
    await Promise.resolve();
    await Promise.resolve();
    expect(started).toEqual(['next']);
    expect(queue('media').current?.label).toBe('next');
  });

  test('a run that finishes its own item synchronously still advances cleanly', () => {
    const { engine, started, item } = setup();
    engine.enqueue('media', item('instant', { run: id => { started.push('instant'); engine.finish(id); } }));
    engine.enqueue('media', item('next'));
    expect(started).toEqual(['instant', 'next']);
  });

  test('the run is handed its own item id', () => {
    const { engine, item } = setup();
    let seen = '';
    const id = engine.enqueue('media', item('one', { run: itemId => { seen = itemId; } }));
    expect(seen).toBe(id);
  });

  test('dropAll ends everything playing and clears every queue', () => {
    const { engine, started, stopped, item, queue } = setup();
    engine.enqueue('alerts', item('alert', { video: true }));
    engine.enqueue('alerts', item('alert 2'));
    engine.enqueue('media', item('clip', { video: true }));
    engine.enqueue('media', item('clip 2'));
    engine.pause('tts');
    engine.enqueue('tts', item('held tts'));
    engine.dropAll();
    expect(stopped).toEqual(['alert']);
    expect(started).toEqual(['alert']);
    for (const id of ['alerts', 'media', 'tts']) {
      expect(queue(id).current).toBeNull();
      expect(queue(id).waiting).toEqual([]);
    }
    // Paused stays paused: dropAll empties the queues, it does not change their switches.
    expect(queue('tts').paused).toBe(true);
    expect(queue('alerts').paused).toBe(false);
    // And the video slot is free again.
    engine.enqueue('media', item('after', { video: true }));
    expect(started).toEqual(['alert', 'after']);
  });

  test('enqueue to an unknown queue throws', () => {
    const { engine, item } = setup();
    expect(() => engine.enqueue('nope', item('x'))).toThrow();
  });

  test('forgetQueue drops a deleted queue and frees its video slot', () => {
    const { engine, started, stopped, item, store } = setup();
    engine.enqueue('media', item('clip', { video: true }));
    engine.enqueue('media', item('clip 2'));
    engine.enqueue('alerts', item('raid video', { video: true }));
    store.rows.splice(store.rows.findIndex(row => row.id === 'media'), 1);
    engine.forgetQueue('media');
    expect(stopped).toEqual(['clip']);
    expect(started).toEqual(['clip', 'raid video']);
    expect(engine.snapshot().queues.map(entry => entry.id)).toEqual(['alerts', 'tts']);
  });

  test('every change is announced with the full snapshot', () => {
    const { engine, changes, item } = setup();
    engine.enqueue('media', item('one', { source: 'reward · sorlus' }));
    const last = changes.at(-1)!;
    const media = last.queues.find(entry => entry.id === 'media')!;
    expect(media.current).toMatchObject({ label: 'one', kind: 'clip', source: 'reward · sorlus', video: false });
    expect(typeof media.current!.enqueuedAt).toBe('string');
    expect(typeof media.current!.startedAt).toBe('string');
    expect(last.queues.map(entry => entry.name)).toEqual(['Alerts', 'Media', 'TTS']);
  });

  test('a no-op (stop all with every queue already paused and nothing playing) announces nothing', () => {
    const { engine, changes } = setup();
    for (const id of ['alerts', 'media', 'tts']) engine.pause(id);
    changes.length = 0;
    expect(engine.stopAll()).toEqual({ held: [] });
    expect(changes).toEqual([]);
  });
});

/**
 * Every item that leaves a queue lands in that queue's history, newest first, with how
 * it left. This is what the operator inspects when something did not play.
 */
describe('queue history', () => {
  const history = (engine: ReturnType<typeof setup>['engine'], id: string) =>
    engine.snapshot().queues.find(entry => entry.id === id)!.history;
  const outcomes = (engine: ReturnType<typeof setup>['engine'], id: string) =>
    history(engine, id).map(entry => [entry.label, entry.outcome]);

  test('an acked item is played', () => {
    const { engine, item } = setup();
    const id = engine.enqueue('media', item('clip'));
    engine.finish(id);
    expect(outcomes(engine, 'media')).toEqual([['clip', 'played']]);
    const [entry] = history(engine, 'media');
    expect(entry!.id).toBe(id);
    expect(typeof entry!.startedAt).toBe('string');
    expect(typeof entry!.finishedAt).toBe('string');
    expect(entry!.error).toBeNull();
  });

  test('an item nothing acked is timed_out', () => {
    const { engine, timers, item } = setup();
    engine.enqueue('media', item('clip', { durationMs: 1_000 }));
    timers.advance(1_000 + ITEM_TIMEOUT_GRACE_MS);
    expect(outcomes(engine, 'media')).toEqual([['clip', 'timed_out']]);
  });

  test('a skipped item is skipped', () => {
    const { engine, item } = setup();
    engine.enqueue('media', item('clip'));
    engine.skip('media');
    expect(outcomes(engine, 'media')).toEqual([['clip', 'skipped']]);
  });

  test('a removed waiting item is removed, and never started', () => {
    const { engine, item } = setup();
    engine.enqueue('media', item('playing'));
    const waiting = engine.enqueue('media', item('waiting'));
    engine.remove('media', waiting);
    expect(outcomes(engine, 'media')).toEqual([['waiting', 'removed']]);
    expect(history(engine, 'media')[0]!.startedAt).toBeNull();
  });

  test('cleared items are cleared, oldest pushed first so the newest leads', () => {
    const { engine, item } = setup();
    engine.enqueue('media', item('playing'));
    engine.enqueue('media', item('two'));
    engine.enqueue('media', item('three'));
    engine.clear('media');
    expect(outcomes(engine, 'media')).toEqual([['three', 'cleared'], ['two', 'cleared']]);
  });

  test('Stop all marks what played as stopped; what waited stays waiting', () => {
    const { engine, item, queue } = setup();
    engine.enqueue('media', item('clip'));
    engine.enqueue('media', item('held clip'));
    engine.enqueue('tts', item('line'));
    engine.stopAll();
    expect(outcomes(engine, 'media')).toEqual([['clip', 'stopped']]);
    expect(outcomes(engine, 'tts')).toEqual([['line', 'stopped']]);
    expect(queue('media').waiting.map(entry => entry.label)).toEqual(['clip', 'held clip']);
    expect(queue('tts').waiting.map(entry => entry.label)).toEqual(['line']);
  });

  test('a run that throws or rejects is failed, with the message', async () => {
    const { engine, item } = setup();
    engine.enqueue('media', item('throws', { run: () => { throw new Error('no such file'); } }));
    engine.enqueue('tts', item('rejects', { run: () => Promise.reject(new Error('engine offline')) }));
    await Promise.resolve();
    await Promise.resolve();
    expect(history(engine, 'media')[0]).toMatchObject({ label: 'throws', outcome: 'failed', error: 'no such file' });
    expect(history(engine, 'tts')[0]).toMatchObject({ label: 'rejects', outcome: 'failed', error: 'engine offline' });
  });

  test('a reported part error makes an item that then ends on its own failed', () => {
    const { engine, timers, item } = setup();
    const acked = engine.enqueue('media', item('acked anyway'));
    expect(engine.reportError(acked, 'send_chat: Twitch said no')).toBe(true);
    engine.finish(acked);
    engine.enqueue('media', item('timed out', { durationMs: 1_000 }));
    const timedOut = engine.snapshot().queues.find(entry => entry.id === 'media')!.current!.id;
    engine.reportError(timedOut, 'tts: engine offline');
    timers.advance(1_000 + ITEM_TIMEOUT_GRACE_MS);
    expect(history(engine, 'media').map(entry => [entry.label, entry.outcome, entry.error])).toEqual([
      ['timed out', 'failed', 'tts: engine offline'],
      ['acked anyway', 'failed', 'send_chat: Twitch said no'],
    ]);
    expect(engine.reportError('never-issued', 'x')).toBe(false);
  });

  test('a part error after another part reached the viewer is partial (delivered), not failed', () => {
    const { engine, timers, item } = setup();
    const acked = engine.enqueue('media', item('clip played, chat line failed'));
    expect(engine.markDelivered(acked)).toBe(true);
    engine.reportError(acked, 'send_chat: Twitch bot login is required.');
    engine.finish(acked);
    // Order does not matter: the error first, then the overlay's ack.
    engine.enqueue('media', item('timed out after a banner', { durationMs: 1_000 }));
    const timedOut = engine.snapshot().queues.find(entry => entry.id === 'media')!.current!.id;
    engine.reportError(timedOut, 'tts: engine offline');
    engine.markDelivered(timedOut);
    timers.advance(1_000 + ITEM_TIMEOUT_GRACE_MS);
    expect(history(engine, 'media').map(entry => [entry.label, entry.outcome, entry.error])).toEqual([
      ['timed out after a banner', 'partial', 'tts: engine offline'],
      ['clip played, chat line failed', 'partial', 'send_chat: Twitch bot login is required.'],
    ]);
    // Only a playing item can be delivered.
    const waiting = engine.enqueue('media', item('playing'));
    const behind = engine.enqueue('media', item('behind'));
    expect(engine.markDelivered(waiting)).toBe(true);
    expect(engine.markDelivered(behind)).toBe(false);
    expect(engine.markDelivered('never-issued')).toBe(false);
  });

  test('delivered with no part error is simply played; a timeout with no error stays timed_out', () => {
    const { engine, timers, item } = setup();
    const played = engine.enqueue('media', item('ok'));
    engine.markDelivered(played);
    engine.finish(played);
    const late = engine.enqueue('media', item('half acked', { durationMs: 1_000 }));
    engine.markDelivered(late);
    timers.advance(1_000 + ITEM_TIMEOUT_GRACE_MS);
    expect(history(engine, 'media').map(entry => [entry.label, entry.outcome])).toEqual([
      ['half acked', 'timed_out'],
      ['ok', 'played'],
    ]);
  });

  test('a skip keeps its outcome even after a part error, and shows the error', () => {
    const { engine, item } = setup();
    const id = engine.enqueue('media', item('clip'));
    engine.reportError(id, 'play_media: refused');
    engine.skip('media');
    expect(history(engine, 'media')[0]).toMatchObject({ outcome: 'skipped', error: 'play_media: refused' });
  });

  test('keeps the last 50, newest first', () => {
    const { engine, item } = setup();
    for (let index = 0; index < 55; index += 1) engine.finish(engine.enqueue('media', item(`clip ${index}`)));
    const entries = history(engine, 'media');
    expect(entries).toHaveLength(PLAYBACK_QUEUE_HISTORY_LIMIT);
    expect(entries[0]!.label).toBe('clip 54');
    expect(entries.at(-1)!.label).toBe('clip 5');
  });

  test('a history entry is announced like any other change', () => {
    const { engine, changes, item } = setup();
    const id = engine.enqueue('media', item('clip'));
    engine.finish(id);
    expect(changes.at(-1)!.queues.find(entry => entry.id === 'media')!.history.map(entry => entry.outcome)).toEqual(['played']);
  });

  test('each item carries its detail: preview, parts, Action, trigger, viewer, lengths', () => {
    const { engine, item, queue } = setup();
    engine.enqueue('alerts', item('Sub alert · ada', {
      kind: 'alert',
      durationMs: 5_000,
      expectedMs: 5_000,
      preview: 'Ada subscribed!',
      plays: [{ kind: 'text', text: 'Ada subscribed!' }, { kind: 'media', label: 'Cheer', src: '/sounds/cheer.mp3', video: false }],
      action: { id: 'action-1', name: 'Sub alert' },
      trigger: { name: 'Subs', kind: 'twitch_event' },
      viewer: { login: 'ada', displayName: 'Ada' },
    }));
    expect(queue('alerts').current).toMatchObject({
      preview: 'Ada subscribed!',
      plays: [{ kind: 'text', text: 'Ada subscribed!' }, { kind: 'media', label: 'Cheer', src: '/sounds/cheer.mp3', video: false }],
      action: { id: 'action-1', name: 'Sub alert' },
      trigger: { name: 'Subs', kind: 'twitch_event' },
      viewer: { login: 'ada', displayName: 'Ada' },
      expectedMs: 5_000,
      timeoutMs: 5_000 + ITEM_TIMEOUT_GRACE_MS,
      video: false,
    });
    // An item with no detail still has every field, empty.
    engine.enqueue('media', item('bare'));
    expect(queue('media').current).toMatchObject({
      preview: null, plays: [], action: null, trigger: null, viewer: null, expectedMs: null, timeoutMs: DEFAULT_ITEM_TIMEOUT_MS,
    });
  });
});

describe('itemTimeoutMs', () => {
  test("prefers the asset's max duration, then the known duration, then the 60 s cap", () => {
    expect(itemTimeoutMs({ maxDurationMs: 3_000, durationMs: 9_000 })).toBe(3_000 + ITEM_TIMEOUT_GRACE_MS);
    expect(itemTimeoutMs({ durationMs: 9_000 })).toBe(9_000 + ITEM_TIMEOUT_GRACE_MS);
    expect(itemTimeoutMs({})).toBe(DEFAULT_ITEM_TIMEOUT_MS);
    expect(DEFAULT_ITEM_TIMEOUT_MS).toBe(60_000);
  });

  test('ignores durations that are not positive finite numbers', () => {
    expect(itemTimeoutMs({ maxDurationMs: 0, durationMs: Number.NaN })).toBe(DEFAULT_ITEM_TIMEOUT_MS);
    expect(itemTimeoutMs({ maxDurationMs: -5, durationMs: 4_000 })).toBe(4_000 + ITEM_TIMEOUT_GRACE_MS);
    expect(itemTimeoutMs({ maxDurationMs: null, durationMs: null })).toBe(DEFAULT_ITEM_TIMEOUT_MS);
  });
});

/**
 * Stop all is a hold, not a clear (Code's rule, 2026-12): it cuts what each queue plays,
 * puts it back at the front of its own queue, and pauses every queue that was running.
 * Resume all resumes exactly the queues Stop all paused.
 */
describe('Stop all holds, Resume all restores', () => {
  test('the cut item goes back to the front of its own queue, ahead of what waited', () => {
    const { engine, item, queue, started, stopped } = setup();
    const cut = engine.enqueue('media', item('clip', { video: true }));
    engine.enqueue('media', item('next clip'));
    engine.enqueue('alerts', item('alert'));
    engine.stopAll();
    expect(stopped.sort()).toEqual(['alert', 'clip']);
    expect(queue('media').current).toBeNull();
    expect(queue('media').waiting.map(entry => entry.label)).toEqual(['clip', 'next clip']);
    expect(queue('alerts').waiting.map(entry => entry.label)).toEqual(['alert']);
    // A new id: the cut play's id is in the history as stopped, and reaches nothing now.
    const requeued = queue('media').waiting[0]!;
    expect(requeued.id).not.toBe(cut);
    expect(requeued.startedAt).toBeNull();
    expect(engine.finish(cut)).toBe(false);
    expect(started).toEqual(['clip', 'alert']);
  });

  test('pauses only queues that were running, and Resume all restores exactly those', () => {
    const { engine, item, queue } = setup();
    engine.pause('tts'); // Code's own pause, before Stop all
    engine.enqueue('tts', item('held line'));
    engine.enqueue('media', item('clip'));
    expect(engine.stopAll()).toEqual({ held: ['alerts', 'media'] });
    expect(['alerts', 'media', 'tts'].map(id => queue(id).paused)).toEqual([true, true, true]);
    expect(['alerts', 'media', 'tts'].map(id => queue(id).heldByStopAll)).toEqual([true, true, false]);

    expect(engine.resumeAll().sort()).toEqual(['alerts', 'media']);
    expect(['alerts', 'media', 'tts'].map(id => queue(id).paused)).toEqual([false, false, true]);
    expect(['alerts', 'media', 'tts'].map(id => queue(id).heldByStopAll)).toEqual([false, false, false]);
    // Code's TTS pause still holds its line.
    expect(queue('tts').waiting.map(entry => entry.label)).toEqual(['held line']);
    // A second Resume all has nothing left to resume.
    expect(engine.resumeAll()).toEqual([]);
  });

  test('the requeued item plays again on Resume all, and settles once, as played', () => {
    const { engine, item, queue, started } = setup();
    const settled: Array<[string, string]> = [];
    const requeued: Array<[string, string]> = [];
    const first = engine.enqueue('alerts', item('sub alert', {
      onSettled: (itemId, outcome) => { settled.push([itemId, outcome]); },
      onRequeued: (previous, next) => { requeued.push([previous, next]); },
    }));
    engine.stopAll();
    // Cut, not settled: it is held, and will play.
    expect(settled).toEqual([]);
    const second = queue('alerts').waiting[0]!.id;
    expect(requeued).toEqual([[first, second]]);
    // A late ack for the cut play counts for nothing.
    expect(engine.finish(first)).toBe(false);
    expect(settled).toEqual([]);

    engine.resumeAll();
    expect(started).toEqual(['sub alert', 'sub alert']);
    expect(queue('alerts').current?.id).toBe(second);
    expect(engine.finish(second)).toBe(true);
    expect(settled).toEqual([[second, 'played']]);
    // History: the cut first, then the replay that played.
    expect(queue('alerts').history.map(entry => [entry.id, entry.outcome])).toEqual([[second, 'played'], [first, 'stopped']]);
  });

  test('resuming a held queue by hand clears its mark, so Resume all leaves it alone after', () => {
    const { engine, item, queue } = setup();
    engine.enqueue('media', item('clip'));
    engine.stopAll();
    engine.resume('media');
    expect(queue('media').heldByStopAll).toBe(false);
    engine.pause('media'); // now Code's pause
    expect(engine.resumeAll().sort()).toEqual(['alerts', 'tts']);
    expect(queue('media').paused).toBe(true);
  });

  test('pausing a held queue by hand makes the pause the operator\'s', () => {
    const { engine, queue } = setup();
    engine.stopAll();
    engine.pause('tts');
    expect(queue('tts').heldByStopAll).toBe(false);
    expect(engine.resumeAll().sort()).toEqual(['alerts', 'media']);
    expect(queue('tts').paused).toBe(true);
  });

  test('a cut item that was paused by Code before Stop all is requeued too, and its queue stays paused', () => {
    const { engine, item, queue } = setup();
    engine.enqueue('media', item('playing when paused'));
    engine.pause('media'); // pausing does not cut what plays
    engine.stopAll();
    expect(queue('media').current).toBeNull();
    expect(queue('media').waiting.map(entry => entry.label)).toEqual(['playing when paused']);
    engine.resumeAll();
    expect(queue('media').paused).toBe(true);
    expect(queue('media').current).toBeNull();
  });

  test('the Stop all mark is persisted through the store, and read back by a new engine', () => {
    const store = memoryStore(['Alerts', 'Media']);
    const marks: Array<[string, boolean]> = [];
    const persisted: QueueStore = {
      ...store,
      setHeldByStopAll: (id, held) => {
        marks.push([id, held]);
        const row = store.rows.find(candidate => candidate.id === id);
        if (row) row.heldByStopAll = held;
      },
    };
    const engine = createPlaybackEngine({ store: persisted, timers: fakeTimers().port, log: () => {} });
    engine.stopAll();
    expect(marks).toEqual([['alerts', true], ['media', true]]);
    // A restart: the new engine knows Stop all paused them.
    const after = createPlaybackEngine({ store: persisted, timers: fakeTimers().port, log: () => {} });
    expect(after.snapshot().queues.map(entry => entry.heldByStopAll)).toEqual([true, true]);
    expect(after.resumeAll()).toEqual(['alerts', 'media']);
    expect(store.rows.map(row => [row.paused, row.heldByStopAll])).toEqual([[false, false], [false, false]]);
  });
});

/** An item that leaves for good is told once how it left; a Stop all cut is not an end. */
describe('onSettled', () => {
  function settling() {
    const context = setup();
    const settled: Array<[string, string, string | null]> = [];
    const item = (label: string, options: Partial<PlaybackItem> = {}) => context.item(label, {
      onSettled: (itemId, outcome, error) => { settled.push([label, outcome, error]); void itemId; },
      ...options,
    });
    return { ...context, settled, item };
  }

  test('each way out is told once, after the change is announced', () => {
    const { engine, timers, item, settled, store } = settling();
    const played = engine.enqueue('media', item('played'));
    engine.finish(played);
    engine.enqueue('media', item('skipped'));
    engine.skip('media');
    engine.enqueue('media', item('times out', { durationMs: 1_000 }));
    const removed = engine.enqueue('media', item('removed'));
    engine.remove('media', removed);
    timers.advance(1_000 + ITEM_TIMEOUT_GRACE_MS);
    engine.enqueue('media', item('playing'));
    engine.enqueue('media', item('cleared'));
    engine.clear('media');
    engine.finish(engine.snapshot().queues.find(entry => entry.id === 'media')!.current!.id);
    engine.enqueue('alerts', item('fails', { run: () => { throw new Error('no file'); } }));
    engine.enqueue('tts', item('in a deleted queue'));
    engine.enqueue('tts', item('waiting in a deleted queue'));
    store.rows.splice(store.rows.findIndex(row => row.id === 'tts'), 1);
    engine.forgetQueue('tts');
    expect(settled).toEqual([
      ['played', 'played', null],
      ['skipped', 'skipped', null],
      ['removed', 'removed', null],
      ['times out', 'timed_out', null],
      ['cleared', 'cleared', null],
      ['playing', 'played', null],
      ['fails', 'failed', 'no file'],
      ['waiting in a deleted queue', 'stopped', null],
      ['in a deleted queue', 'stopped', null],
    ]);
  });

  test('a listener that throws is logged and the queue moves on', () => {
    const logged: string[] = [];
    const started: string[] = [];
    const engine = createPlaybackEngine({ store: memoryStore(['Media']), timers: fakeTimers().port, log: message => { logged.push(message); } });
    const first = engine.enqueue('media', {
      label: 'one', kind: 'clip', video: false, run: () => { started.push('one'); },
      onSettled: () => { throw new Error('twitch down'); },
    });
    engine.enqueue('media', { label: 'two', kind: 'clip', video: false, run: () => { started.push('two'); } });
    expect(engine.finish(first)).toBe(true);
    expect(started).toEqual(['one', 'two']);
    expect(logged.some(message => message.includes('"one" could not be reported'))).toBe(true);
  });

  test('setRedemption marks an item playing, waiting or finished', () => {
    const { engine, item, queue } = setup();
    const redemption = { id: 'r-1', status: 'pending' as const, detail: null };
    const playing = engine.enqueue('media', item('one', { redemption, runId: 'run-1' }));
    const waiting = engine.enqueue('media', item('two', { redemption: { ...redemption, id: 'r-2' } }));
    expect(queue('media').current).toMatchObject({ runId: 'run-1', redemption });
    expect(engine.setRedemption(waiting, { id: 'r-2', status: 'refunded', detail: null })).toBe(true);
    expect(queue('media').waiting[0]!.redemption?.status).toBe('refunded');
    engine.finish(playing);
    expect(engine.setRedemption(playing, { id: 'r-1', status: 'fulfilled', detail: null })).toBe(true);
    expect(queue('media').history[0]).toMatchObject({ id: playing, redemption: { status: 'fulfilled' } });
    expect(engine.setRedemption('nope', { id: 'x', status: 'error', detail: 'x' })).toBe(false);
  });
});

/**
 * C4: a queue's max waiting. An arrival at a full queue is dropped (`dropped`, with the
 * reason) and never runs; nothing already waiting is ever dropped, Stop all hold or not.
 */
describe('max waiting', () => {
  function capped(caps: Record<string, number | null>) {
    const ctx = setup();
    for (const row of ctx.store.rows) row.maxWaiting = caps[row.id] ?? null;
    return ctx;
  }

  test('an item arriving at a full queue is dropped with the reason, told once, and never runs', () => {
    const { engine, item, queue, started } = capped({ alerts: 2 });
    const settled: Array<[string, string, string | null]> = [];
    const onSettled = (id: string, outcome: string, error: string | null) => { settled.push([id, outcome, error]); };
    engine.enqueue('alerts', item('playing', { onSettled }));
    engine.enqueue('alerts', item('first', { onSettled }));
    engine.enqueue('alerts', item('second', { onSettled }));
    // The one playing does not count: two wait, so the queue is full now.
    expect(queue('alerts').waiting.map(entry => entry.label)).toEqual(['first', 'second']);
    const dropped = engine.enqueue('alerts', item('third', { onSettled }));
    expect(queue('alerts').waiting.map(entry => entry.label)).toEqual(['first', 'second']);
    expect(queue('alerts').history[0]).toMatchObject({
      id: dropped, label: 'third', outcome: 'dropped', error: 'Alerts was full: 2 waiting, max 2', startedAt: null,
    });
    expect(settled).toEqual([[dropped, 'dropped', 'Alerts was full: 2 waiting, max 2']]);
    expect(queue('alerts').maxWaiting).toBe(2);
    // The queue moves on normally, and only the three accepted items ever play.
    engine.skip('alerts');
    engine.skip('alerts');
    engine.skip('alerts');
    expect(started).toEqual(['playing', 'first', 'second']);
    // Room again: the next arrival waits.
    engine.enqueue('alerts', item('fourth'));
    expect(started).toEqual(['playing', 'first', 'second', 'fourth']);
  });

  test('a paused queue is capped too: arrivals beyond the max are dropped while it holds', () => {
    const { engine, item, queue } = capped({ media: 1 });
    engine.pause('media');
    engine.enqueue('media', item('held'));
    engine.enqueue('media', item('one too many'));
    expect(queue('media').waiting.map(entry => entry.label)).toEqual(['held']);
    expect(queue('media').history.map(entry => [entry.label, entry.outcome])).toEqual([['one too many', 'dropped']]);
  });

  test('a Stop all hold never drops what was waiting; only new arrivals are checked', () => {
    const { engine, item, queue, started } = capped({ media: 2 });
    engine.enqueue('media', item('clip'));
    engine.enqueue('media', item('a'));
    engine.enqueue('media', item('b'));
    engine.stopAll();
    // The cut clip went back to the front: three wait against a max of two, and none dropped.
    expect(queue('media').waiting.map(entry => entry.label)).toEqual(['clip', 'a', 'b']);
    expect(queue('media').history.map(entry => entry.outcome)).toEqual(['stopped']);
    engine.enqueue('media', item('late'));
    expect(queue('media').history.map(entry => [entry.label, entry.outcome])).toEqual([['late', 'dropped'], ['clip', 'stopped']]);
    engine.resumeAll();
    engine.skip('media');
    engine.skip('media');
    expect(started).toEqual(['clip', 'clip', 'a', 'b']);
  });

  test('no max (null), the default, drops nothing', () => {
    const { engine, item, queue } = capped({});
    engine.pause('tts');
    for (let index = 0; index < 40; index += 1) engine.enqueue('tts', item(`line ${index}`));
    expect(queue('tts').waiting).toHaveLength(40);
    expect(queue('tts').maxWaiting).toBeNull();
    expect(queue('tts').history).toEqual([]);
  });

  test('a lowered max drops nothing already waiting, only the next arrival', () => {
    const { engine, item, queue, store } = capped({ alerts: 5 });
    engine.pause('alerts');
    for (const label of ['a', 'b', 'c']) engine.enqueue('alerts', item(label));
    store.rows.find(row => row.id === 'alerts')!.maxWaiting = 1;
    engine.enqueue('alerts', item('d'));
    expect(queue('alerts').waiting.map(entry => entry.label)).toEqual(['a', 'b', 'c']);
    expect(queue('alerts').history.map(entry => [entry.label, entry.outcome, entry.error])).toEqual([['d', 'dropped', 'Alerts was full: 3 waiting, max 1']]);
  });
});
