import { beforeEach, describe, expect, test } from 'bun:test';
import type { Action, ActionStep, MediaAsset, PlaybackQueuesState, RewardMedia } from '../shared/api';
import { createActionExecutor, SPEECH_OFF_DETAIL, type ActionExecutor, type ActionQueuePort } from './actionExecutor';
import {
  createPlaybackEngine,
  DEFAULT_ITEM_TIMEOUT_MS,
  estimateSpeechMs,
  ITEM_TIMEOUT_GRACE_MS,
  type PlaybackEngine,
  type PlaybackItem,
  type QueueRow,
  type QueueStore,
} from './playbackQueue';
import { createQueueParts, type QueueParts } from './queueParts';
import { RuntimeState } from './runtime';

/**
 * Q·2: an Action with a queue runs as ONE playback-queue item. These drive the real
 * executor into the real engine; only the overlays, the clock and the store are fakes.
 */

type Out = { event: 'overlay:text' | 'media:play' | 'tts:speak'; what: string; part?: string };

function memoryStore(): QueueStore & { rows: QueueRow[] } {
  const at = '2026-12-13T00:00:00.000Z';
  const rows: QueueRow[] = ['alerts', 'media', 'tts'].map((id, position) => ({
    id, name: id === 'tts' ? 'TTS' : id[0]!.toUpperCase() + id.slice(1), position, paused: false, createdAt: at, updatedAt: at,
  }));
  return {
    rows,
    list: () => rows.map(row => ({ ...row })),
    get: id => {
      const row = rows.find(candidate => candidate.id === id);
      return row ? { ...row } : null;
    },
    setPaused: (id, paused) => {
      const row = rows.find(candidate => candidate.id === id);
      if (!row) return null;
      row.paused = paused;
      return { ...row };
    },
  };
}

function asset(id: string, kind: 'audio' | 'video', overrides: Partial<MediaAsset> = {}): MediaAsset {
  return {
    id, label: id, kind, sourceType: 'local', src: kind === 'video' ? `/clips/${id}.mp4` : `/sounds/${id}.mp3`,
    volume: 1, maxDurationMs: null, enabled: true, available: true,
    createdAt: '', updatedAt: '', ...overrides,
  };
}

const ASSETS: Record<string, MediaAsset> = {
  cheer: asset('cheer', 'audio'),
  dinosaur: asset('dinosaur', 'video', { maxDurationMs: 8_000 }),
  quack: asset('quack', 'audio'),
};

let stepSeq = 0;
function step(type: ActionStep['type'], payload: unknown, delayMs = 0, enabled = true): ActionStep {
  stepSeq += 1;
  return { id: `step-${stepSeq}`, position: stepSeq, enabled, delayMs, type, payload } as ActionStep;
}
const text = (template: string, delayMs = 0, durationMs = 5_000) =>
  step('show_text', { template, durationMs, style: 'banner' }, delayMs);
const media = (assetId: string, delayMs = 0) => step('play_media', { assetIds: [assetId], selection: 'first' }, delayMs);
const speech = (template: string) => step('tts_speak', { template });
const chat = (template: string) => step('send_chat', { template, sender: 'bot' });

function action(id: string, queueId: string | null, steps: ActionStep[], overrides: Partial<Action> = {}): Action {
  return { id, name: id, description: '', enabled: true, queueId, steps, createdAt: '', updatedAt: '', ...overrides };
}

let store: ReturnType<typeof memoryStore>;
let engine: PlaybackEngine;
let parts: QueueParts;
let port: ActionQueuePort;
let executor: ActionExecutor;
let out: Out[];
let chatSent: string[];
let actions: Map<string, Action>;
let timeouts: number[];
let pendingDelays: Array<{ ms: number; resolve: () => void }>;
let ttsEnabled: boolean;
let changes: PlaybackQueuesState[];
let counters: Record<string, number>;
let enqueued: PlaybackItem[];
/** Every overlay-bound payload, as sent. */
let raw: Array<{ event: string; payload: unknown }>;
let reported: Array<[string, string]>;
let chatFails: boolean;

/** Lets every queued microtask (step dispatch, Promise.all) run. */
async function settle() {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
  await new Promise(resolve => setTimeout(resolve, 0));
}

/** Releases every step waiting out a delay, then settles. */
async function elapseDelays() {
  const due = pendingDelays;
  pendingDelays = [];
  for (const waiter of due) waiter.resolve();
  await settle();
}

const playing = (queueId: string) => engine.snapshot().queues.find(queue => queue.id === queueId)!.current;
const waiting = (queueId: string) => engine.snapshot().queues.find(queue => queue.id === queueId)!.waiting;

/** The overlay reports every part it was handed for this item. */
function ackAll(predicate: (entry: Out) => boolean = () => true) {
  for (const entry of out.filter(predicate)) if (entry.part) parts.ack(entry.part);
}

beforeEach(() => {
  stepSeq = 0;
  out = [];
  chatSent = [];
  timeouts = [];
  pendingDelays = [];
  ttsEnabled = true;
  changes = [];
  counters = { deaths: 41 };
  enqueued = [];
  raw = [];
  reported = [];
  chatFails = false;
  actions = new Map();
  store = memoryStore();
  engine = createPlaybackEngine({
    store,
    timers: { set: (_fn, ms) => { timeouts.push(ms); return ms; }, clear: () => {} },
    onChange: state => { changes.push(state); },
  });
  parts = createQueueParts(itemId => { engine.finish(itemId); });
  port = {
    enqueue: (queueId, item) => { enqueued.push(item); return engine.enqueue(queueId, item); },
    queueName: queueId => store.get(queueId)?.name ?? null,
    parts,
    reportError: (itemId, message) => { reported.push([itemId, message]); engine.reportError(itemId, message); },
  };
  executor = createActionExecutor({
    state: new RuntimeState(),
    queue: port,
    resolveMedia: id => ASSETS[id] ?? null,
    loadAction: id => actions.get(id) ?? null,
    broadcast: (event, payload) => {
      raw.push({ event, payload });
      const body = payload as { text: string; queueItemId?: string };
      out.push({ event: event as Out['event'], what: body.text, part: body.queueItemId });
    },
    playMedia: (played: RewardMedia, _actor?: string, queueItemId?: string) => {
      raw.push({ event: 'media:play', payload: played });
      out.push({ event: 'media:play', what: played.src, part: queueItemId });
    },
    speechEnabled: () => ttsEnabled,
    speakText: async (spoken: string, options?: { queueItemId?: string }) => {
      if (!ttsEnabled) return false;
      raw.push({ event: 'tts:speak', payload: { text: spoken, ...options } });
      out.push({ event: 'tts:speak', what: spoken, part: options?.queueItemId });
      return true;
    },
    sendChat: async (_state, message) => {
      if (chatFails) throw new Error('Twitch said no');
      chatSent.push(message);
    },
    delay: ms => new Promise<void>(resolve => { pendingDelays.push({ ms, resolve }); }),
    adjustCounter: (id, mode, amount) => {
      const key = id.replace(/^counter-/, '');
      counters[key] = mode === 'add' ? (counters[key] ?? 0) + amount : amount;
      return { id, key, label: key, value: counters[key]!, createdAt: '', updatedAt: '' };
    },
    resolveCounter: key => counters[key],
  });
});

function add(entry: Action) {
  actions.set(entry.id, entry);
  return entry;
}

describe('an Action with a queue is one queue item', () => {
  test('a two-step alert plays as one item: its banner and sound go out together, and the next alert waits for both', async () => {
    add(action('Sub alert', 'alerts', [text('{actor} subscribed!'), media('cheer')]));

    const first = await executor.runAction('Sub alert', { actor: 'Ada', login: 'ada' }, { source: 'Subs (twitch_event)' });
    const second = await executor.runAction('Sub alert', { actor: 'Bo', login: 'bo' }, { source: 'Subs (twitch_event)' });
    await settle();

    expect(first.status).toBe('succeeded');
    expect(first.queued).toMatchObject({ queueId: 'alerts', queueName: 'Alerts' });
    expect(second.queued?.itemId).not.toBe(first.queued?.itemId);
    // Ada's banner and sound, and nothing of Bo's yet.
    expect(out.map(entry => [entry.event, entry.what])).toEqual([
      ['overlay:text', 'Ada subscribed!'],
      ['media:play', '/sounds/cheer.mp3'],
    ]);
    expect(playing('alerts')).toMatchObject({ label: 'Sub alert · ada', kind: 'alert', source: 'Subs (twitch_event)', video: false });
    expect(waiting('alerts').map(entry => entry.label)).toEqual(['Sub alert · bo']);

    // The banner ends first. Bo must not start over Ada's still-playing sound.
    parts.ack(out[0]!.part!);
    parts.ack(out[0]!.part!); // a second page reporting the same part counts once
    await settle();
    expect(out).toHaveLength(2);
    expect(playing('alerts')!.label).toBe('Sub alert · ada');

    parts.ack(out[1]!.part!);
    await settle();
    expect(out.slice(2).map(entry => [entry.event, entry.what])).toEqual([
      ['overlay:text', 'Bo subscribed!'],
      ['media:play', '/sounds/cheer.mp3'],
    ]);
    expect(playing('alerts')!.label).toBe('Sub alert · bo');
  });

  test('each overlay part carries its own ack id, derived from the item id', async () => {
    add(action('Sub alert', 'alerts', [text('hi'), media('cheer')]));
    const result = await executor.runAction('Sub alert', {});
    await settle();
    const itemId = result.queued!.itemId;
    expect(out.map(entry => entry.part)).toEqual([`${itemId}-p1`, `${itemId}-p2`]);
  });

  test('steps keep their delayMs inside the item, and the item ends only after the delayed part', async () => {
    add(action('Raid alert', 'alerts', [text('Raid!'), media('cheer', 2_000)]));
    add(action('Follow alert', 'alerts', [text('Follow!')]));
    await executor.runAction('Raid alert', {});
    await executor.runAction('Follow alert', {});
    await settle();
    expect(out.map(entry => entry.what)).toEqual(['Raid!']);
    expect(pendingDelays.map(waiter => waiter.ms)).toEqual([2_000]);

    // The banner is done, but the delayed sound has not even gone out yet.
    ackAll();
    await settle();
    expect(playing('alerts')!.label).toBe('Raid alert');

    await elapseDelays();
    expect(out.map(entry => entry.what)).toEqual(['Raid!', '/sounds/cheer.mp3']);
    ackAll(entry => entry.what === '/sounds/cheer.mp3');
    await settle();
    expect(out.map(entry => entry.what)).toEqual(['Raid!', '/sounds/cheer.mp3', 'Follow!']);
  });

  test('a non-overlay step runs when the item plays, not when it is queued', async () => {
    add(action('Busy', 'alerts', [text('first')]));
    add(action('Thanks', 'alerts', [text('Thanks {actor}!'), chat('ty {actor}')]));
    await executor.runAction('Busy', {});
    await executor.runAction('Thanks', { actor: 'Ada' });
    await settle();
    expect(chatSent).toEqual([]);
    ackAll();
    await settle();
    expect(chatSent).toEqual(['ty Ada']);
  });

  test('the item counts as a video when a play_media step picks one, and takes the one video slot', async () => {
    add(action('Play: dinosaur', 'media', [media('dinosaur')]));
    add(action('Clip alert', 'alerts', [text('Clip!'), media('dinosaur')]));
    await executor.runAction('Play: dinosaur', { login: 'sorlus' });
    await executor.runAction('Clip alert', {});
    await settle();
    expect(playing('media')).toMatchObject({ label: 'Play: dinosaur · sorlus', kind: 'clip', video: true });
    // A different queue, but a second video: it waits for the first.
    expect(playing('alerts')).toBeNull();
    expect(engine.snapshot().queues.find(queue => queue.id === 'alerts')!.waitingForVideo).toBe(true);
    ackAll();
    await settle();
    expect(playing('alerts')).toMatchObject({ label: 'Clip alert', kind: 'alert', video: true });
  });

  test('a run where nothing can play is skipped and never queued', async () => {
    add(action('Empty', 'alerts', [text('   '), media('missing')]));
    const result = await executor.runAction('Empty', {});
    expect(result.status).toBe('skipped');
    expect(result.queued).toBeUndefined();
    expect(result.steps.map(entry => entry.detail)).toEqual([
      'The text template rendered empty.',
      'No media asset for this step is available.',
    ]);
    expect(playing('alerts')).toBeNull();
    expect(changes).toHaveLength(0);
  });

  test('a part that never reaches an overlay (TTS switched off while it waited) is settled, so it does not hold the queue', async () => {
    add(action('TTS redeem', 'tts', [speech('{input}')]));
    // Queued with Speech on, behind a paused queue; Speech is switched off before they play.
    engine.pause('tts');
    await executor.runAction('TTS redeem', { input: 'hello there' });
    await executor.runAction('TTS redeem', { input: 'second' });
    ttsEnabled = false;
    engine.resume('tts');
    await settle();
    // Both ran through, one after the other, without any overlay ack.
    expect(playing('tts')).toBeNull();
    expect(waiting('tts')).toHaveLength(0);
    // And the history says why nothing was heard.
    expect(engine.snapshot().queues.find(queue => queue.id === 'tts')!.history.map(entry => [entry.outcome, entry.error])).toEqual([
      ['failed', 'tts_speak: not spoken, speech is turned off'],
      ['failed', 'tts_speak: not spoken, speech is turned off'],
    ]);
  });

  test('with Speech off when a line arrives, it is skipped then and never waits behind a paused queue', async () => {
    ttsEnabled = false;
    engine.pause('tts');
    add(action('TTS redeem', 'tts', [speech('{input}')]));
    add(action('Banner and line', 'alerts', [text('{actor} subscribed!'), speech('thanks {actor}')]));

    const line = await executor.runAction('TTS redeem', { input: 'hello there' });
    expect(line.status).toBe('skipped');
    expect(line.queued).toBeUndefined();
    expect(line.steps.map(entry => [entry.status, entry.detail])).toEqual([['skipped', SPEECH_OFF_DETAIL]]);
    expect(waiting('tts')).toHaveLength(0);
    expect(enqueued).toHaveLength(0);

    // A mixed Action still queues what can play; only the spoken part is left out, and says why.
    const mixed = await executor.runAction('Banner and line', { actor: 'Ada' });
    await settle();
    expect(mixed.queued).toMatchObject({ queueId: 'alerts' });
    expect(mixed.steps.map(entry => [entry.type, entry.status, entry.detail])).toEqual([
      ['show_text', 'succeeded', ''],
      ['tts_speak', 'skipped', SPEECH_OFF_DETAIL],
    ]);
    expect(enqueued[0]!.plays).toEqual([{ kind: 'text', text: 'Ada subscribed!' }]);

    // Switched back on, the TTS queue is empty: nothing was held to play later.
    ttsEnabled = true;
    engine.resume('tts');
    await settle();
    expect(out.filter(entry => entry.event === 'tts:speak')).toHaveLength(0);
  });

  test('a queue-less tts_speak with Speech off is skipped with the same reason, not reported as spoken', async () => {
    ttsEnabled = false;
    add(action('Say it now', null, [speech('{input}')]));
    const result = await executor.runAction('Say it now', { input: 'hello' });
    expect(result.status).toBe('skipped');
    expect(result.steps.map(entry => entry.detail)).toEqual([SPEECH_OFF_DETAIL]);
  });

  test('skipping an item stops its delayed steps from going out later', async () => {
    add(action('Raid alert', 'alerts', [text('Raid!'), media('cheer', 2_000)]));
    await executor.runAction('Raid alert', {});
    await settle();
    engine.skip('alerts');
    await elapseDelays();
    expect(out.map(entry => entry.what)).toEqual(['Raid!']);
    expect(parts.size()).toBe(0);
  });

  test('a queue that no longer exists runs the Action at once instead of dropping it', async () => {
    add(action('Orphan', 'gone', [text('still here')]));
    const result = await executor.runAction('Orphan', {});
    expect(result.status).toBe('succeeded');
    expect(result.queued).toBeUndefined();
    expect(out.map(entry => entry.what)).toEqual(['still here']);
  });

  test('a Settings test plays at once, outside the queue', async () => {
    add(action('Sub alert', 'alerts', [text('Test!')]));
    store.setPaused('alerts', true);
    const result = await executor.runAction('Sub alert', {}, { test: true });
    expect(result.queued).toBeUndefined();
    expect(out.map(entry => entry.what)).toEqual(['Test!']);
  });

  test('a paused Media queue holds a clip redeem, and it plays when Media is resumed', async () => {
    // Pause Media queue replaced the media mute: hold, never drop.
    add(action('Play: dinosaur', 'media', [media('dinosaur')]));
    engine.pause('media');
    const result = await executor.runAction('Play: dinosaur', { actor: 'Ada', login: 'ada' }, { source: 'Dinosaur (reward)' });
    await settle();
    expect(result.queued).toMatchObject({ queueId: 'media', queueName: 'Media' });
    expect(out).toEqual([]);
    expect(playing('media')).toBeNull();
    expect(waiting('media').map(item => item.label)).toEqual(['Play: dinosaur · ada']);

    engine.resume('media');
    await settle();
    expect(out.map(entry => entry.what)).toEqual(['/clips/dinosaur.mp4']);
    expect(playing('media')?.label).toBe('Play: dinosaur · ada');
    expect(waiting('media')).toHaveLength(0);
  });
});

describe('an Action with no queue', () => {
  test('runs at once, exactly as before, even while every queue is paused and busy', async () => {
    add(action('Busy', 'alerts', [text('busy')]));
    await executor.runAction('Busy', {});
    for (const row of store.rows) store.setPaused(row.id, true);

    add(action('Lurk reply', null, [text('Lurk!'), media('quack')]));
    const result = await executor.runAction('Lurk reply', { login: 'ada' });

    expect(result.status).toBe('succeeded');
    expect(result.queued).toBeUndefined();
    expect(out.slice(1).map(entry => [entry.event, entry.what, entry.part])).toEqual([
      ['overlay:text', 'Lurk!', undefined],
      ['media:play', '/sounds/quack.mp3', undefined],
    ]);
    expect(waiting('alerts')).toHaveLength(0);
  });
});

describe('pause', () => {
  test('pausing Media holds a clip redeem while an Alerts item still plays, and resume plays it', async () => {
    add(action('Play: dinosaur', 'media', [media('dinosaur')]));
    add(action('Sub alert', 'alerts', [text('{actor} subscribed!'), media('cheer')]));
    engine.pause('media');

    const clip = await executor.runAction('Play: dinosaur', { login: 'sorlus' });
    const alert = await executor.runAction('Sub alert', { actor: 'Ada' });
    await settle();

    expect(clip.queued?.queueName).toBe('Media');
    expect(waiting('media').map(entry => entry.label)).toEqual(['Play: dinosaur · sorlus']);
    expect(alert.queued?.queueName).toBe('Alerts');
    expect(out.map(entry => entry.what)).toEqual(['Ada subscribed!', '/sounds/cheer.mp3']);

    engine.resume('media');
    await settle();
    expect(out.map(entry => entry.what)).toEqual(['Ada subscribed!', '/sounds/cheer.mp3', '/clips/dinosaur.mp4']);
    expect(playing('media')!.label).toBe('Play: dinosaur · sorlus');
  });
});

/**
 * A queued item renders its text when it PLAYS, not when it is queued, so it keeps the
 * immediate path's guarantee (actionExecutor.test.ts): a display step after an
 * increment at the same delay sees the new value, and the banner and the chat line of
 * one run agree.
 */
describe('templates render when the item plays', () => {
  const deathSteps = () => [
    step('adjust_counter', { counterId: 'counter-deaths', mode: 'add', amountTemplate: '1' }),
    text('Deaths: {counter:deaths}'),
    chat('Deaths: {counter:deaths}'),
  ];

  test('on an idle queue, the banner and the chat line show the same new value', async () => {
    add(action('Death', 'alerts', deathSteps()));
    await executor.runAction('Death', {});
    await settle();

    expect(out.map(entry => entry.what)).toEqual(['Deaths: 42']);
    expect(chatSent).toEqual(['Deaths: 42']);
  });

  test('held behind a paused queue, every run\'s banner agrees with its own chat line', async () => {
    add(action('Death', 'alerts', deathSteps()));
    engine.pause('alerts');
    await executor.runAction('Death', { login: 'ada' });
    await executor.runAction('Death', { login: 'bo' });
    await settle();
    expect(out).toEqual([]);
    expect(chatSent).toEqual([]);

    engine.resume('alerts');
    await settle();
    expect(out.map(entry => entry.what)).toEqual(['Deaths: 42']);
    expect(chatSent).toEqual(['Deaths: 42']);

    ackAll();
    await settle();
    expect(out.map(entry => entry.what)).toEqual(['Deaths: 42', 'Deaths: 43']);
    expect(chatSent).toEqual(['Deaths: 42', 'Deaths: 43']);
  });

  test('a spoken line renders when it plays too', async () => {
    add(action('Death line', 'tts', [
      step('adjust_counter', { counterId: 'counter-deaths', mode: 'add', amountTemplate: '1' }),
      speech('That is death number {counter:deaths}'),
    ]));
    engine.pause('tts');
    await executor.runAction('Death line', {});
    counters.deaths = 99;
    engine.resume('tts');
    await settle();

    expect(out).toEqual([expect.objectContaining({ event: 'tts:speak', what: 'That is death number 100' })]);
  });

  test('the item keeps a queue-time preview for display; the overlay gets the play-time render', async () => {
    add(action('Death', 'alerts', deathSteps()));
    engine.pause('alerts');
    await executor.runAction('Death', {});

    expect(enqueued[0]!.preview).toBe('Deaths: 41');
    engine.resume('alerts');
    await settle();
    expect(out.map(entry => entry.what)).toEqual(['Deaths: 42']);
  });
});

/**
 * What the operator inspects in the queue panel. All of it is on the operator snapshot
 * (queues:updated, GET /api/queues), and none of it on what the overlays get.
 */
describe('the item detail', () => {
  test('a queued alert carries its Action, trigger, viewer, parts and queue-time preview', async () => {
    const sub = add(action('Sub alert', 'alerts', [text('{actor} subscribed!'), media('cheer')]));
    await executor.runAction('Sub alert', { actor: 'Ada', login: 'ada' }, {
      source: 'Subs (twitch_event)',
      trigger: { name: 'Subs', kind: 'twitch_event' },
    });
    await settle();
    expect(playing('alerts')).toMatchObject({
      label: 'Sub alert · ada',
      preview: 'Ada subscribed!',
      plays: [
        { kind: 'text', text: 'Ada subscribed!' },
        { kind: 'media', label: 'cheer', src: '/sounds/cheer.mp3', video: false },
      ],
      action: { id: sub.id, name: 'Sub alert' },
      trigger: { name: 'Subs', kind: 'twitch_event' },
      viewer: { login: 'ada', displayName: 'Ada' },
      // The sound's length is unknown, so there is no expected length; the timeout is the cap.
      expectedMs: null,
      timeoutMs: DEFAULT_ITEM_TIMEOUT_MS + ITEM_TIMEOUT_GRACE_MS,
      video: false,
    });
    // The socket event carries the same detail.
    expect(changes.at(-1)!.queues.find(queue => queue.id === 'alerts')!.current!.preview).toBe('Ada subscribed!');
  });

  test('a clip with a play limit has an expected length; an anonymous run has no viewer', async () => {
    add(action('Play: dinosaur', 'media', [media('dinosaur')]));
    await executor.runAction('Play: dinosaur', {});
    expect(playing('media')).toMatchObject({ expectedMs: 8_000, viewer: null, trigger: null, video: true, preview: null });
  });

  test('the preview stays on the operator snapshot and never reaches an overlay payload', async () => {
    add(action('Death', 'alerts', [
      step('adjust_counter', { counterId: 'counter-deaths', mode: 'add', amountTemplate: '1' }),
      text('Deaths: {counter:deaths}'),
      media('cheer'),
      speech('Death number {counter:deaths}'),
    ]));
    await executor.runAction('Death', { login: 'ada', actor: 'Ada' });
    await settle();
    // Operator snapshot: the queue-time render.
    expect(engine.snapshot().queues.find(queue => queue.id === 'alerts')!.current!.preview)
      .toBe('Deaths: 41 / Death number 41');
    // Overlays: the play-time render, and not one display-only field.
    expect(raw.map(entry => entry.event).sort()).toEqual(['media:play', 'overlay:text', 'tts:speak']);
    for (const { payload } of raw) {
      for (const key of ['preview', 'plays', 'action', 'trigger', 'viewer', 'label', 'expectedMs', 'history']) {
        expect(Object.keys(payload as object)).not.toContain(key);
      }
    }
    expect(raw.find(entry => entry.event === 'overlay:text')!.payload).toMatchObject({ text: 'Deaths: 42' });
  });

  test('a step that fails when the item plays is reported, and the item leaves as failed', async () => {
    chatFails = true;
    const thanks = add(action('Thanks', 'alerts', [text('Thanks {actor}!'), chat('ty {actor}')]));
    const result = await executor.runAction(thanks.id, { actor: 'Ada' });
    await settle();
    expect(reported).toEqual([[result.queued!.itemId, expect.stringContaining('send_chat: ')]]);
    ackAll();
    await settle();
    const [entry] = engine.snapshot().queues.find(queue => queue.id === 'alerts')!.history;
    expect(entry).toMatchObject({ label: 'Thanks', outcome: 'failed' });
    expect(entry!.error).toContain('send_chat: ');
  });
});

describe('the item timeout', () => {
  const words = (count: number) => Array.from({ length: count }, (_, index) => `word${index}`).join(' ');

  test('a 30-word TTS line times out well under the flat 60 s', async () => {
    add(action('TTS redeem', 'tts', [speech('{input}')]));
    await executor.runAction('TTS redeem', { input: words(30) });
    expect(timeouts).toEqual([estimateSpeechMs(words(30)) + ITEM_TIMEOUT_GRACE_MS]);
    expect(timeouts[0]!).toBeLessThan(20_000);
  });

  test('a long TTS line gets more than its estimate, and more than the flat 60 s', async () => {
    add(action('TTS redeem', 'tts', [speech('{input}')]));
    const long = words(200);
    await executor.runAction('TTS redeem', { input: long });
    expect(timeouts[0]!).toBeGreaterThan(estimateSpeechMs(long));
    expect(timeouts[0]!).toBeGreaterThan(DEFAULT_ITEM_TIMEOUT_MS);
  });

  test('an alert times out at its longest part: delay plus banner time, or a clip play limit', async () => {
    add(action('Banner', 'alerts', [text('Hi', 1_000, 6_000)]));
    add(action('Clip', 'media', [media('dinosaur')]));
    await executor.runAction('Banner', {});
    await executor.runAction('Clip', {});
    expect(timeouts).toEqual([7_000 + ITEM_TIMEOUT_GRACE_MS, 8_000 + ITEM_TIMEOUT_GRACE_MS]);
  });
});

describe('estimateSpeechMs', () => {
  test('about 150 words a minute plus a lead for synthesis', () => {
    expect(estimateSpeechMs('')).toBe(3_000);
    expect(estimateSpeechMs('one two three')).toBe(3_000 + 3 * 400);
  });
});

/**
 * Stop all is a hold: the item it cuts goes back to the front of its queue and plays
 * again on Resume all. Only what the viewer sees and hears replays; a chat line or a
 * counter bump that already went out does not go out twice.
 */
describe('a queued Action that Stop all cuts', () => {
  test('replays its overlay output on resume, under new ack ids, and acks once', async () => {
    add(action('Sub alert', 'alerts', [text('{actor} subscribed!'), media('cheer')]));
    const result = await executor.runAction('Sub alert', { actor: 'Ada', login: 'ada' });
    await settle();
    const first = result.queued!.itemId;
    expect(out.map(entry => entry.part)).toEqual([`${first}-p1`, `${first}-p2`]);

    engine.stopAll();
    const second = waiting('alerts')[0]!.id;
    expect(second).not.toBe(first);
    // The cut play's parts are forgotten: a late ack from the overlay reaches nothing.
    expect(parts.ack(`${first}-p1`)).toBe(false);
    expect(playing('alerts')).toBeNull();

    engine.resumeAll();
    await settle();
    expect(out.slice(2).map(entry => [entry.event, entry.what, entry.part])).toEqual([
      ['overlay:text', 'Ada subscribed!', `${second}-p1`],
      ['media:play', '/sounds/cheer.mp3', `${second}-p2`],
    ]);
    ackAll(entry => entry.part?.startsWith(second) ?? false);
    await settle();
    const history = engine.snapshot().queues.find(queue => queue.id === 'alerts')!.history;
    expect(history.map(entry => [entry.id, entry.outcome])).toEqual([[second, 'played'], [first, 'stopped']]);
  });

  test('does not send a chat line or bump a counter a second time', async () => {
    add(action('Death', 'alerts', [
      step('adjust_counter', { counterId: 'counter-deaths', mode: 'add', amountTemplate: '1' }),
      chat('Deaths: {counter:deaths}'),
      text('Deaths: {counter:deaths}'),
    ]));
    await executor.runAction('Death', {});
    await settle();
    expect(counters.deaths).toBe(42);
    expect(chatSent).toHaveLength(1);

    engine.stopAll();
    engine.resumeAll();
    await settle();
    expect(counters.deaths).toBe(42);
    expect(chatSent).toHaveLength(1);
    // The banner shows again, rendered at its new play time.
    expect(out.filter(entry => entry.event === 'overlay:text').map(entry => entry.what)).toEqual(['Deaths: 42', 'Deaths: 42']);
  });

  test('a delayed step of the cut play never goes out, and the replay plays it once', async () => {
    add(action('Raid alert', 'alerts', [text('Raid!'), media('cheer', 2_000), chat('Welcome raiders')]));
    // The chat line is delayed too, so it has not gone out when Stop all cuts.
    actions.get('Raid alert')!.steps[2]!.delayMs = 2_000;
    await executor.runAction('Raid alert', {});
    await settle();
    expect(out.map(entry => entry.event)).toEqual(['overlay:text']);

    engine.stopAll();
    // The cut play's delays end now: nothing of it may go out.
    await elapseDelays();
    expect(out.map(entry => entry.event)).toEqual(['overlay:text']);
    expect(chatSent).toEqual([]);

    engine.resumeAll();
    await settle();
    await elapseDelays();
    expect(out.map(entry => entry.event)).toEqual(['overlay:text', 'overlay:text', 'media:play']);
    expect(chatSent).toEqual(['Welcome raiders']);
  });

  test('a TTS line cut while it was being made is not spoken after the cut', async () => {
    let finishSynthesis: () => void = () => {};
    const spoken: string[] = [];
    executor = createActionExecutor({
      state: new RuntimeState(),
      queue: port,
      resolveMedia: id => ASSETS[id] ?? null,
      loadAction: id => actions.get(id) ?? null,
      broadcast: () => {},
      speechEnabled: () => true,
      // Like tts.ts: synthesis takes a while, then `stillWanted` decides.
      speakText: async (line, options) => {
        await new Promise<void>(resolve => { finishSynthesis = resolve; });
        if (options?.stillWanted && !options.stillWanted()) return false;
        spoken.push(`${line} (${options?.queueItemId})`);
        return true;
      },
      delay: ms => new Promise<void>(resolve => { pendingDelays.push({ ms, resolve }); }),
    });
    add(action('TTS redeem', 'tts', [speech('{input}')]));
    const result = await executor.runAction('TTS redeem', { input: 'hello there' });
    await settle();
    engine.stopAll();
    finishSynthesis();
    await settle();
    expect(spoken).toEqual([]);
    // No "speech is turned off" error for the cut play: it was cut, not refused.
    expect(reported).toEqual([]);

    engine.resumeAll();
    await settle();
    finishSynthesis();
    await settle();
    const replay = engine.snapshot().queues.find(queue => queue.id === 'tts')!.current!.id;
    expect(replay).not.toBe(result.queued!.itemId);
    expect(spoken).toEqual([`hello there (${replay}-p1)`]);
  });
});
