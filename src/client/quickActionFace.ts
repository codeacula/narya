import type { Action, AutomationTrigger, Counter, TriggerRunResult } from '../shared/api';

/**
 * What a quick-action button says under its name, and whether it takes a press.
 *
 * Only what Narya really knows: the button's module arming, a run in flight, the
 * media mute (which skips media commands, the quickDisable Actions), the last run from this surface, and
 * the value of a counter the trigger's Actions adjust. There is no cooldown line on
 * purpose: a manual run bypasses cooldowns (triggerDispatcher `enforceGates`), so a
 * "cd 40s" would describe a limit the button does not have.
 *
 * A disarmed button says why in visible text ("Dev stream only"), not only in a
 * tooltip: a greyed-out button with no reason reads as broken.
 */
export type QuickActionTone = 'ready' | 'off' | 'busy' | 'muted' | 'failed' | 'partial' | 'counter';

export type QuickActionFace = {
  /** The line under the label. */
  sub: string;
  tone: QuickActionTone;
  disabled: boolean;
  /** A longer explanation for the tooltip; the visible `sub` already says the gist. */
  title?: string;
};

/** How much of a trigger the media mute silences: every enabled Action, some, or none. */
export type MuteScope = 'all' | 'some' | 'none';

export type QuickActionFacts = {
  label: string;
  moduleName: string | null;
  armed: boolean;
  /** Counters the trigger's enabled Actions adjust, in step order. */
  counterIds: string[];
  muteScope: MuteScope;
};

export type QuickActionLive = {
  running: boolean;
  /** The last run pressed from this surface, if any. */
  lastRun: TriggerRunResult | undefined;
  /** Current counter values by id, or null while unknown. */
  counters: ReadonlyMap<string, Counter> | null;
  /** The media mute: null while unknown, which never reads as muted or unmuted. */
  muted: boolean | null;
};

/** The visible reason a module-scoped action cannot fire right now. */
export function disarmedReason(moduleName: string | null): string {
  return `${moduleName ?? 'Its module'} only`;
}

export function quickActionFace(action: QuickActionFacts, live: QuickActionLive): QuickActionFace {
  if (!action.armed) {
    return {
      sub: disarmedReason(action.moduleName),
      tone: 'off',
      disabled: true,
      title: `Only fires while ${action.moduleName ?? 'its module'} is the active module.`,
    };
  }
  if (live.running) return { sub: 'running…', tone: 'busy', disabled: true };
  if (live.muted === true && action.muteScope !== 'none') {
    return action.muteScope === 'all'
      ? { sub: 'muted', tone: 'muted', disabled: false, title: 'Mute media commands is on, so this action is skipped.' }
      : { sub: 'partly muted', tone: 'muted', disabled: false, title: 'Mute media commands is on, so part of this action is skipped.' };
  }
  if (live.lastRun?.status === 'failed') return { sub: 'failed', tone: 'failed', disabled: false, title: 'The last press failed.' };
  if (live.lastRun?.status === 'partial') return { sub: 'partly failed', tone: 'partial', disabled: false, title: 'Part of the last press failed.' };
  if (live.lastRun?.status === 'skipped') return { sub: 'skipped', tone: 'partial', disabled: false, title: 'The last press did nothing.' };
  const counter = live.counters ? action.counterIds.map(id => live.counters!.get(id)).find(Boolean) : undefined;
  if (counter) return { sub: `${counter.label.toLowerCase()} = ${counter.value}`, tone: 'counter', disabled: false };
  return { sub: 'ready', tone: 'ready', disabled: false };
}

type ManualTrigger = Extract<AutomationTrigger, { kind: 'manual' }>;

/**
 * What a trigger's Actions tell the face: the counters they adjust and how much of the
 * trigger the mute silences. Only enabled trigger entries, enabled Actions and enabled
 * steps count, which is what the executor runs. An Action the list does not have
 * (deleted, or the list failed to load) contributes nothing.
 */
export function triggerActionFacts(trigger: Pick<ManualTrigger, 'actions'>, actions: ReadonlyMap<string, Action>): Pick<QuickActionFacts, 'counterIds' | 'muteScope'> {
  const counterIds: string[] = [];
  let muted = 0;
  let total = 0;
  for (const entry of [...trigger.actions].sort((a, b) => a.position - b.position)) {
    if (!entry.enabled) continue;
    const action = actions.get(entry.actionId);
    if (!action || !action.enabled) continue;
    total += 1;
    if (action.quickDisable) muted += 1;
    for (const step of [...action.steps].sort((a, b) => a.position - b.position)) {
      if (step.enabled && step.type === 'adjust_counter' && !counterIds.includes(step.payload.counterId)) {
        counterIds.push(step.payload.counterId);
      }
    }
  }
  const muteScope: MuteScope = muted === 0 ? 'none' : muted === total ? 'all' : 'some';
  return { counterIds, muteScope };
}
