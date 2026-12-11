import { describe, expect, test } from 'bun:test';
import {
  holdingAct,
  holdingDisclosureOpen,
  holdingSummary,
  initialHoldingDisclosure,
  nextHoldingDisclosure,
  type HoldingDisclosureEvent,
  type HoldingDisclosureState,
} from './holdingDisclosure';

const PREFIX = 'Scene - ';

describe('holding act from the OBS scene name', () => {
  test.each([
    ['Scene - 01 - Starting', 'starting'],
    ['Scene - Starting soon', 'starting'],
    ['Scene - Intro', 'starting'],
    ['Scene - 04 - BRB', 'brb'],
    ['Scene - Be right back', 'brb'],
    ['Scene - On a break', 'brb'],
    ['Scene - 05 - Ending', 'ending'],
    ['Scene - Stream end', 'ending'],
    ['Scene - Outro', 'ending'],
  ] as const)('%s is %s', (scene, act) => {
    expect(holdingAct(scene, PREFIX)).toBe(act);
  });

  test.each(['Scene - 02 - Gameplay', 'Scene - Just chatting', 'Scene - Camera only', 'Scene - Weekend recap', 'Scene - Backend deep dive', 'Scene - Restart test'])(
    '%s is not a holding act',
    scene => {
      expect(holdingAct(scene, PREFIX)).toBeNull();
    },
  );

  test('reads the label the button shows (prefix and order number stripped), and no scene is no act', () => {
    expect(holdingAct('BRB', '')).toBe('brb');
    expect(holdingAct(null, PREFIX)).toBeNull();
  });
});

function run(scene: string | null, events: HoldingDisclosureEvent[]): HoldingDisclosureState {
  return events.reduce(nextHoldingDisclosure, initialHoldingDisclosure(scene));
}

const toggle: HoldingDisclosureEvent = { type: 'toggle', scenePrefix: PREFIX };
const sceneEvent = (scene: string | null): HoldingDisclosureEvent => ({ type: 'scene', scene });

describe('Scenes & holding disclosure', () => {
  test('opens by itself on Starting, BRB and Ending', () => {
    for (const scene of ['Scene - 01 - Starting', 'Scene - 04 - BRB', 'Scene - 05 - Ending']) {
      expect(holdingDisclosureOpen(initialHoldingDisclosure(scene), PREFIX)).toBe(true);
    }
  });

  test('is closed on any other scene, and with no scene known', () => {
    expect(holdingDisclosureOpen(initialHoldingDisclosure('Scene - 02 - Gameplay'), PREFIX)).toBe(false);
    expect(holdingDisclosureOpen(initialHoldingDisclosure(null), PREFIX)).toBe(false);
  });

  test('switching scenes re-decides: Gameplay → BRB opens, BRB → Gameplay closes', () => {
    const onBrb = run('Scene - 02 - Gameplay', [sceneEvent('Scene - 04 - BRB')]);
    expect(holdingDisclosureOpen(onBrb, PREFIX)).toBe(true);
    const back = nextHoldingDisclosure(onBrb, sceneEvent('Scene - 02 - Gameplay'));
    expect(holdingDisclosureOpen(back, PREFIX)).toBe(false);
  });

  test('a manual open on Gameplay holds while the scene stays', () => {
    const state = run('Scene - 02 - Gameplay', [toggle]);
    expect(holdingDisclosureOpen(state, PREFIX)).toBe(true);
    // A repeat of the same scene (an OBS status refresh) is not a change.
    expect(holdingDisclosureOpen(nextHoldingDisclosure(state, sceneEvent('Scene - 02 - Gameplay')), PREFIX)).toBe(true);
  });

  test('a manual close on BRB holds while the scene stays', () => {
    const state = run('Scene - 04 - BRB', [toggle, sceneEvent('Scene - 04 - BRB')]);
    expect(holdingDisclosureOpen(state, PREFIX)).toBe(false);
  });

  test('the manual choice is forgotten when the scene changes', () => {
    // Opened by hand on Gameplay, then to Just chatting: closed again (the act decides).
    expect(holdingDisclosureOpen(run('Scene - 02 - Gameplay', [toggle, sceneEvent('Scene - 03 - Just chatting')]), PREFIX)).toBe(false);
    // Closed by hand on BRB, then Ending: open again.
    expect(holdingDisclosureOpen(run('Scene - 04 - BRB', [toggle, sceneEvent('Scene - 05 - Ending')]), PREFIX)).toBe(true);
    // And coming back to the scene it was chosen on does not bring the choice back.
    expect(holdingDisclosureOpen(run('Scene - 02 - Gameplay', [toggle, sceneEvent('Scene - 04 - BRB'), sceneEvent('Scene - 02 - Gameplay')]), PREFIX)).toBe(false);
  });

  test('toggling twice returns to the act\'s own choice', () => {
    expect(holdingDisclosureOpen(run('Scene - 02 - Gameplay', [toggle, toggle]), PREFIX)).toBe(false);
    expect(holdingDisclosureOpen(run('Scene - 04 - BRB', [toggle, toggle]), PREFIX)).toBe(true);
  });
});

describe('Scenes & holding summary', () => {
  const known = { holdingStatus: 'loaded' as const, pinStatus: 'loaded' as const };

  test('a running break, the next stream and no pin', () => {
    expect(holdingSummary({ ...known, starting: null, brb: '04:12', nextStream: 'Fri 7pm', pinned: false })).toBe('BRB 04:12 · next: Fri 7pm · no pin');
  });

  test('nothing set says so', () => {
    expect(holdingSummary({ ...known, starting: null, brb: null, nextStream: '  ', pinned: false })).toBe('no countdown · no next stream · no pin');
  });

  test('both countdowns and a pinned card', () => {
    expect(holdingSummary({ ...known, starting: '-00:30', brb: '10:00', nextStream: '', pinned: true })).toBe('Starting -00:30 · BRB 10:00 · no next stream · pinned');
  });

  test('an unread clock or card is unknown, never "none"', () => {
    expect(holdingSummary({ holdingStatus: 'failed', pinStatus: 'failed', starting: null, brb: null, nextStream: '', pinned: false })).toBe('countdowns unknown · pin unknown');
    expect(holdingSummary({ holdingStatus: 'loading', pinStatus: 'loading', starting: null, brb: null, nextStream: '', pinned: false })).toBe('checking…');
  });
});
