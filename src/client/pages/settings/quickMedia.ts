import type {
  Action,
  ActionUpsert,
  AutomationTrigger,
  AutomationTriggerInput,
  AutomationTriggerKind,
  MediaAsset,
  MediaAssetInput,
  MediaFile,
  MediaKind,
} from '../../../shared/api';

/**
 * "Play a clip or sound" on a trigger: one pick instead of three trips (add the file to
 * the media library, build a one-step Action, attach it to the trigger).
 *
 * It does not invent a second kind of trigger payload. The pick resolves to an ordinary
 * Action ("Play: <label>") with one play_media step, and that Action is what lands on the
 * trigger. Wanting more later (TTS after the clip, a text alert) means opening that
 * Action and adding steps, exactly as if it had been made by hand.
 */

/** Volume a library asset gets when the quick pick adds it (Settings → Media uses the same). */
export const QUICK_MEDIA_VOLUME = 0.8;

/**
 * The queue the made Action asks for. A Manual button (a pad) gets none: it plays the
 * moment it is pressed, even while the Media queue is paused (Code's rule: "pads still
 * play"). Any other kind leaves it out, so the server's default by step applies
 * (play_media → Media). The queue can be changed on the Action afterwards.
 */
export function quickMediaQueueFor(kind: AutomationTriggerKind): null | undefined {
  return kind === 'manual' ? null : undefined;
}

/** Mirrors the server's MAX_NAME_LENGTH for Actions (server/actions.ts). */
const ACTION_NAME_MAX = 120;

export type QuickMediaOption =
  | { key: string; source: 'library'; label: string; kind: MediaKind; asset: MediaAsset }
  | { key: string; source: 'file'; label: string; kind: MediaKind; file: MediaFile };

/**
 * What the picker offers: playable library assets, then files sitting in public/clips
 * or public/sounds that no asset claims yet. Disabled or missing assets are left out:
 * picking one would build an Action that skips every time it fires.
 */
export function quickMediaOptions(
  assets: readonly MediaAsset[],
  files: readonly MediaFile[],
  configuredSrcs: readonly string[] = [],
): QuickMediaOption[] {
  const byLabel = (a: { label: string }, b: { label: string }) => a.label.localeCompare(b.label);
  const claimed = new Set([...configuredSrcs, ...assets.map(asset => asset.src)]);
  const library: QuickMediaOption[] = assets
    .filter(asset => asset.enabled && asset.available)
    .map(asset => ({ key: `asset:${asset.id}`, source: 'library' as const, label: asset.label, kind: asset.kind, asset }))
    .sort(byLabel);
  const loose: QuickMediaOption[] = files
    .filter(file => !claimed.has(file.src))
    .map(file => ({ key: `file:${file.src}`, source: 'file' as const, label: file.label, kind: file.kind, file }))
    .sort(byLabel);
  return [...library, ...loose];
}

/**
 * An existing Action that already does exactly "play this one asset", so picking the
 * same clip for a second trigger reuses it instead of piling up duplicates. Only a
 * plain one is reused: one enabled play_media step, that asset alone, no delay and no
 * volume override. An Action someone has since built on is theirs, not a stand-in.
 * With `queueId` given (null = no queue), only an Action on that queue counts, so a pad
 * never borrows a redeem's Media-queued Action and starts waiting behind it.
 */
export function findPlayAction(actions: readonly Action[], assetId: string, queueId?: string | null): Action | null {
  return actions.find(action => {
    if (!action.enabled || action.steps.length !== 1) return false;
    if (queueId !== undefined && action.queueId !== queueId) return false;
    const [step] = action.steps;
    return step!.type === 'play_media'
      && step!.enabled
      && step!.delayMs === 0
      && step!.payload.volume === undefined
      && step!.payload.assetIds.length === 1
      && step!.payload.assetIds[0] === assetId;
  }) ?? null;
}

/** "Play: <label>", made unique against existing Action names (they are unique server-side). */
export function playActionName(label: string, actions: readonly Pick<Action, 'name'>[]): string {
  const taken = new Set(actions.map(action => action.name.toLowerCase()));
  const base = `Play: ${label.trim() || 'media'}`;
  const fit = (suffix: string) => base.slice(0, ACTION_NAME_MAX - suffix.length) + suffix;
  if (!taken.has(fit('').toLowerCase())) return fit('');
  for (let n = 2; ; n++) {
    const candidate = fit(` (${n})`);
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
}

export function playActionUpsert(
  asset: Pick<MediaAsset, 'id' | 'label'>,
  actions: readonly Pick<Action, 'name'>[],
  queueId?: string | null,
): ActionUpsert {
  return {
    name: playActionName(asset.label, actions),
    description: '',
    enabled: true,
    // Absent = the server picks by step (Media); null = no queue, plays at once.
    ...(queueId !== undefined ? { queueId } : {}),
    steps: [{ type: 'play_media', enabled: true, delayMs: 0, payload: { assetIds: [asset.id], selection: 'first' } }],
  };
}

export function libraryAssetInput(file: MediaFile): MediaAssetInput {
  return { label: file.label, kind: file.kind, sourceType: 'local', src: file.src, volume: QUICK_MEDIA_VOLUME, enabled: true };
}

export type QuickMediaDeps = {
  createMediaAsset: (input: MediaAssetInput) => Promise<MediaAsset>;
  createAction: (action: ActionUpsert) => Promise<Action>;
};

/**
 * Resolve a pick to the Action to attach, creating the library asset and the Action
 * only when needed. Returns what was created so the caller can refresh its lists.
 *
 * `actions` is every Action: the new one's name must not collide with any of them
 * (names are unique server-side, and a pad's no-queue "Play: dinosaur" holds that name
 * too). Which ones may be reused follows the queue: with `queueId` given only an Action
 * on that queue; without it (the server's default queue) only a queued one, never a
 * pad's no-queue Action, so a redeem or a chat command can't skip the Media queue.
 */
export async function resolveQuickMedia(
  option: QuickMediaOption,
  actions: readonly Action[],
  deps: QuickMediaDeps,
  queueId?: string | null,
): Promise<{ action: Action; createdAction: boolean; createdAsset: MediaAsset | null }> {
  const createdAsset = option.source === 'file' ? await deps.createMediaAsset(libraryAssetInput(option.file)) : null;
  const asset = createdAsset ?? (option.source === 'library' ? option.asset : null)!;
  const reusable = queueId === undefined ? actions.filter(action => action.queueId !== null) : actions;
  const existing = findPlayAction(reusable, asset.id, queueId);
  if (existing) return { action: existing, createdAction: false, createdAsset };
  const action = await deps.createAction(playActionUpsert(asset, actions, queueId));
  return { action, createdAction: true, createdAsset };
}

/** Mirrors the trigger editor's label field (maxLength 60). */
const PAD_LABEL_MAX = 60;

/** The next free place at the end of the button grid: one past the highest placed button. */
export function nextGridPosition(triggers: readonly AutomationTrigger[]): number {
  let highest = -1;
  for (const trigger of triggers) {
    if (trigger.kind === 'manual' && typeof trigger.config.position === 'number') highest = Math.max(highest, trigger.config.position);
  }
  return highest + 1;
}

/** A pad's trigger: a Manual button named after the clip, at the end of the grid, running one Action. */
export function padTriggerInput(label: string, actionId: string, position: number): AutomationTriggerInput {
  const name = label.trim().slice(0, PAD_LABEL_MAX) || 'Pad';
  return {
    kind: 'manual',
    name,
    actions: [{ actionId, position: 0, enabled: true }],
    conditions: [],
    moduleId: null,
    enabled: true,
    // A manual press bypasses cooldowns anyway (triggerDispatcher enforceGates: false).
    globalCooldownMs: 0,
    userCooldownMs: 0,
    config: { label: name, position },
  };
}

export type NewPadDeps = QuickMediaDeps & {
  createAutomationTrigger: (trigger: AutomationTriggerInput) => Promise<AutomationTrigger>;
};

/**
 * "New pad": one pick of a clip or sound makes the whole button: the library asset (when
 * the pick is a loose file), a one-step play Action with no queue (or a plain one that
 * already exists), and a Manual button trigger at the end of the grid that runs it.
 */
export async function createPad(
  option: QuickMediaOption,
  lists: { actions: readonly Action[]; triggers: readonly AutomationTrigger[] },
  deps: NewPadDeps,
): Promise<{ trigger: AutomationTrigger; action: Action; createdAction: boolean; createdAsset: MediaAsset | null }> {
  const media = await resolveQuickMedia(option, lists.actions, deps, quickMediaQueueFor('manual'));
  const label = media.createdAsset?.label ?? option.label;
  const trigger = await deps.createAutomationTrigger(padTriggerInput(label, media.action.id, nextGridPosition(lists.triggers)));
  return { trigger, ...media };
}
