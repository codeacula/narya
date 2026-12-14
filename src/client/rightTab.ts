import React from 'react';
import { loadStoredJson, saveStoredJson } from './storage';

/**
 * The dashboard's tabbed panel (Viewers / Activity / Shoutouts / Queues).
 * The tab the operator last picked survives a reload: it is the panel they keep open
 * during a stream, and snapping back to Viewers on every refresh undid that choice.
 *
 * There was a Checklist tab; the checklist now lives in the Live controls column. There
 * was an AutoMod tab; held messages, their detail and the recently resolved list now
 * live in Needs you. A stored 'checklist' or 'automod' falls back to Viewers like any
 * other value that is no longer a tab.
 */
export const RIGHT_TABS = ['chatters', 'activity', 'shoutouts', 'queues'] as const;
export type RightTab = typeof RIGHT_TABS[number];

export const DEFAULT_RIGHT_TAB: RightTab = 'chatters';
export const RIGHT_TAB_KEY = 'dashboardRightTab';

export function isRightTab(value: unknown): value is RightTab {
  return typeof value === 'string' && (RIGHT_TABS as readonly string[]).includes(value);
}

/** The stored tab, or Viewers when nothing (or something no longer a tab) is stored. */
export function loadRightTab(): RightTab {
  return loadStoredJson<RightTab>(
    RIGHT_TAB_KEY,
    raw => (isRightTab(raw) ? raw : DEFAULT_RIGHT_TAB),
    () => DEFAULT_RIGHT_TAB,
  );
}

export function saveRightTab(tab: RightTab): void {
  saveStoredJson(RIGHT_TAB_KEY, tab);
}

/** `useState` for the tab, seeded from and written back to localStorage. */
export function usePersistentRightTab(): [RightTab, (tab: RightTab) => void] {
  const [tab, setTab] = React.useState<RightTab>(loadRightTab);
  const select = React.useCallback((next: RightTab) => {
    setTab(next);
    saveRightTab(next);
  }, []);
  return [tab, select];
}
