import { beforeEach, describe, expect, test } from 'bun:test';
import { DEFAULT_RIGHT_TAB, RIGHT_TAB_KEY, RIGHT_TABS, loadRightTab, saveRightTab } from './rightTab';

// bun's test runtime has no DOM, and these helpers only need get/set/clear. Installed
// per test, since other test files install their own stand-in on the same global.
const store = new Map<string, string>();
const fakeStorage = {
  getItem: (key: string) => store.get(key) ?? null,
  setItem: (key: string, value: string) => { store.set(key, value); },
  removeItem: (key: string) => { store.delete(key); },
  clear: () => { store.clear(); },
};

describe('dashboard right-panel tab persistence', () => {
  beforeEach(() => {
    (globalThis as { localStorage?: unknown }).localStorage = fakeStorage;
    store.clear();
  });

  test('defaults to Viewers with nothing stored', () => {
    expect(loadRightTab()).toBe('chatters');
    expect(DEFAULT_RIGHT_TAB).toBe('chatters');
  });

  test('every tab survives a save and reload', () => {
    for (const tab of RIGHT_TABS) {
      saveRightTab(tab);
      expect(loadRightTab()).toBe(tab);
    }
    expect(JSON.parse(store.get(RIGHT_TAB_KEY) ?? 'null')).toBe('queues');
  });

  test('a stored value that is not a tab falls back to Viewers', () => {
    store.set(RIGHT_TAB_KEY, JSON.stringify('quickactions'));
    expect(loadRightTab()).toBe('chatters');
    store.set(RIGHT_TAB_KEY, 'not json');
    expect(loadRightTab()).toBe('chatters');
    store.set(RIGHT_TAB_KEY, JSON.stringify(3));
    expect(loadRightTab()).toBe('chatters');
  });

  test('the Checklist tab is gone (the checklist is in Live controls); a stored one opens Viewers', () => {
    expect(RIGHT_TABS as readonly string[]).not.toContain('checklist');
    store.set(RIGHT_TAB_KEY, JSON.stringify('checklist'));
    expect(loadRightTab()).toBe('chatters');
  });

  // Held messages live in Needs you now. A dashboard that last had AutoMod open reloads
  // onto Viewers rather than an empty or broken tab.
  test('the AutoMod tab is gone (holds are in Needs you); a stored one opens Viewers', () => {
    expect(RIGHT_TABS as readonly string[]).not.toContain('automod');
    store.set(RIGHT_TAB_KEY, JSON.stringify('automod'));
    expect(loadRightTab()).toBe('chatters');
  });
});
