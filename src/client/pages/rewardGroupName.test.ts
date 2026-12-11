import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { settingsSection } from './settings/sections';

/**
 * "Category" means the Twitch stream category, everywhere. Viewer rewards also called
 * its reward groups "categories" ("CATEGORIES / New category name / Add category",
 * "Uncategorized", "Toggle a category"), while Modules and Stream categories called the
 * same objects reward groups. The page and the server's messages for those routes say
 * "reward group" now. Only copy changed: `categoryId` and `/reward-categories` stay.
 */

const SRC = join(import.meta.dir, '..', '..');

// What the rewards page and its routes used to say about a reward group.
const OLD_COPY = [
  /Uncategori[sz]ed/,
  /categori[sz]ed here/i,
  /New category name/,
  /Add category/,
  /Delete category/,
  /Delete the "\$\{category\.name\}" category/,
  /Category (created|deleted)/,
  /No rewards in this category/,
  /Create a category/,
  /Toggle a category/,
  /Could not (create|delete|toggle) category/,
  /category colou?r/i,
  /Reward category/,
  /Invalid reward category/,
  /\bCategory name (is|must)/,
  /A category named/,
  /This category has no default/,
  /Default color for this category/,
  /sr-only">Category for/,
  /<span>Category<\/span>/,
  /set-group-label">Categories</,
];

function copyLines(path: string): Array<{ line: number; text: string }> {
  return readFileSync(path, 'utf8')
    .split('\n')
    .map((text, index) => ({ line: index + 1, text }))
    .filter(entry => !/^\s*(\/\/|\*|\/\*|\{\/\*)/.test(entry.text));
}

describe('reward groups are not called categories', () => {
  test('the rewards page, its rail entry and its routes say "reward group"', () => {
    const offenders: string[] = [];
    for (const file of ['client/pages/ViewerRewardsPage.tsx', 'client/pages/settings/sections.ts', 'server/viewerRewards.ts']) {
      for (const { line, text } of copyLines(join(SRC, file))) {
        for (const pattern of OLD_COPY) {
          if (pattern.test(text)) offenders.push(`${file}:${line}: ${text.trim().slice(0, 90)}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  test("the Viewer rewards rail blurb names reward groups", () => {
    expect(settingsSection('rewards').blurb).toContain('reward group');
    expect(settingsSection('rewards').blurb).not.toMatch(/categor/i);
  });
});
