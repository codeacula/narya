import type { Action, App, AutomationTrigger, CategoryModule, Counter, MediaAsset, Quote } from '../../../shared/api';
import type { SettingsRoute } from '../../routing';

/**
 * What the settings rail shows beside a section's name: how many items a list section
 * holds, and a dot when Narya already knows something there needs the operator.
 *
 * Each list is optional: `undefined` means it did not load, and a section whose list
 * did not load shows no count at all rather than a false 0. Only states Narya already
 * tracks raise a dot; nothing here is guessed.
 */
export type RailFactsInput = {
  triggers?: ReadonlyArray<AutomationTrigger>;
  actions?: ReadonlyArray<Action>;
  modules?: ReadonlyArray<CategoryModule>;
  counters?: ReadonlyArray<Counter>;
  quotes?: ReadonlyArray<Quote>;
  assets?: ReadonlyArray<MediaAsset>;
  apps?: ReadonlyArray<App>;
  /** A Redis URL is stored (Apps holds the Redis connection). */
  redisConfigured?: boolean;
};

export type RailFacts = {
  counts: Partial<Record<SettingsRoute, number>>;
  /** The sentence behind a section's dot, said in the rail's footnote too. */
  attention: Partial<Record<SettingsRoute, string>>;
  /**
   * Advanced sections that hold something, so the rail keeps them visible with "Show
   * advanced sections" off: Modules with a module, Apps with an app or a Redis URL.
   */
  inUse: SettingsRoute[];
};

function plural(count: number, one: string, other = `${one}s`): string {
  return `${count} ${count === 1 ? one : other}`;
}

export function railFacts(input: RailFactsInput): RailFacts {
  const counts: RailFacts['counts'] = {};
  const attention: RailFacts['attention'] = {};

  if (input.triggers) counts.automation = input.triggers.length;
  if (input.actions) counts.actions = input.actions.length;
  if (input.modules) counts.modules = input.modules.length;
  if (input.counters) counts.counters = input.counters.length;
  if (input.quotes) counts.quotes = input.quotes.length;
  if (input.assets) counts.content = input.assets.length;
  if (input.apps) counts.apps = input.apps.length;

  const inUse: SettingsRoute[] = [];
  if ((input.apps?.length ?? 0) > 0 || input.redisConfigured === true) inUse.push('apps');
  if ((input.modules?.length ?? 0) > 0) inUse.push('modules');

  // The same "action missing" the trigger list flags on the row: a trigger still runs
  // an action that has since been deleted. Needs both lists, or it would accuse every
  // trigger of pointing at nothing.
  if (input.triggers && input.actions) {
    const ids = new Set(input.actions.map(action => action.id));
    const broken = input.triggers.filter(trigger => trigger.actions.some(entry => !ids.has(entry.actionId))).length;
    if (broken > 0) attention.automation = `${plural(broken, 'trigger')} ${broken === 1 ? 'runs' : 'run'} a deleted action`;
  }

  // Twitch did not take a module's last reward change (status `degraded`).
  if (input.modules) {
    const degraded = input.modules.filter(module => module.status === 'degraded').length;
    if (degraded > 0) attention.modules = `${plural(degraded, 'module')} degraded: retry to re-apply the reward change`;
  }

  // An enabled asset whose file is gone: it will silently not play. A disabled one is
  // already out of service on purpose, so it raises nothing.
  if (input.assets) {
    const missing = input.assets.filter(asset => asset.enabled && !asset.available).length;
    if (missing > 0) attention.content = `${plural(missing, 'media file')} missing on disk`;
  }

  return { counts, attention, inUse };
}
