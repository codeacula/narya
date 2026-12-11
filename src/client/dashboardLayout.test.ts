import { beforeEach, describe, expect, test } from 'bun:test';
import {
  CLASSIC_LAYOUT_KEY,
  THREE_COLUMN_MIN_WIDTH,
  loadClassicLayout,
  pickDashboardLayout,
  saveClassicLayout,
} from './dashboardLayout';

// bun's test runtime has no DOM, and these helpers only need get/set/clear. Installed
// per test, since other test files install their own stand-in on the same global.
const store = new Map<string, string>();
const fakeStorage = {
  getItem: (key: string) => store.get(key) ?? null,
  setItem: (key: string, value: string) => { store.set(key, value); },
  removeItem: (key: string) => { store.delete(key); },
  clear: () => { store.clear(); },
};

describe('pickDashboardLayout: width breakpoint', () => {
  test('three columns from 1600px wide', () => {
    expect(THREE_COLUMN_MIN_WIDTH).toBe(1600);
    expect(pickDashboardLayout({ viewportWidth: 1600, classic: false })).toBe('three-column');
    expect(pickDashboardLayout({ viewportWidth: 1920, classic: false })).toBe('three-column');
    expect(pickDashboardLayout({ viewportWidth: 2560, classic: false })).toBe('three-column');
  });

  test('two columns below 1600px', () => {
    expect(pickDashboardLayout({ viewportWidth: 1599, classic: false })).toBe('two-column');
    expect(pickDashboardLayout({ viewportWidth: 1440, classic: false })).toBe('two-column');
    expect(pickDashboardLayout({ viewportWidth: 800, classic: false })).toBe('two-column');
  });
});

describe('pickDashboardLayout: classic switch', () => {
  test('classic wins at every width', () => {
    for (const viewportWidth of [800, 1440, 1599, 1600, 1920, 2560]) {
      expect(pickDashboardLayout({ viewportWidth, classic: true })).toBe('classic');
    }
  });
});

describe('classic layout persistence', () => {
  beforeEach(() => {
    (globalThis as { localStorage?: unknown }).localStorage = fakeStorage;
    store.clear();
  });

  test('defaults to the new layout', () => {
    expect(loadClassicLayout()).toBe(false);
  });

  test('round-trips on and off', () => {
    saveClassicLayout(true);
    expect(store.get(CLASSIC_LAYOUT_KEY)).toBe('true');
    expect(loadClassicLayout()).toBe(true);
    saveClassicLayout(false);
    expect(loadClassicLayout()).toBe(false);
  });

  test('anything but a stored true is off', () => {
    for (const raw of ['"true"', '1', 'null', '{}', 'not json']) {
      store.set(CLASSIC_LAYOUT_KEY, raw);
      expect(loadClassicLayout()).toBe(false);
    }
  });
});
