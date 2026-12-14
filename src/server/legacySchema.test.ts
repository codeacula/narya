import { Database } from 'bun:sqlite';
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  createLegacyTables,
  LEGACY_COLUMN_DDL,
  LEGACY_LEDGER_IDS,
  LEGACY_TABLES,
  type LegacyTable,
} from './__fixtures__/legacySchema';
import { LAST_COMMIT_WITH_LEGACY_CONVERSIONS, RETIRED_COLUMNS, RETIRED_TABLE_GROUPS, retireLegacySchema } from './legacySchema';

/**
 * C7: the pre-automation tables and columns are retired. A fresh install never creates
 * them; an upgraded database loses each one that is empty and whose converting
 * migration has run; one that still has rows, or whose migration is missing, is kept and
 * logged. Never a non-empty table.
 */

const NOW = '2026-12-14T18:00:00.000Z';

type Logged = { level: 'info' | 'warn'; text: string };

function spyLog(): { log: Pick<Console, 'info' | 'warn'>; lines: Logged[] } {
  const lines: Logged[] = [];
  return {
    lines,
    log: {
      info: (...args: unknown[]) => { lines.push({ level: 'info', text: args.map(String).join(' ') }); },
      warn: (...args: unknown[]) => { lines.push({ level: 'warn', text: args.map(String).join(' ') }); },
    },
  };
}

/** An install that ran every migration before C7: the old tables (empty), old columns, full ledger. */
function upgradedDatabase(ledger: readonly string[] = LEGACY_LEDGER_IDS): Database {
  const database = new Database(':memory:');
  database.exec('pragma foreign_keys = ON');
  database.exec(`create table viewer_reward_categories (
    id text primary key, name text not null unique, enabled integer not null default 1,
    created_at text not null, updated_at text not null
  )`);
  createLegacyTables(database);
  database.exec(LEGACY_COLUMN_DDL.actions);
  database.exec(LEGACY_COLUMN_DDL.tts_settings);
  database.exec('create table schema_migrations (id text primary key, applied_at text not null)');
  const record = database.prepare('insert into schema_migrations (id, applied_at) values (?, ?)');
  for (const id of ledger) record.run(id, NOW);
  // Live rows in the tables that keep going, which must survive untouched.
  database.prepare('insert into actions (id, name, description, enabled, created_at, updated_at, quick_disable, queue_id) values (?, ?, ?, 1, ?, ?, ?, ?)')
    .run('act-1', 'Play: Dinosaur', 'a pad', NOW, NOW, 1, 'media');
  database.prepare("insert into tts_settings (id, enabled, voice_id, speed, voice_profile_id, volume, updated_at, engine, kokoro_voice) values (1, 1, 'old-eleven', 1.25, 'ukFemale', 0.6, ?, 'kokoro', 'am_adam')")
    .run(NOW);
  return database;
}

function tableNames(database: Database): string[] {
  return (database.prepare("select name from sqlite_master where type = 'table' order by name").all() as Array<{ name: string }>)
    .map(row => row.name);
}

function columns(database: Database, table: string): string[] {
  return (database.prepare(`pragma table_info("${table}")`).all() as Array<{ name: string }>).map(row => row.name);
}

describe('retireLegacySchema on an upgraded database', () => {
  test('every retired table covers exactly the legacy tables the old db.ts created', () => {
    const retired = RETIRED_TABLE_GROUPS.flatMap(group => group.tables).sort();
    expect(retired).toEqual([...LEGACY_TABLES].sort());
    expect(RETIRED_COLUMNS.map(column => `${column.table}.${column.column}`)).toEqual(['actions.quick_disable', 'tts_settings.voice_id']);
  });

  test('empty legacy tables are dropped, and the retired columns with them; live rows are untouched', () => {
    const database = upgradedDatabase();
    const { log, lines } = spyLog();

    const report = retireLegacySchema(database, log);

    const remaining = tableNames(database);
    for (const table of LEGACY_TABLES) expect(remaining).not.toContain(table);
    expect(remaining).toEqual(['actions', 'schema_migrations', 'tts_settings', 'viewer_reward_categories']);
    expect(report.kept).toEqual([]);
    expect([...report.dropped].sort()).toEqual([...LEGACY_TABLES, 'actions.quick_disable', 'tts_settings.voice_id'].sort());
    expect(columns(database, 'actions')).not.toContain('quick_disable');
    expect(columns(database, 'tts_settings')).not.toContain('voice_id');
    expect(database.prepare('select id, name, queue_id as queueId from actions').all())
      .toEqual([{ id: 'act-1', name: 'Play: Dinosaur', queueId: 'media' }]);
    expect(database.prepare('select enabled, speed, voice_profile_id as voiceProfileId, volume, engine, kokoro_voice as kokoroVoice from tts_settings').get())
      .toEqual({ enabled: 1, speed: 1.25, voiceProfileId: 'ukFemale', volume: 0.6, engine: 'kokoro', kokoroVoice: 'am_adam' });
    // The ledger keeps every id: nothing that already ran runs again.
    expect((database.prepare('select count(*) as n from schema_migrations').get() as { n: number }).n).toBe(LEGACY_LEDGER_IDS.length);
    // Each drop is logged once, as info; nothing to warn about.
    expect(lines.filter(line => line.level === 'warn')).toEqual([]);
    expect(lines.filter(line => line.text.startsWith('Database: dropped the retired table '))).toHaveLength(LEGACY_TABLES.length);
    expect(lines.some(line => line.text.startsWith('Database: dropped the retired column actions.quick_disable'))).toBe(true);
  });

  test('a second run finds nothing to do and logs nothing', () => {
    const database = upgradedDatabase();
    retireLegacySchema(database, spyLog().log);
    const { log, lines } = spyLog();
    expect(retireLegacySchema(database, log)).toEqual({ dropped: [], kept: [] });
    expect(lines).toEqual([]);
  });

  test('a legacy table that still has rows is kept, with a warning; the others still go', () => {
    const database = upgradedDatabase();
    database.prepare('insert into reward_media (reward_id, kind, src, volume, updated_at) values (?, ?, ?, ?, ?)')
      .run('reward-1', 'video', '/clips/dinosaur.mp4', 1, NOW);
    const { log, lines } = spyLog();

    const report = retireLegacySchema(database, log);

    expect(tableNames(database)).toContain('reward_media');
    expect(database.prepare('select reward_id as rewardId, src from reward_media').all())
      .toEqual([{ rewardId: 'reward-1', src: '/clips/dinosaur.mp4' }]);
    expect(report.kept.map(entry => entry.name)).toEqual(['reward_media']);
    const warnings = lines.filter(line => line.level === 'warn');
    expect(warnings).toHaveLength(1);
    expect(warnings[0]!.text).toContain('kept the retired table reward_media');
    expect(warnings[0]!.text).toContain('1 row(s)');
    // Everything else still went.
    for (const table of LEGACY_TABLES.filter(name => name !== 'reward_media')) expect(tableNames(database)).not.toContain(table);

    // Once the operator empties it, the next boot drops it.
    database.exec('delete from reward_media');
    const again = retireLegacySchema(database, spyLog().log);
    expect(again.dropped).toEqual(['reward_media']);
    expect(tableNames(database)).not.toContain('reward_media');
  });

  test('a table whose converting migration never ran here is kept, even when empty, and the log says how to convert it', () => {
    const database = upgradedDatabase(LEGACY_LEDGER_IDS.filter(id => id !== '2026-07-actions-from-alerts'));
    const { log, lines } = spyLog();

    const report = retireLegacySchema(database, log);

    expect(tableNames(database)).toContain('alert_settings');
    expect(report.kept.map(entry => entry.name)).toEqual(['alert_settings']);
    const warning = lines.find(line => line.level === 'warn')!;
    expect(warning.text).toContain('alert_settings');
    expect(warning.text).toContain('2026-07-actions-from-alerts');
    expect(warning.text).toContain(LAST_COMMIT_WITH_LEGACY_CONVERSIONS);
    // reward_media's own ids are all there, so it still goes.
    expect(tableNames(database)).not.toContain('reward_media');
  });

  test('chat-command tables go together or not at all: a row in the parent keeps the empty child too', () => {
    const database = upgradedDatabase();
    database.prepare('insert into chatbot_commands (id, trigger, enabled, created_at, updated_at) values (?, ?, 1, ?, ?)')
      .run('cmd-1', '!lurk', NOW, NOW);

    const report = retireLegacySchema(database, spyLog().log);

    expect(tableNames(database)).toContain('chatbot_commands');
    expect(tableNames(database)).toContain('chatbot_command_actions');
    expect(report.kept.map(entry => entry.name).sort()).toEqual(['chatbot_command_actions', 'chatbot_commands']);
  });

  test('a reward group still linked to a stream category keeps its link table', () => {
    const database = upgradedDatabase();
    database.prepare('insert into viewer_reward_categories (id, name, enabled, created_at, updated_at) values (?, ?, 1, ?, ?)')
      .run('grp-1', 'Zomboid rewards', NOW, NOW);
    database.prepare('insert into viewer_reward_category_games (category_id, game_id, game_name, created_at) values (?, ?, ?, ?)')
      .run('grp-1', '108600', 'Project Zomboid', NOW);

    const report = retireLegacySchema(database, spyLog().log);

    expect(report.kept.map(entry => entry.name)).toEqual(['viewer_reward_category_games']);
    expect((database.prepare('select count(*) as n from viewer_reward_category_games').get() as { n: number }).n).toBe(1);
  });

  test('actions.quick_disable stays until the Media-queue mapping has run', () => {
    const database = upgradedDatabase(LEGACY_LEDGER_IDS.filter(id => id !== '2026-12-actions-into-playback-queues'));
    const { log, lines } = spyLog();

    const report = retireLegacySchema(database, log);

    expect(columns(database, 'actions')).toContain('quick_disable');
    expect(report.kept).toEqual([{ name: 'actions.quick_disable', reason: expect.stringContaining('2026-12-actions-into-playback-queues') }]);
    expect(lines.some(line => line.level === 'warn' && line.text.includes('actions.quick_disable'))).toBe(true);
    // voice_id has no migration to wait for.
    expect(columns(database, 'tts_settings')).not.toContain('voice_id');
  });

  test('a database with no migration ledger keeps every table a migration feeds, and drops only stream_goals', () => {
    const database = upgradedDatabase();
    database.exec('drop table schema_migrations');

    const report = retireLegacySchema(database, spyLog().log);

    expect(report.dropped).toEqual(['stream_goals', 'tts_settings.voice_id']);
    for (const table of LEGACY_TABLES.filter(name => name !== 'stream_goals')) expect(tableNames(database)).toContain(table);
    expect(columns(database, 'actions')).toContain('quick_disable');
  });

  test('a database without any of them (a fresh install) is left alone', () => {
    const database = new Database(':memory:');
    database.exec('create table actions (id text primary key, queue_id text)');
    const { log, lines } = spyLog();
    expect(retireLegacySchema(database, log)).toEqual({ dropped: [], kept: [] });
    expect(lines).toEqual([]);
  });
});

/**
 * The real boot sequence (bootMigrations.ts) on a scratch database file, in a child
 * process: db.ts opens its database at import, so only a fresh process can show what a
 * fresh install creates. NODE_ENV=test and an explicit STREAMER_TOOLS_DB keep it off the
 * operator's data (and bootProbe.ts refuses to run otherwise).
 */
type ProbeResult = {
  report: { dropped: string[]; kept: Array<{ name: string; reason: string }> };
  tables: string[];
  actionsColumns: string[];
  ttsColumns: string[];
  ledger: string[];
  stdout: string;
  stderr: string;
};

const scratchDir = mkdtempSync(path.join(tmpdir(), 'narya-legacy-schema-'));
afterAll(() => rmSync(scratchDir, { recursive: true, force: true }));

function bootProbe(dbFile: string): ProbeResult {
  const probe = path.join(import.meta.dir, '__fixtures__', 'bootProbe.ts');
  const result = Bun.spawnSync([process.execPath, probe], {
    env: {
      ...process.env,
      NODE_ENV: 'test',
      STREAMER_TOOLS_DB: dbFile,
      STREAMER_TOOLS_MEDIA_ROOT: path.join(import.meta.dir, '__fixtures__', 'media'),
    },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const stdout = result.stdout.toString();
  const stderr = result.stderr.toString();
  if (result.exitCode !== 0) throw new Error(`bootProbe exited ${result.exitCode}: ${stderr}`);
  const line = stdout.split('\n').find(entry => entry.startsWith('BOOT_PROBE '));
  if (!line) throw new Error(`bootProbe printed no result: ${stdout} ${stderr}`);
  return { ...(JSON.parse(line.slice('BOOT_PROBE '.length)) as Omit<ProbeResult, 'stdout' | 'stderr'>), stdout, stderr };
}

describe('the boot sequence', () => {
  test('a fresh install never creates the retired tables or columns', () => {
    const fresh = bootProbe(path.join(scratchDir, 'fresh.sqlite'));
    for (const table of LEGACY_TABLES) expect(fresh.tables).not.toContain(table);
    expect(fresh.actionsColumns).not.toContain('quick_disable');
    expect(fresh.ttsColumns).not.toContain('voice_id');
    expect(fresh.report).toEqual({ dropped: [], kept: [] });
    // The tables that stay are there.
    for (const table of ['actions', 'media_assets', 'automation_triggers', 'queues', 'sub_merge_state', 'reward_provenance', 'viewer_reward_categories']) {
      expect(fresh.tables).toContain(table);
    }
  }, 30_000);

  test('an upgraded database loses its empty legacy tables on boot, keeps a non-empty one, and stays that way', () => {
    const file = path.join(scratchDir, 'upgraded.sqlite');
    bootProbe(file); // today's schema

    // Make it the database an install had before C7: the old tables (one with a row),
    // the old columns, and the July ledger ids that only old code recorded.
    const old = new Database(file);
    createLegacyTables(old, LEGACY_TABLES as LegacyTable[]);
    old.exec("alter table actions add column quick_disable integer not null default 0");
    old.exec("alter table tts_settings add column voice_id text not null default 'nPczCjzI2devNBz1zQrb'");
    const record = old.prepare('insert or ignore into schema_migrations (id, applied_at) values (?, ?)');
    for (const id of LEGACY_LEDGER_IDS) record.run(id, NOW);
    old.prepare('insert into viewer_reward_categories (id, name, enabled, created_at, updated_at) values (?, ?, 1, ?, ?)')
      .run('grp-1', 'Zomboid rewards', NOW, NOW);
    old.prepare('insert into viewer_reward_category_games (category_id, game_id, game_name, created_at) values (?, ?, ?, ?)')
      .run('grp-1', '108600', 'Project Zomboid', NOW);
    old.prepare("insert into actions (id, name, description, enabled, queue_id, created_at, updated_at, quick_disable) values ('act-1', 'Old media command', '', 1, 'media', ?, ?, 1)")
      .run(NOW, NOW);
    old.close();

    const upgraded = bootProbe(file);
    const expectedDropped = LEGACY_TABLES.filter(table => table !== 'viewer_reward_category_games');
    for (const table of expectedDropped) expect(upgraded.tables).not.toContain(table);
    expect(upgraded.tables).toContain('viewer_reward_category_games');
    expect([...upgraded.report.dropped].sort()).toEqual([...expectedDropped, 'actions.quick_disable', 'tts_settings.voice_id'].sort());
    expect(upgraded.report.kept.map(entry => entry.name)).toEqual(['viewer_reward_category_games']);
    expect(upgraded.actionsColumns).not.toContain('quick_disable');
    expect(upgraded.ttsColumns).not.toContain('voice_id');
    // The boot log says what it did, and why it kept the one table.
    expect(upgraded.stdout).toContain('Database: dropped the retired table reward_media');
    expect(upgraded.stderr).toContain('Database: kept the retired table viewer_reward_category_games: it still has 1 row(s)');
    for (const id of LEGACY_LEDGER_IDS) expect(upgraded.ledger).toContain(id);

    const check = new Database(file, { readonly: true });
    expect(check.prepare('select id, name, queue_id as queueId from actions where id = ?').get('act-1'))
      .toEqual({ id: 'act-1', name: 'Old media command', queueId: 'media' });
    expect(check.prepare('select name from viewer_reward_categories').all()).toEqual([{ name: 'Zomboid rewards' }]);
    check.close();

    // The next boot changes nothing, and still says why the link table is there.
    const again = bootProbe(file);
    expect(again.tables).toEqual(upgraded.tables);
    expect(again.report).toEqual({ dropped: [], kept: upgraded.report.kept });
    expect(again.stderr).toContain('kept the retired table viewer_reward_category_games');
  }, 60_000);
});
