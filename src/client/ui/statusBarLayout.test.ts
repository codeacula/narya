import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { StatusBar, type StatusBarProps } from './statusBar';

/**
 * The status bar's cells must each hold what they draw. Signed out of Twitch, the
 * sub-lines get long ("uptime unavailable · chat connected · events offline",
 * "sign in to Twitch to see ads"), and the old CSS let the Category reading shrink to
 * nothing (`min-width: 0`) while its nowrap name and Info button kept painting, over
 * the Viewers label. Everything else was `min-width: max-content`, so it could not give
 * way at all and the right end of the bar was cut off instead.
 *
 * bun has no layout engine, so these tests pin the CSS contract that makes the boxes
 * hold (the cell-box check itself was done over CDP at 1280/1600/1920): a reading's
 * floor is its min-content, and only text that can end in "…" has a small min-content.
 */

const CSS = readFileSync(join(import.meta.dir, '../styles/panel.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

type Rule = { selectors: string[]; decls: Map<string, string>; media: string | null };

/** Every style rule in the sheet, with the @media it sits in (one level, as panel.css nests). */
function rules(css: string): Rule[] {
  const out: Rule[] = [];
  const re = /([^{}]+)\{([^{}]*)\}|(@media[^{]+)\{|\}/g;
  let media: string | null = null;
  for (let m = re.exec(css); m; m = re.exec(css)) {
    if (m[3]) { media = m[3].trim(); continue; }
    if (!m[1]) { media = null; continue; }
    const decls = new Map<string, string>();
    for (const decl of (m[2] ?? '').split(';')) {
      const at = decl.indexOf(':');
      if (at > 0) decls.set(decl.slice(0, at).trim(), decl.slice(at + 1).trim());
    }
    out.push({ selectors: m[1].split(',').map(s => s.trim().replace(/\s+/g, ' ')), decls, media });
  }
  return out;
}

const ALL = rules(CSS);

/** The value the base (no @media) rules give `prop` on exactly `selector`; the last one wins. */
function base(selector: string, prop: string): string | undefined {
  let value: string | undefined;
  for (const rule of ALL) {
    if (rule.media === null && rule.selectors.includes(selector) && rule.decls.has(prop)) value = rule.decls.get(prop);
  }
  return value;
}

/** Selectors that style a status-bar reading box itself (not something inside it). */
const READING_BOX = /^(?:\.sb-reading(?:\.[\w-]+)*|\.sb-(?:stream|category|health|ad|clock)(?:\.[\w-]+)*)$/;

describe('status bar layout: every reading stays inside its own cell', () => {
  test('a reading never shrinks below its label and value (min-content, not 0 or max-content)', () => {
    expect(base('.sb-reading', 'min-width')).toBe('min-content');
    expect(base('.sb-reading', 'flex-shrink') ?? base('.sb-reading', 'flex')?.split(/\s+/)[1]).not.toBe('0');
  });

  test('no rule lets a reading box collapse under its content (the Category-over-Viewers bug)', () => {
    const collapsing = ALL.flatMap(rule => rule.selectors
      .filter(sel => READING_BOX.test(sel) && rule.decls.get('min-width') !== undefined && rule.decls.get('min-width') !== 'min-content')
      .map(sel => `${rule.media ?? 'base'}: ${sel} { min-width: ${rule.decls.get('min-width')} }`));
    expect(collapsing).toEqual([]);
  });

  test('labels and values stay on one line; only the "…" text gives way', () => {
    expect(base('.sb-label', 'white-space')).toBe('nowrap');
    expect(base('.sb-value', 'white-space')).toBe('nowrap');
    for (const sel of ['.sb-sub-text', '.sb-ellipsis']) {
      // Wrapping text clamped to one line: its min-content is a character, not the whole line.
      expect({ sel, wrap: base(sel, 'overflow-wrap'), clamp: base(sel, '-webkit-line-clamp'), overflow: base(sel, 'overflow'), ws: base(sel, 'white-space') })
        .toEqual({ sel, wrap: 'anywhere', clamp: '1', overflow: 'hidden', ws: 'normal' });
    }
    expect(base('.sb-ellipsis', 'min-width')).toBe('4ch');
  });

  test('the Info button and the retry button never shrink out of their cell', () => {
    expect(base('.sb-category .sb-inline-btn', 'flex')).toBe('none');
    expect(base('.sb-sub .eventsub-retry-btn', 'flex')).toBe('none');
  });
});

const noop = () => {};
const signedOut: StatusBarProps = {
  page: 'dashboard',
  setPage: noop,
  tweaksOpen: false,
  onTweaksToggle: noop,
  channel: 'codeacula',
  scene: { value: 'Gameplay', sub: null },
  category: { value: 'Warhammer 40,000: Space Marine 2', sub: null },
  clock24: false,
  onGoLive: noop,
  onEndStream: noop,
  onRunPreroll: noop,
  onOpenStreamInfo: noop,
  goLiveBusy: false,
  endStreamBusy: false,
  prerollBusy: false,
  actionMessage: null,
  twitchMissingScopes: [],
  streamActive: false,
  uptimeSeconds: null,
  uptimeSource: null,
  viewerCount: null,
  bitrateKbps: null,
  congestion: null,
  totalFrames: 0,
  droppedFrames: 0,
  laggedFrames: 0,
  adBreakEndsAt: null,
  adScheduleStatus: 'not_configured',
  adScheduleError: 'Sign in to Twitch from Settings',
  nextAdAt: null,
  adBreakDurationSeconds: null,
  prerollFreeTimeSeconds: null,
  snoozeCount: null,
  chatConnection: 'OPEN',
  obsConnected: true,
  eventSubConnected: false,
  eventSubError: 'Twitch is not signed in',
  onReconnectEventSub: noop,
  stale: false,
};

describe('status bar markup, signed out of Twitch', () => {
  const html = renderToStaticMarkup(React.createElement(StatusBar, signedOut));
  const readings = html.split('<div class="sb-reading').slice(1);
  const labelOf = (chunk: string) => chunk.match(/class="sb-label">(?:<span[^>]*><\/span>)?([^<]+)/)?.[1];

  test('each sub-line sits in its own reading, in a shrinkable span with its words as the tooltip', () => {
    const subs = readings
      .filter(chunk => chunk.includes('class="sb-sub"'))
      .map(chunk => {
        const sub = chunk.match(/<span class="sb-sub-text"(?: title="([^"]*)")?>([^<]*)<\/span>/);
        return { label: labelOf(chunk), tooltip: sub?.[1] ?? null, text: sub?.[2] ?? null };
      });
    expect(subs).toEqual([
      { label: 'stream', tooltip: 'uptime unavailable · chat connected · events offline', text: 'uptime unavailable · chat connected · events offline' },
      { label: 'Viewers', tooltip: 'stream offline', text: 'stream offline' },
      // These two readings carry their own title (the health detail, the server's ad reason), which wins.
      { label: 'Health', tooltip: null, text: 'not streaming' },
      { label: 'Next ad', tooltip: null, text: 'sign in to Twitch to see ads' },
    ]);
  });

  test('EventSub retry stays beside the read-out, not inside the text that ellipsizes', () => {
    const stream = readings.find(chunk => labelOf(chunk) === 'stream') ?? '';
    expect(stream).toMatch(/<span class="sb-sub-text"[^>]*>[^<]*<\/span><button class="eventsub-retry-btn"/);
  });

  test('the Category reading holds the name and the Info button, and has no sub-line to stray', () => {
    const category = readings.find(chunk => labelOf(chunk) === 'Category') ?? '';
    expect(category).toContain('<span class="sb-ellipsis">Warhammer 40,000: Space Marine 2</span><button class="sb-inline-btn"');
    expect(category).not.toContain('sb-sub');
  });
});
