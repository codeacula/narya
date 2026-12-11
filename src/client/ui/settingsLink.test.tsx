import { describe, expect, test } from 'bun:test';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { dashboardRouteFromPath, isSettingsRoute, pathForDashboardRoute } from '../routing';
import { SETTINGS_SECTIONS, settingsLink } from '../pages/settings/sections';
import { SettingsLink } from './settingsLink';

/**
 * "Settings → X" pointers in copy went stale twice: "Settings → Content" outlived the
 * rename to Media, "Settings → Automation" the rename to Triggers, and "Settings → LLM"
 * never matched the rail at all. Pointers are now `<SettingsLink section=…>`, whose words
 * and URL both come from SETTINGS_SECTIONS, and this file fails on any that is typed out.
 */

describe('settingsLink', () => {
  for (const section of SETTINGS_SECTIONS) {
    test(`${section.id}: reads like the rail and goes where the rail goes`, () => {
      const link = settingsLink(section.id);
      expect(link.label).toBe(`Settings → ${section.label}`);
      expect(link.href).toBe(pathForDashboardRoute(section.id));
      expect(dashboardRouteFromPath(link.href)).toBe(section.id);
      expect(isSettingsRoute(dashboardRouteFromPath(link.href))).toBe(true);
    });
  }

  test('an unknown section throws rather than pointing nowhere', () => {
    expect(() => settingsLink('nope' as never)).toThrow('Unknown settings section');
  });

  test('<SettingsLink> is a real link with the rail label', () => {
    const html = renderToStaticMarkup(React.createElement(SettingsLink, { section: 'content' }));
    expect(html).toBe('<a class="settings-link" href="/settings/content">Settings → Media</a>');
  });
});

// --- the stale-pointer guard -------------------------------------------------------

/** "Settings → X" however it is spelled in source: the arrow, its entity, ASCII, or a chevron. */
const POINTER = /Settings\s*(→|&rarr;|->|&gt;|›|»)/;

/**
 * The source with its comments blanked out (newlines kept, so line numbers hold):
 * string and template literals, JSX text and code all remain, so prose in a comment may
 * still say where something lives. The repo's TypeScript (7, native) has no JS parser
 * API, hence this small lexer. A quote opened by JSX text ("don't") ends at the line's
 * end, and a lexing slip can only leave a comment in, which fails loudly rather than
 * hiding copy.
 */
function withoutComments(source: string): string {
  let out = '';
  let state: 'code' | 'line' | 'block' | "'" | '"' | '`' = 'code';
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    const next = source[i + 1];
    if (state === 'line') {
      if (ch === '\n') { state = 'code'; out += ch; } else out += ' ';
      continue;
    }
    if (state === 'block') {
      if (ch === '*' && next === '/') { state = 'code'; out += '  '; i++; } else out += ch === '\n' ? ch : ' ';
      continue;
    }
    if (state === 'code') {
      if (ch === '/' && next === '/') { state = 'line'; out += '  '; i++; continue; }
      if (ch === '/' && next === '*') { state = 'block'; out += '  '; i++; continue; }
      if (ch === "'" || ch === '"' || ch === '`') state = ch;
      out += ch;
      continue;
    }
    // Inside a string or template literal.
    if (ch === '\\') { out += ch + (next ?? ''); i++; continue; }
    if (ch === state || (ch === '\n' && state !== '`')) state = 'code';
    out += ch;
  }
  return out;
}

function pointerLines(source: string): Array<{ line: number; text: string }> {
  return withoutComments(source)
    .split('\n')
    .map((text, index) => ({ line: index + 1, text }))
    .filter(entry => POINTER.test(entry.text));
}

const SRC = join(import.meta.dir, '..', '..');

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) sourceFiles(path, out);
    else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) out.push(path);
  }
  return out;
}

/** The one place the words may be written: the helper that builds them from the registry. */
const ALLOWED = new Set(['client/pages/settings/sections.ts']);

describe('no hard-coded "Settings →" pointer', () => {
  test('the guard sees literals, templates and JSX text, not comments', () => {
    const sample = [
      '// Settings → Content in a comment is fine',
      "const a = 'Add buttons in Settings → Content.';",
      'const b = <p>Make one in Settings &rarr; LLM.</p>;',
      'const c = `Open Settings -> ${x}`;',
      '/* Settings → Apps,',
      '   still a comment: Settings → Apps */',
      "const d = 'https://example.test'; const e = <p>Don't miss Settings → Media</p>;",
      '{/* Settings → Speech in a JSX comment */}',
    ].join('\n');
    expect(pointerLines(sample).map(hit => hit.line)).toEqual([2, 3, 4, 7]);
  });

  test('no source file (client, server or shared) types one out', () => {
    const offenders: string[] = [];
    for (const path of sourceFiles(SRC)) {
      const name = relative(SRC, path);
      if (ALLOWED.has(name)) continue;
      for (const hit of pointerLines(readFileSync(path, 'utf8'))) {
        offenders.push(`${name}:${hit.line}: ${hit.text.trim().slice(0, 100)}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  test('the helper file says it exactly once, in settingsLink', () => {
    const hits = pointerLines(readFileSync(join(SRC, 'client/pages/settings/sections.ts'), 'utf8'));
    expect(hits).toHaveLength(1);
    expect(hits[0]?.text).toContain('label: `Settings → ${section.label}`');
  });
});
