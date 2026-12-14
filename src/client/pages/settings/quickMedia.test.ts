import { describe, expect, test } from 'bun:test';
import type { Action, ActionUpsert, AutomationTrigger, AutomationTriggerInput, MediaAsset, MediaAssetInput, MediaFile } from '../../../shared/api';
import {
  createPad,
  findPlayAction,
  nextGridPosition,
  padTriggerInput,
  playActionName,
  playActionUpsert,
  quickMediaOptions,
  quickMediaQueueFor,
  QUICK_MEDIA_VOLUME,
  resolveQuickMedia,
} from './quickMedia';

function asset(id: string, label: string, extra: Partial<MediaAsset> = {}): MediaAsset {
  return {
    id, label, kind: 'video', sourceType: 'local', src: `/clips/${label}.mp4`, volume: 0.8, maxDurationMs: null,
    enabled: true, available: true, createdAt: '', updatedAt: '', ...extra,
  };
}

function file(label: string, kind: MediaFile['kind'] = 'video'): MediaFile {
  return { src: `/clips/${label}.mp4`, label, kind, sizeBytes: 10 };
}

function playAction(id: string, assetId: string, extra: Partial<Action> = {}, step: Record<string, unknown> = {}): Action {
  return {
    id, name: `Play ${id}`, description: '', enabled: true, queueId: null, createdAt: '', updatedAt: '',
    steps: [{ id: `${id}-s`, position: 0, enabled: true, delayMs: 0, type: 'play_media', payload: { assetIds: [assetId], selection: 'first' }, ...step } as Action['steps'][number]],
    ...extra,
  };
}

describe('quickMediaOptions', () => {
  test('playable library assets first, then files no asset claims, each sorted by label', () => {
    const options = quickMediaOptions(
      [asset('b', 'fanfare'), asset('a', 'dinosaur')],
      [file('fanfare'), file('who-are-you'), file('democracy')],
    );
    expect(options.map(o => `${o.source}:${o.label}`)).toEqual([
      'library:dinosaur', 'library:fanfare', 'file:democracy', 'file:who-are-you',
    ]);
  });

  test('disabled and missing assets are not offered: they would skip every time', () => {
    const options = quickMediaOptions([asset('a', 'off', { enabled: false }), asset('b', 'gone', { available: false })], []);
    expect(options).toEqual([]);
  });

  test('a file the server says is configured is not offered twice', () => {
    expect(quickMediaOptions([], [file('x')], ['/clips/x.mp4'])).toEqual([]);
  });
});

describe('findPlayAction', () => {
  test('reuses a plain one-step play of that asset', () => {
    const plain = playAction('p', 'asset-1');
    expect(findPlayAction([playAction('other', 'asset-2'), plain], 'asset-1')).toBe(plain);
  });

  test('leaves alone an Action that has been built on or tuned', () => {
    const tts = { id: 't', position: 1, enabled: true, delayMs: 0, type: 'tts_speak', payload: { template: 'hi' } } as Action['steps'][number];
    const twoSteps = playAction('a', 'asset-1');
    twoSteps.steps.push(tts);
    expect(findPlayAction([
      twoSteps,
      playAction('b', 'asset-1', { enabled: false }),
      playAction('c', 'asset-1', {}, { delayMs: 500 }),
      playAction('d', 'asset-1', {}, { payload: { assetIds: ['asset-1'], selection: 'first', volume: 0.3 } }),
      playAction('e', 'asset-1', {}, { payload: { assetIds: ['asset-1', 'asset-2'], selection: 'random' } }),
    ], 'asset-1')).toBeNull();
  });
});

describe('playActionName', () => {
  test('names it after the clip, and steps around a taken name case-insensitively', () => {
    expect(playActionName('fanfare', [])).toBe('Play: fanfare');
    expect(playActionName('fanfare', [{ name: 'play: FANFARE' }, { name: 'Play: fanfare (2)' }])).toBe('Play: fanfare (3)');
  });

  test('stays within the server name limit, suffix included', () => {
    const long = 'x'.repeat(200);
    expect(playActionName(long, []).length).toBe(120);
    const taken = [{ name: playActionName(long, []) }];
    const second = playActionName(long, taken);
    expect(second.length).toBe(120);
    expect(second.endsWith(' (2)')).toBe(true);
  });
});

describe('resolveQuickMedia', () => {
  function deps() {
    const calls: { assets: MediaAssetInput[]; actions: ActionUpsert[] } = { assets: [], actions: [] };
    return {
      calls,
      createMediaAsset: async (input: MediaAssetInput) => { calls.assets.push(input); return asset('new-asset', input.label, { src: input.src }); },
      createAction: async (upsert: ActionUpsert) => { calls.actions.push(upsert); return playAction('new-action', 'new-asset', { name: upsert.name }); },
    };
  }

  test('a loose file is added to the library, then gets a one-step play Action', async () => {
    const d = deps();
    const [option] = quickMediaOptions([], [file('ff4-fanfaire')]);
    const result = await resolveQuickMedia(option!, [], d);
    expect(d.calls.assets).toEqual([{ label: 'ff4-fanfaire', kind: 'video', sourceType: 'local', src: '/clips/ff4-fanfaire.mp4', volume: QUICK_MEDIA_VOLUME, enabled: true }]);
    expect(d.calls.actions).toEqual([playActionUpsert({ id: 'new-asset', label: 'ff4-fanfaire' }, [])]);
    expect(result.createdAction).toBe(true);
    expect(result.createdAsset?.id).toBe('new-asset');
  });

  test('a library asset that already has a plain play Action reuses it and creates nothing', async () => {
    const d = deps();
    const existing = playAction('p', 'a1', { queueId: 'media' });
    const [option] = quickMediaOptions([asset('a1', 'dinosaur')], []);
    const result = await resolveQuickMedia(option!, [existing], d);
    expect(result).toEqual({ action: existing, createdAction: false, createdAsset: null });
    expect(d.calls.assets).toEqual([]);
    expect(d.calls.actions).toEqual([]);
  });

  // A pad's play Action has no queue (it plays at once, even while Media is paused). A
  // redeem or command picking the same clip must not borrow it, or it would skip the
  // queue; and its new Action must not take the pad's name, which the server holds unique.
  test('outside a Manual button, a pad\'s no-queue Action is not borrowed, and its name is stepped around', async () => {
    const d = deps();
    const pad = playAction('pad', 'a1', { name: 'Play: dinosaur', queueId: null });
    const [option] = quickMediaOptions([asset('a1', 'dinosaur')], []);
    const result = await resolveQuickMedia(option!, [pad], d, quickMediaQueueFor('reward'));
    expect(result.createdAction).toBe(true);
    expect(d.calls.actions.map(a => a.name)).toEqual(['Play: dinosaur (2)']);
    expect('queueId' in d.calls.actions[0]!).toBe(false);
  });

  // Code's rule: pads still play while Media is paused, so a Manual button gets no queue.
  test('for a Manual button the Action has no queue, and a Media-queued one is not borrowed', async () => {
    expect(quickMediaQueueFor('manual')).toBeNull();
    expect(quickMediaQueueFor('reward')).toBeUndefined();
    const d = deps();
    const queued = playAction('redeem', 'a1', { queueId: 'media' });
    const [option] = quickMediaOptions([asset('a1', 'dinosaur')], []);
    const result = await resolveQuickMedia(option!, [queued], d, quickMediaQueueFor('manual'));
    expect(result.createdAction).toBe(true);
    expect(d.calls.actions).toEqual([{ ...playActionUpsert({ id: 'a1', label: 'dinosaur' }, [queued]), queueId: null }]);
    // Any other kind still leaves the queue to the server's default, and reuses the redeem's.
    const other = await resolveQuickMedia(option!, [queued], deps(), quickMediaQueueFor('reward'));
    expect(other.action).toBe(queued);
    expect('queueId' in playActionUpsert({ id: 'a1', label: 'x' }, [])).toBe(false);
  });
});

describe('New pad', () => {
  function trigger(id: string, position?: number): AutomationTrigger {
    return {
      id, kind: 'manual', name: id, actions: [], conditions: [], moduleId: null, enabled: true,
      globalCooldownMs: 0, userCooldownMs: 0, config: position === undefined ? { label: id } : { label: id, position },
      createdAt: '', updatedAt: '',
    };
  }

  test('lands at the end of the grid: one past the highest placed button', () => {
    expect(nextGridPosition([])).toBe(0);
    expect(nextGridPosition([trigger('a'), trigger('b', 4), trigger('c', 1)])).toBe(5);
  });

  test('one pick of a loose file makes the asset, a no-queue Action and the Manual button running it', async () => {
    const made: { triggers: AutomationTriggerInput[]; assets: MediaAssetInput[]; actions: ActionUpsert[] } = { triggers: [], assets: [], actions: [] };
    const [option] = quickMediaOptions([], [file('who-are-you')]);
    const result = await createPad(option!, { actions: [], triggers: [trigger('Quack 1', 0)] }, {
      createMediaAsset: async input => { made.assets.push(input); return asset('asset-w', input.label, { src: input.src }); },
      createAction: async upsert => { made.actions.push(upsert); return playAction('action-w', 'asset-w', { name: upsert.name, queueId: null }); },
      createAutomationTrigger: async input => { made.triggers.push(input); return { ...trigger('t-w'), ...input, id: 't-w' } as AutomationTrigger; },
    });
    expect(made.assets.map(entry => entry.src)).toEqual(['/clips/who-are-you.mp4']);
    expect(made.actions).toEqual([{ ...playActionUpsert({ id: 'asset-w', label: 'who-are-you' }, []), queueId: null }]);
    expect(made.triggers).toEqual([padTriggerInput('who-are-you', 'action-w', 1)]);
    expect(made.triggers[0]).toMatchObject({
      kind: 'manual', name: 'who-are-you', enabled: true, moduleId: null,
      actions: [{ actionId: 'action-w', position: 0, enabled: true }],
      config: { label: 'who-are-you', position: 1 },
    });
    expect(result.trigger.id).toBe('t-w');
  });

  test('a library pick with a plain no-queue play Action reuses it and only makes the button', async () => {
    const plain = playAction('p', 'a1', { queueId: null });
    const [option] = quickMediaOptions([asset('a1', 'dinosaur')], []);
    const made: AutomationTriggerInput[] = [];
    const result = await createPad(option!, { actions: [plain], triggers: [] }, {
      createMediaAsset: async () => { throw new Error('no asset should be made'); },
      createAction: async () => { throw new Error('no action should be made'); },
      createAutomationTrigger: async input => { made.push(input); return { ...trigger('t'), ...input, id: 't' } as AutomationTrigger; },
    });
    expect(result.createdAction).toBe(false);
    expect(made).toEqual([padTriggerInput('dinosaur', 'p', 0)]);
  });

  test('a long name is cut to the editor label limit', () => {
    expect(padTriggerInput('x'.repeat(90), 'a', 0).config).toEqual({ label: 'x'.repeat(60), position: 0 });
  });
});
