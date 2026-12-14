import { beforeEach, describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  ADVANCED_SECTIONS_KEY,
  SETTINGS_GROUPS,
  SETTINGS_SECTIONS,
  isRailSearchShortcut,
  loadShowAdvanced,
  railGroups,
  saveShowAdvanced,
  sectionMatches,
  sectionsInGroup,
  settingsSection,
} from './sections';
import { SettingsHeader } from './shared';

const labels = (group: Parameters<typeof sectionsInGroup>[0]) => sectionsInGroup(group).map(section => section.label);
const railLabels = (groups: ReturnType<typeof railGroups>) => groups.flatMap(group => group.sections.map(section => section.label));

describe('settings rail grouping', () => {
  test('the rail is grouped by job, in this order, with Advanced last', () => {
    expect(SETTINGS_GROUPS.map(group => group.label)).toEqual(['stream', 'automation', 'playback', 'channel', 'advanced']);
  });

  test('each group holds the sections Code asked for, in rail order', () => {
    expect(labels('stream')).toEqual(['Go live', 'Scenes', 'Wind-down', 'Checklists', 'Categories']);
    // AI powers a step, so it sits with Triggers and Actions.
    expect(labels('automation')).toEqual(['Triggers', 'Actions', 'Counters', 'Quotes', 'AI']);
    expect(labels('playback')).toEqual(['Media', 'Queues', 'Speech']);
    expect(labels('channel')).toEqual(['Connections', 'Viewer rewards']);
    expect(labels('advanced')).toEqual(['Apps', 'Modules']);
  });

  test('every section sits in exactly one group, and no group is empty', () => {
    const grouped = SETTINGS_GROUPS.flatMap(group => sectionsInGroup(group.id).map(section => section.id));
    expect(grouped.sort()).toEqual(SETTINGS_SECTIONS.map(section => section.id).sort());
    for (const group of SETTINGS_GROUPS) expect(sectionsInGroup(group.id).length).toBeGreaterThan(0);
  });

  test("a page's eyebrow is its group's label, not the group id", () => {
    const html = renderToStaticMarkup(<SettingsHeader section="content" />);
    expect(html).toContain('<div class="settings-eyebrow">playback</div>');
    expect(html).not.toContain('media &amp; voice');
  });
});

// Apps and Modules hold nothing on Code's install, so they wait behind "Show advanced
// sections". Their pages are unchanged and their URLs still open them.
describe('the advanced sections', () => {
  test('are hidden from the rail by default', () => {
    const shown = railLabels(railGroups(''));
    expect(shown).not.toContain('Apps');
    expect(shown).not.toContain('Modules');
    expect(railGroups('').map(group => group.id)).toEqual(['stream', 'automation', 'playback', 'channel']);
    expect(shown).toHaveLength(SETTINGS_SECTIONS.length - 2);
  });

  test('"Show advanced sections" puts both back, under Advanced', () => {
    const groups = railGroups('', { showAdvanced: true });
    expect(groups.map(group => group.id)).toEqual(['stream', 'automation', 'playback', 'channel', 'advanced']);
    expect(groups.at(-1)!.sections.map(section => section.label)).toEqual(['Apps', 'Modules']);
  });

  test('one that holds something stays visible with the switch off', () => {
    const groups = railGroups('', { alwaysShow: new Set(['modules']) });
    expect(groups.at(-1)!.id).toBe('advanced');
    expect(groups.at(-1)!.sections.map(section => section.label)).toEqual(['Modules']);
  });

  test('a search still finds them, so "redis" leads to Apps', () => {
    expect(railLabels(railGroups('redis'))).toContain('Apps');
    expect(railLabels(railGroups('category modules'))).toEqual(['Modules']);
  });

  describe('the switch is remembered', () => {
    const store = new Map<string, string>();
    beforeEach(() => {
      (globalThis as { localStorage?: unknown }).localStorage = {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => { store.set(key, value); },
        removeItem: (key: string) => { store.delete(key); },
        clear: () => { store.clear(); },
      };
      store.clear();
    });

    test('off with nothing stored, then whatever was last chosen', () => {
      expect(loadShowAdvanced()).toBe(false);
      saveShowAdvanced(true);
      expect(loadShowAdvanced()).toBe(true);
      expect(store.get(ADVANCED_SECTIONS_KEY)).toBe('true');
      saveShowAdvanced(false);
      expect(loadShowAdvanced()).toBe(false);
    });

    test('anything that is not true reads as off', () => {
      store.set(ADVANCED_SECTIONS_KEY, '"yes"');
      expect(loadShowAdvanced()).toBe(false);
      store.set(ADVANCED_SECTIONS_KEY, 'not json');
      expect(loadShowAdvanced()).toBe(false);
    });
  });
});

describe('settings rail search', () => {
  test('an empty search shows the whole visible rail', () => {
    expect(railGroups('', { showAdvanced: true }).flatMap(group => group.sections)).toHaveLength(SETTINGS_SECTIONS.length);
    expect(railGroups('   ').map(group => group.id)).toEqual(['stream', 'automation', 'playback', 'channel']);
  });

  test('a search matches labels and titles, ignoring case', () => {
    expect(railGroups('TRIG').flatMap(group => group.sections.map(section => section.id))).toEqual(['automation']);
    // "Category modules" is the Modules page's title, not its rail label.
    expect(sectionMatches(settingsSection('modules'), 'category modules')).toBe(true);
  });

  test('a search matches keywords: "tts" finds Speech, "obs" finds Go live and Connections', () => {
    expect(railLabels(railGroups('tts'))).toEqual(['Speech']);
    const obs = railLabels(railGroups('obs'));
    expect(obs).toContain('Go live');
    expect(obs).toContain('Connections');
  });

  test('every word must match, so more words narrow the list', () => {
    expect(railLabels(railGroups('sound'))).toEqual(['Media']);
    expect(railGroups('sound twitch')).toEqual([]);
  });

  test('groups with no match are dropped rather than drawn empty', () => {
    const groups = railGroups('quote');
    expect(groups.map(group => group.id)).toEqual(['automation']);
    expect(groups[0]!.sections.map(section => section.label)).toEqual(['Quotes']);
  });

  test('the group name is searchable too', () => {
    expect(railLabels(railGroups('playback'))).toEqual(['Media', 'Queues', 'Speech']);
  });
});

describe('the / shortcut', () => {
  test('a bare / on the page jumps to the search', () => {
    expect(isRailSearchShortcut({ key: '/', targetTag: 'BODY' })).toBe(true);
    expect(isRailSearchShortcut({ key: '/', targetTag: 'BUTTON' })).toBe(true);
  });

  test('a / typed into a field still types', () => {
    expect(isRailSearchShortcut({ key: '/', targetTag: 'INPUT' })).toBe(false);
    expect(isRailSearchShortcut({ key: '/', targetTag: 'TEXTAREA' })).toBe(false);
    expect(isRailSearchShortcut({ key: '/', targetTag: 'SELECT' })).toBe(false);
    expect(isRailSearchShortcut({ key: '/', targetTag: 'DIV', targetEditable: true })).toBe(false);
  });

  test('modified or other keys do nothing', () => {
    expect(isRailSearchShortcut({ key: '/', ctrlKey: true, targetTag: 'BODY' })).toBe(false);
    expect(isRailSearchShortcut({ key: '/', metaKey: true, targetTag: 'BODY' })).toBe(false);
    expect(isRailSearchShortcut({ key: '?', targetTag: 'BODY' })).toBe(false);
  });
});
