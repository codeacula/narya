import { describe, expect, test } from 'bun:test';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { MEDIA_MUTE_LABEL } from './mediaMute';

/**
 * The master media mute has one name on every surface. It was "Mute sound/video
 * commands" on the dashboard, "Mute commands" on the tablet and "the Mute sound/video
 * commands button in Stream Controls" in the Action editor, which read like three
 * different switches.
 */

const CLIENT = join(import.meta.dir);

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) sourceFiles(path, out);
    else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) out.push(path);
  }
  return out;
}

// Quoted or between tags, i.e. shown to the operator. Prose in comments may still say
// where the old names came from.
const OLD_NAMES = [/["'>]Mute sound\/video commands["'<]/i, /['">]Mute commands['"<]/, /['">]Commands muted['"<]/];

describe('the media mute is named one way', () => {
  test('the label is "Mute media commands"', () => {
    expect(MEDIA_MUTE_LABEL).toBe('Mute media commands');
  });

  test('no client source still uses an old name for it', () => {
    const offenders: string[] = [];
    for (const file of sourceFiles(CLIENT)) {
      const text = readFileSync(file, 'utf8');
      for (const pattern of OLD_NAMES) {
        if (pattern.test(text)) offenders.push(`${file.slice(CLIENT.length + 1)}: ${pattern}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  test('the Live controls switch, the tablet button and the Action editor hint use it', () => {
    for (const file of ['ui/panels/ControlsPanel.tsx', 'pages/Tablet.tsx']) {
      expect(readFileSync(join(CLIENT, file), 'utf8')).toContain('MEDIA_MUTE_LABEL');
    }
    expect(readFileSync(join(CLIENT, 'pages/settings/ActionsPage.tsx'), 'utf8')).toContain('"Mute media commands"');
  });
});
