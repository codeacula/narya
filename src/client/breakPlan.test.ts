import { describe, expect, test } from 'bun:test';
import {
  backScene,
  breakPauseOnSceneChange,
  breakNudge,
  DEFAULT_BREAK_DEFAULTS,
  parseBreakDefaults,
  parseBreakRecord,
  startBreak,
  UNREACHED_BREAK_TTL_MS,
  type BreakDeps,
  type BreakRecord,
  type BreakRequest,
} from './breakPlan';

const NOW = Date.parse('2026-12-11T15:00:00.000Z');

function request(overrides: Partial<BreakRequest> = {}): BreakRequest {
  return {
    brbScene: 'NARYA BRB',
    currentScene: 'NARYA Gameplay',
    scenePrefix: 'NARYA ',
    minutes: 5,
    pauseWhileAway: true,
    runAd: false,
    pausedNow: false,
    adAvailable: true,
    nowMs: NOW,
    ...overrides,
  };
}

/** Records every call, in order; `fail` names the calls that reject. */
function fakeDeps(fail: Partial<Record<'setCountdown' | 'switchScene' | 'setPaused' | 'runAd', boolean>> = {}, programAfter: string | null = 'NARYA BRB') {
  const calls: string[] = [];
  const remembered: (BreakRecord | null)[] = [];
  const step = <T>(name: keyof typeof fail, label: string, value: T) => {
    calls.push(label);
    return fail[name] ? Promise.reject(new Error(`${name} down`)) : Promise.resolve(value);
  };
  const deps: BreakDeps = {
    setCountdown: minutes => step('setCountdown', `countdown:${minutes}`, undefined),
    switchScene: scene => step('switchScene', `switch:${scene}`, programAfter),
    setPaused: paused => step('setPaused', `pause:${paused}`, undefined),
    runAd: () => step('runAd', 'ad', undefined),
    remember: record => { remembered.push(record); },
  };
  return { deps, calls, remembered };
}

function record(overrides: Partial<BreakRecord> = {}): BreakRecord {
  return {
    brbScene: 'NARYA BRB',
    returnScene: 'NARYA Gameplay',
    restorePausedTo: false,
    reached: true,
    startedAt: new Date(NOW).toISOString(),
    ...overrides,
  };
}

describe('startBreak: the sheet\'s options become requests', () => {
  test('5 min, pause Media while away, ad: countdown, then the switch, then the pause and the ad', async () => {
    const { deps, calls, remembered } = fakeDeps();
    const outcome = await startBreak(request({ runAd: true }), deps);
    expect(outcome).toEqual({ switched: true, problems: [] });
    expect(calls).toEqual(['countdown:5', 'switch:NARYA BRB', 'pause:true', 'ad']);
    expect(remembered).toEqual([record()]);
  });

  test('each length sets that countdown; "no timer" clears it', async () => {
    for (const minutes of [3, 5, 10, null] as const) {
      const { deps, calls } = fakeDeps();
      await startBreak(request({ minutes, pauseWhileAway: false }), deps);
      expect(calls).toEqual([`countdown:${minutes}`, 'switch:NARYA BRB']);
    }
  });

  test('both switches off: no pause, no ad, and nothing to undo afterwards', async () => {
    const { deps, calls, remembered } = fakeDeps();
    await startBreak(request({ pauseWhileAway: false, runAd: false }), deps);
    expect(calls).toEqual(['countdown:5', 'switch:NARYA BRB']);
    expect(remembered[0]?.restorePausedTo).toBeNull();
  });

  test('the ad is skipped when Twitch will not take one, even if the switch is on', async () => {
    const { deps, calls } = fakeDeps();
    await startBreak(request({ runAd: true, adAvailable: false, pauseWhileAway: false }), deps);
    expect(calls).not.toContain('ad');
  });

  test('Media already paused: not paused again, and the break will not resume it', async () => {
    const { deps, calls, remembered } = fakeDeps();
    await startBreak(request({ pausedNow: true }), deps);
    expect(calls).not.toContain('pause:true');
    expect(remembered[0]?.restorePausedTo).toBeNull();
  });

  test('Media state unknown: paused for the break, but never resumed on a guess', async () => {
    const { deps, calls, remembered } = fakeDeps();
    await startBreak(request({ pausedNow: null }), deps);
    expect(calls).toContain('pause:true');
    expect(remembered[0]?.restorePausedTo).toBeNull();
  });

  test('a failed switch stops everything after it: no pause, no ad, no record', async () => {
    const { deps, calls, remembered } = fakeDeps({ switchScene: true });
    const outcome = await startBreak(request({ runAd: true }), deps);
    expect(outcome.switched).toBe(false);
    expect(outcome.problems).toEqual(['Could not switch to BRB: switchScene down']);
    expect(calls).toEqual(['countdown:5', 'switch:NARYA BRB']);
    expect(remembered).toEqual([]);
  });

  test('a failed countdown is reported and the break still starts', async () => {
    const { deps, calls } = fakeDeps({ setCountdown: true });
    const outcome = await startBreak(request(), deps);
    expect(outcome.switched).toBe(true);
    expect(outcome.problems).toEqual(['The BRB countdown was not set: setCountdown down']);
    expect(calls).toEqual(['countdown:5', 'switch:NARYA BRB', 'pause:true']);
  });

  test('a failed pause is reported and leaves nothing to undo', async () => {
    const { deps, remembered } = fakeDeps({ setPaused: true });
    const outcome = await startBreak(request(), deps);
    expect(outcome.problems).toEqual(['The Media queue was not paused: setPaused down']);
    expect(remembered.at(-1)?.restorePausedTo).toBeNull();
  });

  test('the record is saved before the pause, so a reload mid-break still undoes it', async () => {
    const order: string[] = [];
    const { deps } = fakeDeps();
    await startBreak(request(), {
      ...deps,
      remember: () => { order.push('remember'); },
      setPaused: async () => { order.push('pause'); },
    });
    expect(order).toEqual(['remember', 'pause']);
  });

  test('"I\'m back" returns to the scene the break started from, never a holding act', async () => {
    const fromStarting = fakeDeps();
    await startBreak(request({ currentScene: 'NARYA Starting' }), fromStarting.deps);
    expect(fromStarting.remembered[0]?.returnScene).toBeNull();

    const fromGame = fakeDeps();
    await startBreak(request({ currentScene: 'NARYA Just chatting' }), fromGame.deps);
    expect(fromGame.remembered[0]?.returnScene).toBe('NARYA Just chatting');
  });

  test('studio mode: a switch that lands in preview is not "reached" yet', async () => {
    const { deps, remembered } = fakeDeps({}, 'NARYA Gameplay');
    await startBreak(request(), deps);
    expect(remembered[0]?.reached).toBe(false);
  });
});

describe('breakPauseOnSceneChange: the Media queue is resumed only if the break paused it', () => {
  const brb = { known: true, current: 'NARYA BRB' };
  const game = { known: true, current: 'NARYA Gameplay' };

  test('leaving BRB resumes the Media queue the break paused', () => {
    expect(breakPauseOnSceneChange(record(), game, true, NOW)).toBe('resume');
  });

  test('still on BRB: nothing yet', () => {
    expect(breakPauseOnSceneChange(record(), brb, true, NOW)).toBe('wait');
  });

  test('someone already resumed it during the break: just forget it', () => {
    expect(breakPauseOnSceneChange(record(), game, false, NOW)).toBe('forget');
  });

  test('it was paused before the break: leaving BRB keeps it paused', () => {
    expect(breakPauseOnSceneChange(record({ restorePausedTo: null }), game, true, NOW)).toBe('forget');
  });

  test('scene or queue unknown (OBS down, a failed read): wait, never guess', () => {
    expect(breakPauseOnSceneChange(record(), { known: false, current: null }, true, NOW)).toBe('wait');
    expect(breakPauseOnSceneChange(record(), game, null, NOW)).toBe('wait');
  });

  test('no break remembered: nothing to do', () => {
    expect(breakPauseOnSceneChange(null, game, true, NOW)).toBe('none');
  });

  test('a switch still in preview is not the end of the break; arriving marks it reached', () => {
    const pending = record({ reached: false });
    expect(breakPauseOnSceneChange(pending, game, true, NOW + 60_000)).toBe('wait');
    expect(breakPauseOnSceneChange(pending, brb, true, NOW + 60_000)).toBe('arrived');
  });

  test('a switch that never landed ends the break after the TTL and undoes its pause', () => {
    const pending = record({ reached: false });
    expect(breakPauseOnSceneChange(pending, game, true, NOW + UNREACHED_BREAK_TTL_MS)).toBe('resume');
    expect(breakPauseOnSceneChange({ ...pending, restorePausedTo: null }, game, true, NOW + UNREACHED_BREAK_TTL_MS)).toBe('forget');
  });

  test('BRB pauses, the return resumes: the whole break against one Media queue', async () => {
    let paused = false;
    let saved: BreakRecord | null = null;
    const deps: BreakDeps = {
      setCountdown: async () => undefined,
      switchScene: async scene => scene,
      setPaused: async next => { paused = next; },
      runAd: async () => undefined,
      remember: next => { saved = next; },
    };
    await startBreak(request({ pausedNow: paused }), deps);
    expect(paused).toBe(true);
    // Back from the break: the tablet sees a scene that is not BRB and resumes.
    expect(breakPauseOnSceneChange(saved, game, paused, NOW + 60_000)).toBe('resume');

    // Paused by hand before the next break: that break leaves it paused afterwards.
    await startBreak(request({ pausedNow: true }), deps);
    expect(breakPauseOnSceneChange(saved, game, paused, NOW + 60_000)).toBe('forget');
  });
});

describe('break defaults and record survive storage', () => {
  test('the sheet remembers the last choices', () => {
    expect(parseBreakDefaults({ minutes: 10, pauseWhileAway: false, runAd: true })).toEqual({ minutes: 10, pauseWhileAway: false, runAd: true });
    expect(parseBreakDefaults({ minutes: null, pauseWhileAway: true, runAd: false }).minutes).toBeNull();
  });

  test('a choice saved before the upgrade ("mute while away") carries over', () => {
    expect(parseBreakDefaults({ minutes: 3, muteWhileAway: false, runAd: false }).pauseWhileAway).toBe(false);
    expect(parseBreakDefaults({ minutes: 3, muteWhileAway: false, pauseWhileAway: true, runAd: false }).pauseWhileAway).toBe(true);
  });

  test('junk falls back field by field', () => {
    expect(parseBreakDefaults({ minutes: 7, pauseWhileAway: 'yes', runAd: true })).toEqual({ ...DEFAULT_BREAK_DEFAULTS, runAd: true });
    expect(parseBreakDefaults(null)).toEqual(DEFAULT_BREAK_DEFAULTS);
  });

  test('a record round-trips; a broken one is dropped', () => {
    expect(parseBreakRecord(JSON.parse(JSON.stringify(record())))).toEqual(record());
    expect(parseBreakRecord({ brbScene: '' })).toBeNull();
    expect(parseBreakRecord('NARYA BRB')).toBeNull();
    expect(parseBreakRecord({ brbScene: 'NARYA BRB', restorePausedTo: true })?.restorePausedTo).toBeNull();
  });

  test('a break remembered before the upgrade still undoes what it changed', () => {
    // Its mute became a paused Media queue, so leaving BRB resumes Media.
    const legacy = { brbScene: 'NARYA BRB', returnScene: 'NARYA Gameplay', restoreMuteTo: false, reached: true, startedAt: new Date(NOW).toISOString() };
    expect(parseBreakRecord(legacy)).toEqual(record());
    expect(parseBreakRecord({ ...legacy, restoreMuteTo: null })?.restorePausedTo).toBeNull();
  });
});

describe('the break card', () => {
  const scenes = ['NARYA Starting', 'NARYA Gameplay', 'NARYA BRB', 'NARYA Ending'];

  test('"I\'m back" goes to the remembered scene, or the first that is not a holding act', () => {
    expect(backScene(record({ returnScene: 'NARYA Gameplay' }), scenes, 'NARYA ')).toBe('NARYA Gameplay');
    expect(backScene(record({ returnScene: 'NARYA Deleted' }), scenes, 'NARYA ')).toBe('NARYA Gameplay');
    expect(backScene(null, scenes, 'NARYA ')).toBe('NARYA Gameplay');
    expect(backScene(null, ['NARYA BRB', 'NARYA Ending'], 'NARYA ')).toBeNull();
  });

  test('−1m / +1m / +5m move a running countdown; with no timer, + starts one', () => {
    expect(breakNudge(true, -1)).toEqual({ kind: 'adjust', deltaMinutes: -1 });
    expect(breakNudge(true, 5)).toEqual({ kind: 'adjust', deltaMinutes: 5 });
    expect(breakNudge(false, 1)).toEqual({ kind: 'start', minutes: 1 });
    expect(breakNudge(false, -1)).toBeNull();
  });
});
