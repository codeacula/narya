import { expect, test } from 'bun:test';
import {
  canonicalDashboardPath,
  dashboardRouteFromName,
  dashboardRouteFromPath,
  isSettingsRoute,
  overlayFromPath,
  pathForDashboardRoute,
  redirectLegacyDashboardPath,
} from './routing';

test('resolves each overlay browser source to its widget', () => {
  expect(overlayFromPath('/overlay')).toBe('frame');
  expect(overlayFromPath('/overlay/chat')).toBe('chat');
  expect(overlayFromPath('/overlay/clips')).toBe('clips');
  expect(overlayFromPath('/overlay/text')).toBe('text');
});

// The bug this file exists for: an OBS browser source still pointing at the retired
// /overlay/alerts fell through the router to the operator's DASHBOARD, putting chat,
// controls, and viewer data on stream. Anything under /overlay is a browser source
// and must never render app chrome, whatever the path says.
test('an unknown /overlay path is an overlay, never the dashboard', () => {
  expect(overlayFromPath('/overlay/nope')).toBe('unknown');
  expect(overlayFromPath('/overlay/typo/deeper')).toBe('unknown');
});

// Alerts became Actions: the banner is a show_text step, which lands on /overlay/text.
// The alias keeps the operator's existing "[Web] Subs" source working without them
// re-editing a scene collection. It maps to text ONLY — the alert's sound and clip are
// a play_media step, and /overlay/clips is already in the scene playing them, so
// rendering media here too would play every alert twice.
test('the retired /overlay/alerts source still works, as the text overlay', () => {
  expect(overlayFromPath('/overlay/alerts')).toBe('text');
});

test('the wind-down countdown resolves to its own source', () => {
  expect(overlayFromPath('/overlay/winddown')).toBe('winddown');
  expect(overlayFromPath('/overlay/winddown/')).toBe('winddown');
});

test('the top and bottom bars resolve to their own sources', () => {
  expect(overlayFromPath('/overlay/topbar')).toBe('topbar');
  expect(overlayFromPath('/overlay/bottombar/')).toBe('bottombar');
});

test('the ad-break banner resolves to its own source', () => {
  expect(overlayFromPath('/overlay/ads')).toBe('ads');
  expect(overlayFromPath('/overlay/ads/')).toBe('ads');
});

test('the pinned card resolves to its own source', () => {
  expect(overlayFromPath('/overlay/pinned')).toBe('pinned');
  expect(overlayFromPath('/overlay/pinned/')).toBe('pinned');
});

test('the full-screen holding scenes resolve to their own sources', () => {
  expect(overlayFromPath('/overlay/starting')).toBe('starting');
  expect(overlayFromPath('/overlay/brb/')).toBe('brb');
  expect(overlayFromPath('/overlay/ending')).toBe('ending');
});

test('the scene background resolves to its own source', () => {
  expect(overlayFromPath('/overlay/background')).toBe('background');
  expect(overlayFromPath('/overlay/background/')).toBe('background');
});

test('the Just chatting column resolves to its own source', () => {
  expect(overlayFromPath('/overlay/chatting')).toBe('chatting');
  expect(overlayFromPath('/overlay/chatting/')).toBe('chatting');
});

test('the game checklist resolves to its own source', () => {
  expect(overlayFromPath('/overlay/checklist')).toBe('checklist');
  expect(overlayFromPath('/overlay/checklist/')).toBe('checklist');
});

test('trailing slashes and non-overlay paths are unaffected', () => {
  expect(overlayFromPath('/overlay/chat/')).toBe('chat');
  expect(overlayFromPath('/overlays')).toBeNull();
  expect(overlayFromPath('/settings')).toBeNull();
  expect(overlayFromPath('/')).toBeNull();
});

test('dashboard routing still resolves real pages', () => {
  expect(dashboardRouteFromPath('/settings')).toBe('settings');
  expect(dashboardRouteFromPath('/')).toBe('dashboard');
});

// Every settings section is its own URL, so the rail is linkable and the back button
// walks between sections rather than out of settings entirely.
test('each settings section resolves from its path and back to it', () => {
  const sections = [
    ['/settings', 'settings'],
    ['/settings/apps', 'apps'],
    ['/settings/go-live', 'golive'],
    ['/settings/wind-down', 'winddown'],
    ['/settings/categories', 'categories'],
    ['/settings/rewards', 'rewards'],
    ['/settings/quotes', 'quotes'],
    ['/settings/actions', 'actions'],
    ['/settings/triggers', 'automation'],
    ['/settings/modules', 'modules'],
    ['/settings/counters', 'counters'],
    ['/settings/media', 'content'],
    ['/settings/scenes', 'scenes'],
    ['/settings/checklists', 'checklists'],
    ['/settings/speech', 'speech'],
    ['/settings/queues', 'queues'],
    ['/settings/ai', 'ai'],
  ] as const;
  for (const [path, route] of sections) {
    expect(dashboardRouteFromPath(path)).toBe(route);
    expect(pathForDashboardRoute(route)).toBe(path);
    expect(isSettingsRoute(route)).toBe(true);
    // A current path is already where it should be.
    expect(canonicalDashboardPath(path)).toBeNull();
  }
});

// Triggers and Media are named for what the rail calls them now. A bookmark or an open
// tab on the old URL still opens the same page, and the address bar is corrected in
// place (no extra Back step).
test('the old Triggers and Media URLs still open their pages, and redirect', () => {
  expect(dashboardRouteFromPath('/settings/automation')).toBe('automation');
  expect(dashboardRouteFromPath('/settings/automation/')).toBe('automation');
  expect(dashboardRouteFromPath('/settings/content')).toBe('content');
  expect(canonicalDashboardPath('/settings/automation')).toBe('/settings/triggers');
  expect(canonicalDashboardPath('/settings/automation/')).toBe('/settings/triggers');
  expect(canonicalDashboardPath('/settings/content')).toBe('/settings/media');
  // Nothing else is rewritten: not the dashboard, a viewer, an overlay or a typo.
  expect(canonicalDashboardPath('/')).toBeNull();
  expect(canonicalDashboardPath('/viewers/someone')).toBeNull();
  expect(canonicalDashboardPath('/overlay/alerts')).toBeNull();
  expect(canonicalDashboardPath('/settings/nope')).toBeNull();
});

// Apps and Modules are hidden from the rail until shown or in use; their URLs work as before.
test('the hidden advanced sections keep their URLs', () => {
  expect(dashboardRouteFromPath('/settings/apps')).toBe('apps');
  expect(dashboardRouteFromPath('/settings/modules')).toBe('modules');
});

test('the address bar is corrected in place, keeping the query and hash', () => {
  const calls: Array<[unknown, string, string]> = [];
  const history = { state: { from: 'bookmark' }, replaceState: (state: unknown, title: string, url?: string | URL | null) => { calls.push([state, title, String(url)]); } };
  expect(redirectLegacyDashboardPath({ pathname: '/settings/automation', search: '?token=x', hash: '#top' }, history)).toBe('/settings/triggers');
  expect(calls).toEqual([[{ from: 'bookmark' }, '', '/settings/triggers?token=x#top']]);
  // A current URL is left alone: no history write at all.
  expect(redirectLegacyDashboardPath({ pathname: '/settings/media', search: '', hash: '' }, history)).toBe('/settings/media');
  expect(calls).toHaveLength(1);
});

// The top nav's settings link lights for any section, so it can't go dark while the
// operator is standing in one of them.
test('only settings sections count as settings routes', () => {
  expect(isSettingsRoute('dashboard')).toBe(false);
  expect(isSettingsRoute('viewers')).toBe(false);
  expect(isSettingsRoute('viewer')).toBe(false);
});

// A nav click hands over a bare string. An unknown one lands on the dashboard rather
// than pushing a URL that resolves to nothing.
test('an unknown route name falls back to the dashboard', () => {
  expect(dashboardRouteFromName('speech')).toBe('speech');
  expect(dashboardRouteFromName('nope')).toBe('dashboard');
  expect(dashboardRouteFromPath('/settings/nope')).toBe('dashboard');
});
