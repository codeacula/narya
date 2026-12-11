import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { actionBarState, changedFieldCount, groupRows, groupedCount, matchesFilter } from './workbenchLogic';
import { EditorActionBar, WorkbenchGroup, WorkbenchRow } from './Workbench';

type Row = { name: string; kind: string; scope: string };
const rows: Row[] = [
  { name: 'Sub alert', kind: 'twitch_event', scope: 'global' },
  { name: '!quack', kind: 'viewer_command', scope: 'global' },
  { name: 'Hydrate reward', kind: 'reward', scope: 'global' },
  { name: 'Raid alert', kind: 'twitch_event', scope: 'global' },
  { name: 'Rubber duck', kind: 'manual', scope: 'Dev stream' },
  { name: 'Mystery', kind: 'from_the_future', scope: 'global' },
];
const KINDS = [
  { key: 'reward', label: 'Channel point reward' },
  { key: 'twitch_event', label: 'Twitch event' },
  { key: 'viewer_command', label: 'Viewer !command' },
  { key: 'manual', label: 'Manual button' },
  { key: 'chat_phrase', label: 'Chat phrase' },
];
const group = (query = '') => groupRows(rows, {
  groups: KINDS,
  groupOf: row => row.kind,
  text: row => [row.name, row.kind, row.scope],
  query,
});

describe('list grouping', () => {
  test('rows are grouped by kind, in the given kind order, keeping their order inside a group', () => {
    const groups = group();
    expect(groups.map(g => g.label)).toEqual(['Channel point reward', 'Twitch event', 'Viewer !command', 'Manual button', 'Other']);
    expect(groups[1]!.items.map(row => row.name)).toEqual(['Sub alert', 'Raid alert']);
  });

  test('a kind with no rows gets no heading, and each group carries its own count', () => {
    const groups = group();
    expect(groups.some(g => g.key === 'chat_phrase')).toBe(false);
    expect(groups.map(g => g.items.length)).toEqual([1, 2, 1, 1, 1]);
    expect(groupedCount(groups)).toBe(rows.length);
  });

  test('a row of an unknown kind lands in Other instead of vanishing', () => {
    expect(group().at(-1)).toEqual({ key: '__other', label: 'Other', items: [rows[5]!] });
  });

  test('the filter narrows rows and drops groups it empties', () => {
    const groups = group('alert');
    expect(groups.map(g => g.label)).toEqual(['Twitch event']);
    expect(groupedCount(groups)).toBe(2);
    expect(group('dev stream').flatMap(g => g.items.map(row => row.name))).toEqual(['Rubber duck']);
    expect(group('nothing like this')).toEqual([]);
  });

  test('every filter word has to match, in any field, ignoring case', () => {
    expect(matchesFilter(['Raid alert', 'twitch_event'], 'RAID twitch')).toBe(true);
    expect(matchesFilter(['Raid alert', 'twitch_event'], 'raid reward')).toBe(false);
    expect(matchesFilter(['Raid alert', null, undefined], '  ')).toBe(true);
  });
});

describe('unsaved change count', () => {
  const saved = { name: 'Raid alert', enabled: true, config: { eventKind: 'raid' }, actions: [{ actionId: 'a' }] };

  test('a draft equal to what was saved has no changes', () => {
    expect(changedFieldCount({ ...saved }, saved)).toBe(0);
    expect(changedFieldCount(null, saved)).toBe(0);
  });

  test('each changed top-level field counts once, however deep the edit', () => {
    expect(changedFieldCount({ ...saved, name: 'Raid!' }, saved)).toBe(1);
    expect(changedFieldCount({ ...saved, name: 'Raid!', config: { eventKind: 'sub' } }, saved)).toBe(2);
    expect(changedFieldCount({ ...saved, actions: [{ actionId: 'a' }, { actionId: 'b' }] }, saved)).toBe(1);
  });
});

describe('editor action bar state', () => {
  test('clean: nothing to save or discard, and it says so', () => {
    expect(actionBarState({ isNew: false, changes: 0, saving: false, problem: null })).toEqual({
      status: 'No unsaved changes', tone: 'clean', canSave: false, canDiscard: false,
    });
  });

  test('clean right after a save shows the saved note', () => {
    expect(actionBarState({ isNew: false, changes: 0, saving: false, problem: null, savedNote: 'Trigger saved' }).status)
      .toBe('Trigger saved');
  });

  test('dirty: counts the changes, and Save and Discard both work', () => {
    expect(actionBarState({ isNew: false, changes: 1, saving: false, problem: null, savedNote: 'Trigger saved' })).toEqual({
      status: '1 unsaved change', tone: 'dirty', canSave: true, canDiscard: true,
    });
    expect(actionBarState({ isNew: false, changes: 3, saving: false, problem: null }).status).toBe('3 unsaved changes');
  });

  test('dirty but invalid: the problem takes the status, Save waits, Discard still works', () => {
    expect(actionBarState({ isNew: false, changes: 2, saving: false, problem: 'Pick an action.' })).toEqual({
      status: 'Pick an action.', tone: 'invalid', canSave: false, canDiscard: true,
    });
  });

  test('a new item can always be discarded, and saved once valid', () => {
    expect(actionBarState({ isNew: true, changes: 0, saving: false, problem: 'Give it a name.' }))
      .toEqual({ status: 'Give it a name.', tone: 'invalid', canSave: false, canDiscard: true });
    expect(actionBarState({ isNew: true, changes: 0, saving: false, problem: null }))
      .toEqual({ status: 'New, not saved yet', tone: 'new', canSave: true, canDiscard: true });
  });

  test('while saving, neither button takes a press', () => {
    expect(actionBarState({ isNew: false, changes: 2, saving: true, problem: null })).toEqual({
      status: 'Saving…', tone: 'saving', canSave: false, canDiscard: false,
    });
  });
});

describe('EditorActionBar', () => {
  const html = (props: Partial<Parameters<typeof EditorActionBar>[0]> = {}) => renderToStaticMarkup(
    <EditorActionBar
      formId="f"
      noun="trigger"
      state={actionBarState({ isNew: false, changes: 1, saving: false, problem: null })}
      saving={false}
      onDiscard={() => undefined}
      onDelete={() => undefined}
      onTest={() => undefined}
      {...props}
    />,
  );

  test('Delete is first, Save is last and submits the editor form by id', () => {
    const out = html();
    const order = ['Delete trigger', '1 unsaved change', 'Test (dry run)', 'Discard', 'Save trigger'].map(text => out.indexOf(text));
    expect(order.every(index => index >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(out).toMatch(/<button class="btn-primary wb-save" type="submit" form="f">Save trigger<\/button>/);
    expect(out).toContain('class="modbtn danger wb-delete"');
  });

  test('Save is drawn even when clean, just not pressable', () => {
    const out = html({ state: actionBarState({ isNew: false, changes: 0, saving: false, problem: null }) });
    expect(out).toMatch(/<button class="btn-primary wb-save" type="submit" form="f" disabled="">Save trigger<\/button>/);
    expect(out).toContain('No unsaved changes');
  });

  test('an unsaved item has no Delete and no Test', () => {
    const out = html({ onDelete: undefined, onTest: undefined, state: actionBarState({ isNew: true, changes: 0, saving: false, problem: null }) });
    expect(out).not.toContain('Delete trigger');
    expect(out).not.toContain('Test (dry run)');
    expect(out).toContain('Save trigger');
  });
});

describe('one-line rows', () => {
  test('a row is one button: the name, then its chips', () => {
    const out = renderToStaticMarkup(
      <WorkbenchGroup label="Twitch event" count={2}>
        <WorkbenchRow name="Raid alert" selected onClick={() => undefined} chips={<span>global</span>} />
      </WorkbenchGroup>,
    );
    expect(out).toContain('Twitch event · 2');
    expect(out).toContain('<button type="button" class="wb-row is-selected" aria-current="true"><span class="wb-row-name">Raid alert</span><span class="wb-row-chips"><span>global</span></span></button>');
  });
});
