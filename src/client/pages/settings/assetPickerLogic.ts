import type { MediaAsset } from '../../../shared/api';
import { filterWords } from './workbenchLogic';

/**
 * The React-free half of the play_media step's asset picker (MediaAssetPicker.tsx): a
 * search box whose matches drop down under it, and chips for what is chosen. It replaced
 * a 218px checklist of every asset, which was the third nested scroller on Actions.
 */

/** How many matches the drop-down lists before it asks for more typing. No scroller. */
export const ASSET_PICKER_LIMIT = 8;

export type AssetChip = {
  id: string;
  label: string;
  kind: MediaAsset['kind'] | null;
  /** Why it will not play, if it will not: shown on the chip, not in a tooltip. */
  problem: 'disabled' | 'file missing' | 'deleted asset' | null;
};

/**
 * The chosen assets as chips, in the step's order (it matters: "play the first playable
 * one"). An id with no asset behind it stays, flagged, so the operator can see why the
 * step is broken and take it out.
 */
export function assetChips(assetIds: ReadonlyArray<string>, assets: ReadonlyArray<MediaAsset>): AssetChip[] {
  return assetIds.map(id => {
    const asset = assets.find(entry => entry.id === id);
    if (!asset) return { id, label: id, kind: null, problem: 'deleted asset' };
    return {
      id,
      label: asset.label,
      kind: asset.kind,
      problem: !asset.enabled ? 'disabled' : !asset.available ? 'file missing' : null,
    };
  });
}

/**
 * The drop-down's rows: assets not already chosen whose label, kind or file match every
 * word typed, playable ones first, then by label. Capped at `limit`; `more` says how
 * many matched past it.
 */
export function assetPickerOptions(
  assets: ReadonlyArray<MediaAsset>,
  chosen: ReadonlyArray<string>,
  query: string,
  limit = ASSET_PICKER_LIMIT,
): { options: MediaAsset[]; more: number } {
  const words = filterWords(query);
  const taken = new Set(chosen);
  const matches = assets
    .filter(asset => !taken.has(asset.id))
    .filter(asset => {
      const haystack = `${asset.label} ${asset.kind} ${asset.src}`.toLowerCase();
      return words.every(word => haystack.includes(word));
    })
    .sort((a, b) => {
      const aOk = a.enabled && a.available ? 0 : 1;
      const bOk = b.enabled && b.available ? 0 : 1;
      return aOk - bOk || a.label.localeCompare(b.label);
    });
  return { options: matches.slice(0, limit), more: Math.max(0, matches.length - limit) };
}
