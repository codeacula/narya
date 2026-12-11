import { describe, expect, test } from 'bun:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { StatusBar, type StatusBarProps } from './statusBar';

const noop = () => {};
const base: StatusBarProps = {
  page: 'dashboard',
  setPage: noop,
  tweaksOpen: false,
  onTweaksToggle: noop,
  channel: 'codeacula',
  scene: { value: 'Gameplay', sub: null },
  category: { value: 'Factorio', sub: null },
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
  streamActive: true,
  uptimeSeconds: 3600,
  uptimeSource: 'twitch',
  viewerCount: 47,
  bitrateKbps: 6012,
  congestion: 0,
  totalFrames: 1000,
  droppedFrames: 0,
  laggedFrames: 0,
  adBreakEndsAt: null,
  adScheduleStatus: 'available',
  adScheduleError: null,
  nextAdAt: null,
  adBreakDurationSeconds: 180,
  prerollFreeTimeSeconds: null,
  snoozeCount: 3,
  chatConnection: 'OPEN',
  obsConnected: true,
  eventSubConnected: true,
  eventSubError: null,
  onReconnectEventSub: noop,
  stale: false,
};

const render = (props: Partial<StatusBarProps> = {}) =>
  renderToStaticMarkup(React.createElement(StatusBar, { ...base, ...props }));

/** The markup of the first element whose class list starts with `className`, up to its matching close. */
function section(html: string, className: string): string {
  const start = html.indexOf(`class="${className}`);
  if (start < 0) return '';
  const open = html.lastIndexOf('<', start);
  const tag = html.slice(open + 1).match(/^\w+/)?.[0] ?? 'div';
  let depth = 0;
  const re = new RegExp(`<${tag}[\\s>]|</${tag}>`, 'g');
  re.lastIndex = open;
  for (let m = re.exec(html); m; m = re.exec(html)) {
    depth += m[0].startsWith('</') ? -1 : 1;
    if (depth === 0) return html.slice(open, m.index + m[0].length);
  }
  return html.slice(open);
}

const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

describe('StatusBar: one row with nav, readings and the End Stream zone', () => {
  test('carries the brand, the nav and the Display button in the same header', () => {
    const html = render();
    expect(html.startsWith('<header class="statusbar')).toBe(true);
    expect(section(html, 'brand')).toContain('Narya');
    expect(text(section(html, 'navlinks'))).toBe('dashboard viewers settings');
    expect(html).toContain('aria-label="Display"');
    expect(html).not.toContain('Dev menu');
  });

  test('live: uptime, scene, category, viewers, health, next ad and local time, in that order', () => {
    const strip = text(section(render(), 'sb-strip'));
    const order = ['live', '1:00:00', 'Scene', 'Gameplay', 'Category', 'Factorio', 'Viewers', '47', 'Health', '6012', 'Next ad', '3m ads', 'Local'];
    let at = -1;
    for (const word of order) {
      const next = strip.indexOf(word, at + 1);
      expect({ word, found: next > at }).toEqual({ word, found: true });
      at = next;
    }
  });

  test('End Stream is hold-to-confirm, alone in the zone, and the header\'s last element', () => {
    const html = render({ streamActive: true });
    const zone = section(html, 'stat-endzone');
    expect(zone).toContain('End Stream');
    expect(zone).toContain('stat-hold');
    expect(zone).toContain('hold 1.5s');
    expect(text(section(html, 'sb-strip'))).not.toContain('End Stream');
    expect(html.endsWith(zone + '</header>')).toBe(true);
  });

  test('offline: Go Live sits in the zone; nothing reads as live', () => {
    const html = render({ streamActive: false, uptimeSeconds: null, viewerCount: null, bitrateKbps: null });
    expect(section(html, 'stat-endzone')).toContain('Go Live');
    const strip = text(section(html, 'sb-strip'));
    expect(strip).toContain('OFFLINE');
    expect(strip).toContain('stream offline');
    expect(strip).toContain('not streaming');
  });

  test('the 3m ads press arms first, and says why it is disabled offline', () => {
    const live = section(render(), 'stat-action sb-run-ad');
    expect(live).toContain('3m ads');
    expect(live).not.toContain('disabled');
    const offline = section(render({ streamActive: false }), 'stat-action sb-run-ad');
    expect(offline).toContain('disabled');
    expect(offline).toContain('Stream must be live');
  });

  test('shows no fields Narya does not have: no snooze control', () => {
    const html = render({ nextAdAt: new Date(Date.now() + 16 * 60_000).toISOString() });
    // Snoozing an ad is out of scope; the snooze count is only ever a reading.
    expect(html.toLowerCase()).not.toMatch(/<button[^>]*>(?:(?!<\/button>).)*snooze/);
  });

  test('an unknown scene or category is a dash with its reason', () => {
    const html = render({ scene: { value: '—', sub: 'OBS offline' }, category: { value: '—', sub: 'lookup failed', title: 'Helix 500' } });
    const strip = text(section(html, 'sb-strip'));
    expect(strip).toContain('Scene — OBS offline');
    expect(strip).toContain('lookup failed');
    expect(html).toContain('title="Helix 500"');
  });

  test('stream info stays one press away, beside the category', () => {
    const category = section(render(), 'sb-reading sb-category');
    expect(category).toContain('Edit stream information');
  });

  test('an action result is announced in the bar', () => {
    expect(section(render({ actionMessage: 'Stream info saved' }), 'sb-message')).toContain('Stream info saved');
    expect(render()).not.toContain('sb-message');
  });

  test('stale: readings say they are last known', () => {
    const html = render({ stale: true });
    expect(html).toContain('statusbar is-stale');
    expect(text(section(html, 'sb-strip'))).toContain('last known');
  });

  test('a chat or EventSub problem shows under the uptime; a healthy one stays quiet', () => {
    expect(text(section(render(), 'sb-reading sb-stream'))).not.toContain('events');
    const broken = render({ eventSubConnected: false, eventSubError: 'gone' });
    expect(text(section(broken, 'sb-reading sb-stream'))).toContain('events offline');
    expect(section(broken, 'sb-reading sb-stream')).toContain('retry');
  });
});
