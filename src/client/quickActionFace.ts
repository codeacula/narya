import { MEDIA_QUEUE_ID, type Action, type AutomationTrigger, type Counter, type MediaAsset, type TriggerRunResult } from '../shared/api';

/**
 * What a quick-action button says under its name, and whether it takes a press.
 *
 * Only what Narya really knows: the button's module arming, a run in flight, a paused
 * Media queue (which holds the Actions that wait in it until it is resumed), the last run
 * from this surface, and the value of a counter the trigger's Actions adjust. There is no
 * cooldown line on purpose: a manual run bypasses cooldowns (triggerDispatcher
 * `enforceGates`), so a "cd 40s" would describe a limit the button does not have.
 *
 * A disarmed button says why in visible text ("Dev stream only"), not only in a
 * tooltip: a greyed-out button with no reason reads as broken.
 */
export type QuickActionTone = 'ready' | 'off' | 'busy' | 'held' | 'failed' | 'partial' | 'counter';

export type QuickActionFace = {
  /** The line under the label. */
  sub: string;
  tone: QuickActionTone;
  disabled: boolean;
  /** A longer explanation for the tooltip; the visible `sub` already says the gist. */
  title?: string;
};

/** How much of a trigger waits in the Media queue: every enabled Action, some, or none. */
export type HeldScope = 'all' | 'some' | 'none';

export type QuickActionFacts = {
  label: string;
  moduleName: string | null;
  armed: boolean;
  /** Counters the trigger's enabled Actions adjust, in step order. */
  counterIds: string[];
  heldScope: HeldScope;
};

/**
 * What a button plays, when its enabled Actions have enabled play_media steps: what makes
 * it a pad (a clip or sound with a progress bar). `srcs` are the files of every asset
 * those steps name; `stopAfterMs` is the asset's play limit, known only for a one-file pad.
 */
export type QuickActionMedia = {
  kind: 'sound' | 'clip';
  srcs: string[];
  stopAfterMs: number | null;
};

export type QuickActionLive = {
  running: boolean;
  /** The last run pressed from this surface, if any. */
  lastRun: TriggerRunResult | undefined;
  /** Current counter values by id, or null while unknown. */
  counters: ReadonlyMap<string, Counter> | null;
  /** Whether the Media queue is paused: null while unknown, which never reads as held. */
  mediaPaused: boolean | null;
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
  // Still pressable: a press waits in the queue and plays when it is resumed.
  if (live.mediaPaused === true && action.heldScope !== 'none') {
    return action.heldScope === 'all'
      ? { sub: 'held', tone: 'held', disabled: false, title: 'The Media queue is paused, so this waits there until you resume it.' }
      : { sub: 'partly held', tone: 'held', disabled: false, title: 'The Media queue is paused, so part of this waits there until you resume it.' };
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
 * The button grid's order: placed buttons first, by position (a migrated pad keeps the
 * place it had on the tablet), then every unplaced one by label.
 */
export function byGridOrder(a: { label: string; position: number | null }, b: { label: string; position: number | null }): number {
  if (a.position !== null && b.position !== null && a.position !== b.position) return a.position - b.position;
  if (a.position !== null && b.position === null) return -1;
  if (a.position === null && b.position !== null) return 1;
  return a.label.localeCompare(b.label);
}

/**
 * What a trigger's Actions tell the face: the counters they adjust and how much of the
 * trigger waits in the Media queue (and so is held while it is paused). Only enabled
 * trigger entries, enabled Actions and enabled steps count, which is what the executor
 * runs. An Action the list does not have (deleted, or the list failed to load)
 * contributes nothing.
 */
export function triggerActionFacts(trigger: Pick<ManualTrigger, 'actions'>, actions: ReadonlyMap<string, Action>): Pick<QuickActionFacts, 'counterIds' | 'heldScope'> {
  const counterIds: string[] = [];
  let inMedia = 0;
  let total = 0;
  for (const entry of [...trigger.actions].sort((a, b) => a.position - b.position)) {
    if (!entry.enabled) continue;
    const action = actions.get(entry.actionId);
    if (!action || !action.enabled) continue;
    total += 1;
    if (action.queueId === MEDIA_QUEUE_ID) inMedia += 1;
    for (const step of [...action.steps].sort((a, b) => a.position - b.position)) {
      if (step.enabled && step.type === 'adjust_counter' && !counterIds.includes(step.payload.counterId)) {
        counterIds.push(step.payload.counterId);
      }
    }
  }
  const heldScope: HeldScope = inMedia === 0 ? 'none' : inMedia === total ? 'all' : 'some';
  return { counterIds, heldScope };
}

/**
 * The media a button plays, from the same enabled trigger entries, Actions and steps the
 * executor runs. Null when it plays none (an ordinary quick action), or when the asset
 * list is unknown: the button still works, it just has no pad face.
 */
export function triggerMediaFacts(
  trigger: Pick<ManualTrigger, 'actions'>,
  actions: ReadonlyMap<string, Action>,
  assets: ReadonlyMap<string, MediaAsset> | null,
): QuickActionMedia | null {
  if (!assets) return null;
  const picked: MediaAsset[] = [];
  for (const entry of [...trigger.actions].sort((a, b) => a.position - b.position)) {
    if (!entry.enabled) continue;
    const action = actions.get(entry.actionId);
    if (!action || !action.enabled) continue;
    for (const step of [...action.steps].sort((a, b) => a.position - b.position)) {
      if (!step.enabled || step.type !== 'play_media') continue;
      for (const id of step.payload.assetIds) {
        const asset = assets.get(id);
        if (asset && !picked.includes(asset)) picked.push(asset);
      }
    }
  }
  if (picked.length === 0) return null;
  const srcs = [...new Set(picked.map(asset => asset.src))];
  return {
    kind: picked.some(asset => asset.kind === 'video') ? 'clip' : 'sound',
    srcs,
    stopAfterMs: picked.length === 1 ? picked[0]!.maxDurationMs : null,
  };
}

/**
 * The line under a pad: what quickActionFace says, except that a ready pad says what it
 * is and how long it plays ('clip · 8s', 'sound') rather than 'ready' on every tile.
 */
export function padStateLine(face: QuickActionFace, kind: QuickActionMedia['kind'], length: string | null): string {
  if (face.tone !== 'ready') return face.sub;
  return length ? `${kind} · ${length}` : kind;
}
