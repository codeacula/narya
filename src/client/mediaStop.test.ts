import { describe, expect, test } from 'bun:test';
import type { MediaPlayback } from '../shared/api';
import { EMPTY_MEDIA_LANES, nextMediaLanes, type MediaLanes } from './clips';
import { createSoundBank, type SoundElement } from './sounds';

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

function playback(id: string, kind: MediaPlayback['kind']): MediaPlayback {
  return { id, kind, src: `/clips/${id}.${kind === 'video' ? 'mp4' : 'mp3'}`, volume: 1 };
}

describe('/overlay/clips obeys media:stop', () => {
  test('both lanes empty: the playing clip and sound unmount, and nothing queued plays', () => {
    let lanes: MediaLanes = EMPTY_MEDIA_LANES;
    for (const item of [playback('clip-1', 'video'), playback('clip-2', 'video'), playback('alert', 'audio')]) {
      lanes = nextMediaLanes(lanes, { type: 'play', item });
    }
    expect(lanes.video.map(item => item.id)).toEqual(['clip-1', 'clip-2']);

    lanes = nextMediaLanes(lanes, { type: 'stop' });
    expect(lanes).toEqual({ audio: [], video: [] });
  });

  test('a late completion from the stopped clip changes nothing', () => {
    let lanes = nextMediaLanes(EMPTY_MEDIA_LANES, { type: 'play', item: playback('clip-1', 'video') });
    lanes = nextMediaLanes(lanes, { type: 'stop' });
    const after = nextMediaLanes(lanes, { type: 'finished', id: 'clip-1' });
    expect(after).toBe(lanes);
  });

  test('media after the stop plays as normal', () => {
    let lanes = nextMediaLanes(EMPTY_MEDIA_LANES, { type: 'play', item: playback('clip-1', 'video') });
    lanes = nextMediaLanes(lanes, { type: 'stop' });
    lanes = nextMediaLanes(lanes, { type: 'play', item: playback('clip-2', 'video') });
    expect(lanes.video.map(item => item.id)).toEqual(['clip-2']);
  });

  test('the lanes still drain independently', () => {
    let lanes = nextMediaLanes(EMPTY_MEDIA_LANES, { type: 'play', item: playback('clip-1', 'video') });
    lanes = nextMediaLanes(lanes, { type: 'play', item: playback('alert', 'audio') });
    lanes = nextMediaLanes(lanes, { type: 'finished', id: 'alert' });
    expect(lanes).toEqual({ audio: [], video: [playback('clip-1', 'video')] });
  });
});
