import { describe, expect, test } from 'bun:test';
import type { TtsPlayback } from '../shared/api';
import { createTtsPlayer, type SpeechElement } from './tts';

/** A TTS line's <audio> stand-in whose play() the test settles. */
function fakeSpeech(playResult: () => Promise<void> = () => Promise.resolve()) {
  const element: SpeechElement & { paused: boolean; end: () => void; fail: () => void } = {
    paused: true,
    volume: 1,
    onended: null,
    onerror: null,
    play() { element.paused = false; return playResult(); },
    pause() { element.paused = true; },
    end() { element.paused = true; element.onended?.call(globalThis as unknown as GlobalEventHandlers, new Event('ended')); },
    fail() { (element.onerror as ((event: Event) => void) | null)?.(new Event('error')); },
  };
  return element;
}

function line(id: string, queueItemId?: string, volume = 0.5): TtsPlayback {
  return { id, audioBase64: '', mimeType: 'audio/wav', volume, ...(queueItemId ? { queueItemId } : {}) };
}

function setup(playResult?: () => Promise<void>) {
  const made: ReturnType<typeof fakeSpeech>[] = [];
  const released: string[] = [];
  const acked: string[] = [];
  const logged: string[] = [];
  const player = createTtsPlayer({
    open: payload => {
      if (payload.audioBase64 === 'garbage') throw new Error('bad base64');
      const element = fakeSpeech(playResult);
      made.push(element);
      return { element, release: () => { released.push(payload.id); } };
    },
    // The page's acker is what dedupes across events; record every call here.
    ack: id => { if (id) acked.push(id); },
    log: message => { logged.push(message); },
  });
  return { player, made, released, acked, logged };
}

const flush = () => new Promise(resolve => { setTimeout(resolve, 0); });

describe('/overlay/sounds speaks what the TTS queue hands it', () => {
  test('a queued line is reported finished when it ends, and released', () => {
    const { player, made, released, acked } = setup();
    expect(player.play(line('a', 'tts-1-p1'))).toBe(true);
    expect(made[0]!.volume).toBe(0.5);
    expect(acked).toEqual([]);
    made[0]!.end();
    expect(acked).toEqual(['tts-1-p1']);
    expect(released).toEqual(['a']);
    expect(player.size()).toBe(0);
  });

  test('a line not from a queue (Settings test) plays and reports nothing', () => {
    const { player, made, acked } = setup();
    player.play(line('test'));
    made[0]!.end();
    expect(acked).toEqual([]);
  });

  test('an audio error is reported finished, once, so the queue moves on', () => {
    const { player, made, acked } = setup();
    player.play(line('a', 'tts-1-p1'));
    made[0]!.fail();
    made[0]!.end();
    expect(acked).toEqual(['tts-1-p1']);
  });

  test('a refused play() is reported finished', async () => {
    const { player, acked, logged } = setup(() => Promise.reject(new Error('NotAllowedError')));
    player.play(line('a', 'tts-1-p1'));
    await flush();
    expect(acked).toEqual(['tts-1-p1']);
    expect(logged).toEqual(['TTS: failed to play audio:']);
  });

  test('audio that cannot be decoded is reported finished', () => {
    const { player, acked, logged } = setup();
    expect(player.play({ ...line('a', 'tts-1-p1'), audioBase64: 'garbage' })).toBe(false);
    expect(acked).toEqual(['tts-1-p1']);
    expect(logged).toEqual(['TTS: failed to decode audio:']);
  });

  test('a replayed socket event does not speak the line twice', () => {
    const { player, made } = setup();
    expect(player.play(line('a', 'tts-1-p1'))).toBe(true);
    expect(player.play(line('a', 'tts-1-p1'))).toBe(false);
    made[0]!.end();
    expect(player.play(line('a', 'tts-1-p1'))).toBe(false);
    expect(made).toHaveLength(1);
  });
});

describe('/overlay/sounds obeys playback:stop for TTS', () => {
  test('skipping a TTS item silences that line, and another line keeps speaking', async () => {
    const { player, made, acked, released } = setup();
    player.play(line('skipped', 'tts-item-p1'));
    player.play(line('other', 'alerts-item-p2'));
    expect(player.stopItem('tts-item')).toBe(1);
    expect(made.map(element => element.paused)).toEqual([true, false]);
    expect(released).toEqual(['skipped']);
    // The queue already ended it: no report, even when the dead element fires late.
    made[0]!.end();
    await flush();
    expect(acked).toEqual([]);
    expect(player.size()).toBe(1);
  });

  test('an unqueued line is never matched by an item stop', () => {
    const { player } = setup();
    player.play(line('test'));
    expect(player.stopItem('tts-item')).toBe(0);
  });
});
