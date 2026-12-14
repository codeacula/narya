import { describe, expect, test } from 'bun:test';
import type { Action, App, AutomationTrigger, CategoryModule, MediaAsset } from '../../../shared/api';
import { railFacts } from './railFacts';

const action = (id: string): Action => ({
  id, name: id, description: '', enabled: true, queueId: null, steps: [], createdAt: '', updatedAt: '',
});

const trigger = (id: string, actionIds: string[]): AutomationTrigger => ({
  id,
  kind: 'manual',
  name: id,
  actionId: actionIds[0] ?? '',
  actions: actionIds.map((actionId, position) => ({ actionId, position, enabled: true })),
  conditions: [],
  moduleId: null,
  enabled: true,
  globalCooldownMs: 0,
  userCooldownMs: 0,
  config: { label: id },
  createdAt: '',
  updatedAt: '',
} as AutomationTrigger);

const asset = (id: string, extra: Partial<MediaAsset> = {}): MediaAsset => ({
  id, label: id, kind: 'audio', sourceType: 'local', src: `/sounds/${id}.mp3`, volume: 1, maxDurationMs: null,
  enabled: true, available: true, createdAt: '', updatedAt: '', ...extra,
});

const module = (id: string, status: CategoryModule['status']): CategoryModule => ({
  id, name: id, enabled: true, status, statusDetail: '', games: [], rewardGroups: [], createdAt: '', updatedAt: '',
} as CategoryModule);

describe('rail counts', () => {
  test('a list section shows how many it holds', () => {
    const { counts } = railFacts({
      triggers: [trigger('a', ['x']), trigger('b', ['x'])],
      actions: [action('x')],
      modules: [],
      counters: [],
      quotes: [],
      assets: [asset('s1'), asset('s2'), asset('s3')],
    });
    expect(counts).toEqual({ automation: 2, actions: 1, modules: 0, counters: 0, quotes: 0, content: 3 });
  });

  test('a list that did not load shows no count, not 0', () => {
    const { counts } = railFacts({ actions: [action('x')] });
    expect(counts).toEqual({ actions: 1 });
    expect('automation' in counts).toBe(false);
  });
});

describe('rail attention dots', () => {
  test('a trigger that runs a deleted action flags Triggers', () => {
    const { attention } = railFacts({ triggers: [trigger('a', ['gone']), trigger('b', ['x'])], actions: [action('x')] });
    expect(attention.automation).toBe('1 trigger runs a deleted action');
    const two = railFacts({ triggers: [trigger('a', ['gone']), trigger('b', ['gone'])], actions: [] });
    expect(two.attention.automation).toBe('2 triggers run a deleted action');
  });

  test('without the action list, no trigger is accused of anything', () => {
    expect(railFacts({ triggers: [trigger('a', ['x'])] }).attention).toEqual({});
  });

  test('a degraded module flags Modules', () => {
    expect(railFacts({ modules: [module('m1', 'active'), module('m2', 'degraded')] }).attention.modules)
      .toBe('1 module degraded: retry to re-apply the reward change');
    expect(railFacts({ modules: [module('m1', 'idle')] }).attention.modules).toBeUndefined();
  });

  test('an enabled asset whose file is missing flags Media; a disabled one does not', () => {
    expect(railFacts({ assets: [asset('a', { available: false })] }).attention.content).toBe('1 media file missing on disk');
    expect(railFacts({ assets: [asset('a', { available: false, enabled: false })] }).attention.content).toBeUndefined();
  });

  test('nothing wrong, no dots', () => {
    expect(railFacts({ triggers: [trigger('a', ['x'])], actions: [action('x')], assets: [asset('a')] }).attention).toEqual({});
  });
});

// Apps and Modules hide behind "Show advanced sections" unless they hold something.
describe('advanced sections in use', () => {
  const app = (id: string): App => ({ id, name: id, createdAt: '', disabledAt: null, tokenConfigured: false, rewardCount: 0 });

  test('nothing registered, no modules, no Redis: neither is in use', () => {
    const facts = railFacts({ apps: [], modules: [], redisConfigured: false });
    expect(facts.inUse).toEqual([]);
    expect(facts.counts.apps).toBe(0);
  });

  test('a module keeps Modules on the rail; an app or a Redis URL keeps Apps', () => {
    expect(railFacts({ modules: [module('m1', 'idle')] }).inUse).toEqual(['modules']);
    expect(railFacts({ apps: [app('pztmi')] }).inUse).toEqual(['apps']);
    expect(railFacts({ apps: [], redisConfigured: true }).inUse).toEqual(['apps']);
  });

  test('a list that did not load hides nothing it cannot vouch for', () => {
    expect(railFacts({}).inUse).toEqual([]);
  });
});
