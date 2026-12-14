import type { Database } from 'bun:sqlite';

/**
 * The retired tables exactly as db.ts created them before C7 (2026-12, commit 4a8a5a8),
 * for tests that need an old database's shape: the pad migration still reads
 * sound_buttons/clip_buttons, and legacySchema.test.ts builds whole upgraded databases.
 * A fresh install never creates any of these (legacySchema.ts drops them from an old one).
 */
export const LEGACY_TABLE_DDL = {
  stream_goals: `create table if not exists stream_goals (
    id text primary key,
    label text not null,
    current integer not null,
    target integer not null
  )`,
  sound_buttons: `create table if not exists sound_buttons (
    id text primary key,
    label text not null,
    filename text not null
  )`,
  clip_buttons: `create table if not exists clip_buttons (
    id text primary key,
    label text not null,
    filename text not null
  )`,
  chatbot_commands: `create table if not exists chatbot_commands (
    id text primary key,
    trigger text not null unique,
    enabled integer not null default 1,
    created_at text not null,
    updated_at text not null
  )`,
  chatbot_command_actions: `create table if not exists chatbot_command_actions (
    id text primary key,
    command_id text not null,
    action_type text not null,
    payload_json text not null,
    enabled integer not null default 1,
    position integer not null default 0,
    created_at text not null,
    updated_at text not null,
    foreign key (command_id) references chatbot_commands(id) on delete cascade
  )`,
  viewer_reward_category_games: `create table if not exists viewer_reward_category_games (
    category_id text not null,
    game_id text not null,
    game_name text not null,
    created_at text not null,
    primary key (category_id, game_id),
    foreign key (category_id) references viewer_reward_categories(id) on delete cascade
  )`,
  tts_reward_enabled: `create table if not exists tts_reward_enabled (
    reward_id text primary key
  )`,
  reward_media: `create table if not exists reward_media (
    reward_id text primary key,
    kind text not null,
    src text not null,
    volume real not null default 0.8,
    updated_at text not null
  )`,
  alert_settings: `create table if not exists alert_settings (
    kind text primary key,
    enabled integer not null default 0,
    template text not null default '',
    duration_ms integer not null default 6000,
    sound_src text,
    sound_volume real,
    clip_src text,
    clip_volume real,
    updated_at text not null default ''
  )`,
  media_mute: `create table if not exists media_mute (
    id integer primary key check (id = 1),
    muted integer not null default 0
  )`,
} as const;

export type LegacyTable = keyof typeof LEGACY_TABLE_DDL;

export const LEGACY_TABLES = Object.keys(LEGACY_TABLE_DDL) as LegacyTable[];

/** The old shape of the two tables that also lose a column. */
export const LEGACY_COLUMN_DDL = {
  actions: `create table if not exists actions (
    id text primary key,
    name text not null unique,
    description text not null default '',
    enabled integer not null default 1,
    created_at text not null,
    updated_at text not null,
    quick_disable integer not null default 0,
    queue_id text
  )`,
  tts_settings: `create table if not exists tts_settings (
    id integer primary key,
    enabled integer not null default 0,
    voice_id text not null default 'nPczCjzI2devNBz1zQrb',
    speed real not null default 1.0,
    voice_profile_id text not null default 'usFemale',
    volume real not null default 0.8,
    updated_at text not null default '',
    engine text not null default 'tengwar',
    kokoro_voice text not null default 'af_heart'
  )`,
} as const;

/** The `runOnce` ids every install that ran the pre-C7 code has in its ledger. */
export const LEGACY_LEDGER_IDS = [
  '2026-07-media-assets-from-legacy',
  '2026-07-actions-from-chatbot-commands',
  '2026-07-actions-from-reward-bindings',
  '2026-07-actions-from-alerts',
  '2026-07-category-modules-from-reward-groups',
  '2026-07-quack-command-into-action',
  '2026-12-actions-into-playback-queues',
  '2026-12-media-mute-into-media-pause',
  '2026-12-pads-into-manual-triggers',
] as const;

export function createLegacyTables(database: Database, tables: readonly LegacyTable[] = LEGACY_TABLES): void {
  for (const table of tables) database.exec(LEGACY_TABLE_DDL[table]);
}
