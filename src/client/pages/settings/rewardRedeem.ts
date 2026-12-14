import type {
  Action,
  ActionStepInput,
  ActionUpsert,
  AutomationTrigger,
  AutomationTriggerInput,
  MediaAsset,
  ViewerReward,
} from '../../../shared/api';
import { resolveQuickMedia, type NewPadDeps, type QuickMediaOption } from './quickMedia';
import { settingsLink } from './sections';

/**
 * Viewer rewards → "On redeem": what a reward's redeem does, from the reward itself.
 *
 * A redeem does something because a `reward` trigger fires an Action (CLAUDE.md, "Redeem
 * media and alerts are Actions"); there is no second path. This shows that binding on the
 * reward, and when there is none, makes both halves in one step: an ordinary Action
 * (made, or a plain one reused) and an ordinary reward trigger running it. Opening either
 * in Triggers or Actions afterwards edits it like one made by hand.
 */

/** Mirrors the trigger editor's name field (server MAX_LABEL_LENGTH). */
const TRIGGER_NAME_MAX = 60;
/** Mirrors the server's MAX_NAME_LENGTH for Actions (server/actions.ts). */
const ACTION_NAME_MAX = 120;

export type RedeemBinding = {
  trigger: AutomationTrigger;
  /** The trigger's Actions that still exist, in its order. */
  actions: Action[];
  /** How many of its Actions were deleted since. */
  missingActions: number;
};

/** The reward triggers that fire on this reward, each with the Actions it runs. */
export function redeemBindings(
  rewardId: string,
  triggers: readonly AutomationTrigger[],
  actions: readonly Action[],
): RedeemBinding[] {
  const byId = new Map(actions.map(item => [item.id, item]));
  return triggers
    .filter(trigger => trigger.kind === 'reward' && trigger.config.rewardId === rewardId)
    .map(trigger => {
      const entries = [...trigger.actions].sort((a, b) => a.position - b.position);
      const found = entries.map(entry => byId.get(entry.actionId)).filter((item): item is Action => item !== undefined);
      return { trigger, actions: found, missingActions: entries.length - found.length };
    });
}

export const NOTHING_ON_REDEEM = 'nothing on redeem';

/**
 * The reward form's "Skip the request queue" hint. Twitch marks a skip-queue redeem
 * fulfilled the moment it happens, so the refund a dropped or failed queue item gets
 * (a redeem is fulfilled or refunded by its queue outcome) can't apply to it.
 */
export const SKIP_QUEUE_HINT = 'Mark redemptions fulfilled instantly — no manual approval. '
  + 'Twitch fulfills them right away, so Narya can\'t refund one if its queue drops or fails.';

/** The reward row's line: "on redeem: Play: dinosaur", or "nothing on redeem". */
export function redeemSummary(bindings: readonly RedeemBinding[]): string {
  if (bindings.length === 0) return NOTHING_ON_REDEEM;
  const names = bindings.flatMap(binding => binding.actions.map(item => item.name));
  if (names.length === 0) return 'on redeem: an action that was deleted';
  return `on redeem: ${[...new Set(names)].join(', ')}`;
}

/** A reward trigger named for the reward, running one Action. Rewards have no cooldowns (Twitch's limits apply). */
export function rewardTriggerInput(reward: Pick<ViewerReward, 'id' | 'title'>, actionId: string): AutomationTriggerInput {
  return {
    kind: 'reward',
    name: reward.title.trim().slice(0, TRIGGER_NAME_MAX) || 'Reward',
    actions: [{ actionId, position: 0, enabled: true }],
    conditions: [],
    moduleId: null,
    enabled: true,
    globalCooldownMs: 0,
    userCooldownMs: 0,
    config: { rewardId: reward.id },
  };
}

/** "Redeem: <title>", made unique against existing Action names (they are unique server-side). */
export function redeemActionName(title: string, actions: readonly Pick<Action, 'name'>[]): string {
  const taken = new Set(actions.map(item => item.name.toLowerCase()));
  const base = `Redeem: ${title.trim() || 'reward'}`;
  const fit = (suffix: string) => base.slice(0, ACTION_NAME_MAX - suffix.length) + suffix;
  if (!taken.has(fit('').toLowerCase())) return fit('');
  for (let n = 2; ; n++) {
    const candidate = fit(` (${n})`);
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
}

/**
 * What the Create button can make. `media` is the quick "play a clip or sound"; `banner`
 * is a text alert; `speak` reads the viewer's text aloud (for a reward that asks for it).
 * Each lands in its default queue (Media, Alerts, TTS), so a redeem waits its turn.
 */
export type RedeemChoice =
  | { kind: 'media'; option: QuickMediaOption }
  | { kind: 'banner' }
  | { kind: 'speak' };

function oneStepAction(name: string, step: ActionStepInput): ActionUpsert {
  // No queueId: the server picks by step (show_text → Alerts, tts_speak → TTS).
  return { name, description: '', enabled: true, steps: [step] };
}

export type RedeemBindingDeps = NewPadDeps & {
  deleteAction: (id: string) => Promise<void>;
};

/**
 * Create: the Action (or a plain one reused) and the reward trigger running it. Refuses a
 * reward that already fires a trigger, so two clicks (or a stale list) cannot make the
 * redeem play twice. All or nothing for the Action: when the trigger can't be saved, the
 * Action it just made is deleted again, so a failed Create leaves no orphan behind. (A
 * loose file it added to the library stays there; it is a plain Media entry, and the
 * page reloads its lists so a retry picks it from the library.)
 */
export async function createRedeemBinding(
  reward: Pick<ViewerReward, 'id' | 'title'>,
  choice: RedeemChoice,
  lists: { actions: readonly Action[]; triggers: readonly AutomationTrigger[] },
  deps: RedeemBindingDeps,
): Promise<{ trigger: AutomationTrigger; action: Action; createdAction: boolean; createdAsset: MediaAsset | null }> {
  const existing = redeemBindings(reward.id, lists.triggers, lists.actions)[0];
  if (existing) throw new Error(`"${reward.title}" already fires the trigger "${existing.trigger.name}".`);

  let action: Action;
  let createdAction = true;
  let createdAsset: MediaAsset | null = null;
  if (choice.kind === 'media') {
    // Every Action goes in, so the new name steps around a pad's "Play: X". Which may be
    // reused is resolveQuickMedia's rule: with no queue given, only a queued one, never a
    // pad's no-queue Action (a redeem reusing it would skip the Media queue).
    ({ action, createdAction, createdAsset } = await resolveQuickMedia(choice.option, lists.actions, deps));
  } else if (choice.kind === 'banner') {
    action = await deps.createAction(oneStepAction(redeemActionName(reward.title, lists.actions), {
      type: 'show_text', enabled: true, delayMs: 0,
      payload: { template: '{actor} redeemed {rewardTitle}!', durationMs: 5000, style: 'banner' },
    }));
  } else {
    action = await deps.createAction(oneStepAction(redeemActionName(reward.title, lists.actions), {
      type: 'tts_speak', enabled: true, delayMs: 0, payload: { template: '{input}' },
    }));
  }
  try {
    const trigger = await deps.createAutomationTrigger(rewardTriggerInput(reward, action.id));
    return { trigger, action, createdAction, createdAsset };
  } catch (caught) {
    if (!createdAction) throw caught;
    try {
      await deps.deleteAction(action.id);
    } catch {
      throw new Error(`${errorText(caught)} The action "${action.name}" it made could not be removed; delete it in ${settingsLink('actions').label}.`);
    }
    throw caught;
  }
}

function errorText(caught: unknown): string {
  return caught instanceof Error && caught.message ? caught.message : 'Could not save the trigger.';
}
