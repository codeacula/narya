import { describe, expect, test } from 'bun:test';
import {
  buildPads,
  formatPadLength,
  livePadPlays,
  notePadPlay,
  padLengthMs,
  padPlayFace,
  stopAfterForSrc,
  UNKNOWN_LENGTH_HIGHLIGHT_MS,
  visiblePads,
  type PadPlay,
} from './soundPads';

const asset = (src: string, maxDurationMs: number | null, enabled = true) => ({ src, maxDurationMs, enabled });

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

  test('the stop-after limit is the one the server plays with: the first enabled asset for that src with a limit', () => {
    const assets = [
      asset('/sounds/a.mp3', 9000, false),
      asset('/sounds/a.mp3', null),
      asset('/sounds/a.mp3', 3000),
      asset('/sounds/b.mp3', 1000),
    ];
    expect(stopAfterForSrc(assets, '/sounds/a.mp3')).toBe(3000);
    expect(stopAfterForSrc(assets, '/sounds/c.mp3')).toBeNull();
    expect(stopAfterForSrc([asset('/sounds/a.mp3', 9000, false)], '/sounds/a.mp3')).toBeNull();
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
  test('sounds first, then clips, keyed apart even when ids collide', () => {
    const pads = buildPads(
      [{ id: '1', label: 'Quack', filename: '/sounds/quack.mp3' }],
      [{ id: '1', label: 'GG', filename: '/clips/gg.mp4' }],
    );
    expect(pads.map(pad => [pad.key, pad.kind, pad.label, pad.src])).toEqual([
      ['sound:1', 'sound', 'Quack', '/sounds/quack.mp3'],
      ['clip:1', 'clip', 'GG', '/clips/gg.mp4'],
    ]);
  });

  test('portrait shows the first pads and "more" in the last slot; all of them once expanded', () => {
    const pads = Array.from({ length: 17 }, (_, i) => i);
    expect(visiblePads(pads, false, 11)).toEqual({ shown: pads.slice(0, 10), hidden: 7 });
    expect(visiblePads(pads, true, 11)).toEqual({ shown: pads, hidden: 0 });
    expect(visiblePads(pads.slice(0, 11), false, 11)).toEqual({ shown: pads.slice(0, 11), hidden: 0 });
  });
});
