import type { Database } from 'bun:sqlite';
import type { ManualTriggerConfig, MediaKind, PlayMediaPayload } from '../shared/api';
import { appConfig } from './appConfig';
import { db, runOnce } from './db';
import { findMediaFile, mediaKindForPath } from './media';

/**
 * The tablet's sound and clip pads became ordinary quick actions, once.
 *
 * A pad used to be a row in `sound_buttons` or `clip_buttons` with its own routes and its
 * own playback (`sound:play` to /overlay/sounds, or a raw `media:play`), which skipped the
 * media catalog: a disabled asset still played, and the asset's volume was ignored. Now a
 * pad is a `manual` trigger (a button in the one grid on the dashboard and tablet) running
 * an Action with one `play_media` step and **no queue**, so a pad still plays the moment it
 * is pressed, even while the Media queue is paused (Code's rule).
 *
 * What carries across, per row:
 * - The label, and the place on the tablet: sounds first, then clips, each by label (the
 *   order the old lists had), as the trigger's grid `position`, after any button that
 *   already has one.
 * - The file: the media asset for that src (the one whose play limit the old pad used, so
 *   the max duration carries), or a new asset when the library has none.
 * - The volume it really played at: 1 for a clip pad, the global sound volume for a sound
 *   pad. A new asset gets that volume; an existing asset at a different volume keeps its
 *   own, and the step carries the pad's volume instead. Nothing inherits the 0.8 default.
 *
 * A src that maps to nothing (a local file that is gone with no asset for it, or a src
 * that is neither a /path nor an http(s) URL) is reported and its row is LEFT in the old
 * table, so nothing is dropped silently. Converted rows are deleted in the same
 * transaction, so the old tables end up empty and can be dropped later; a row still there
 * means it needs a look.
 */

export const PADS_INTO_TRIGGERS_MIGRATION = '2026-12-pads-into-manual-triggers';

export type PadTable = 'sound_buttons' | 'clip_buttons';

export type LegacyPad = { table: PadTable; id: string; label: string; src: string };

export type MigratedPad = LegacyPad & {
  triggerId: string;
  actionId: string;
  assetId: string;
  createdAsset: boolean;
  /** What the pad plays at: the asset's volume, or the step's when they differ. */
  volume: number;
  position: number;
  /** Mapped, but will not play until fixed (asset disabled, or its file is gone). */
  warning: string | null;
};

export type UnmappedPad = LegacyPad & { reason: string };

export type PadMigrationReport = { migrated: MigratedPad[]; unmapped: UnmappedPad[] };

export type PadMigrationDeps = {
  /** The global sound-button volume, what every sound pad played at. */
  soundVolume: number;
  /** The kind of a local file Narya serves, or null when it is not there. */
  localFileKind?: (src: string) => MediaKind | null;
  now?: string;
  newId?: () => string;
};

type AssetRow = { id: string; volume: number; enabled: number; sourceType: string };

const ACTION_NAME_MAX = 120;
const TRIGGER_NAME_MAX = 120;

function tableExists(database: Database, table: PadTable): boolean {
  return database.prepare("select 1 as present from sqlite_master where type = 'table' and name = ?").get(table) !== null;
}

/** The old lists' order: by label, ignoring case (labeledButtons.ts); id breaks a tie. */
function legacyPads(database: Database, table: PadTable): LegacyPad[] {
  if (!tableExists(database, table)) return [];
  const rows = database.prepare(`select id, label, filename from ${table} order by label collate nocase, id`)
    .all() as Array<{ id: string; label: string; filename: string }>;
  return rows.map(row => ({ table, id: row.id, label: row.label, src: row.filename.trim() }));
}

function isHttpUrl(src: string): boolean {
  try {
    const url = new URL(src);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

function availableActionName(database: Database, base: string): string {
  const taken = database.prepare('select 1 as present from actions where name = ? collate nocase');
  const fit = (suffix: string) => base.slice(0, ACTION_NAME_MAX - suffix.length) + suffix;
  if (!taken.get(fit(''))) return fit('');
  for (let n = 2; n < 1000; n += 1) {
    const candidate = fit(` (${n})`);
    if (!taken.get(candidate)) return candidate;
  }
  return fit(` ${crypto.randomUUID().slice(0, 8)}`);
}

/** One past the highest grid position a Manual button already has (0 when none has one). */
function firstFreePosition(database: Database): number {
  const rows = database.prepare("select config_json as configJson from automation_triggers where kind = 'manual'")
    .all() as Array<{ configJson: string }>;
  let highest = -1;
  for (const row of rows) {
    try {
      const position = (JSON.parse(row.configJson) as Partial<ManualTriggerConfig>).position;
      if (typeof position === 'number' && Number.isFinite(position)) highest = Math.max(highest, position);
    } catch {
      // An unreadable config has no position.
    }
  }
  return highest + 1;
}

/**
 * Converts every pad row into a Manual button + one-step Action, and returns what it did.
 * Not idempotent on its own: run it through `migratePadsIntoManualTriggers` (runOnce).
 */
export function convertPadsIntoManualTriggers(database: Database, deps: PadMigrationDeps): PadMigrationReport {
  const now = deps.now ?? new Date().toISOString();
  const newId = deps.newId ?? (() => crypto.randomUUID());
  const localFileKind = deps.localFileKind ?? ((src: string) => findMediaFile(src)?.kind ?? null);
  const report: PadMigrationReport = { migrated: [], unmapped: [] };

  // The asset the old pad's play limit came from (playLimitForSrc: an enabled one with a
  // limit, newest edit first), else an enabled one, else any; newest first throughout.
  const assetsForSrc = database.prepare(`
    select id, volume, enabled, source_type as sourceType from media_assets
    where src = ?
    order by (enabled = 1 and max_duration_ms is not null) desc, enabled desc, updated_at desc, id
  `);
  const insertAsset = database.prepare(`
    insert into media_assets (id, label, kind, source_type, src, volume, max_duration_ms, enabled, created_at, updated_at)
    values (?, ?, ?, ?, ?, ?, null, 1, ?, ?)
  `);
  const insertAction = database.prepare(`
    insert into actions (id, name, description, enabled, queue_id, created_at, updated_at)
    values (?, ?, ?, 1, null, ?, ?)
  `);
  const insertStep = database.prepare(`
    insert into action_steps (id, action_id, step_type, payload_json, delay_ms, enabled, position, created_at, updated_at)
    values (?, ?, 'play_media', ?, 0, 1, 0, ?, ?)
  `);
  const insertTrigger = database.prepare(`
    insert into automation_triggers
      (id, kind, name, action_id, module_id, enabled, config_json, conditions_json, global_cooldown_ms, user_cooldown_ms, show_in_commands, created_at, updated_at)
    values (?, 'manual', ?, ?, null, 1, ?, '[]', 0, 0, 1, ?, ?)
  `);
  const insertTriggerAction = database.prepare(`
    insert into automation_trigger_actions (trigger_id, action_id, position, enabled) values (?, ?, 0, 1)
  `);

  let position = firstFreePosition(database);
  for (const pad of [...legacyPads(database, 'sound_buttons'), ...legacyPads(database, 'clip_buttons')]) {
    const volume = pad.table === 'clip_buttons' ? 1 : deps.soundVolume;
    const label = pad.label.trim() || pad.src;

    // The file: an asset the library already has for it, or a new one.
    let assetId: string;
    let assetVolume: number;
    let createdAsset = false;
    let warning: string | null = null;
    const existing = assetsForSrc.get(pad.src) as AssetRow | null;
    if (existing) {
      assetId = existing.id;
      assetVolume = existing.volume;
      if (existing.enabled !== 1) warning = 'its media asset is disabled, so it plays nothing until you enable it';
      else if (existing.sourceType === 'local' && localFileKind(pad.src) === null) warning = 'its file is missing, so it plays nothing until the file is back';
    } else {
      const local = pad.src.startsWith('/');
      const fileKind = local ? localFileKind(pad.src) : null;
      if (local && fileKind === null) {
        report.unmapped.push({ ...pad, reason: 'the file is not under public/clips or public/sounds, and no media asset has that src' });
        continue;
      }
      if (!local && !isHttpUrl(pad.src)) {
        report.unmapped.push({ ...pad, reason: 'the src is neither a /path nor an http(s) URL' });
        continue;
      }
      const kind: MediaKind = fileKind
        ?? mediaKindForPath(new URL(pad.src).pathname)
        ?? (pad.table === 'clip_buttons' ? 'video' : 'audio');
      assetId = newId();
      assetVolume = volume;
      createdAsset = true;
      insertAsset.run(assetId, label, kind, local ? 'local' : 'remote', pad.src, volume, now, now);
    }

    const payload: PlayMediaPayload = {
      assetIds: [assetId],
      selection: 'first',
      ...(assetVolume === volume ? {} : { volume }),
    };
    const actionId = newId();
    const kindWord = pad.table === 'clip_buttons' ? 'clip' : 'sound';
    insertAction.run(
      actionId,
      availableActionName(database, `Play: ${label}`),
      `A tablet ${kindWord} pad. No queue: it plays at once, even while the Media queue is paused.`,
      now,
      now,
    );
    insertStep.run(newId(), actionId, JSON.stringify(payload), now, now);

    const triggerId = newId();
    const name = label.slice(0, TRIGGER_NAME_MAX);
    const config: ManualTriggerConfig = { label: name, position };
    insertTrigger.run(triggerId, name, actionId, JSON.stringify(config), now, now);
    insertTriggerAction.run(triggerId, actionId);

    database.prepare(`delete from ${pad.table} where id = ?`).run(pad.id);
    report.migrated.push({ ...pad, triggerId, actionId, assetId, createdAsset, volume, position, warning });
    position += 1;
  }
  return report;
}

/** Writes the report to the log: one line per pad, and a warning for each one that needs a look. */
export function logPadMigration(report: PadMigrationReport, log: Pick<Console, 'info' | 'warn'> = console): void {
  if (report.migrated.length === 0 && report.unmapped.length === 0) return;
  log.info(`Pads: ${report.migrated.length} sound/clip pad(s) are now quick-action buttons (Manual triggers, no queue).`);
  for (const pad of report.migrated) {
    const kind = pad.table === 'clip_buttons' ? 'clip' : 'sound';
    log.info(`Pads: ${kind} "${pad.label}" (${pad.src}) → trigger ${pad.triggerId}, asset ${pad.assetId}${pad.createdAsset ? ' (new)' : ''}, volume ${pad.volume}, position ${pad.position}.`);
    if (pad.warning) log.warn(`Pads: "${pad.label}" was moved, but ${pad.warning}.`);
  }
  for (const pad of report.unmapped) {
    log.warn(`Pads: could not move the ${pad.table === 'clip_buttons' ? 'clip' : 'sound'} pad "${pad.label}" (${pad.src}): ${pad.reason}. It is left in ${pad.table}; make it again with New pad.`);
  }
}

/**
 * Once per database. Runs after the playback queues exist and every older migration that
 * makes Actions (index.ts), so nothing later moves these Actions into a queue. Returns the
 * report when it ran, null when it had already run.
 */
export function migratePadsIntoManualTriggers(database: Database = db, deps?: PadMigrationDeps): PadMigrationReport | null {
  // A holder, not a `let`: TS would keep a closure-assigned `let` narrowed to null.
  const ran: { report: PadMigrationReport | null } = { report: null };
  runOnce(PADS_INTO_TRIGGERS_MIGRATION, () => {
    ran.report = convertPadsIntoManualTriggers(database, deps ?? { soundVolume: appConfig.soundVolume });
  });
  if (ran.report) logPadMigration(ran.report);
  return ran.report;
}
