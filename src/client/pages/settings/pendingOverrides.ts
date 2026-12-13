import type { TriggerOverride, TriggerOverrideInput } from '../../../shared/api';

/**
 * Per-viewer overrides on a trigger that has not been saved yet. The server keys an
 * override by trigger id, which a new trigger does not have, so they wait here and are
 * saved straight after the trigger is created. One per login, like the server.
 */

const PENDING_PREFIX = 'pending:';

/** Shaped like saved overrides so the same section renders them; the id is the login. */
export function pendingOverrideRows(pending: readonly TriggerOverrideInput[]): TriggerOverride[] {
  return pending.map(override => ({
    ...override,
    id: `${PENDING_PREFIX}${override.login}`,
    triggerId: '',
    createdAt: '',
    updatedAt: '',
  }));
}

/** Add a login's override, or replace it (changing its action or its On switch). */
export function upsertPendingOverride(pending: readonly TriggerOverrideInput[], input: TriggerOverrideInput): TriggerOverrideInput[] {
  const index = pending.findIndex(override => override.login === input.login);
  if (index === -1) return [...pending, input];
  return pending.map((override, i) => (i === index ? input : override));
}

export function removePendingOverride(pending: readonly TriggerOverrideInput[], rowId: string): TriggerOverrideInput[] {
  const login = rowId.startsWith(PENDING_PREFIX) ? rowId.slice(PENDING_PREFIX.length) : rowId;
  return pending.filter(override => override.login !== login);
}
