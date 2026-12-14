import { useCallback, useEffect, useState } from 'react';
import type { TriggerGate, TriggerGateReason } from '../../../shared/api';
import { formatAgo } from '../../../shared/time';
import { getTriggerGates } from '../../services/dashboard';
import { errorMessage } from '../../errors';

/**
 * "Didn't fire": why this trigger recently matched but didn't run. The server keeps the
 * last few per trigger in memory (triggerDispatcher.ts recentGates), so a restart
 * clears it. A skip is never a run row, which is why it can't extend a cooldown.
 */

export const GATE_REASON_LABELS: Record<TriggerGateReason, string> = {
  global_cooldown: 'cooldown',
  user_cooldown: 'per-viewer cooldown',
  condition: 'condition',
  module_inactive: 'module off',
  role: 'who can fire it',
  no_enabled_action: 'no action',
  duplicate: 'redelivery',
};

/** The server's detail reads after "didn't run: "; on its own line it starts with a capital. */
export function gateSentence(gate: Pick<TriggerGate, 'detail'>): string {
  const text = gate.detail.trim();
  return text ? `${text[0]!.toUpperCase()}${text.slice(1)}.` : '';
}

export function TriggerGatesList({ gates }: { gates: TriggerGate[] }) {
  if (gates.length === 0) {
    return <p className="set-sub trigger-gates-note">Nothing skipped since Narya started.</p>;
  }
  return (
    <ol className="trigger-gates-list">
      {gates.map((gate, index) => (
        <li key={`${gate.at}-${index}`} className={`trigger-gate trigger-gate--${gate.reason}`}>
          <span className="trigger-gate-reason">{GATE_REASON_LABELS[gate.reason]}</span>
          <span className="trigger-gate-detail">{gateSentence(gate)}</span>
          <time className="trigger-gate-at" dateTime={gate.at} title={new Date(gate.at).toLocaleString()}>
            {formatAgo(gate.at)}
          </time>
        </li>
      ))}
    </ol>
  );
}

export function TriggerGatesSection({ triggerId }: { triggerId: string }) {
  const [gates, setGates] = useState<TriggerGate[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    void getTriggerGates(triggerId)
      .then(response => { if (!cancelled) setGates(response.gates); })
      .catch(caught => { if (!cancelled) setError(errorMessage(caught, 'Could not load the skips')); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [triggerId, attempt]);

  const refresh = useCallback(() => setAttempt(count => count + 1), []);
  const count = gates?.length ?? 0;

  return (
    <details className="set-group trigger-gates" open={count > 0}>
      <summary className="set-group-label trigger-gates-summary">
        Didn&apos;t fire
        <span className="trigger-gates-count">{gates === null ? '…' : count === 0 ? 'none' : `${count} recent`}</span>
      </summary>
      <div className="set-sub">
        When this trigger matched but didn&apos;t run, and why: a cooldown, a condition, its module, who can
        fire it, or no enabled action. Newest first; a restart clears the list.
      </div>
      {error ? <p className="action-hint trigger-gates-note" role="alert">{error}</p> : null}
      {gates !== null ? <TriggerGatesList gates={gates} /> : null}
      <button type="button" className="modbtn trigger-gates-refresh" disabled={loading} onClick={refresh}>
        {loading ? 'Loading…' : 'Refresh'}
      </button>
    </details>
  );
}
