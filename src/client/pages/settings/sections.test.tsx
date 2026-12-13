import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  SETTINGS_GROUPS,
  SETTINGS_SECTIONS,
  isRailSearchShortcut,
  railGroups,
  sectionMatches,
  sectionsInGroup,
  settingsSection,
} from './sections';
import { SettingsHeader } from './shared';

const labels = (group: Parameters<typeof sectionsInGroup>[0]) => sectionsInGroup(group).map(section => section.label);

describe('settings rail grouping', () => {
  test('the rail is grouped by job, in this order', () => {
    expect(SETTINGS_GROUPS.map(group => group.label)).toEqual(['stream', 'automation', 'media & voice', 'channel']);
  });

  test('each group holds the sections the workbench design puts in it, in rail order', () => {
    expect(labels('stream')).toEqual(['Go live', 'Scenes', 'Wind-down', 'Checklists', 'Categories']);
    expect(labels('automation')).toEqual(['Triggers', 'Actions', 'Modules', 'Counters', 'Quotes']);
    expect(labels('media')).toEqual(['Media', 'Speech', 'Queues', 'AI']);
    expect(labels('channel')).toEqual(['Connections', 'Viewer rewards', 'Apps']);
  });

  test('every section sits in exactly one group, and no group is empty', () => {
    const grouped = SETTINGS_GROUPS.flatMap(group => sectionsInGroup(group.id).map(section => section.id));
    expect(grouped.sort()).toEqual(SETTINGS_SECTIONS.map(section => section.id).sort());
    for (const group of SETTINGS_GROUPS) expect(sectionsInGroup(group.id).length).toBeGreaterThan(0);
  });

  test("a page's eyebrow is its group's label, not the group id", () => {
    const html = renderToStaticMarkup(<SettingsHeader section="content" />);
    expect(html).toContain('<div class="settings-eyebrow">media &amp; voice</div>');
    expect(html).not.toContain('>studio<');
  });
});

describe('settings rail search', () => {
  test('an empty search shows the whole rail', () => {
    expect(railGroups('').flatMap(group => group.sections)).toHaveLength(SETTINGS_SECTIONS.length);
    expect(railGroups('   ').map(group => group.id)).toEqual(['stream', 'automation', 'media', 'channel']);
  });

  test('a search matches labels and titles, ignoring case', () => {
    expect(railGroups('TRIG').flatMap(group => group.sections.map(section => section.id))).toEqual(['automation']);
    // "Category modules" is the Modules page's title, not its rail label.
    expect(sectionMatches(settingsSection('modules'), 'category modules')).toBe(true);
  });

  test('a search matches keywords: "tts" finds Speech, "obs" finds Go live and Connections', () => {
    expect(railGroups('tts').flatMap(group => group.sections.map(section => section.label))).toEqual(['Speech']);
    const obs = railGroups('obs').flatMap(group => group.sections.map(section => section.label));
    expect(obs).toContain('Go live');
    expect(obs).toContain('Connections');
  });

  test('every word must match, so more words narrow the list', () => {
    expect(railGroups('sound').flatMap(group => group.sections.map(section => section.label))).toEqual(['Media']);
    expect(railGroups('sound twitch')).toEqual([]);
  });

  test('groups with no match are dropped rather than drawn empty', () => {
    const groups = railGroups('quote');
    expect(groups.map(group => group.id)).toEqual(['automation']);
    expect(groups[0]!.sections.map(section => section.label)).toEqual(['Quotes']);
  });

  test('the group name is searchable too', () => {
    expect(railGroups('voice').flatMap(group => group.sections.map(section => section.label)))
      .toEqual(['Media', 'Speech', 'Queues', 'AI']);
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
