import { db } from './db';
import { retireLegacySchema, type LegacyCleanupReport } from './legacySchema';
import { migrateMonthsWording } from './monthsWording';
import { migratePadsIntoManualTriggers } from './padMigration';
import { migrateActionsIntoQueues, migrateMediaMuteIntoPause } from './queues';

/**
 * The data migrations every boot runs, in order, before anything serves a request or
 * can enqueue (index.ts). Each is a `runOnce` (or idempotent), so a second boot is a
 * no-op. Kept in one place so a test can run exactly the boot sequence.
 *
 * The July conversions from the pre-automation tables (legacyMigration.ts) are gone:
 * every install has run them, and their tables are retired below. Their `runOnce` ids
 * stay in the ledger.
 */
export function runBootMigrations(): LegacyCleanupReport {
  // Alerts, Media and TTS on first run (once per database), before anything can enqueue,
  // then (once) every existing Action into its default queue.
  migrateActionsIntoQueues();
  // The retired master media mute: if it was on at upgrade, Media starts paused (once).
  // After the queues exist, before anything can enqueue.
  migrateMediaMuteIntoPause();
  // The tablet's sound and clip pads become Manual buttons running a no-queue play Action
  // (once). After the queues and every migration that makes Actions, so nothing later
  // moves a pad into the Media queue: pads still play while Media is paused.
  migratePadsIntoManualTriggers();
  // A new sub's banner said "for 1 months!": "{months} months" becomes {monthsText} (once).
  migrateMonthsWording();
  // Last: drop the retired tables and columns the migrations above read, where they are
  // empty and their migration has run; keep and log any that are not (legacySchema.ts).
  return retireLegacySchema(db);
}
