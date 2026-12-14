import type { Database } from 'bun:sqlite';
import { db, runOnce } from './db';

/**
 * "for {months} months" read "for 1 months!" on every new sub: a new sub reaches its
 * Action with months 1. `{monthsText}` (actionTemplates.ts) is the count with its own
 * word ("1 month", "7 months"), and this rewrites the old phrasing to it, once, so a
 * banner already written that way reads naturally without the operator editing it.
 *
 * Only "{months} month" / "{months} months" changes: that phrase always wants the word to
 * agree with the number. "{months}" anywhere else ("month {months}", "{months}x") is left
 * as typed. Every string in every step's payload is a template, so all of them are read.
 */
export const MONTHS_TEXT_MIGRATION = '2026-12-months-text-token';

const MONTHS_PHRASE = /\{months\} months?\b/g;

export function rewriteMonthsWording(template: string): string {
  return template.replace(MONTHS_PHRASE, '{monthsText}');
}

function rewriteStrings(value: unknown): unknown {
  if (typeof value === 'string') return rewriteMonthsWording(value);
  if (Array.isArray(value)) return value.map(rewriteStrings);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, rewriteStrings(inner)]));
  }
  return value;
}

/**
 * Once per database. Returns the names of the Actions it changed (logged one line each),
 * or null when it had already run.
 */
export function migrateMonthsWording(
  database: Database = db,
  log: Pick<Console, 'info'> = console,
): string[] | null {
  const ran: { changed: string[] | null } = { changed: null };
  runOnce(MONTHS_TEXT_MIGRATION, () => {
    const rows = database.prepare(`
      select s.id, s.payload_json as payloadJson, a.name as actionName
      from action_steps s join actions a on a.id = s.action_id
      where s.payload_json like '%{months} month%'
      order by a.name, s.position
    `).all() as Array<{ id: string; payloadJson: string; actionName: string }>;
    const update = database.prepare('update action_steps set payload_json = ?, updated_at = ? where id = ?');
    const now = new Date().toISOString();
    const changed = new Set<string>();
    for (const row of rows) {
      let payload: unknown;
      try { payload = JSON.parse(row.payloadJson); } catch { continue; }
      const next = JSON.stringify(rewriteStrings(payload));
      if (next === JSON.stringify(payload)) continue;
      update.run(next, now, row.id);
      changed.add(row.actionName);
    }
    ran.changed = [...changed];
  });
  for (const name of ran.changed ?? []) {
    log.info(`Templates: "${name}" now says {monthsText} where it said "{months} months", so a new sub reads "1 month".`);
  }
  return ran.changed;
}
