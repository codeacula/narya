import { expect, test } from 'bun:test';
import {
  dashboardRouteFromName,
  dashboardRouteFromPath,
  isSettingsRoute,
  overlayFromPath,
  pathForDashboardRoute,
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
    ['/settings/go-live', 'golive'],
    ['/settings/wind-down', 'winddown'],
    ['/settings/categories', 'categories'],
    ['/settings/rewards', 'rewards'],
    ['/settings/quotes', 'quotes'],
    ['/settings/actions', 'actions'],
    ['/settings/automation', 'automation'],
    ['/settings/modules', 'modules'],
    ['/settings/counters', 'counters'],
    ['/settings/content', 'content'],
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
  }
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
