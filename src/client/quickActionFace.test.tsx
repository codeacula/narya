import { describe, expect, test } from 'bun:test';
import type { Action, ActionStep, Counter, TriggerAction, TriggerRunResult } from '../shared/api';
import { byGridOrder, disarmedReason, quickActionFace, triggerActionFacts, type QuickActionFacts, type QuickActionLive } from './quickActionFace';
import { SOUNDS_COLLAPSED_COUNT, visibleSounds } from './ui/panels/SoundsRow';
import { QuickActionButton } from './ui/panels/QuickActionsGrid';
import { renderToStaticMarkup } from 'react-dom/server';

const facts = (extra: Partial<QuickActionFacts> = {}): QuickActionFacts => ({
  label: 'Death +1',
  moduleName: null,
  armed: true,
  counterIds: [],
  heldScope: 'none',
  ...extra,
});

const counter = (id: string, label: string, value: number): Counter => ({
  id, key: id, label, value, createdAt: '2026-12-11T00:00:00Z', updatedAt: '2026-12-11T00:00:00Z',
});

const live = (extra: Partial<QuickActionLive> = {}): QuickActionLive => ({
  running: false,
  lastRun: undefined,
  counters: new Map(),
  mediaPaused: false,
  ...extra,
});

const run = (status: TriggerRunResult['status']): TriggerRunResult => ({ status, actions: [] });

describe('quick action face', () => {
  test('a disarmed action says which module it needs, in visible text, and takes no press', () => {
    const face = quickActionFace(facts({ armed: false, moduleName: 'Dev stream' }), live());
    expect(face.sub).toBe('Dev stream only');
    expect(face.disabled).toBe(true);
    expect(face.tone).toBe('off');
    expect(face.title).toBe('Only fires while Dev stream is the active module.');
  });

  test('the disarmed reason never reads "null only"', () => {
    expect(disarmedReason('Factorio')).toBe('Factorio only');
    expect(disarmedReason(null)).toBe('Its module only');
  });

  test('disarmed wins over everything else the button could say', () => {
    const face = quickActionFace(
      facts({ armed: false, moduleName: 'Dev stream', counterIds: ['c1'], heldScope: 'all' }),
      live({ running: true, lastRun: run('failed'), mediaPaused: true, counters: new Map([['c1', counter('c1', 'Deaths', 4)]]) }),
    );
    expect(face.sub).toBe('Dev stream only');
  });

  test('an armed action with nothing to report is ready', () => {
    expect(quickActionFace(facts(), live())).toEqual({ sub: 'ready', tone: 'ready', disabled: false });
  });

  test('while running it says so and takes no second press', () => {
    const face = quickActionFace(facts(), live({ running: true }));
    expect(face).toMatchObject({ sub: 'running…', disabled: true });
  });

  test('a counter the action moves shows its live value', () => {
    const face = quickActionFace(facts({ counterIds: ['deaths'] }), live({ counters: new Map([['deaths', counter('deaths', 'Deaths', 4)]]) }));
    expect(face).toMatchObject({ sub: 'deaths = 4', tone: 'counter', disabled: false });
  });

  test('an unknown counter (not loaded, or deleted) falls back to ready, never a guessed value', () => {
    expect(quickActionFace(facts({ counterIds: ['deaths'] }), live({ counters: null })).sub).toBe('ready');
    expect(quickActionFace(facts({ counterIds: ['gone'] }), live()).sub).toBe('ready');
  });

  test('a paused Media queue marks an action that waits in it, wholly or in part, and it still takes a press', () => {
    expect(quickActionFace(facts({ heldScope: 'all' }), live({ mediaPaused: true }))).toMatchObject({ sub: 'held', tone: 'held', disabled: false });
    expect(quickActionFace(facts({ heldScope: 'some' }), live({ mediaPaused: true })).sub).toBe('partly held');
    expect(quickActionFace(facts({ heldScope: 'none' }), live({ mediaPaused: true })).sub).toBe('ready');
    // An unread queue is not "held".
    expect(quickActionFace(facts({ heldScope: 'all' }), live({ mediaPaused: null })).sub).toBe('ready');
    expect(quickActionFace(facts({ heldScope: 'all' }), live({ mediaPaused: false })).sub).toBe('ready');
  });

  test('the last press from this surface shows when it did not fully work', () => {
    expect(quickActionFace(facts(), live({ lastRun: run('failed') }))).toMatchObject({ sub: 'failed', tone: 'failed' });
    expect(quickActionFace(facts(), live({ lastRun: run('partial') })).sub).toBe('partly failed');
    expect(quickActionFace(facts(), live({ lastRun: run('skipped') })).sub).toBe('skipped');
    expect(quickActionFace(facts(), live({ lastRun: run('succeeded') })).sub).toBe('ready');
  });
});

function step(id: string, type: 'adjust_counter' | 'show_text', counterId = '', enabled = true): ActionStep {
  return type === 'adjust_counter'
    ? { id, position: 0, enabled, delayMs: 0, type, payload: { counterId, mode: 'add', amountTemplate: '1' } }
    : ({ id, position: 0, enabled, delayMs: 0, type, payload: { text: 'hi' } } as unknown as ActionStep);
}

function action(id: string, steps: ActionStep[], extra: Partial<Action> = {}): Action {
  return { id, name: id, description: '', enabled: true, queueId: null, steps, createdAt: '', updatedAt: '', ...extra };
}

const entry = (actionId: string, position: number, enabled = true): TriggerAction => ({ actionId, position, enabled });

describe('trigger action facts', () => {
  test('collects the counters enabled adjust_counter steps move, once each', () => {
    const actions = new Map([
      ['a1', action('a1', [step('s1', 'adjust_counter', 'deaths'), step('s2', 'show_text'), step('s3', 'adjust_counter', 'deaths')])],
      ['a2', action('a2', [step('s4', 'adjust_counter', 'trains'), step('s5', 'adjust_counter', 'off', false)])],
    ]);
    expect(triggerActionFacts({ actions: [entry('a1', 0), entry('a2', 1)] }, actions).counterIds).toEqual(['deaths', 'trains']);
  });

  test('a benched trigger entry, a disabled Action or a missing Action contributes nothing', () => {
    const actions = new Map([
      ['a1', action('a1', [step('s1', 'adjust_counter', 'deaths')])],
      ['a2', action('a2', [step('s2', 'adjust_counter', 'trains')], { enabled: false })],
    ]);
    const result = triggerActionFacts({ actions: [entry('a1', 0, false), entry('a2', 1), entry('gone', 2)] }, actions);
    expect(result).toEqual({ counterIds: [], heldScope: 'none' });
  });

  test('held scope is all, some or none of the enabled Actions: the ones in the Media queue', () => {
    const actions = new Map([
      ['loud', action('loud', [], { queueId: 'media' })],
      ['banner', action('banner', [], { queueId: 'alerts' })],
      ['quiet', action('quiet', [])],
    ]);
    expect(triggerActionFacts({ actions: [entry('loud', 0)] }, actions).heldScope).toBe('all');
    expect(triggerActionFacts({ actions: [entry('loud', 0), entry('quiet', 1)] }, actions).heldScope).toBe('some');
    expect(triggerActionFacts({ actions: [entry('quiet', 0), entry('banner', 1)] }, actions).heldScope).toBe('none');
    // With the Action list unknown there is nothing to say it waits in Media.
    expect(triggerActionFacts({ actions: [entry('loud', 0)] }, new Map()).heldScope).toBe('none');
  });
});

describe('grid order', () => {
  const button = (label: string, position: number | null) => ({ label, position });

  test('placed buttons come first by position, then the rest by label', () => {
    const buttons = [button('Zap', null), button('Quack 2', 1), button('Alpha', null), button('Dinosaur', 3), button('Quack 1', 0)];
    expect([...buttons].sort(byGridOrder).map(entry => entry.label)).toEqual(['Quack 1', 'Quack 2', 'Dinosaur', 'Alpha', 'Zap']);
  });

  test('two buttons on the same position fall back to their labels', () => {
    expect([button('b', 1), button('a', 1)].sort(byGridOrder).map(entry => entry.label)).toEqual(['a', 'b']);
  });
});

describe('quick action button', () => {
  test('a disarmed button shows its reason as text, not only in the tooltip', () => {
    const face = quickActionFace(facts({ armed: false, moduleName: 'Dev stream' }), live());
    const html = renderToStaticMarkup(<QuickActionButton label="Rubber duck" face={face} onRun={() => undefined} />);
    const visible = html.replace(/<[^>]+>/g, ' ');
    expect(visible).toContain('Dev stream only');
    expect(html).toContain('disabled=""');
  });

  test('an armed button shows its live state under the label', () => {
    const face = quickActionFace(facts({ counterIds: ['deaths'] }), live({ counters: new Map([['deaths', counter('deaths', 'Deaths', 4)]]) }));
    const html = renderToStaticMarkup(<QuickActionButton label="Death +1" face={face} onRun={() => undefined} />);
    expect(html).toContain('<span class="lc-qa-label">Death +1</span><small class="lc-qa-state">deaths = 4</small>');
    expect(html).not.toContain('disabled');
  });
});

describe('sounds row', () => {
  const sounds = (n: number) => Array.from({ length: n }, (_, i) => `s${i}`);

  test('shows every sound when they fit', () => {
    expect(visibleSounds(sounds(SOUNDS_COLLAPSED_COUNT), false)).toEqual({ shown: sounds(SOUNDS_COLLAPSED_COUNT), hidden: 0 });
  });

  test('past the limit, "more…" takes the last slot and counts the rest', () => {
    const { shown, hidden } = visibleSounds(sounds(12), false);
    expect(shown).toHaveLength(SOUNDS_COLLAPSED_COUNT - 1);
    expect(hidden).toBe(12 - (SOUNDS_COLLAPSED_COUNT - 1));
  });

  test('expanded shows all of them', () => {
    expect(visibleSounds(sounds(12), true)).toEqual({ shown: sounds(12), hidden: 0 });
  });
});
