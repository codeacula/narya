/**
 * Boots the data-migration sequence (bootMigrations.ts) against the database named by
 * STREAMER_TOOLS_DB, then prints what the schema looks like and what the cleanup did as
 * one JSON line on stdout. Run only as a subprocess of legacySchema.test.ts, which
 * always sets STREAMER_TOOLS_DB to a scratch file and NODE_ENV=test, so this can never
 * open the operator's real database (db.ts resolves its path at import time).
 */
if (process.env.NODE_ENV !== 'test' || !process.env.STREAMER_TOOLS_DB || process.env.STREAMER_TOOLS_DB.includes('streamer-tools.sqlite')) {
  console.error('bootProbe: refusing to run outside a test-owned scratch database');
  process.exit(2);
}

export {};

const { db } = await import('../db');
const { runBootMigrations } = await import('../bootMigrations');

const report = runBootMigrations();
const tables = (db.prepare("select name from sqlite_master where type = 'table' order by name").all() as Array<{ name: string }>)
  .map(row => row.name);
const columns = (table: string) => (db.prepare(`pragma table_info("${table}")`).all() as Array<{ name: string }>).map(row => row.name);
const ledger = (db.prepare('select id from schema_migrations order by id').all() as Array<{ id: string }>).map(row => row.id);

console.log(`BOOT_PROBE ${JSON.stringify({
  report,
  tables,
  actionsColumns: columns('actions'),
  ttsColumns: columns('tts_settings'),
  ledger,
})}`);
db.close();
process.exit(0);
