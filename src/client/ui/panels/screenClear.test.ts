import { describe, expect, test } from 'bun:test';
import { screenClearDividerIndex, screenClearLabel } from './screenClear';

const CLEARED = '2026-12-10T20:42:00.000Z';
const row = (at?: string) => (at === undefined ? {} : { at });

describe('screenClearDividerIndex', () => {
  test('sits before the first message received after the clear', () => {
    const rows = [row('2026-12-10T20:40:00.000Z'), row('2026-12-10T20:41:00.000Z'), row('2026-12-10T20:43:00.000Z')];
    expect(screenClearDividerIndex(rows, CLEARED)).toBe(2);
  });

  // Cleared, and nobody has spoken since: the line goes under the last message, which
  // is how the operator sees that the overlays are empty right now.
  test('goes after the last row when nothing has arrived since', () => {
    const rows = [row('2026-12-10T20:40:00.000Z'), row('2026-12-10T20:41:00.000Z')];
    expect(screenClearDividerIndex(rows, CLEARED)).toBe(2);
  });

  test('a message in the same millisecond as the clear counts as cleared', () => {
    expect(screenClearDividerIndex([row('2026-12-10T20:41:00.000Z'), row(CLEARED)], CLEARED)).toBe(2);
  });

  test('nothing to mark: never cleared, unreadable, or older than every loaded row', () => {
    const rows = [row('2026-12-10T20:43:00.000Z')];
    expect(screenClearDividerIndex(rows, null)).toBe(-1);
    expect(screenClearDividerIndex(rows, 'not a time')).toBe(-1);
    expect(screenClearDividerIndex(rows, CLEARED)).toBe(-1);
    expect(screenClearDividerIndex([], CLEARED)).toBe(-1);
  });

  test('a row without a timestamp is never read as after the clear', () => {
    expect(screenClearDividerIndex([row('2026-12-10T20:41:00.000Z'), row(), row('2026-12-10T20:44:00.000Z')], CLEARED)).toBe(2);
  });
});

test('the label reads as a clock time', () => {
  expect(screenClearLabel(CLEARED, 'en-US')).toMatch(/^Screen chat cleared \d{1,2}:42\s?[AP]M$/);
});
