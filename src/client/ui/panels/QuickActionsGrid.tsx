import { useQuickActions } from '../../quickActions';
import { quickActionFace, type QuickActionFace } from '../../quickActionFace';
import { listFace } from '../../pages/settings/listState';
import { ListUnavailable, SettingsAnnouncer } from '../../pages/settings/shared';
import { TRIGGER_KIND_LABELS } from '../../pages/settings/automation';
import { SettingsLink } from '../settingsLink';

/**
 * Live controls' quick actions: the Manual-button triggers (the Triggers settings), each
 * with its live state underneath (quickActionFace): a counter it moves, "ready",
 * "held" (it waits in the paused Media queue), how the last press went, or, for a
 * module-scoped button whose module is not active, why it cannot fire ("Dev stream only").
 *
 * `mediaPaused` is the Media queue's paused switch as the page read it (null while unknown).
 */
export function QuickActionsGrid({ mediaPaused }: { mediaPaused: boolean | null }) {
  const { actions, loading, loadError, runError, retry, runs, runningId, run, counters } = useQuickActions();
  const face = listFace({ loading, loadFailed: loadError !== null, count: actions.length });

  return (
    <>
      <SettingsAnnouncer error={runError} />
      {runError ? <p className="lc-note lc-note--problem" aria-hidden="true">{runError}</p> : null}
      {face === 'unavailable' ? (
        <ListUnavailable size="note" title="Quick actions unavailable" onRetry={retry} retrying={loading} />
      ) : face === 'loading' ? (
        <p className="lc-note">Loading quick actions…</p>
      ) : face === 'empty' ? (
        <p className="lc-note">No quick actions. Add a “{TRIGGER_KIND_LABELS.manual}” trigger in <SettingsLink section="automation" />.</p>
      ) : (
        <div className="lc-qa-grid" role="group" aria-label="Quick actions">
          {actions.map(action => (
            <QuickActionButton
              key={action.id}
              label={action.label}
              face={quickActionFace(action, { running: runningId === action.id, lastRun: runs[action.id], counters, mediaPaused })}
              onRun={() => run(action.id)}
            />
          ))}
        </div>
      )}
    </>
  );
}

/** One button: the action's name, and under it what quickActionFace says about it. */
export function QuickActionButton({ label, face, onRun }: { label: string; face: QuickActionFace; onRun: () => void }) {
  return (
    <button
      type="button"
      className={`lc-qa lc-qa--${face.tone}`}
      disabled={face.disabled}
      title={face.title}
      onClick={onRun}
    >
      <span className="lc-qa-label">{label}</span>
      <small className="lc-qa-state">{face.sub}</small>
    </button>
  );
}
