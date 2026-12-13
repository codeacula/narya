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

  test('stopAll ends everything playing and clears every queue', () => {
    const { engine, started, stopped, item, queue } = setup();
    engine.enqueue('alerts', item('alert', { video: true }));
    engine.enqueue('alerts', item('alert 2'));
    engine.enqueue('media', item('clip', { video: true }));
    engine.enqueue('media', item('clip 2'));
    engine.pause('tts');
    engine.enqueue('tts', item('held tts'));
    engine.stopAll();
    expect(stopped).toEqual(['alert']);
    expect(started).toEqual(['alert']);
    for (const id of ['alerts', 'media', 'tts']) {
      expect(queue(id).current).toBeNull();
      expect(queue(id).waiting).toEqual([]);
    }
    // Paused stays paused: Stop all empties the queues, it does not change their switches.
    expect(queue('tts').paused).toBe(true);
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

  test('a no-op (stop all on empty queues) announces nothing', () => {
    const { engine, changes } = setup();
    engine.stopAll();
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

  test('Stop all marks what played and what waited as stopped, in every queue', () => {
    const { engine, item } = setup();
    engine.enqueue('media', item('clip'));
    engine.enqueue('media', item('held clip'));
    engine.enqueue('tts', item('line'));
    engine.stopAll();
    expect(outcomes(engine, 'media')).toEqual([['clip', 'stopped'], ['held clip', 'stopped']]);
    expect(outcomes(engine, 'tts')).toEqual([['line', 'stopped']]);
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
