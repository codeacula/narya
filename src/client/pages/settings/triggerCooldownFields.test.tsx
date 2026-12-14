import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import type { AutomationTriggerKind, ViewerReward } from '../../../shared/api';
import { COOLDOWN_DROPS_NOTE, describeCooldowns, rewardLimitFacts, type TriggerDraft } from './automation';
import { CooldownFields, newTrigger, TriggerConfigFields, TriggerOverridesSection } from './AutomationPage';
import { ConfirmProvider } from '../../ui/confirm';
import { DirtyGuardProvider } from '../../ui/dirtyGuard';

/**
 * C2: the editor shows only the cooldowns a kind has (the dispatcher's own rule,
 * shared/triggerCooldowns.ts), and every new trigger starts at 0 s / 0 s.
 */

const ALL_KINDS: AutomationTriggerKind[] = [
  'reward', 'twitch_event', 'chat_phrase', 'viewer_command', 'dashboard_slash',
  'manual', 'module_activate', 'module_deactivate', 'redis_event',
];

const fields = (draft: TriggerDraft) =>
  renderToStaticMarkup(<CooldownFields draft={draft} disabled={false} onChange={() => undefined} />);

const stored = <T extends TriggerDraft>(draft: T): T => ({ ...draft, globalCooldownMs: 30_000, userCooldownMs: 60_000 });

describe('a new trigger of every kind starts with no cooldown', () => {
  test('0 s global / 0 s per viewer, whatever the kind', () => {
    for (const kind of ALL_KINDS) {
      const draft = newTrigger(kind);
      expect([kind, draft.globalCooldownMs, draft.userCooldownMs]).toEqual([kind, 0, 0]);
    }
  });
});

describe('the cooldown fields shown per kind', () => {
  test('a viewer command and a chat phrase show both, with the "drops, not queues" hint', () => {
    for (const kind of ['viewer_command', 'chat_phrase'] as const) {
      const html = fields(stored(newTrigger(kind)));
      expect(html).toContain('Global cooldown (seconds)');
      expect(html).toContain('Per-viewer cooldown (seconds)');
      expect(html).toContain(COOLDOWN_DROPS_NOTE.replace("'", '&#x27;'));
    }
  });

  test('a sub, gift, cheer or raid trigger shows no cooldown field, and says the queue handles overlap', () => {
    for (const eventKind of ['sub', 'gift', 'cheer', 'raid'] as const) {
      const draft: TriggerDraft = { ...stored(newTrigger('twitch_event')), kind: 'twitch_event', config: { eventKind } };
      const html = fields(draft);
      expect(html).not.toContain('<input');
      expect(html).toContain('No cooldown: every event alerts.');
    }
  });

  test('a follow shows only the per-viewer limit, as follow/unfollow-spam protection', () => {
    const draft: TriggerDraft = { ...stored(newTrigger('twitch_event')), kind: 'twitch_event', config: { eventKind: 'follow' } };
    const html = fields(draft);
    expect(html).not.toContain('Global cooldown');
    expect(html).toContain('Per-viewer limit (seconds)');
    expect(html).toContain('A viewer who follows again within 1m gets no second alert.');
    expect(html.match(/<input/g)).toHaveLength(1);
  });

  test('reward, slash, redis, manual and module triggers show no cooldown field', () => {
    for (const kind of ['reward', 'dashboard_slash', 'redis_event', 'manual', 'module_activate', 'module_deactivate'] as const) {
      expect([kind, fields(stored(newTrigger(kind)))]).toEqual([kind, '']);
    }
  });
});

describe('a reward trigger shows its reward\'s Twitch limits, read-only', () => {
  const reward = (overrides: Partial<ViewerReward> = {}): ViewerReward => ({
    id: 'r1', title: 'Hydrate', prompt: '', cost: 100, isEnabled: true, isPaused: false, isInStock: true,
    canManage: true, imageUrl: null, backgroundColor: '#000', categoryId: null, isUserInputRequired: false,
    skipQueue: false, source: null,
    globalCooldown: { enabled: true, seconds: 300 },
    maxPerStream: { enabled: true, max: 10 },
    maxPerUserPerStream: { enabled: false, max: 0 },
    ...overrides,
  });

  test('the three limits in plain words', () => {
    expect(rewardLimitFacts(reward())).toEqual([
      { label: 'Global cooldown', value: '5m' },
      { label: 'Max per stream', value: '10' },
      { label: 'Max per viewer per stream', value: 'No limit' },
    ]);
    expect(rewardLimitFacts(reward({ globalCooldown: { enabled: false, seconds: 60 } }))[0]!.value).toBe('Off');
  });

  test('the editor shows them under the picked reward, with a link to Viewer rewards and no input', () => {
    const draft: TriggerDraft = { ...newTrigger('reward'), kind: 'reward', config: { rewardId: 'r1' } };
    const html = renderToStaticMarkup(
      <TriggerConfigFields
        draft={draft}
        rewards={[reward()]}
        rewardsLoad={{ status: 'loaded' }}
        apps={[]}
        appsLoaded
        appsError={null}
        actions={[]}
        events={[]}
        eventsLoaded={false}
        loadingEvents={false}
        redisInertReason={null}
        disabled={false}
        onChange={() => undefined}
      />,
    );
    expect(html).toContain('Twitch limits');
    expect(html).toContain('<dt>Global cooldown</dt><dd>5m</dd>');
    expect(html).toContain('<dt>Max per stream</dt><dd>10</dd>');
    expect(html).toContain('<dt>Max per viewer per stream</dt><dd>No limit</dd>');
    expect(html).toContain('Viewer rewards');
    expect(html).not.toContain('type="number"');
  });

  test('nothing is shown before a reward is picked', () => {
    const html = renderToStaticMarkup(
      <TriggerConfigFields
        draft={newTrigger('reward')}
        rewards={[reward()]}
        rewardsLoad={{ status: 'loaded' }}
        apps={[]}
        appsLoaded
        appsError={null}
        actions={[]}
        events={[]}
        eventsLoaded={false}
        loadingEvents={false}
        redisInertReason={null}
        disabled={false}
        onChange={() => undefined}
      />,
    );
    expect(html).not.toContain('Twitch limits');
  });
});

describe('the list row names only the cooldowns that apply', () => {
  const base = { globalCooldownMs: 30_000, userCooldownMs: 60_000 };
  test('a command names both; a follow names its per-viewer limit; a sub names none', () => {
    expect(describeCooldowns({ ...base, kind: 'viewer_command', config: { command: 'lurk', aliases: [], roles: [] } }))
      .toBe('cooldown 30s, 1m per viewer');
    expect(describeCooldowns({ ...base, kind: 'twitch_event', config: { eventKind: 'follow' } })).toBe('1m per viewer');
    expect(describeCooldowns({ ...base, kind: 'twitch_event', config: { eventKind: 'sub' } })).toBe('');
  });
});

// The per-viewer override hint said "Cooldowns are shared with this trigger." on reward
// and sub/cheer/raid editors too, which have no cooldowns at all since C2.
describe('the per-viewer override hint', () => {
  const overrides = (sharesCooldowns: boolean) => renderToStaticMarkup(
    <ConfirmProvider>
      <DirtyGuardProvider>
        <TriggerOverridesSection
          triggerId="t1"
          overrides={[]}
          actions={[]}
          disabled={false}
          sharesCooldowns={sharesCooldowns}
          onSave={async () => true}
          onDelete={async () => true}
        />
      </DirtyGuardProvider>
    </ConfirmProvider>,
  );

  test('mentions shared cooldowns only on a kind that has them', () => {
    expect(overrides(true)).toContain('Cooldowns are shared with this trigger.');
    expect(overrides(false)).not.toContain('Cooldowns');
  });
});
