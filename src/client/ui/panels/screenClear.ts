/**
 * Where the dashboard chat draws "Screen chat cleared 8:42 PM": the operator's /clear
 * hid everything above it from the overlays, and nothing was deleted, so the dashboard
 * keeps the rows and marks the point instead.
 *
 * Returns the index of the first row received after `clearedAt` (the divider goes
 * before it), `rows.length` when nothing has arrived since (the divider goes last), or
 * -1 when there is nothing to mark: never cleared, an unreadable time, or a clear older
 * than every loaded row, where a divider at the top of the list would point at nothing.
 * Rows without a timestamp never count as "after".
 */
export function screenClearDividerIndex(rows: ReadonlyArray<{ at?: string }>, clearedAt: string | null): number {
  if (!clearedAt) return -1;
  const since = Date.parse(clearedAt);
  if (Number.isNaN(since)) return -1;
  const index = rows.findIndex(row => row.at !== undefined && Date.parse(row.at) > since);
  if (index === -1) return rows.length === 0 ? -1 : rows.length;
  return index === 0 ? -1 : index;
}

/** "Screen chat cleared 8:42 PM", in the operator's own clock. */
export function screenClearLabel(clearedAt: string, locale?: string): string {
  const time = new Date(clearedAt).toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' });
  return `Screen chat cleared ${time}`;
}
