import { describe, expect, test } from 'bun:test';
import type { TtsPlayback } from '../shared/api';
import { createSoundBank, type SoundElement } from './sounds';
import { createTtsPlayer, type SpeechElement } from './tts';

/** An <audio> stand-in that records what the bank did to it. */
function fakeElement(src: string) {
  const log: string[] = [];
  const element: SoundElement & { src: string; log: string[]; paused: boolean; end: () => void } = {
    src,
    log,
    paused: true,
    volume: 1,
    currentTime: 0,
    ontimeupdate: null,
    onended: null,
    play() { element.paused = false; log.push('play'); return Promise.resolve(); },
    pause() { element.paused = true; log.push('pause'); },
    end() { element.paused = true; element.onended?.call(globalThis as unknown as GlobalEventHandlers, new Event('ended')); },
  };
  return element;
}

describe('/overlay/sounds obeys media:stop', () => {
  test('every sound still playing is paused and rewound', () => {
    const made: ReturnType<typeof fakeElement>[] = [];
    const bank = createSoundBank(src => { const el = fakeElement(src); made.push(el); return el; });
    bank.play({ id: 'a', src: '/sounds/airhorn.mp3' });
    const fanfare = bank.play({ id: 'b', src: '/sounds/fanfare.mp3', maxDurationMs: 8000 });
    fanfare.currentTime = 3.2;

    expect(bank.stopAll()).toBe(2);
    expect(made.map(el => el.paused)).toEqual([true, true]);
    expect(made.map(el => el.currentTime)).toEqual([0, 0]);
    // A stopped sound's play limit must not fire later on a rewound element.
    expect(fanfare.ontimeupdate).toBeNull();
    expect(bank.size()).toBe(0);
  });

  test('a sound that already ended is not touched again', () => {
    const el = fakeElement('/sounds/quack.mp3');
    const bank = createSoundBank(() => el);
    bank.play({ id: 'a', src: el.src });
    el.end();
    expect(bank.stopAll()).toBe(0);
    expect(el.log).toEqual(['play']);
  });

  test('a stop with nothing playing does nothing', () => {
    const bank = createSoundBank(fakeElement);
    expect(bank.stopAll()).toBe(0);
  });
});

// /overlay/clips obeying media:stop is in clips.test.ts, with the rest of its player.

/** A TTS line's <audio> stand-in. */
function fakeSpeech() {
  const element: SpeechElement & { paused: boolean } = {
    paused: true,
    volume: 1,
    onended: null,
    onerror: null,
    play() { element.paused = false; return Promise.resolve(); },
    pause() { element.paused = true; },
  };
  return element;
}

function line(id: string, queueItemId?: string): TtsPlayback {
  return { id, audioBase64: '', mimeType: 'audio/wav', volume: 1, ...(queueItemId ? { queueItemId } : {}) };
}

describe('/overlay/sounds obeys media:stop for TTS too', () => {
  // Stop all used to leave a line already speaking talking over the stream.
  test('every line still speaking is silenced and released, and nothing is reported', () => {
    const made: ReturnType<typeof fakeSpeech>[] = [];
    const released: string[] = [];
    const acked: Array<string | undefined> = [];
    const player = createTtsPlayer({
      open: payload => {
        const element = fakeSpeech();
        made.push(element);
        return { element, release: () => { released.push(payload.id); } };
      },
      ack: id => { acked.push(id); },
    });
    player.play(line('queued', 'tts-item-p1'));
    player.play(line('test'));

    expect(player.stopAll()).toBe(2);
    expect(made.map(element => element.paused)).toEqual([true, true]);
    expect(released.sort()).toEqual(['queued', 'test']);
    // The queue already ended those items; a stopped line is not "finished".
    expect(acked).toEqual([]);
    expect(player.size()).toBe(0);
  });
});
