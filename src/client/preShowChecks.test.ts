import { describe, expect, test } from 'bun:test';
import type { Checklist, ChecklistsState } from '../shared/api';
import { preShowChecks, preShowTally, type PreShowCheck, type PreShowInputs } from './preShowChecks';

function list(id: string, title: string, gameIds: string[] = []): Checklist {
  return { id, title, games: gameIds.map(gid => ({ id: gid, name: `game ${gid}` })), items: [], createdAt: '', updatedAt: '' };
}

const checklists = (state: Partial<ChecklistsState> = {}): ChecklistsState => ({
  lists: [list('cl1', 'Factorio goals', ['263490'])],
  activeChecklistId: 'cl1',
  showOnStream: true,
  ...state,
});

/** Everything ready: OBS up, signed in, title and category set, Discord set up, the game's list on stream. */
function ready(extra: Partial<PreShowInputs> = {}): PreShowInputs {
  return {
    statusKnown: true,
    obsConnected: true,
    twitchAuthenticated: true,
    streamInfo: { status: 'loaded', value: { title: 'Rail megabase day 12', category: 'Factorio' } },
    goLive: { status: 'loaded', value: { discordChannelId: 'ch1', discordChannelName: 'stream-alerts' } },
    discord: { status: 'loaded', value: { botTokenConfigured: true } },
    checklists: { status: 'loaded', value: checklists() },
    gameId: '263490',
    gameName: 'Factorio',
    ...extra,
  };
}

const byId = (checks: PreShowCheck[], id: PreShowCheck['id']) => checks.find(check => check.id === id);

describe('pre-show checks', () => {
  test('all set: every check is ok, with the facts beside them', () => {
    const checks = preShowChecks(ready());
    expect(checks.map(c => [c.id, c.state])).toEqual([
      ['obs', 'ok'], ['twitch', 'ok'], ['stream-info', 'ok'], ['discord', 'ok'], ['checklist', 'ok'],
    ]);
    expect(byId(checks, 'stream-info')?.detail).toBe('Factorio');
    expect(byId(checks, 'discord')?.detail).toBe('#stream-alerts');
    expect(byId(checks, 'checklist')?.detail).toBe('Factorio goals');
    expect(preShowTally(checks)).toBe('all set');
  });

  test('OBS: connected or a warning that links to Connections; unknown before the first status', () => {
    expect(byId(preShowChecks(ready({ obsConnected: false })), 'obs')).toEqual({
      id: 'obs', state: 'warn', label: 'OBS not connected', fix: { kind: 'settings', route: 'settings', label: 'connections' },
    });
    expect(byId(preShowChecks(ready({ statusKnown: false, obsConnected: false })), 'obs')?.state).toBe('unknown');
  });

  test('Twitch: signed in or a warning that links to sign-in', () => {
    const check = byId(preShowChecks(ready({ twitchAuthenticated: false })), 'twitch');
    expect(check).toMatchObject({ state: 'warn', label: 'Twitch not signed in', fix: { kind: 'settings', route: 'settings' } });
    expect(byId(preShowChecks(ready({ statusKnown: false })), 'twitch')?.state).toBe('unknown');
  });

  test('title & category: each missing one is named, and the fix opens the stream-info editor', () => {
    const info = (title: string, category: string) => ready({ streamInfo: { status: 'loaded', value: { title, category } } });
    expect(byId(preShowChecks(info('', 'Factorio')), 'stream-info')).toMatchObject({ state: 'warn', label: 'No stream title', fix: { kind: 'stream-info' } });
    expect(byId(preShowChecks(info('Day 12', '  ')), 'stream-info')).toMatchObject({ state: 'warn', label: 'No category set' });
    expect(byId(preShowChecks(info('', '')), 'stream-info')).toMatchObject({ state: 'warn', label: 'No title or category' });
  });

  test('title & category that could not be read are unknown, not missing', () => {
    const check = byId(preShowChecks(ready({ streamInfo: { status: 'failed', value: null } })), 'stream-info');
    expect(check).toMatchObject({ state: 'unknown', detail: 'could not read', fix: { kind: 'stream-info' } });
    expect(byId(preShowChecks(ready({ streamInfo: { status: 'loading', value: null } })), 'stream-info')?.state).toBe('unknown');
  });

  test('Discord: no go-live channel links to Go live settings; no bot token links to Connections', () => {
    expect(byId(preShowChecks(ready({ goLive: { status: 'loaded', value: { discordChannelId: '', discordChannelName: '' } } })), 'discord'))
      .toMatchObject({ state: 'warn', label: 'No Discord go-live channel', fix: { kind: 'settings', route: 'golive' } });
    expect(byId(preShowChecks(ready({ discord: { status: 'loaded', value: { botTokenConfigured: false } } })), 'discord'))
      .toMatchObject({ state: 'warn', label: 'Discord bot not set up', fix: { kind: 'settings', route: 'settings' } });
    expect(byId(preShowChecks(ready({ goLive: { status: 'failed', value: null } })), 'discord')?.state).toBe('unknown');
  });

  test("the current game's checklist off stream is a warning whose fix turns it on", () => {
    const checks = preShowChecks(ready({ checklists: { status: 'loaded', value: checklists({ showOnStream: false }) } }));
    expect(byId(checks, 'checklist')).toEqual({
      id: 'checklist', state: 'warn', label: 'Checklist for Factorio not on stream', fix: { kind: 'checklist-on', checklistId: 'cl1', label: 'turn on' },
    });
    expect(checks.filter(c => c.state === 'warn')).toHaveLength(1);
    expect(preShowTally(checks)).toBe('4 of 5 ready');
  });

  test("the game's linked list counts even when another list is the active one", () => {
    const state = checklists({ lists: [list('cl1', 'Factorio goals', ['263490']), list('cl2', 'Dev goals')], activeChecklistId: 'cl2', showOnStream: true });
    expect(byId(preShowChecks(ready({ checklists: { status: 'loaded', value: state } })), 'checklist'))
      .toMatchObject({ state: 'warn', fix: { kind: 'checklist-on', checklistId: 'cl1' } });
  });

  test('with no linked list, the active list is the one checked', () => {
    const state = checklists({ lists: [list('cl2', 'Dev goals')], activeChecklistId: 'cl2', showOnStream: false });
    expect(byId(preShowChecks(ready({ checklists: { status: 'loaded', value: state } })), 'checklist'))
      .toMatchObject({ state: 'warn', label: 'Checklist for Dev goals not on stream' });
  });

  test('no list for this game and none active: the check is left out, not passed', () => {
    const state = checklists({ lists: [list('cl2', 'Dev goals')], activeChecklistId: null, showOnStream: false });
    expect(byId(preShowChecks(ready({ checklists: { status: 'loaded', value: state } })), 'checklist')).toBeUndefined();
    // Still loading: nothing to say yet. Failed: unknown.
    expect(byId(preShowChecks(ready({ checklists: { status: 'loading', value: null } })), 'checklist')).toBeUndefined();
    expect(byId(preShowChecks(ready({ checklists: { status: 'failed', value: null } })), 'checklist')?.state).toBe('unknown');
  });

  test('unknown checks are not counted as ready', () => {
    expect(preShowTally(preShowChecks(ready({ statusKnown: false })))).toBe('3 of 5 ready');
  });
});
