// Manual automation triggers, rendered as one button grid by QuickActionsGrid
// (ui/panels/QuickActionsGrid.tsx) in the dashboard's Live controls column and on the
// tablet: quick actions and pads (a Manual button whose Action plays a clip or sound)
// together. useQuickActions stays separate from either surface's chrome.
import React from 'react';
import type { Action, AutomationTrigger, CategoryModulesResponse, Counter, CountersResponse, MediaAsset, TriggerRunResult } from '../shared/api';
import { getActions, getAutomationTriggers, getCategoryModules, getCounters, getMediaAssets, runAutomationTrigger } from './services/dashboard';
import { useSocket } from './realtime';
import { useLiveValueState } from './liveValue';
import { byGridOrder, triggerActionFacts, triggerMediaFacts, type HeldScope, type QuickActionMedia } from './quickActionFace';
import { errorMessage } from './errors';

export type QuickAction = {
  id: string;
  label: string;
  /** Null for a global trigger — always armed. */
  moduleId: string | null;
  moduleName: string | null;
  /** False when the trigger is scoped to a module that is not the active one. */
  armed: boolean;
  /** Counters the trigger's Actions adjust (empty when the Action list is unknown). */
  counterIds: string[];
  /** How much of the trigger waits in the Media queue ('none' when unknown). */
  heldScope: HeldScope;
  /** Place in the grid (ManualTriggerConfig.position); null = after the placed ones, by label. */
  position: number | null;
  /** What it plays, when it is a pad (a clip or sound); null for an ordinary quick action. */
  media: QuickActionMedia | null;
};

const NO_COUNTERS: CountersResponse = { counters: [] };

export type QuickActionsState = {
  actions: QuickAction[];
  loading: boolean;
  /** The trigger list could not be loaded: `actions` is not "none", it is unknown. */
  loadError: string | null;
  /** The last run that failed to start. Says nothing about the list. */
  runError: string | null;
  retry: () => void;
  /** The most recent run, keyed by trigger id, so a partial run stays visible on the button. */
  runs: Record<string, TriggerRunResult>;
  runningId: string | null;
  run: (id: string) => void;
  /** Current counter values by id; null until they are known. */
  counters: ReadonlyMap<string, Counter> | null;
};

/**
 * Manual triggers, with each one's armed state derived from the live active module.
 * A module-scoped manual trigger is shown but not firable while its module is idle —
 * hiding it would make the button silently disappear when the game changes.
 */
export function useQuickActions(): QuickActionsState {
  const [triggers, setTriggers] = React.useState<AutomationTrigger[]>([]);
  const [modules, setModules] = React.useState<CategoryModulesResponse | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [runError, setRunError] = React.useState<string | null>(null);
  const [attempt, setAttempt] = React.useState(0);
  const [runs, setRuns] = React.useState<Record<string, TriggerRunResult>>({});
  const [runningId, setRunningId] = React.useState<string | null>(null);
  // The Actions behind each trigger: which counters a button moves and whether it waits
  // in the Media queue. Optional: when they cannot be read the buttons still work, they
  // just say "ready" instead of a counter value.
  const [actionList, setActionList] = React.useState<Action[] | null>(null);
  // The media library, for the pad face (what a button plays, its length, its progress).
  // Optional too: without it a pad still plays, it just looks like any quick action.
  const [assetList, setAssetList] = React.useState<MediaAsset[] | null>(null);
  const counterState = useLiveValueState<CountersResponse>(getCounters, 'counters:updated', NO_COUNTERS);

  React.useEffect(() => {
    let cancelled = false;
    setLoading(true);
    Promise.all([
      getAutomationTriggers(),
      getCategoryModules(),
      getActions().catch((caught: unknown) => {
        console.error('Quick actions could not read the Action list:', caught);
        return null;
      }),
      getMediaAssets().catch((caught: unknown) => {
        console.error('Quick actions could not read the media library:', caught);
        return null;
      }),
    ])
      .then(([nextTriggers, nextModules, nextActions, nextAssets]) => {
        if (cancelled) return;
        setTriggers(nextTriggers);
        setModules(nextModules);
        setActionList(nextActions);
        setAssetList(nextAssets);
        setLoadError(null);
      })
      .catch((caught: unknown) => {
        if (!cancelled) setLoadError(errorMessage(caught, 'Could not load quick actions'));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => { cancelled = true; };
  }, [attempt]);

  const retry = React.useCallback(() => setAttempt(n => n + 1), []);

  useSocket<CategoryModulesResponse>('category-modules:updated', React.useCallback((payload) => {
    setModules(payload);
  }, []));

  const run = React.useCallback((id: string) => {
    setRunningId(id);
    setRunError(null);
    void runAutomationTrigger(id)
      .then(result => setRuns(current => ({ ...current, [id]: result })))
      .catch((caught: unknown) => {
        setRunError(errorMessage(caught, 'Could not run the action'));
      })
      .finally(() => setRunningId(null));
  }, []);

  const actions = React.useMemo<QuickAction[]>(() => {
    const activeModuleId = modules?.activeModuleId ?? null;
    const moduleNames = new Map((modules?.modules ?? []).map(module => [module.id, module.name]));
    const actionsById = new Map((actionList ?? []).map(action => [action.id, action]));
    const assetsById = assetList ? new Map(assetList.map(asset => [asset.id, asset])) : null;

    return triggers
      .filter((trigger): trigger is Extract<AutomationTrigger, { kind: 'manual' }> => trigger.kind === 'manual')
      .filter(trigger => trigger.enabled)
      .map(trigger => ({
        id: trigger.id,
        label: trigger.config.label || 'Unlabelled',
        moduleId: trigger.moduleId,
        moduleName: trigger.moduleId ? moduleNames.get(trigger.moduleId) ?? 'Unknown module' : null,
        armed: trigger.moduleId === null || trigger.moduleId === activeModuleId,
        position: typeof trigger.config.position === 'number' ? trigger.config.position : null,
        media: triggerMediaFacts(trigger, actionsById, assetsById),
        ...triggerActionFacts(trigger, actionsById),
      }))
      .sort(byGridOrder);
  }, [triggers, modules, actionList, assetList]);

  const counterList = counterState.value.counters;
  const counters = React.useMemo<ReadonlyMap<string, Counter> | null>(
    () => (counterState.status === 'loaded' ? new Map(counterList.map(counter => [counter.id, counter])) : null),
    [counterState.status, counterList],
  );

  return { actions, loading, loadError, runError, retry, runs, runningId, run, counters };
}
