import { describe, expect, test } from 'bun:test';
import type { TtsPlayback } from '../shared/api';
import { createTtsPlayer, type SpeechElement } from './tts';

// /overlay/sounds speaks TTS only: the sound bank that played the old tablet sound pads
// (`sound:play`) is gone, and pads play in /overlay/clips. /overlay/clips obeying
// media:stop is in clips.test.ts, with the rest of its player.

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
