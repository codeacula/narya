import { describe, expect, test } from 'bun:test';
import type {
  Action,
  ActionUpsert,
  AutomationTrigger,
  AutomationTriggerInput,
  MediaAsset,
  MediaAssetInput,
  MediaFile,
  ViewerReward,
} from '../../../shared/api';
import type { QuickMediaOption } from './quickMedia';
import { createRedeemBinding, redeemBindings, redeemSummary, rewardTriggerInput, SKIP_QUEUE_HINT } from './rewardRedeem';

/**
 * Viewer rewards → "On redeem": a reward shows the trigger and Action its redeem fires,
 * or makes both in one step. These run on stubbed services; nothing reaches the server.
 */

function reward(id: string, title: string, extra: Partial<ViewerReward> = {}): ViewerReward {
  return {
    id, title, prompt: '', cost: 100, isEnabled: true, isPaused: false, isInStock: true, canManage: true, imageUrl: null,
    backgroundColor: '#9147FF', categoryId: null, isUserInputRequired: false, skipQueue: false,
    globalCooldown: { enabled: false, seconds: 60 }, maxPerStream: { enabled: false, max: 1 },
    maxPerUserPerStream: { enabled: false, max: 1 }, source: 'narya', ...extra,
  };
}

function action(id: string, name: string, extra: Partial<Action> = {}): Action {
  return { id, name, description: '', enabled: true, queueId: 'media', steps: [], createdAt: '', updatedAt: '', ...extra };
}

function playAction(id: string, assetId: string, queueId: string | null): Action {
  return action(id, `Play ${id}`, {
    queueId,
    steps: [{ id: `${id}-s`, position: 0, enabled: true, delayMs: 0, type: 'play_media', payload: { assetIds: [assetId], selection: 'first' } }],
  });
}

function rewardTrigger(id: string, rewardId: string, actionIds: string[], extra: Partial<AutomationTrigger> = {}): AutomationTrigger {
  return {
    id, kind: 'reward', name: `Trigger ${id}`,
    actions: actionIds.map((actionId, position) => ({ actionId, position, enabled: true })),
    conditions: [], moduleId: null, enabled: true, globalCooldownMs: 0, userCooldownMs: 0,
    config: { rewardId }, createdAt: '', updatedAt: '', ...extra,
  } as AutomationTrigger;
}

function asset(id: string, label: string): MediaAsset {
  return {
    id, label, kind: 'video', sourceType: 'local', src: `/clips/${label}.mp4`, volume: 0.8, maxDurationMs: null,
    enabled: true, available: true, createdAt: '', updatedAt: '',
  };
}

function stubDeps(options: { existingNames?: string[]; triggerFails?: string; deleteFails?: boolean } = {}) {
  const made = { assets: [] as MediaAssetInput[], actions: [] as ActionUpsert[], triggers: [] as AutomationTriggerInput[], deleted: [] as string[] };
  // Like the server: Action names are unique (case-insensitive), a clash is a 409.
  const names = new Set((options.existingNames ?? []).map(name => name.toLowerCase()));
  return {
    made,
    deps: {
      createMediaAsset: async (input: MediaAssetInput) => { made.assets.push(input); return { ...asset('new-asset', input.label), src: input.src }; },
      createAction: async (input: ActionUpsert) => {
        if (names.has(input.name.toLowerCase())) throw new Error(`An action named "${input.name}" already exists.`);
        names.add(input.name.toLowerCase());
        made.actions.push(input);
        return action(`new-action-${made.actions.length}`, input.name, { queueId: input.queueId ?? 'media' });
      },
      createAutomationTrigger: async (input: AutomationTriggerInput) => {
        if (options.triggerFails) throw new Error(options.triggerFails);
        made.triggers.push(input);
        return { ...input, id: 'new-trigger', createdAt: '', updatedAt: '' } as AutomationTrigger;
      },
      deleteAction: async (id: string) => {
        if (options.deleteFails) throw new Error('server down');
        made.deleted.push(id);
      },
    },
  };
}

describe('redeemBindings', () => {
  const actions = [action('a1', 'Play: dinosaur'), action('a2', 'Speak')];
  const triggers = [
    rewardTrigger('t1', 'r1', ['a1']),
    rewardTrigger('t2', 'r2', ['a2', 'gone']),
    { ...rewardTrigger('t3', 'r1', ['a2']), kind: 'manual', config: { label: 'x' } } as AutomationTrigger,
  ];

  test('finds the reward triggers for one reward, with their Actions in order', () => {
    const bindings = redeemBindings('r1', triggers, actions);
    expect(bindings.map(b => b.trigger.id)).toEqual(['t1']);
    expect(bindings[0]!.actions.map(a => a.name)).toEqual(['Play: dinosaur']);
  });

  test('an Action that was deleted is counted, not dropped silently', () => {
    const [binding] = redeemBindings('r2', triggers, actions);
    expect(binding!.actions.map(a => a.id)).toEqual(['a2']);
    expect(binding!.missingActions).toBe(1);
  });

  test('a reward nothing fires on has no bindings', () => {
    expect(redeemBindings('r9', triggers, actions)).toEqual([]);
  });

  test('the row line names what a redeem runs', () => {
    expect(redeemSummary(redeemBindings('r1', triggers, actions))).toBe('on redeem: Play: dinosaur');
    expect(redeemSummary([])).toBe('nothing on redeem');
    expect(redeemSummary([{ trigger: rewardTrigger('t', 'r', ['a']), actions: [], missingActions: 1 }])).toBe('on redeem: an action that was deleted');
  });
});

describe('rewardTriggerInput', () => {
  test('a reward trigger named for the reward, running the one Action, with no cooldowns', () => {
    expect(rewardTriggerInput(reward('r1', 'Hydrate'), 'a1')).toEqual({
      kind: 'reward',
      name: 'Hydrate',
      actions: [{ actionId: 'a1', position: 0, enabled: true }],
      conditions: [],
      moduleId: null,
      enabled: true,
      globalCooldownMs: 0,
      userCooldownMs: 0,
      config: { rewardId: 'r1' },
    });
  });
});

describe('createRedeemBinding (the Create button)', () => {
  const dinosaur = asset('asset-dino', 'dinosaur');
  const libraryPick: QuickMediaOption = { key: 'asset:asset-dino', source: 'library', label: 'dinosaur', kind: 'video', asset: dinosaur };

  test('"Play a clip or sound" makes the play Action and the trigger in one step', async () => {
    const { made, deps } = stubDeps();
    const result = await createRedeemBinding(reward('r1', 'Dino time'), { kind: 'media', option: libraryPick }, { actions: [], triggers: [] }, deps);
    expect(made.actions).toHaveLength(1);
    expect(made.actions[0]!.name).toBe('Play: dinosaur');
    expect(made.actions[0]!.steps[0]).toMatchObject({ type: 'play_media', payload: { assetIds: ['asset-dino'] } });
    // No queue given: the server puts a play step in the Media queue, so a redeem waits its turn.
    expect('queueId' in made.actions[0]!).toBe(false);
    expect(made.triggers).toEqual([rewardTriggerInput(reward('r1', 'Dino time'), 'new-action-1')]);
    expect(result.createdAction).toBe(true);
  });

  test('a loose file becomes a library asset first', async () => {
    const { made, deps } = stubDeps();
    const loose: QuickMediaOption = { key: 'file:/clips/boom.mp4', source: 'file', label: 'boom', kind: 'video', file: { src: '/clips/boom.mp4', label: 'boom', kind: 'video', sizeBytes: 1 } as MediaFile };
    const result = await createRedeemBinding(reward('r1', 'Boom'), { kind: 'media', option: loose }, { actions: [], triggers: [] }, deps);
    expect(made.assets.map(a => a.src)).toEqual(['/clips/boom.mp4']);
    expect(result.createdAsset?.src).toBe('/clips/boom.mp4');
  });

  test('reuses a plain queued play Action, but never a pad\'s no-queue one', async () => {
    const pad = playAction('pad', 'asset-dino', null);
    const queued = playAction('queued', 'asset-dino', 'media');
    const reuse = stubDeps();
    const reused = await createRedeemBinding(reward('r1', 'Dino'), { kind: 'media', option: libraryPick }, { actions: [pad, queued], triggers: [] }, reuse.deps);
    expect(reuse.made.actions).toHaveLength(0);
    expect(reused.action.id).toBe('queued');
    expect(reuse.made.triggers[0]!.actions[0]!.actionId).toBe('queued');

    // Only the pad's: a redeem must not skip the Media queue (or play while it is paused).
    const fresh = stubDeps();
    await createRedeemBinding(reward('r1', 'Dino'), { kind: 'media', option: libraryPick }, { actions: [pad], triggers: [] }, fresh.deps);
    expect(fresh.made.actions).toHaveLength(1);
  });

  // C6's pad migration and New pad name a pad's no-queue Action "Play: <label>", and
  // Action names are unique: Create must step around that name, not collide with it.
  test('next to a pad named "Play: dinosaur", Create makes "Play: dinosaur (2)" instead of a 409', async () => {
    const pad = { ...playAction('pad', 'asset-dino', null), name: 'Play: dinosaur' };
    const { made, deps } = stubDeps({ existingNames: ['Play: dinosaur'] });
    const result = await createRedeemBinding(reward('r1', 'Dino time'), { kind: 'media', option: libraryPick }, { actions: [pad], triggers: [] }, deps);
    expect(made.actions.map(a => a.name)).toEqual(['Play: dinosaur (2)']);
    // Queued (server default), not the pad's: the redeem waits in Media.
    expect('queueId' in made.actions[0]!).toBe(false);
    expect(result.action.id).not.toBe('pad');
    expect(made.triggers).toHaveLength(1);
    expect(made.triggers[0]!.actions[0]!.actionId).toBe(result.action.id);
  });

  test('all or nothing: when the trigger fails, the Action it made is deleted and the error surfaces', async () => {
    const { made, deps } = stubDeps({ triggerFails: 'A trigger for this reward already exists.' });
    await expect(createRedeemBinding(reward('r1', 'Hydrate'), { kind: 'banner' }, { actions: [], triggers: [] }, deps))
      .rejects.toThrow('A trigger for this reward already exists.');
    expect(made.actions).toHaveLength(1);
    expect(made.deleted).toEqual(['new-action-1']);
    expect(made.triggers).toHaveLength(0);
  });

  test('a reused Action is never deleted when the trigger fails', async () => {
    const queued = playAction('queued', 'asset-dino', 'media');
    const { made, deps } = stubDeps({ triggerFails: 'nope' });
    await expect(createRedeemBinding(reward('r1', 'Dino'), { kind: 'media', option: libraryPick }, { actions: [queued], triggers: [] }, deps))
      .rejects.toThrow('nope');
    expect(made.actions).toHaveLength(0);
    expect(made.deleted).toEqual([]);
  });

  test('when the cleanup fails too, the error names the Action left behind', async () => {
    const { deps } = stubDeps({ triggerFails: 'Trigger save failed.', deleteFails: true });
    await expect(createRedeemBinding(reward('r1', 'Hydrate'), { kind: 'banner' }, { actions: [], triggers: [] }, deps))
      .rejects.toThrow('Trigger save failed. The action "Redeem: Hydrate" it made could not be removed; delete it in Settings → Actions.');
  });

  test('"Show a banner" makes a text alert naming the viewer and the reward', async () => {
    const { made, deps } = stubDeps();
    await createRedeemBinding(reward('r1', 'Hydrate'), { kind: 'banner' }, { actions: [action('x', 'Redeem: Hydrate')], triggers: [] }, deps);
    expect(made.actions[0]).toEqual({
      name: 'Redeem: Hydrate (2)',
      description: '',
      enabled: true,
      steps: [{ type: 'show_text', enabled: true, delayMs: 0, payload: { template: '{actor} redeemed {rewardTitle}!', durationMs: 5000, style: 'banner' } }],
    });
  });

  test('"Speak their message" reads the viewer\'s text, for a reward that asks for some', async () => {
    const { made, deps } = stubDeps();
    await createRedeemBinding(reward('r1', 'TTS', { isUserInputRequired: true }), { kind: 'speak' }, { actions: [], triggers: [] }, deps);
    expect(made.actions[0]!.steps).toEqual([{ type: 'tts_speak', enabled: true, delayMs: 0, payload: { template: '{input}' } }]);
  });

  test('refuses a second binding: the reward already fires a trigger', async () => {
    const { made, deps } = stubDeps();
    await expect(createRedeemBinding(
      reward('r1', 'Dino'),
      { kind: 'banner' },
      { actions: [], triggers: [rewardTrigger('t1', 'r1', ['a1'])] },
      deps,
    )).rejects.toThrow('already fires');
    expect(made.actions).toHaveLength(0);
    expect(made.triggers).toHaveLength(0);
  });
});

describe('the "Skip the request queue" hint', () => {
  // C3 refunds a redeem whose queue item is dropped or fails; Twitch has already
  // fulfilled a skip-queue one, so the form says that refund can't happen.
  test('says a skip-queue redeem is fulfilled at once and can\'t be refunded', () => {
    expect(SKIP_QUEUE_HINT).toContain('fulfilled instantly');
    expect(SKIP_QUEUE_HINT).toContain('can\'t refund');
  });
});
