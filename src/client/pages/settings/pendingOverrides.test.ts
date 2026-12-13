import { expect, test } from 'bun:test';
import { pendingOverrideRows, removePendingOverride, upsertPendingOverride } from './pendingOverrides';

const sorlus = { login: 'sorlus', actionId: 'lurk-sorlus', enabled: true, note: '' };

test('adding, then changing, keeps one override per login', () => {
  let pending = upsertPendingOverride([], sorlus);
  pending = upsertPendingOverride(pending, { login: 'someone', actionId: 'a', enabled: true, note: '' });
  pending = upsertPendingOverride(pending, { ...sorlus, enabled: false });
  expect(pending.map(o => `${o.login}:${o.enabled}`)).toEqual(['sorlus:false', 'someone:true']);
});

test('rows get an id the section can hand back to remove', () => {
  const pending = upsertPendingOverride([], sorlus);
  const [row] = pendingOverrideRows(pending);
  expect(row!.login).toBe('sorlus');
  expect(removePendingOverride(pending, row!.id)).toEqual([]);
});
