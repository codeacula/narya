import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import type { ManualTriggerConfig, MediaKind, PlayMediaPayload } from '../shared/api';
import { createLegacyTables } from './__fixtures__/legacySchema';
import { db } from './db';
import { findMediaFile } from './media';
import {
  convertPadsIntoManualTriggers,
  logPadMigration,
  migratePadsIntoManualTriggers,
  PADS_INTO_TRIGGERS_MIGRATION,
  type PadMigrationReport,
} from './padMigration';

/**
 * The pad tables become Manual buttons, once. These run against the shared in-memory
 * database with the fixture media (src/server/__fixtures__/media), and put back what they
 * touched: other files count triggers and Actions.
 */

const SOUND_VOLUME = 0.35;
const NOW = '2026-12-14T17:00:00.000Z';

type PadRow = { kind: 'manual'; name: string; config: ManualTriggerConfig; actionId: string; queueId: string | null; payload: PlayMediaPayload };

function clean(): void {
  db.exec(`
    delete from automation_runs;
    delete from automation_trigger_actions;
    delete from automation_triggers;
    delete from action_steps;
    delete from actions;
    delete from media_assets;
    delete from sound_buttons;
    delete from clip_buttons;
  `);
  db.exec(`delete from schema_migrations where id = '${PADS_INTO_TRIGGERS_MIGRATION}'`);
}

function insertAsset(id: string, src: string, kind: MediaKind, volume: number, extra: { maxDurationMs?: number | null; enabled?: boolean; updatedAt?: string } = {}): void {
  db.prepare(`
    insert into media_assets (id, label, kind, source_type, src, volume, max_duration_ms, enabled, created_at, updated_at)
    values (?, ?, ?, 'local', ?, ?, ?, ?, ?, ?)
  `).run(id, id, kind, src, volume, extra.maxDurationMs ?? null, extra.enabled === false ? 0 : 1, NOW, extra.updatedAt ?? NOW);
}

function insertPad(table: 'sound_buttons' | 'clip_buttons', id: string, label: string, filename: string): void {
  db.prepare(`insert into ${table} (id, label, filename) values (?, ?, ?)`).run(id, label, filename);
}

/**
 * The live install's shape: three sound pads and two clip pads. Some files already have
 * a library asset (at the 0.8 default, or with a play limit), some have none.
 */
function seedSamplePads(): void {
  insertAsset('asset-airhorn', '/sounds/airhorn.mp3', 'audio', 0.8);
  // Two assets wrap the dinosaur: the old pad played with the ENABLED one's 5 s limit.
  insertAsset('asset-dino', '/clips/dinosaur.mp4', 'video', 0.8, { maxDurationMs: 5000, updatedAt: '2026-12-01T00:00:00.000Z' });
  insertAsset('asset-dino-off', '/clips/dinosaur.mp4', 'video', 0.8, { maxDurationMs: 9000, enabled: false, updatedAt: '2026-12-10T00:00:00.000Z' });
  insertAsset('asset-gg', '/clips/celebration.webm', 'video', 1);
  insertPad('sound_buttons', 'quack-1', 'Quack 1', '/sounds/quacks/quack-1.mp3');
  insertPad('sound_buttons', 'quack-2', 'quack 2', '/sounds/quacks/quack-2.mp3');
  insertPad('sound_buttons', 'horn', 'Airhorn', '/sounds/airhorn.mp3');
  insertPad('clip_buttons', 'dino', 'Dinosaur', '/clips/dinosaur.mp4');
  insertPad('clip_buttons', 'gg', 'GG', '/clips/celebration.webm');
}

function pads(): PadRow[] {
  const rows = db.prepare(`
    select t.kind, t.name, t.config_json as configJson, a.id as actionId, a.queue_id as queueId, s.payload_json as payloadJson
    from automation_triggers t
    join automation_trigger_actions ta on ta.trigger_id = t.id
    join actions a on a.id = ta.action_id
    join action_steps s on s.action_id = a.id
    where t.kind = 'manual'
  `).all() as Array<{ kind: 'manual'; name: string; configJson: string; actionId: string; queueId: string | null; payloadJson: string }>;
  return rows
    .map(row => ({ kind: row.kind, name: row.name, config: JSON.parse(row.configJson) as ManualTriggerConfig, actionId: row.actionId, queueId: row.queueId, payload: JSON.parse(row.payloadJson) as PlayMediaPayload }))
    .sort((a, b) => (a.config.position ?? 0) - (b.config.position ?? 0));
}

function asset(id: string): { volume: number; maxDurationMs: number | null; kind: string; src: string } {
  return db.prepare('select volume, max_duration_ms as maxDurationMs, kind, src from media_assets where id = ?').get(id) as never;
}

/** What a pad really plays at: the step's volume if it has one, else its asset's. */
function playsAt(pad: PadRow): number {
  return pad.payload.volume ?? asset(pad.payload.assetIds[0]!).volume;
}

function count(sql: string): number {
  return (db.prepare(sql).get() as { n: number }).n;
}

// The pad tables as an install from before C6 has them. A fresh install never creates
// them (C7); the migration reads them only where they are left over.
beforeAll(() => createLegacyTables(db, ['sound_buttons', 'clip_buttons']));
beforeEach(clean);
afterEach(clean);
afterAll(() => {
  db.exec('drop table if exists sound_buttons');
  db.exec('drop table if exists clip_buttons');
});

describe('the pad tables become Manual buttons', () => {
  test('all five sample pads map, in the tablet\'s order, at the volume they played at', () => {
    seedSamplePads();
    const report = migratePadsIntoManualTriggers(db, { soundVolume: SOUND_VOLUME, now: NOW })!;

    expect(report.unmapped).toEqual([]);
    expect(report.migrated.map(pad => pad.label)).toEqual(['Airhorn', 'Quack 1', 'quack 2', 'Dinosaur', 'GG']);

    const made = pads();
    // Sounds first, then clips, each by label ignoring case: the old lists' order.
    expect(made.map(pad => [pad.name, pad.config])).toEqual([
      ['Airhorn', { label: 'Airhorn', position: 0 }],
      ['Quack 1', { label: 'Quack 1', position: 1 }],
      ['quack 2', { label: 'quack 2', position: 2 }],
      ['Dinosaur', { label: 'Dinosaur', position: 3 }],
      ['GG', { label: 'GG', position: 4 }],
    ]);
    // Sound pads played at the global sound volume, clip pads at 1: never the 0.8 default.
    expect(made.map(playsAt)).toEqual([SOUND_VOLUME, SOUND_VOLUME, SOUND_VOLUME, 1, 1]);
    // Code's rule: pads play at once, even while Media is paused.
    expect(made.every(pad => pad.queueId === null)).toBe(true);
    expect(made.every(pad => pad.payload.selection === 'first' && pad.payload.assetIds.length === 1)).toBe(true);
  });

  test('an existing asset is reused (the step carries the pad\'s volume); a file with none gets one at that volume', () => {
    seedSamplePads();
    migratePadsIntoManualTriggers(db, { soundVolume: SOUND_VOLUME, now: NOW });
    const [airhorn, quack1, quack2, dino, gg] = pads();

    expect(airhorn!.payload).toEqual({ assetIds: ['asset-airhorn'], selection: 'first', volume: SOUND_VOLUME });
    expect(asset('asset-airhorn').volume).toBe(0.8); // the library entry is not rewritten
    // The asset's own volume already matches: no override needed.
    expect(gg!.payload).toEqual({ assetIds: ['asset-gg'], selection: 'first' });

    for (const quack of [quack1!, quack2!]) {
      expect(quack.payload.volume).toBeUndefined();
      expect(asset(quack.payload.assetIds[0]!)).toMatchObject({ volume: SOUND_VOLUME, kind: 'audio', maxDurationMs: null });
    }
    expect(asset(quack1!.payload.assetIds[0]!).src).toBe('/sounds/quacks/quack-1.mp3');
    expect(count('select count(*) as n from media_assets')).toBe(6);

    // The dinosaur keeps the 5 s limit it played with: the enabled asset, not the newer disabled one.
    expect(dino!.payload).toEqual({ assetIds: ['asset-dino'], selection: 'first', volume: 1 });
    expect(asset('asset-dino').maxDurationMs).toBe(5000);
  });

  test('converted rows leave the old tables; nothing else is touched', () => {
    seedSamplePads();
    migratePadsIntoManualTriggers(db, { soundVolume: SOUND_VOLUME, now: NOW });
    expect(count('select count(*) as n from sound_buttons')).toBe(0);
    expect(count('select count(*) as n from clip_buttons')).toBe(0);
    expect(count("select count(*) as n from automation_triggers where kind <> 'manual'")).toBe(0);
    // Each pad has its own Action, named for it.
    expect(db.prepare('select name from actions order by name').all()).toEqual([
      { name: 'Play: Airhorn' }, { name: 'Play: Dinosaur' }, { name: 'Play: GG' }, { name: 'Play: Quack 1' }, { name: 'Play: quack 2' },
    ]);
  });

  test('runs once: a second boot changes nothing, even with a pad row back in the table', () => {
    seedSamplePads();
    const first = migratePadsIntoManualTriggers(db, { soundVolume: SOUND_VOLUME, now: NOW });
    expect(first?.migrated).toHaveLength(5);
    const before = pads();

    insertPad('clip_buttons', 'late', 'Late', '/clips/dinosaur.mp4');
    expect(migratePadsIntoManualTriggers(db, { soundVolume: SOUND_VOLUME, now: NOW })).toBeNull();
    expect(pads()).toEqual(before);
    expect(count('select count(*) as n from actions')).toBe(5);
    expect(count('select count(*) as n from media_assets')).toBe(6);
  });

  test('a button already on the grid keeps its place: the pads come after it', () => {
    db.prepare(`
      insert into actions (id, name, description, enabled, queue_id, created_at, updated_at) values ('hype', 'Hype', '', 1, null, ?, ?)
    `).run(NOW, NOW);
    db.prepare(`
      insert into automation_triggers (id, kind, name, action_id, module_id, enabled, config_json, conditions_json, global_cooldown_ms, user_cooldown_ms, show_in_commands, created_at, updated_at)
      values ('hype-button', 'manual', 'Hype', 'hype', null, 1, '{"label":"Hype","position":7}', '[]', 0, 0, 1, ?, ?)
    `).run(NOW, NOW);
    insertPad('sound_buttons', 'horn', 'Airhorn', '/sounds/airhorn.mp3');
    const report = migratePadsIntoManualTriggers(db, { soundVolume: SOUND_VOLUME, now: NOW })!;
    expect(report.migrated.map(pad => pad.position)).toEqual([8]);
  });
});

describe('a pad it cannot map is reported and kept, never dropped silently', () => {
  test('a missing file with no asset, and a src that is no path or URL, are reported and stay in their table', () => {
    insertPad('sound_buttons', 'gone', 'Gone', '/sounds/not-there.mp3');
    insertPad('sound_buttons', 'junk', 'Junk', 'quack.mp3');
    insertPad('clip_buttons', 'dino', 'Dinosaur', '/clips/dinosaur.mp4');

    const report = migratePadsIntoManualTriggers(db, { soundVolume: SOUND_VOLUME, now: NOW })!;
    expect(report.migrated.map(pad => pad.label)).toEqual(['Dinosaur']);
    expect(report.unmapped.map(pad => [pad.table, pad.id, pad.src])).toEqual([
      ['sound_buttons', 'gone', '/sounds/not-there.mp3'],
      ['sound_buttons', 'junk', 'quack.mp3'],
    ]);
    expect(report.unmapped[0]!.reason).toContain('not under public/clips or public/sounds');
    expect(report.unmapped[1]!.reason).toContain('neither a /path nor an http(s) URL');
    expect(db.prepare('select id from sound_buttons order by id').all()).toEqual([{ id: 'gone' }, { id: 'junk' }]);
    expect(count('select count(*) as n from clip_buttons')).toBe(0);
    // The mapped pad still lands at the first place: the skipped ones take none.
    expect(pads().map(pad => pad.config)).toEqual([{ label: 'Dinosaur', position: 0 }]);
  });

  test('the report reaches the log: a line per pad, and a warning for each one that needs a look', () => {
    insertPad('sound_buttons', 'gone', 'Gone', '/sounds/not-there.mp3');
    insertPad('clip_buttons', 'dino', 'Dinosaur', '/clips/dinosaur.mp4');
    insertAsset('asset-dino', '/clips/dinosaur.mp4', 'video', 1, { enabled: false });
    const report = convertPadsIntoManualTriggers(db, { soundVolume: SOUND_VOLUME, now: NOW });
    const info: string[] = [];
    const warn: string[] = [];
    logPadMigration(report, { info: (line: string) => info.push(line), warn: (line: string) => warn.push(line) });
    expect(info[0]).toBe('Pads: 1 sound/clip pad(s) are now quick-action buttons (Manual triggers, no queue).');
    expect(info[1]).toContain('clip "Dinosaur" (/clips/dinosaur.mp4)');
    // Mapped onto a disabled asset: it will not play, and the log says why.
    expect(report.migrated[0]!.warning).toContain('disabled');
    expect(warn).toEqual([
      'Pads: "Dinosaur" was moved, but its media asset is disabled, so it plays nothing until you enable it.',
      'Pads: could not move the sound pad "Gone" (/sounds/not-there.mp3): the file is not under public/clips or public/sounds, and no media asset has that src. It is left in sound_buttons; make it again with New pad.',
    ]);
  });

  test('a remote URL becomes a remote asset, its kind from the path', () => {
    insertPad('sound_buttons', 'web', 'Web horn', 'https://example.test/horn.ogg');
    const report: PadMigrationReport = convertPadsIntoManualTriggers(db, { soundVolume: SOUND_VOLUME, now: NOW });
    expect(report.unmapped).toEqual([]);
    const made = db.prepare("select kind, source_type as sourceType, volume from media_assets where src = 'https://example.test/horn.ogg'").get();
    expect(made).toEqual({ kind: 'audio', sourceType: 'remote', volume: SOUND_VOLUME });
  });

  test('the fixture files the sample uses are really there (so "maps" is not luck)', () => {
    for (const src of ['/sounds/quacks/quack-1.mp3', '/sounds/quacks/quack-2.mp3', '/sounds/airhorn.mp3', '/clips/dinosaur.mp4', '/clips/celebration.webm']) {
      expect(findMediaFile(src)).not.toBeNull();
    }
    expect(findMediaFile('/sounds/not-there.mp3')).toBeNull();
  });
});
