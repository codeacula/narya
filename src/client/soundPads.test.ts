import { describe, expect, test } from 'bun:test';
import {
  formatPadLength,
  livePadPlays,
  notePadPlay,
  padLengthMs,
  padPlayFace,
  padPlayFaceFor,
  UNKNOWN_LENGTH_HIGHLIGHT_MS,
  visiblePads,
  type PadPlay,
} from './soundPads';

describe('a pad shows its length only when Narya knows it', () => {
  test('the stop-after limit alone', () => {
    expect(padLengthMs({ fileMs: null, stopAfterMs: 4000 })).toBe(4000);
  });

  test('the file duration alone', () => {
    expect(padLengthMs({ fileMs: 2300, stopAfterMs: null })).toBe(2300);
  });

  test('both: the shorter, since a limit cuts a long file and a short file ends first', () => {
    expect(padLengthMs({ fileMs: 12_000, stopAfterMs: 4000 })).toBe(4000);
    expect(padLengthMs({ fileMs: 1500, stopAfterMs: 4000 })).toBe(1500);
  });

  test('neither, or junk: no length at all, never a guess', () => {
    expect(padLengthMs({ fileMs: null, stopAfterMs: null })).toBeNull();
    expect(padLengthMs({ fileMs: undefined, stopAfterMs: undefined })).toBeNull();
    expect(padLengthMs({ fileMs: Number.NaN, stopAfterMs: 0 })).toBeNull();
    expect(padLengthMs({ fileMs: Number.POSITIVE_INFINITY, stopAfterMs: -5 })).toBeNull();
  });

  test('lengths read in whole seconds, minutes past a minute, and never "0s"', () => {
    expect(formatPadLength(1000)).toBe('1s');
    expect(formatPadLength(8400)).toBe('8s');
    expect(formatPadLength(300)).toBe('1s');
    expect(formatPadLength(65_000)).toBe('1:05');
  });
});

describe('the playing pad', () => {
  const play = (extra: Partial<PadPlay> = {}): PadPlay => ({ playbackId: 'p1', src: '/sounds/fanfare.mp3', startedAt: 10_000, lengthMs: 8000, ...extra });

  test('is lit with progress through its known length', () => {
    const plays = [play()];
    expect(padPlayFace(plays, '/sounds/fanfare.mp3', 10_000)).toEqual({ playing: true, progress: 0 });
    expect(padPlayFace(plays, '/sounds/fanfare.mp3', 14_000)).toEqual({ playing: true, progress: 0.5 });
    expect(padPlayFace(plays, '/sounds/other.mp3', 14_000)).toEqual({ playing: false, progress: null });
  });

  test('goes dark when its length runs out', () => {
    const plays = [play()];
    expect(padPlayFace(plays, '/sounds/fanfare.mp3', 18_000)).toEqual({ playing: false, progress: null });
    expect(livePadPlays(plays, 18_000)).toEqual([]);
    expect(livePadPlays(plays, 17_999)).toBe(plays);
  });

  test('with no known length: lit briefly, and no progress bar', () => {
    const plays = [play({ lengthMs: null })];
    expect(padPlayFace(plays, '/sounds/fanfare.mp3', 10_500)).toEqual({ playing: true, progress: null });
    expect(padPlayFace(plays, '/sounds/fanfare.mp3', 10_000 + UNKNOWN_LENGTH_HIGHLIGHT_MS)).toEqual({ playing: false, progress: null });
  });

  test('the press response and the broadcast of one playback count once', () => {
    const first = notePadPlay([], play());
    expect(notePadPlay(first, play({ startedAt: 10_200 }))).toBe(first);
  });

  test('a new playback of the same file restarts the bar', () => {
    const plays = notePadPlay(notePadPlay([], play()), play({ playbackId: 'p2', startedAt: 15_000 }));
    expect(plays).toHaveLength(1);
    expect(padPlayFace(plays, '/sounds/fanfare.mp3', 15_000)).toEqual({ playing: true, progress: 0 });
  });

  test('two different files can play at once', () => {
    const plays = notePadPlay([play()], play({ playbackId: 'p2', src: '/clips/gg.mp4', lengthMs: 3000 }));
    expect(padPlayFace(plays, '/sounds/fanfare.mp3', 11_000).playing).toBe(true);
    expect(padPlayFace(plays, '/clips/gg.mp4', 11_000).playing).toBe(true);
  });
});

describe('the pads', () => {
  test('a pad that can play any of several files lights up for whichever one plays', () => {
    const plays: PadPlay[] = [{ playbackId: 'p', src: '/sounds/honk.mp3', startedAt: 10_000, lengthMs: 4000 }];
    expect(padPlayFaceFor(plays, ['/sounds/quack.mp3', '/sounds/honk.mp3'], 11_000)).toEqual({ playing: true, progress: 0.25 });
    expect(padPlayFaceFor(plays, ['/sounds/quack.mp3'], 11_000)).toEqual({ playing: false, progress: null });
    expect(padPlayFaceFor(plays, [], 11_000)).toEqual({ playing: false, progress: null });
  });

  test('portrait shows the first pads and "more" in the last slot; all of them once expanded', () => {
    const pads = Array.from({ length: 17 }, (_, i) => i);
    expect(visiblePads(pads, false, 11)).toEqual({ shown: pads.slice(0, 10), hidden: 7 });
    expect(visiblePads(pads, true, 11)).toEqual({ shown: pads, hidden: 0 });
    expect(visiblePads(pads.slice(0, 11), false, 11)).toEqual({ shown: pads.slice(0, 11), hidden: 0 });
  });
});
