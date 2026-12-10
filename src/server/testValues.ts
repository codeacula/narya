import type express from 'express';
import type { TestValuesResponse } from '../shared/api';
import {
  BUILT_IN_TEST_VALUES,
  isTestValueKey,
  MAX_TEST_NUMBER,
  MAX_TEST_VALUE_LENGTH,
  NUMERIC_TEST_VALUE_KEYS,
  resolveTestValues,
  TEST_VALUE_KEYS,
  TEST_VALUE_LABELS,
  type TestValueKey,
  type TestValueOverrides,
  type TestValues,
} from '../shared/testRun';
import { db } from './db';
import { handle, HttpRouteError } from './http';

/**
 * The operator's overrides for the placeholders a Settings test run fills in. Only
 * changed keys are stored; a blank value deletes the row, which puts the built-in
 * (src/shared/testRun.ts) back. Operator-only like the rest of /api/automation — an
 * overlay token never reads or writes these.
 */

const selectAll = db.prepare('select key, value from automation_test_values');
const upsert = db.prepare(`
  insert into automation_test_values (key, value) values (?, ?)
  on conflict(key) do update set value = excluded.value
`);
const remove = db.prepare('delete from automation_test_values where key = ?');

export function getTestValueOverrides(): TestValueOverrides {
  const overrides: TestValueOverrides = {};
  for (const row of selectAll.all() as Array<{ key: string; value: string }>) {
    // A key a later version retired is ignored rather than failing the read.
    if (isTestValueKey(row.key) && row.value.trim()) overrides[row.key] = row.value;
  }
  return overrides;
}

/** Built-ins with the stored overrides on top: what a test run actually uses. */
export function getResolvedTestValues(): TestValues {
  return resolveTestValues(getTestValueOverrides());
}

function validateValue(key: TestValueKey, raw: unknown): string {
  if (raw === null || raw === undefined) return '';
  if (typeof raw !== 'string' && typeof raw !== 'number') {
    throw new HttpRouteError(400, `${TEST_VALUE_LABELS[key].label} must be text.`);
  }
  const value = String(raw).trim();
  if (value.length > MAX_TEST_VALUE_LENGTH) {
    throw new HttpRouteError(400, `${TEST_VALUE_LABELS[key].label} is longer than ${MAX_TEST_VALUE_LENGTH} characters.`);
  }
  if (value && NUMERIC_TEST_VALUE_KEYS.has(key)) {
    const number = Number(value);
    if (!/^\d+$/.test(value) || number > MAX_TEST_NUMBER) {
      throw new HttpRouteError(400, `${TEST_VALUE_LABELS[key].label} must be a whole number from 0 to ${MAX_TEST_NUMBER}.`);
    }
  }
  return value;
}

/**
 * Replaces the stored overrides with `body` (a key → value map). Keys absent from
 * the body or sent blank fall back to the built-in. All-or-nothing: one bad value
 * rejects the whole save, so a half-applied form never lands.
 */
export function saveTestValueOverrides(body: unknown): TestValueOverrides {
  const input = (body && typeof body === 'object' && !Array.isArray(body) ? body : {}) as Record<string, unknown>;
  const source = (input.overrides && typeof input.overrides === 'object' ? input.overrides : input) as Record<string, unknown>;

  for (const key of Object.keys(source)) {
    if (!isTestValueKey(key)) throw new HttpRouteError(400, `Unknown test value "${key}".`);
  }

  const next = new Map<TestValueKey, string>();
  for (const key of TEST_VALUE_KEYS) {
    const value = validateValue(key, source[key]);
    // Typing the built-in back in is the same as clearing it.
    if (value && value !== BUILT_IN_TEST_VALUES[key]) next.set(key, value);
  }

  db.transaction(() => {
    for (const key of TEST_VALUE_KEYS) {
      const value = next.get(key);
      if (value === undefined) remove.run(key);
      else upsert.run(key, value);
    }
  })();

  return getTestValueOverrides();
}

function response(): TestValuesResponse {
  return { overrides: getTestValueOverrides(), builtIns: { ...BUILT_IN_TEST_VALUES } };
}

/** Operator-only: requireDashboardToken gates /api, and none of this is on the overlay allowlist. */
export function registerTestValueRoutes(app: express.Express) {
  app.get('/api/automation/test-values', (_request, res) => {
    res.json(response());
  });

  app.put('/api/automation/test-values', handle((request, res) => {
    saveTestValueOverrides(request.body);
    res.json(response());
  }));
}
