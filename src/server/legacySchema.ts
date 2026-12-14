import type { Database } from 'bun:sqlite';
import { PADS_INTO_TRIGGERS_MIGRATION } from './padMigration';
import { ACTIONS_INTO_QUEUES_MIGRATION, MEDIA_MUTE_INTO_PAUSE_MIGRATION } from './queues';

/**
 * Retires the pre-automation tables and columns (C7, 2026-12), on every boot.
 *
 * Each of these was kept after its one-time conversion "so a bad conversion is
 * inspectable". Nothing reads them at runtime any more, and on the live install they
 * are empty. A fresh install never creates them (db.ts has no DDL for them); this
 * drops them from a database that still has them, but only when that is safe:
 *
 * - A table that still holds rows is NEVER dropped. It is kept and logged every boot,
 *   so the operator can look at the rows; once they are gone it drops on the next boot.
 * - A table whose converting migration has not run here (its `runOnce` id is missing
 *   from schema_migrations) is kept and logged. Its rows were never converted, and the
 *   conversion code is gone (legacyMigration.ts was removed with this change), so
 *   dropping it would lose them.
 *
 * Idempotent: a missing table or column is skipped. The `runOnce` ids stay in the
 * ledger, so nothing that already ran runs again.
 *
 * Runs after every boot migration that still reads one of these (index.ts →
 * runBootMigrations): the Media-queue mapping reads actions.quick_disable, the
 * media-mute migration reads media_mute, and the pad migration empties sound_buttons
 * and clip_buttons in the same boot.
 */

/** The last commit that still had the July conversions (legacyMigration.ts). */
export const LAST_COMMIT_WITH_LEGACY_CONVERSIONS = '4a8a5a8';

const JULY_HINT = `Its conversion (legacyMigration.ts) was removed; start Narya at commit ${LAST_COMMIT_WITH_LEGACY_CONVERSIONS} once against this database to convert it, then this version again.`;

export type RetiredTableGroup = {
  /** Dropped together, in this order (a child table before its parent). */
  tables: readonly string[];
  /** The `runOnce` ids that read these tables. All must be in the ledger. */
  fedBy: readonly string[];
  /** What the rows were, for the log. */
  what: string;
  /** What to do when a `fedBy` id is missing. */
  missingHint: string;
};

export const RETIRED_TABLE_GROUPS: readonly RetiredTableGroup[] = [
  {
    tables: ['chatbot_command_actions', 'chatbot_commands'],
    fedBy: ['2026-07-actions-from-chatbot-commands'],
    what: 'chat commands from before Actions',
    missingHint: JULY_HINT,
  },
  {
    tables: ['reward_media'],
    fedBy: ['2026-07-media-assets-from-legacy', '2026-07-actions-from-reward-bindings'],
    what: 'channel-point reward → media bindings from before Actions',
    missingHint: JULY_HINT,
  },
  {
    tables: ['tts_reward_enabled'],
    fedBy: ['2026-07-actions-from-reward-bindings'],
    what: 'channel-point rewards that spoke their input, from before Actions',
    missingHint: JULY_HINT,
  },
  {
    tables: ['alert_settings'],
    fedBy: ['2026-07-media-assets-from-legacy', '2026-07-actions-from-alerts'],
    what: 'sub/cheer/raid/follow alerts from before Actions',
    missingHint: JULY_HINT,
  },
  {
    tables: ['media_mute'],
    fedBy: [MEDIA_MUTE_INTO_PAUSE_MIGRATION],
    what: 'the retired master media mute',
    missingHint: 'migrateMediaMuteIntoPause (queues.ts) runs before this on every boot; check the log above for its error.',
  },
  {
    tables: ['stream_goals'],
    fedBy: [],
    what: 'stream goals (never used)',
    missingHint: '',
  },
  {
    tables: ['sound_buttons', 'clip_buttons'],
    fedBy: ['2026-07-media-assets-from-legacy', PADS_INTO_TRIGGERS_MIGRATION],
    what: 'tablet sound and clip pads (now Manual buttons)',
    missingHint: `The pad migration runs before this on every boot; if '2026-07-media-assets-from-legacy' is the one missing: ${JULY_HINT}`,
  },
  {
    tables: ['viewer_reward_category_games'],
    fedBy: ['2026-07-category-modules-from-reward-groups'],
    what: "reward groups' \"Active for stream categories\" links (nothing ever switched by them; Modules do)",
    missingHint: JULY_HINT,
  },
];

export type RetiredColumn = {
  table: string;
  column: string;
  fedBy: readonly string[];
  what: string;
};

export const RETIRED_COLUMNS: readonly RetiredColumn[] = [
  {
    table: 'actions',
    column: 'quick_disable',
    // Its only use: Actions it marked went into the Media queue, once.
    fedBy: [ACTIONS_INTO_QUEUES_MIGRATION],
    what: 'the old media-mute flag (those Actions were moved into the Media queue)',
  },
  {
    table: 'tts_settings',
    column: 'voice_id',
    fedBy: [],
    what: 'a voice id from the retired ElevenLabs engine; nothing reads it',
  },
];

export type LegacyCleanupReport = {
  dropped: string[];
  kept: Array<{ name: string; reason: string }>;
};

type Log = Pick<Console, 'info' | 'warn'>;

function tableExists(database: Database, table: string): boolean {
  return database.prepare("select 1 as present from sqlite_master where type = 'table' and name = ?").get(table) !== null;
}

function rowCount(database: Database, table: string): number {
  return (database.prepare(`select count(*) as n from "${table}"`).get() as { n: number }).n;
}

function columnExists(database: Database, table: string, column: string): boolean {
  const columns = database.prepare(`pragma table_info("${table}")`).all() as Array<{ name: string }>;
  return columns.some(row => row.name === column);
}

/** The ids not in this database's ledger. A database with no ledger has none of them. */
function missingMigrations(database: Database, ids: readonly string[]): string[] {
  if (ids.length === 0) return [];
  if (!tableExists(database, 'schema_migrations')) return [...ids];
  const has = database.prepare('select 1 as present from schema_migrations where id = ?');
  return ids.filter(id => has.get(id) === null);
}

function retireTableGroup(database: Database, group: RetiredTableGroup, report: LegacyCleanupReport, log: Log): void {
  const present = group.tables.filter(table => tableExists(database, table));
  if (present.length === 0) return;

  const reasons: Array<{ name: string; reason: string }> = [];
  for (const table of present) {
    const rows = rowCount(database, table);
    if (rows > 0) {
      reasons.push({
        name: table,
        reason: `it still has ${rows} row(s) (${group.what}), and nothing reads them any more. Look at them; delete them if they are not needed and Narya drops the table on the next start`,
      });
    }
  }
  const missing = missingMigrations(database, group.fedBy);
  if (missing.length > 0) {
    for (const table of present) {
      reasons.push({
        name: table,
        reason: `the migration that converts it (${missing.join(', ')}) has not run on this database. ${group.missingHint}`,
      });
    }
  }

  if (reasons.length > 0) {
    for (const entry of reasons) {
      report.kept.push(entry);
      log.warn(`Database: kept the retired table ${entry.name}: ${entry.reason}.`);
    }
    // A group goes together or not at all (chatbot_command_actions points at
    // chatbot_commands), so a sibling with no problem of its own is kept too.
    for (const table of present) {
      if (!reasons.some(entry => entry.name === table)) {
        report.kept.push({ name: table, reason: `kept with ${reasons[0]!.name}` });
        log.warn(`Database: kept the retired table ${table} with ${reasons[0]!.name}.`);
      }
    }
    return;
  }

  try {
    database.transaction(() => {
      for (const table of present) database.exec(`drop table "${table}"`);
    })();
  } catch (error) {
    for (const table of present) {
      report.kept.push({ name: table, reason: `the drop failed: ${error instanceof Error ? error.message : String(error)}` });
    }
    log.warn(`Database: could not drop the retired table(s) ${present.join(', ')}:`, error);
    return;
  }
  for (const table of present) {
    report.dropped.push(table);
    log.info(`Database: dropped the retired table ${table} (empty; ${group.what}).`);
  }
}

function retireColumn(database: Database, retired: RetiredColumn, report: LegacyCleanupReport, log: Log): void {
  const name = `${retired.table}.${retired.column}`;
  if (!tableExists(database, retired.table) || !columnExists(database, retired.table, retired.column)) return;
  const missing = missingMigrations(database, retired.fedBy);
  if (missing.length > 0) {
    const reason = `the migration that reads it (${missing.join(', ')}) has not run on this database`;
    report.kept.push({ name, reason });
    log.warn(`Database: kept the retired column ${name}: ${reason}.`);
    return;
  }
  try {
    database.exec(`alter table "${retired.table}" drop column "${retired.column}"`);
  } catch (error) {
    report.kept.push({ name, reason: `the drop failed: ${error instanceof Error ? error.message : String(error)}` });
    log.warn(`Database: could not drop the retired column ${name}:`, error);
    return;
  }
  report.dropped.push(name);
  log.info(`Database: dropped the retired column ${name} (${retired.what}).`);
}

/**
 * Drops every retired table and column this database still has, where that is safe
 * (see the file comment), and logs what it did and what it kept and why.
 */
export function retireLegacySchema(database: Database, log: Log = console): LegacyCleanupReport {
  const report: LegacyCleanupReport = { dropped: [], kept: [] };
  for (const group of RETIRED_TABLE_GROUPS) retireTableGroup(database, group, report, log);
  for (const column of RETIRED_COLUMNS) retireColumn(database, column, report, log);
  return report;
}
