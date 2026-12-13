import { expect, test } from 'bun:test';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { newClientId } from './clientId';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
test('gives a v4 uuid where randomUUID exists', () => {
  expect(newClientId()).toMatch(UUID);
});

test('still gives distinct v4 uuids where randomUUID does not (plain http, not localhost)', () => {
  // What an insecure context exposes: getRandomValues, no randomUUID.
  const insecure = { getRandomValues: crypto.getRandomValues.bind(crypto) };
  const ids = new Set(Array.from({ length: 200 }, () => newClientId(insecure)));
  expect(ids.size).toBe(200);
  for (const id of ids) expect(id).toMatch(UUID);
});

test('still works with no crypto at all', () => {
  expect(newClientId(undefined)).toMatch(UUID);
});

test('no browser code calls crypto.randomUUID() directly', () => {
  const offenders: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) { walk(full); continue; }
      if (!/\.tsx?$/.test(name) || /\.test\.tsx?$/.test(name) || name === 'clientId.ts') continue;
      if (/crypto\.randomUUID\s*\(/.test(readFileSync(full, 'utf8'))) offenders.push(path.relative(import.meta.dir, full));
    }
  };
  walk(import.meta.dir);
  expect(offenders).toEqual([]);
});
