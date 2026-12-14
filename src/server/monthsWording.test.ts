import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import { db } from './db';
import { MONTHS_TEXT_MIGRATION, migrateMonthsWording, rewriteMonthsWording } from './monthsWording';

/**
 * A new sub reaches its Action with months 1, so the operator's banner
 * "{actor} just subscribed at tier {tier} for {months} months!" read "for 1 months!".
 * Once, the boot rewrites "{months} months" to {monthsText}, which says "1 month".
 * Runs on the shared in-memory database and removes only its own rows.
 */

const NOW = '2026-12-14T18:00:00.000Z';
const ACTION_ID = 'months-wording-action';

function insertStep(id: string, type: string, payload: unknown, position: number): void {
  db.prepare(`
    insert into action_steps (id, action_id, step_type, payload_json, delay_ms, enabled, position, created_at, updated_at)
    values (?, ?, ?, ?, 0, 1, ?, ?, ?)
  `).run(id, ACTION_ID, type, JSON.stringify(payload), position, NOW, NOW);
}

function payloadOf(id: string): Record<string, unknown> {
  const row = db.prepare('select payload_json from action_steps where id = ?').get(id) as { payload_json: string };
  return JSON.parse(row.payload_json) as Record<string, unknown>;
}

function clean(): void {
  db.prepare('delete from action_steps where action_id = ?').run(ACTION_ID);
  db.prepare('delete from actions where id = ?').run(ACTION_ID);
  db.prepare('delete from schema_migrations where id = ?').run(MONTHS_TEXT_MIGRATION);
}

describe('rewriteMonthsWording', () => {
  test('"{months} months" becomes {monthsText}; everything else stays as typed', () => {
    expect(rewriteMonthsWording('{actor} just subscribed at tier {tier} for {months} months!'))
      .toBe('{actor} just subscribed at tier {tier} for {monthsText}!');
    expect(rewriteMonthsWording('{months} month streak')).toBe('{monthsText} streak');
    // Not followed by the word: the number alone is what the operator asked for.
    expect(rewriteMonthsWording('Month {months} of the sub')).toBe('Month {months} of the sub');
    expect(rewriteMonthsWording('{months} monthly')).toBe('{months} monthly');
  });
});

describe('migrateMonthsWording', () => {
  beforeEach(() => {
    clean();
    db.prepare('insert into actions (id, name, description, enabled, created_at, updated_at) values (?, ?, \'\', 1, ?, ?)')
      .run(ACTION_ID, 'Months wording test', NOW, NOW);
  });
  afterAll(clean);

  test('rewrites the sub banner once, leaves other steps alone, and a second boot changes nothing', () => {
    insertStep('mw-banner', 'show_text', { template: '{actor} just subscribed at tier {tier} for {months} months!', durationMs: 30000, style: 'banner' }, 0);
    insertStep('mw-media', 'play_media', { assetIds: ['a1'], selection: 'first' }, 1);
    insertStep('mw-chat', 'send_chat', { template: 'Thanks {actor}, month {months}!', sender: 'bot' }, 2);
    const logs: string[] = [];

    const changed = migrateMonthsWording(db, { info: line => logs.push(line) });

    expect(changed).toEqual(['Months wording test']);
    expect(payloadOf('mw-banner')).toEqual({ template: '{actor} just subscribed at tier {tier} for {monthsText}!', durationMs: 30000, style: 'banner' });
    expect(payloadOf('mw-media')).toEqual({ assetIds: ['a1'], selection: 'first' });
    expect(payloadOf('mw-chat')).toEqual({ template: 'Thanks {actor}, month {months}!', sender: 'bot' });
    expect(logs.join('\n')).toContain('Months wording test');

    // The operator puts it back by hand: the rewrite is once, never again.
    db.prepare('update action_steps set payload_json = ? where id = ?')
      .run(JSON.stringify({ template: 'for {months} months', durationMs: 1000, style: 'banner' }), 'mw-banner');
    expect(migrateMonthsWording(db, { info: () => undefined })).toBeNull();
    expect(payloadOf('mw-banner').template).toBe('for {months} months');
  });
});
