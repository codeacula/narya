import { describe, expect, test } from 'bun:test';
import {
  backScene,
  breakMuteOnSceneChange,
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
    muteWhileAway: true,
    runAd: false,
    mutedNow: false,
    adAvailable: true,
    nowMs: NOW,
    ...overrides,
  };
}

/** Records every call, in order; `fail` names the calls that reject. */
function fakeDeps(fail: Partial<Record<'setCountdown' | 'switchScene' | 'setMuted' | 'runAd', boolean>> = {}, programAfter: string | null = 'NARYA BRB') {
  const calls: string[] = [];
  const remembered: (BreakRecord | null)[] = [];
  const step = <T>(name: keyof typeof fail, label: string, value: T) => {
    calls.push(label);
    return fail[name] ? Promise.reject(new Error(`${name} down`)) : Promise.resolve(value);
  };
  const deps: BreakDeps = {
    setCountdown: minutes => step('setCountdown', `countdown:${minutes}`, undefined),
    switchScene: scene => step('switchScene', `switch:${scene}`, programAfter),
    setMuted: muted => step('setMuted', `mute:${muted}`, undefined),
    runAd: () => step('runAd', 'ad', undefined),
    remember: record => { remembered.push(record); },
  };
  return { deps, calls, remembered };
}

function record(overrides: Partial<BreakRecord> = {}): BreakRecord {
  return {
    brbScene: 'NARYA BRB',
    returnScene: 'NARYA Gameplay',
    restoreMuteTo: false,
    reached: true,
    startedAt: new Date(NOW).toISOString(),
    ...overrides,
  };
}

describe('startBreak: the sheet\'s options become requests', () => {
  test('5 min, mute while away, ad: countdown, then the switch, then mute and ad', async () => {
    const { deps, calls, remembered } = fakeDeps();
    const outcome = await startBreak(request({ runAd: true }), deps);
    expect(outcome).toEqual({ switched: true, problems: [] });
    expect(calls).toEqual(['countdown:5', 'switch:NARYA BRB', 'mute:true', 'ad']);
    expect(remembered).toEqual([record()]);
  });

  test('each length sets that countdown; "no timer" clears it', async () => {
    for (const minutes of [3, 5, 10, null] as const) {
      const { deps, calls } = fakeDeps();
      await startBreak(request({ minutes, muteWhileAway: false }), deps);
      expect(calls).toEqual([`countdown:${minutes}`, 'switch:NARYA BRB']);
    }
  });

  test('both switches off: no mute, no ad, and nothing to undo afterwards', async () => {
    const { deps, calls, remembered } = fakeDeps();
    await startBreak(request({ muteWhileAway: false, runAd: false }), deps);
    expect(calls).toEqual(['countdown:5', 'switch:NARYA BRB']);
    expect(remembered[0]?.restoreMuteTo).toBeNull();
  });

  test('the ad is skipped when Twitch will not take one, even if the switch is on', async () => {
    const { deps, calls } = fakeDeps();
    await startBreak(request({ runAd: true, adAvailable: false, muteWhileAway: false }), deps);
    expect(calls).not.toContain('ad');
  });

  test('already muted: not muted again, and the break will not unmute them', async () => {
    const { deps, calls, remembered } = fakeDeps();
    await startBreak(request({ mutedNow: true }), deps);
    expect(calls).not.toContain('mute:true');
    expect(remembered[0]?.restoreMuteTo).toBeNull();
  });

  test('mute unknown: muted for the break, but never unmuted on a guess', async () => {
    const { deps, calls, remembered } = fakeDeps();
    await startBreak(request({ mutedNow: null }), deps);
    expect(calls).toContain('mute:true');
    expect(remembered[0]?.restoreMuteTo).toBeNull();
  });

  test('a failed switch stops everything after it: no mute, no ad, no record', async () => {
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
    expect(calls).toEqual(['countdown:5', 'switch:NARYA BRB', 'mute:true']);
  });

  test('a failed mute is reported and leaves nothing to undo', async () => {
    const { deps, remembered } = fakeDeps({ setMuted: true });
    const outcome = await startBreak(request(), deps);
    expect(outcome.problems).toEqual(['Media commands were not muted: setMuted down']);
    expect(remembered.at(-1)?.restoreMuteTo).toBeNull();
  });

  test('the record is saved before the mute, so a reload mid-break still undoes it', async () => {
    const order: string[] = [];
    const { deps } = fakeDeps();
    await startBreak(request(), {
      ...deps,
      remember: () => { order.push('remember'); },
      setMuted: async () => { order.push('mute'); },
    });
    expect(order).toEqual(['remember', 'mute']);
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

describe('breakMuteOnSceneChange: mute while away is restored', () => {
  const brb = { known: true, current: 'NARYA BRB' };
  const game = { known: true, current: 'NARYA Gameplay' };

  test('leaving BRB unmutes media commands the break muted', () => {
    expect(breakMuteOnSceneChange(record(), game, true, NOW)).toBe('unmute');
  });

  test('still on BRB: nothing yet', () => {
    expect(breakMuteOnSceneChange(record(), brb, true, NOW)).toBe('wait');
  });

  test('someone already unmuted during the break: just forget it', () => {
    expect(breakMuteOnSceneChange(record(), game, false, NOW)).toBe('forget');
  });

  test('they were muted before the break: leaving BRB keeps them muted', () => {
    expect(breakMuteOnSceneChange(record({ restoreMuteTo: null }), game, true, NOW)).toBe('forget');
  });

  test('scene or mute unknown (OBS down, a failed read): wait, never guess', () => {
    expect(breakMuteOnSceneChange(record(), { known: false, current: null }, true, NOW)).toBe('wait');
    expect(breakMuteOnSceneChange(record(), game, null, NOW)).toBe('wait');
  });

  test('no break remembered: nothing to do', () => {
    expect(breakMuteOnSceneChange(null, game, true, NOW)).toBe('none');
  });

  test('a switch still in preview is not the end of the break; arriving marks it reached', () => {
    const pending = record({ reached: false });
    expect(breakMuteOnSceneChange(pending, game, true, NOW + 60_000)).toBe('wait');
    expect(breakMuteOnSceneChange(pending, brb, true, NOW + 60_000)).toBe('arrived');
  });

  test('a switch that never landed ends the break after the TTL and undoes its mute', () => {
    const pending = record({ reached: false });
    expect(breakMuteOnSceneChange(pending, game, true, NOW + UNREACHED_BREAK_TTL_MS)).toBe('unmute');
    expect(breakMuteOnSceneChange({ ...pending, restoreMuteTo: null }, game, true, NOW + UNREACHED_BREAK_TTL_MS)).toBe('forget');
  });
});

describe('break defaults and record survive storage', () => {
  test('the sheet remembers the last choices', () => {
    expect(parseBreakDefaults({ minutes: 10, muteWhileAway: false, runAd: true })).toEqual({ minutes: 10, muteWhileAway: false, runAd: true });
    expect(parseBreakDefaults({ minutes: null, muteWhileAway: true, runAd: false }).minutes).toBeNull();
  });

  test('junk falls back field by field', () => {
    expect(parseBreakDefaults({ minutes: 7, muteWhileAway: 'yes', runAd: true })).toEqual({ ...DEFAULT_BREAK_DEFAULTS, runAd: true });
    expect(parseBreakDefaults(null)).toEqual(DEFAULT_BREAK_DEFAULTS);
  });

  test('a record round-trips; a broken one is dropped', () => {
    expect(parseBreakRecord(JSON.parse(JSON.stringify(record())))).toEqual(record());
    expect(parseBreakRecord({ brbScene: '' })).toBeNull();
    expect(parseBreakRecord('NARYA BRB')).toBeNull();
    expect(parseBreakRecord({ brbScene: 'NARYA BRB', restoreMuteTo: true })?.restoreMuteTo).toBeNull();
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
