import { describe, expect, test } from 'bun:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { StatBar } from './shell';

type StatBarProps = React.ComponentProps<typeof StatBar>;

const noop = () => {};
const base: StatBarProps = {
  clock24: false,
  starfield: false,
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
  viewerCount: 12,
  bitrateKbps: 6000,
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
  snoozeCount: null,
  chatConnection: 'connected' as StatBarProps['chatConnection'],
  obsConnected: true,
  eventSubConnected: true,
  eventSubError: null,
  onReconnectEventSub: noop,
  stale: false,
};

const render = (props: Partial<StatBarProps> = {}) =>
  renderToStaticMarkup(React.createElement(StatBar, { ...base, ...props }));

/** The markup of the first element carrying `className`, up to its matching close. */
function section(html: string, className: string): string {
  const start = html.indexOf(`class="${className}"`);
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

describe('StatBar: stream lifecycle sits alone at the far right', () => {
  test('live: End Stream is in its own zone, not the cluster with 3m ads and Info', () => {
    const html = render({ streamActive: true });
    const cluster = section(html, 'stat-actions');
    const zone = section(html, 'stat-endzone');
    expect(cluster).toContain('3m ads');
    expect(cluster).toContain('Info');
    expect(cluster).not.toContain('End Stream');
    expect(zone).toContain('End Stream');
    // The zone is the bar's last element, after every gauge.
    expect(html.endsWith(zone + '</div>')).toBe(true);
  });

  test('live: End Stream is hold-to-confirm and says so in visible text', () => {
    const zone = section(render({ streamActive: true }), 'stat-endzone');
    expect(zone).toContain('stat-hold');
    expect(zone).toContain('hold 1.5s');
    expect(zone).toContain('press and hold');
    expect(zone).not.toContain('Confirm end');
  });

  test('offline: Go Live is in the zone, away from Info', () => {
    const html = render({ streamActive: false, uptimeSeconds: null });
    const cluster = section(html, 'stat-actions');
    expect(cluster).not.toContain('Go Live');
    expect(section(html, 'stat-endzone')).toContain('Go Live');
  });

  test('a disabled lifecycle button says why in visible text', () => {
    expect(section(render({ streamActive: true, obsConnected: false }), 'stat-endzone')).toContain('OBS offline');
    expect(section(render({ streamActive: false, obsConnected: false }), 'stat-endzone')).toContain('OBS offline');
  });

  test('the Actions sub-line names what is actually in the cluster', () => {
    const html = render();
    expect(html).not.toContain('Twitch controls');
    expect(html).toContain('Twitch ads · stream info');
    // An action result still takes the line.
    expect(render({ actionMessage: 'OBS stream stopped' })).toContain('OBS stream stopped');
  });
});
