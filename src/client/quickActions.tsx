// Manual automation triggers, rendered as buttons on the tablet and in the dashboard's
// Live controls column (ui/panels/QuickActionsGrid.tsx). useQuickActions stays separate
// from either surface's chrome.
import React from 'react';
import type { Action, AutomationTrigger, CategoryModulesResponse, Counter, CountersResponse, TriggerRunResult } from '../shared/api';
import { getActions, getAutomationTriggers, getCategoryModules, getCounters, runAutomationTrigger } from './services/dashboard';
import { useSocket } from './realtime';
import { useLiveValueState } from './liveValue';
import { triggerActionFacts, type MuteScope } from './quickActionFace';
import { runResultTone } from './pages/settings/automation';
import { errorMessage } from './errors';
import { EmptyState } from './ui/emptyState';
import { ListUnavailable, SettingsAnnouncer } from './pages/settings/shared';
import { listFace } from './pages/settings/listState';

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
  /** How much of the trigger the media mute silences ('none' when unknown). */
  muteScope: MuteScope;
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
  // The Actions behind each trigger: which counters a button moves and whether the
  // mute silences it. Optional: when they cannot be read the buttons still work, they
  // just say "ready" instead of a counter value.
  const [actionList, setActionList] = React.useState<Action[] | null>(null);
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
    ])
      .then(([nextTriggers, nextModules, nextActions]) => {
        if (cancelled) return;
        setTriggers(nextTriggers);
        setModules(nextModules);
        setActionList(nextActions);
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

    return triggers
      .filter((trigger): trigger is Extract<AutomationTrigger, { kind: 'manual' }> => trigger.kind === 'manual')
      .filter(trigger => trigger.enabled)
      .map(trigger => ({
        id: trigger.id,
        label: trigger.config.label || 'Unlabelled',
        moduleId: trigger.moduleId,
        moduleName: trigger.moduleId ? moduleNames.get(trigger.moduleId) ?? 'Unknown module' : null,
        armed: trigger.moduleId === null || trigger.moduleId === activeModuleId,
        ...triggerActionFacts(trigger, actionsById),
      }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [triggers, modules, actionList]);

  const counterList = counterState.value.counters;
  const counters = React.useMemo<ReadonlyMap<string, Counter> | null>(
    () => (counterState.status === 'loaded' ? new Map(counterList.map(counter => [counter.id, counter])) : null),
    [counterState.status, counterList],
  );

  return { actions, loading, loadError, runError, retry, runs, runningId, run, counters };
}

/** Tablet variant: reuses the tablet's own button chrome from styles.css. */
export function TabletQuickActions() {
  const { actions, loading, loadError, runError, retry, runs, runningId, run } = useQuickActions();
  const face = listFace({ loading, loadFailed: loadError !== null, count: actions.length });

  return (
    <section className="tablet-panel quick-actions-panel">
      <div className="tablet-panel-header">
        <div>
          <p className="eyebrow">Automation</p>
          <h2>Quick actions</h2>
        </div>
      </div>

      {/* The load error is the unavailable face below, not this line: drawing both
          put "No quick actions" under "Could not load quick actions". */}
      <SettingsAnnouncer error={runError} />
      {runError && <p className="tablet-error" aria-hidden="true">{runError}</p>}

      <div className="tablet-button-grid">
        {face === 'unavailable' ? (
          <ListUnavailable size="note" title="Quick actions unavailable" onRetry={retry} retrying={loading} />
        ) : face === 'loading' ? (
          <EmptyState size="note" title="Loading quick actions…" />
        ) : face === 'empty' ? (
          <EmptyState size="note" title="No quick actions">
            Add a Manual button trigger in Settings → Automation.
          </EmptyState>
        ) : actions.map(action => {
          const result = runs[action.id];
          const tone = result ? runResultTone(result) : null;
          return (
            <button
              key={action.id}
              className={tone ? `quick-action-tone-${tone}` : undefined}
              disabled={runningId === action.id || !action.armed}
              title={action.armed ? undefined : `Only fires while ${action.moduleName} is the active module.`}
              onClick={() => run(action.id)}
            >
              {action.label}
              {runningId === action.id ? ' …' : ''}
            </button>
          );
        })}
      </div>
    </section>
  );
}
