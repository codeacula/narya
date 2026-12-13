import { beforeEach, describe, expect, test } from 'bun:test';
import type { ActionQueuePort } from './actionExecutor';
import { createPlaybackEngine, estimateSpeechMs, ITEM_TIMEOUT_GRACE_MS, type PlaybackEngine, type QueueRow } from './playbackQueue';
import { createQueueParts } from './queueParts';
import { speakInTtsQueue } from './queuedSpeech';

/** !tts from chat waits its turn in the TTS queue instead of talking over the last line. */
describe('!tts through the TTS queue', () => {
  let rows: QueueRow[];
  let engine: PlaybackEngine;
  let port: ActionQueuePort;
  let spoken: Array<{ text: string; queueItemId?: string }>;
  let timeouts: number[];
  let ttsOn: boolean;

  const settle = async () => {
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
  };
  const speak = async (text: string, options?: { queueItemId?: string }) => {
    if (!ttsOn) return false;
    spoken.push({ text, queueItemId: options?.queueItemId });
    return true;
  };
  const tts = () => engine.snapshot().queues.find(queue => queue.id === 'tts')!;

  beforeEach(() => {
    spoken = [];
    timeouts = [];
    ttsOn = true;
    rows = [{ id: 'tts', name: 'TTS', position: 0, paused: false, createdAt: '', updatedAt: '' }];
    engine = createPlaybackEngine({
      store: {
        list: () => rows.map(row => ({ ...row })),
        get: id => rows.find(row => row.id === id) ?? null,
        setPaused: (id, paused) => {
          const row = rows.find(candidate => candidate.id === id);
          if (row) row.paused = paused;
          return row ?? null;
        },
      },
      timers: { set: (_fn, ms) => { timeouts.push(ms); return ms; }, clear: () => {} },
    });
    const parts = createQueueParts(itemId => { engine.finish(itemId); });
    port = {
      enqueue: (queueId, item) => engine.enqueue(queueId, item),
      queueName: () => 'TTS',
      parts,
      reportError: (itemId, message) => { engine.reportError(itemId, message); },
    };
  });

  test('two lines take turns: the second speaks when the first is acked', async () => {
    speakInTtsQueue('hello there', { login: 'ada' }, { port, speak });
    speakInTtsQueue('second line', { login: 'bo' }, { port, speak });
    await settle();
    expect(spoken.map(line => line.text)).toEqual(['hello there']);
    expect(tts().current).toMatchObject({ label: '!tts · ada', kind: 'tts', source: '!tts (chat)' });
    expect(tts().current).toMatchObject({
      preview: 'hello there',
      plays: [{ kind: 'tts', text: 'hello there' }],
      trigger: { name: '!tts', kind: 'chat' },
      viewer: { login: 'ada', displayName: null },
      expectedMs: estimateSpeechMs('hello there'),
    });
    expect(timeouts).toEqual([estimateSpeechMs('hello there') + ITEM_TIMEOUT_GRACE_MS]);

    port.parts.ack(spoken[0]!.queueItemId!);
    await settle();
    expect(spoken.map(line => line.text)).toEqual(['hello there', 'second line']);
  });

  test('pausing TTS holds the line', async () => {
    engine.pause('tts');
    speakInTtsQueue('held', { login: 'ada' }, { port, speak });
    await settle();
    expect(spoken).toEqual([]);
    engine.resume('tts');
    await settle();
    expect(spoken.map(line => line.text)).toEqual(['held']);
  });

  test('with TTS off the item settles itself instead of holding the queue', async () => {
    ttsOn = false;
    speakInTtsQueue('one', { login: 'ada' }, { port, speak });
    speakInTtsQueue('two', { login: 'bo' }, { port, speak });
    await settle();
    expect(tts().current).toBeNull();
    expect(tts().waiting).toEqual([]);
    expect(tts().history.map(entry => [entry.label, entry.outcome, entry.error])).toEqual([
      ['!tts · bo', 'failed', 'tts: not spoken, speech is turned off'],
      ['!tts · ada', 'failed', 'tts: not spoken, speech is turned off'],
    ]);
  });

  test('with the TTS queue deleted the line is spoken at once, not lost', async () => {
    rows = [];
    speakInTtsQueue('still said', { login: 'ada' }, { port, speak });
    await settle();
    expect(spoken).toEqual([{ text: 'still said', queueItemId: undefined }]);
  });
});
