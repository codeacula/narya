import { describe, expect, test } from 'bun:test';
import type { MediaPlayback } from '../shared/api';
import { queuePartId } from '../shared/queueIds';
import {
  CLIP_SEEN_LIMIT,
  EMPTY_CLIP_SCREEN,
  MAX_HELD_VIDEOS,
  nextClipScreen,
  passedPlayLimit,
  videoAspectRatio,
  type ClipScreen,
  type ClipScreenEvent,
} from './clips';

function video(id: string, queueItemId?: string): MediaPlayback {
  return { id, kind: 'video', src: `/clips/${id}.mp4`, volume: 0.8, ...(queueItemId ? { queueItemId } : {}) };
}

function audio(id: string, queueItemId?: string): MediaPlayback {
  return { id, kind: 'audio', src: `/sounds/${id}.mp3`, volume: 0.8, ...(queueItemId ? { queueItemId } : {}) };
}

function run(...events: ClipScreenEvent[]): ClipScreen {
  return events.reduce(nextClipScreen, EMPTY_CLIP_SCREEN);
}

const play = (item: MediaPlayback): ClipScreenEvent => ({ type: 'play', item });
const ids = (items: MediaPlayback[]) => items.map(item => item.id);

/** Runs `body` with console.warn swallowed, returning what it would have printed. */
function captureWarnings(body: () => void): string[] {
  const original = console.warn;
  const warnings: string[] = [];
  console.warn = (...args: unknown[]) => { warnings.push(args.join(' ')); };
  try {
    body();
  } finally {
    console.warn = original;
  }
  return warnings;
}

describe('videoAspectRatio', () => {
  test('preserves portrait, landscape, and square metadata', () => {
    expect(videoAspectRatio(576, 1024)).toBeCloseTo(9 / 16);
    expect(videoAspectRatio(1280, 720)).toBeCloseTo(16 / 9);
    expect(videoAspectRatio(800, 800)).toBe(1);
  });

  test('falls back to landscape when metadata is invalid', () => {
    expect(videoAspectRatio(0, 720)).toBeCloseTo(16 / 9);
    expect(videoAspectRatio(1280, Number.NaN)).toBeCloseTo(16 / 9);
  });
});

describe('/overlay/clips plays what the queues hand it', () => {
  // The server decides order now: whatever arrives plays, side by side.
  test('a sound plays at once over a clip that is playing', () => {
    const screen = run(play(video('clip', queuePartId('media-1', 1))), play(audio('fanfare', queuePartId('alert-1', 2))));
    expect(ids(screen.playing)).toEqual(['clip', 'fanfare']);
    expect(screen.held).toEqual([]);
  });

  test('sounds play side by side', () => {
    expect(ids(run(play(audio('a')), play(audio('b'))).playing)).toEqual(['a', 'b']);
  });

  test('a finished item leaves; the others keep playing', () => {
    const screen = run(play(video('clip')), play(audio('fanfare')), { type: 'done', id: 'fanfare' });
    expect(ids(screen.playing)).toEqual(['clip']);
  });

  // A failing file can both reject play() and fire `error`: the second report is a no-op.
  test('a second completion for the same item changes nothing', () => {
    const once = run(play(video('bad')), play(audio('good')), { type: 'done', id: 'bad' });
    expect(nextClipScreen(once, { type: 'done', id: 'bad' })).toBe(once);
  });

  test('a replayed socket event for an item already playing does not play it twice', () => {
    const screen = run(play(video('clip')));
    expect(nextClipScreen(screen, play(video('clip')))).toBe(screen);
  });

  test('a replay of an item that already ended does not play it again', () => {
    const screen = run(play(audio('quack')), { type: 'done', id: 'quack' });
    expect(nextClipScreen(screen, play(audio('quack')))).toBe(screen);
  });

  test('only the most recent ids are remembered', () => {
    const events = Array.from({ length: CLIP_SEEN_LIMIT + 10 }, (_, index) => [play(audio(`s${index}`)), { type: 'done', id: `s${index}` }] as ClipScreenEvent[]).flat();
    expect(run(...events).seen).toHaveLength(CLIP_SEEN_LIMIT);
  });
});

describe('/overlay/clips keeps one video on screen', () => {
  // Queued videos never collide (the server's one-video rule); a tablet clip pad or an
  // Action with no queue can arrive while one is up, and waits for the screen.
  test('a video that arrives while one is on screen waits for it', () => {
    let screen = run(play(video('redeem', queuePartId('media-1', 1))), play(video('pad')));
    expect(ids(screen.playing)).toEqual(['redeem']);
    expect(ids(screen.held)).toEqual(['pad']);

    screen = nextClipScreen(screen, { type: 'done', id: 'redeem' });
    expect(ids(screen.playing)).toEqual(['pad']);
    expect(screen.held).toEqual([]);
  });

  test('a sound ending does not hand the screen to a waiting video', () => {
    const screen = run(play(video('one')), play(audio('fanfare')), play(video('two')), { type: 'done', id: 'fanfare' });
    expect(ids(screen.playing)).toEqual(['one']);
    expect(ids(screen.held)).toEqual(['two']);
  });

  test('waiting videos are capped, and a dropped one is reported', () => {
    const warnings = captureWarnings(() => {
      const events = [play(video('on-screen')), ...Array.from({ length: MAX_HELD_VIDEOS + 3 }, (_, index) => play({ ...video(`pad-${index}`), actor: 'Sorlus' }))];
      expect(run(...events).held).toHaveLength(MAX_HELD_VIDEOS);
    });
    expect(warnings).toHaveLength(3);
    expect(warnings[0]).toContain('/clips/pad-20.mp4');
    expect(warnings[0]).toContain('Sorlus');
  });
});

describe('/overlay/clips obeys playback:stop (Skip)', () => {
  test('skipping a playing clip stops it, and another queue\'s item keeps playing', () => {
    const screen = run(
      play(video('clip', queuePartId('media-item', 1))),
      play(audio('fanfare', queuePartId('alerts-item', 2))),
      { type: 'stop-item', itemId: 'media-item' },
    );
    expect(ids(screen.playing)).toEqual(['fanfare']);
  });

  test('an item id that was not handed out stops nothing', () => {
    const screen = run(play(video('clip', queuePartId('media-item', 1))), play(audio('pad')));
    expect(nextClipScreen(screen, { type: 'stop-item', itemId: 'someone-else' })).toBe(screen);
  });

  test('a stopped video hands the screen to the video waiting for it', () => {
    const screen = run(play(video('clip', queuePartId('media-item', 1))), play(video('pad')), { type: 'stop-item', itemId: 'media-item' });
    expect(ids(screen.playing)).toEqual(['pad']);
  });

  test('a cut item that was still waiting for the screen never plays', () => {
    const screen = run(play(video('pad')), play(video('late', queuePartId('media-item', 1))), { type: 'stop-item', itemId: 'media-item' });
    expect(ids(screen.playing)).toEqual(['pad']);
    expect(screen.held).toEqual([]);
  });
});

describe('/overlay/clips obeys media:stop (Stop all)', () => {
  test('everything playing stops and nothing waiting plays', () => {
    const screen = run(play(video('one', 'q-p1')), play(video('pad')), play(audio('fanfare')), { type: 'stop' });
    expect(screen.playing).toEqual([]);
    expect(screen.held).toEqual([]);
  });

  test('a late completion from a stopped clip changes nothing', () => {
    const stopped = run(play(video('one')), { type: 'stop' });
    expect(nextClipScreen(stopped, { type: 'done', id: 'one' })).toBe(stopped);
  });

  test('media after the stop plays as normal, and a stopped id is not replayed', () => {
    const stopped = run(play(video('one')), { type: 'stop' });
    expect(ids(nextClipScreen(stopped, play(video('two'))).playing)).toEqual(['two']);
    expect(nextClipScreen(stopped, play(video('one')))).toBe(stopped);
  });

  test('a stop with nothing playing changes nothing', () => {
    expect(nextClipScreen(EMPTY_CLIP_SCREEN, { type: 'stop' })).toBe(EMPTY_CLIP_SCREEN);
  });
});

describe('passedPlayLimit', () => {
  test('no limit never stops', () => {
    expect(passedPlayLimit(9999, undefined)).toBe(false);
  });

  test('stops at the limit, not before', () => {
    expect(passedPlayLimit(7.9, 8000)).toBe(false);
    expect(passedPlayLimit(8, 8000)).toBe(true);
    expect(passedPlayLimit(8.2, 8000)).toBe(true);
  });
});
