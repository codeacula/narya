import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import type { AutomationTrigger, AutomationTriggerKind } from '../../../shared/api';
import {
  ALERT_EVENT_LABELS,
  describeTriggerConfig,
  eventNameMismatch,
  readyTrigger,
  type TriggerDraft,
  validateTrigger,
} from './automation';
import { newTrigger, TriggerConfigFields, TriggerFiresOn } from './AutomationPage';

const withAction = <T extends TriggerDraft>(draft: T): T => ({
  ...draft,
  name: 'Raid',
  actions: [{ actionId: 'a1', position: 0, enabled: true }],
});

describe('a new Twitch-event trigger starts with no event picked', () => {
  test('the draft has no event, not a silent follow', () => {
    const draft = newTrigger('twitch_event');
    if (draft.kind !== 'twitch_event') throw new Error('wrong kind');
    expect(draft.config.eventKind).toBe('');
  });

  test('Save refuses until an event is picked, then accepts it', () => {
    const draft = withAction(newTrigger('twitch_event'));
    if (draft.kind !== 'twitch_event') throw new Error('wrong kind');
    expect(validateTrigger(draft)).toBe('Pick the Twitch event that fires this.');
    expect(readyTrigger(draft)).toBeNull();

    const picked: TriggerDraft = { ...draft, config: { eventKind: 'raid' } };
    expect(validateTrigger(picked)).toBeNull();
    expect(readyTrigger(picked)).toMatchObject({ kind: 'twitch_event', config: { eventKind: 'raid' } });
  });

  test('every kind picked from a drop-down starts empty and is refused until picked', () => {
    const dropdownKinds: AutomationTriggerKind[] = ['reward', 'twitch_event', 'redis_event'];
    for (const kind of dropdownKinds) {
      const draft = withAction(newTrigger(kind));
      expect(validateTrigger(draft)).toMatch(/^Pick the /);
      expect(readyTrigger(draft)).toBeNull();
    }
  });

  test('the picker offers "Pick an event…" selected, and plain-word events', () => {
    const html = renderToStaticMarkup(
      <TriggerConfigFields {...configProps(withAction(newTrigger('twitch_event')))} />,
    );
    expect(html).toContain('Pick an event…');
    // The placeholder is the selected option; nothing pre-picks Follow.
    expect(html).toMatch(/<option value="" disabled="" selected="">Pick an event…<\/option>/);
    expect(html).not.toMatch(/<option value="follow" selected/);
    expect(html).toContain('>Gift sub<');
  });
});

describe('name/event mismatch warning', () => {
  test('"Raid" on Follow warns; "Raid" on Raid does not', () => {
    expect(eventNameMismatch('Raid', 'follow')).toBe('The name says Raid, but this fires on Follow.');
    expect(eventNameMismatch('Raid', 'raid')).toBeNull();
  });

  test('the warning renders in the editor for Raid + Follow and not for Raid + Raid', () => {
    const follow: TriggerDraft = { ...withAction(newTrigger('twitch_event')), kind: 'twitch_event', config: { eventKind: 'follow' } };
    const raid: TriggerDraft = { ...follow, config: { eventKind: 'raid' } };
    const warned = renderToStaticMarkup(<TriggerConfigFields {...configProps(follow)} />);
    const clean = renderToStaticMarkup(<TriggerConfigFields {...configProps(raid)} />);
    expect(warned).toContain('The name says Raid, but this fires on Follow.');
    expect(clean).not.toContain('The name says');
  });

  test('no warning before an event is picked: the validation message covers that', () => {
    expect(eventNameMismatch('Raid', '')).toBeNull();
  });

  test('a name with no event word never warns', () => {
    expect(eventNameMismatch('Big hype alert', 'follow')).toBeNull();
    expect(eventNameMismatch('Submarine noises', 'follow')).toBeNull();
  });

  test('word forms count: raiders, subscriber, gifted, bits, followers', () => {
    expect(eventNameMismatch('Welcome raiders', 'follow')).not.toBeNull();
    expect(eventNameMismatch('New subscriber', 'follow')).not.toBeNull();
    expect(eventNameMismatch('Gifted bombs', 'sub')).not.toBeNull();
    expect(eventNameMismatch('Bits thanks', 'raid')).not.toBeNull();
    expect(eventNameMismatch('New followers', 'follow')).toBeNull();
    expect(eventNameMismatch('Resub', 'sub')).toBeNull();
  });

  test('"gift sub" names the gift event, not a plain sub', () => {
    expect(eventNameMismatch('Gift sub alert', 'gift')).toBeNull();
    expect(eventNameMismatch('Gift sub alert', 'sub')).toBe('The name says Gift sub, but this fires on Sub.');
  });

  test('a name that mentions the picked event among others does not warn', () => {
    expect(eventNameMismatch('Sub or raid hype', 'raid')).toBeNull();
  });
});

describe('the event in plain words', () => {
  const saved = (eventKind: 'follow' | 'raid'): AutomationTrigger => ({
    id: 't1', kind: 'twitch_event', name: 'Raid', actions: [], conditions: [], moduleId: null, enabled: true,
    globalCooldownMs: 0, userCooldownMs: 0, config: { eventKind }, createdAt: '', updatedAt: '',
  });

  test('"fires on Follow" for the list row and editor header', () => {
    const html = renderToStaticMarkup(<TriggerFiresOn eventKind="follow" />);
    expect(html).toContain('fires on <strong>Follow</strong>');
  });

  test('an unpicked event says so rather than naming one', () => {
    const html = renderToStaticMarkup(<TriggerFiresOn eventKind="" />);
    expect(html).toContain('no event picked');
    expect(html).not.toContain('fires on');
  });

  test('the tooltip text uses the same words', () => {
    expect(describeTriggerConfig(saved('follow'))).toBe('Follow');
    expect(describeTriggerConfig(saved('raid'))).toBe('Raid');
  });

  test('every event has a label', () => {
    expect(Object.keys(ALERT_EVENT_LABELS).sort()).toEqual(['cheer', 'follow', 'gift', 'raid', 'sub']);
  });
});

function configProps(draft: TriggerDraft) {
  return {
    draft,
    rewards: [],
    rewardsLoad: { status: 'loaded' } as const,
    apps: [],
    appsLoaded: true,
    appsError: null,
    actions: [],
    events: [],
    eventsLoaded: false,
    loadingEvents: false,
    redisInertReason: null,
    disabled: false,
    onChange: () => undefined,
  };
}
