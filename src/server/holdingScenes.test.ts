import { beforeEach, describe, expect, test } from 'bun:test';
import { db } from './db';
import { HttpRouteError } from './http';
import {
  MAX_NEXT_STREAM_LENGTH,
  adjustHoldingCountdown,
  getHoldingScenes,
  setHoldingCountdown,
  setHoldingScenesText,
  setNextStream,
} from './holdingScenes';
import {
  EMPTY_HOLDING_SCENES_TEXT,
  HOLDING_SCENE_TEXT_DEFAULTS,
  HOLDING_SCENE_TEXT_LIMITS,
  resolveHoldingSceneText,
  type HoldingScenesText,
} from '../shared/api';

const NOW = Date.parse('2026-11-14T12:00:00.000Z');
const at = (minutes: number) => new Date(NOW + minutes * 60_000).toISOString();

function statusOf(fn: () => unknown): number | null {
  try {
    fn();
    return null;
  } catch (error) {
    return error instanceof HttpRouteError ? error.status : -1;
  }
}

beforeEach(() => {
  db.exec('delete from holding_scenes');
  db.exec('delete from holding_scene_text');
});

function textWith(overrides: Partial<HoldingScenesText>): HoldingScenesText {
  return { ...structuredClone(EMPTY_HOLDING_SCENES_TEXT), ...overrides };
}

describe('holding scene state', () => {
  test('starts empty and carries only the declared fields', () => {
    expect(getHoldingScenes()).toEqual({ startingEndsAt: null, brbEndsAt: null, nextStream: '', text: EMPTY_HOLDING_SCENES_TEXT });
    setHoldingCountdown('brb', 10, NOW);
    setNextStream('Friday 7pm', NOW);
    expect(Object.keys(getHoldingScenes()).sort()).toEqual(['brbEndsAt', 'nextStream', 'startingEndsAt', 'text']);
  });

  test('sets each scene independently from the server clock and clears with null', () => {
    setHoldingCountdown('starting', 5, NOW);
    expect(getHoldingScenes()).toMatchObject({ startingEndsAt: at(5), brbEndsAt: null });
    setHoldingCountdown('brb', 15, NOW);
    expect(getHoldingScenes()).toMatchObject({ startingEndsAt: at(5), brbEndsAt: at(15) });
    setHoldingCountdown('starting', null, NOW);
    expect(getHoldingScenes()).toMatchObject({ startingEndsAt: null, brbEndsAt: at(15) });
  });

  test('accepts the bounds and rejects values just outside them', () => {
    expect(statusOf(() => setHoldingCountdown('brb', 1, NOW))).toBeNull();
    expect(statusOf(() => setHoldingCountdown('brb', 240, NOW))).toBeNull();
    for (const bad of [0, 241, -5, Number.NaN, Infinity, 7.5, '10', undefined, {}]) {
      expect(statusOf(() => setHoldingCountdown('brb', bad, NOW))).toBe(400);
    }
    // A rejected write leaves the last good value alone.
    expect(getHoldingScenes().brbEndsAt).toBe(at(240));
  });

  test('rejects an unknown scene', () => {
    for (const bad of ['ending', '', 7, null, undefined]) {
      expect(statusOf(() => setHoldingCountdown(bad, 5, NOW))).toBe(400);
      expect(statusOf(() => adjustHoldingCountdown(bad, 5, NOW))).toBe(400);
    }
  });
});

describe('adjusting a countdown', () => {
  test('moves the end time by whole minutes either way', () => {
    setHoldingCountdown('brb', 10, NOW);
    adjustHoldingCountdown('brb', 5, NOW);
    expect(getHoldingScenes().brbEndsAt).toBe(at(15));
    adjustHoldingCountdown('brb', -5, NOW);
    adjustHoldingCountdown('brb', -5, NOW);
    expect(getHoldingScenes().brbEndsAt).toBe(at(5));
  });

  test('an unset countdown is a 409, not a new countdown', () => {
    expect(statusOf(() => adjustHoldingCountdown('starting', 5, NOW))).toBe(409);
    expect(getHoldingScenes().startingEndsAt).toBeNull();
  });

  test('may run an overdue countdown further into the past, and back out', () => {
    setHoldingCountdown('brb', 1, NOW);
    adjustHoldingCountdown('brb', -5, NOW);
    expect(getHoldingScenes().brbEndsAt).toBe(at(-4));
    adjustHoldingCountdown('brb', 5, NOW);
    expect(getHoldingScenes().brbEndsAt).toBe(at(1));
  });

  test('clamps so repeated nudges cannot leave the settable range', () => {
    setHoldingCountdown('starting', 240, NOW);
    adjustHoldingCountdown('starting', 240, NOW);
    expect(getHoldingScenes().startingEndsAt).toBe(at(240));
    for (let i = 0; i < 4; i += 1) adjustHoldingCountdown('starting', -240, NOW);
    expect(getHoldingScenes().startingEndsAt).toBe(at(-240));
  });

  test('rejects zero, out-of-range, fractional and non-numeric deltas', () => {
    setHoldingCountdown('brb', 10, NOW);
    for (const bad of [0, 241, -241, Number.NaN, 2.5, '5', null, undefined]) {
      expect(statusOf(() => adjustHoldingCountdown('brb', bad, NOW))).toBe(400);
    }
    expect(getHoldingScenes().brbEndsAt).toBe(at(10));
  });
});

describe('next stream text', () => {
  test('is trimmed, capped, and empty clears it', () => {
    setNextStream('  Friday at 7pm  ', NOW);
    expect(getHoldingScenes().nextStream).toBe('Friday at 7pm');
    setNextStream('x'.repeat(MAX_NEXT_STREAM_LENGTH + 50), NOW);
    expect(getHoldingScenes().nextStream).toHaveLength(MAX_NEXT_STREAM_LENGTH);
    setNextStream('   ', NOW);
    expect(getHoldingScenes().nextStream).toBe('');
  });

  test('rejects a non-string', () => {
    for (const bad of [undefined, null, 5, {}]) {
      expect(statusOf(() => setNextStream(bad, NOW))).toBe(400);
    }
  });

  test('does not disturb a running countdown', () => {
    setHoldingCountdown('brb', 10, NOW);
    setNextStream('soon', NOW);
    expect(getHoldingScenes().brbEndsAt).toBe(at(10));
  });
});

describe('scene text', () => {
  test('saves every scene, trimmed and collapsed to one line', () => {
    const state = setHoldingScenesText(textWith({
      ending: { eyebrow: '  goodnight ', headline: 'See you\nFriday', line: 'Thanks   for hanging out' },
    }), NOW);
    expect(state.text.ending).toEqual({ eyebrow: 'goodnight', headline: 'See you Friday', line: 'Thanks for hanging out' });
    expect(getHoldingScenes().text.ending.headline).toBe('See you Friday');
    expect(getHoldingScenes().text.starting).toEqual({ eyebrow: '', headline: '', line: '' });
  });

  test('caps each field at its limit', () => {
    setHoldingScenesText(textWith({
      brb: { eyebrow: 'e'.repeat(500), headline: 'h'.repeat(500), line: 'l'.repeat(500) },
    }), NOW);
    const { brb } = getHoldingScenes().text;
    expect(brb.eyebrow).toHaveLength(HOLDING_SCENE_TEXT_LIMITS.eyebrow);
    expect(brb.headline).toHaveLength(HOLDING_SCENE_TEXT_LIMITS.headline);
    expect(brb.line).toHaveLength(HOLDING_SCENE_TEXT_LIMITS.line);
  });

  test('a blank save puts every scene back on its default wording', () => {
    setHoldingScenesText(textWith({ ending: { eyebrow: 'x', headline: 'y', line: 'z' } }), NOW);
    setHoldingScenesText(textWith({}), NOW);
    expect(resolveHoldingSceneText('ending', getHoldingScenes().text)).toEqual(HOLDING_SCENE_TEXT_DEFAULTS.ending);
  });

  test('rejects a malformed body and writes nothing', () => {
    setHoldingScenesText(textWith({ starting: { eyebrow: 'kept', headline: '', line: '' } }), NOW);
    const missingScene = { starting: { eyebrow: 'changed', headline: '', line: '' }, brb: EMPTY_HOLDING_SCENES_TEXT.brb };
    const badField = textWith({ ending: { eyebrow: 'a', headline: 5, line: 'c' } as never });
    for (const bad of [undefined, null, 'text', missingScene, badField]) {
      expect(statusOf(() => setHoldingScenesText(bad, NOW))).toBe(400);
    }
    expect(getHoldingScenes().text.starting.eyebrow).toBe('kept');
  });

  test('does not disturb countdowns or the next-stream line', () => {
    setHoldingCountdown('starting', 5, NOW);
    setNextStream('Friday', NOW);
    setHoldingScenesText(textWith({ starting: { eyebrow: '', headline: 'Soon!', line: '' } }), NOW);
    const state = getHoldingScenes();
    expect(state.startingEndsAt).toBe(at(5));
    expect(state.nextStream).toBe('Friday');
  });
});

describe('resolving what a scene draws', () => {
  test('each empty field falls back to the default on its own', () => {
    const text = textWith({ brb: { eyebrow: '', headline: 'Snack break', line: '' } });
    expect(resolveHoldingSceneText('brb', text)).toEqual({
      eyebrow: HOLDING_SCENE_TEXT_DEFAULTS.brb.eyebrow,
      headline: 'Snack break',
      line: HOLDING_SCENE_TEXT_DEFAULTS.brb.line,
    });
  });

  test('missing text (an older server) draws the defaults', () => {
    expect(resolveHoldingSceneText('starting', undefined)).toEqual(HOLDING_SCENE_TEXT_DEFAULTS.starting);
  });
});
