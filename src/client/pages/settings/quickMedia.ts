import type { Action, ActionUpsert, MediaAsset, MediaAssetInput, MediaFile, MediaKind } from '../../../shared/api';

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
 */
export function findPlayAction(actions: readonly Action[], assetId: string): Action | null {
  return actions.find(action => {
    if (!action.enabled || action.steps.length !== 1) return false;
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

export function playActionUpsert(asset: Pick<MediaAsset, 'id' | 'label'>, actions: readonly Pick<Action, 'name'>[]): ActionUpsert {
  return {
    name: playActionName(asset.label, actions),
    description: '',
    enabled: true,
    quickDisable: false,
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
 */
export async function resolveQuickMedia(
  option: QuickMediaOption,
  actions: readonly Action[],
  deps: QuickMediaDeps,
): Promise<{ action: Action; createdAction: boolean; createdAsset: MediaAsset | null }> {
  const createdAsset = option.source === 'file' ? await deps.createMediaAsset(libraryAssetInput(option.file)) : null;
  const asset = createdAsset ?? (option.source === 'library' ? option.asset : null)!;
  const existing = findPlayAction(actions, asset.id);
  if (existing) return { action: existing, createdAction: false, createdAsset };
  const action = await deps.createAction(playActionUpsert(asset, actions));
  return { action, createdAction: true, createdAsset };
}
