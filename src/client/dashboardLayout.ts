import React from 'react';
import { loadStoredJson, saveStoredJson } from './storage';

/**
 * Which arrangement the dashboard page uses.
 *
 * - `three-column`: chat (capped width), the Attention feed tall in the middle with the
 *   tabbed panel under it, and Live controls on the right. Needs a wide window.
 * - `two-column`: the same top status bar over the older chat | controls+attention+tabs
 *   columns, for windows too narrow for three.
 * - `classic`: the old two-row header (nav row + stat bar) over the two columns, exactly
 *   as before the 2026-12 redesign. Opt-in from the Display menu, and temporary.
 */
export type DashboardLayout = 'three-column' | 'two-column' | 'classic';

/** The narrowest window that gets three columns. */
export const THREE_COLUMN_MIN_WIDTH = 1600;

export function pickDashboardLayout({ viewportWidth, classic }: { viewportWidth: number; classic: boolean }): DashboardLayout {
  if (classic) return 'classic';
  return viewportWidth >= THREE_COLUMN_MIN_WIDTH ? 'three-column' : 'two-column';
}

export const CLASSIC_LAYOUT_KEY = 'dashboardClassicLayout';

/** Off unless the operator switched it on; anything but a stored `true` is off. */
export function loadClassicLayout(): boolean {
  return loadStoredJson<boolean>(CLASSIC_LAYOUT_KEY, raw => raw === true, () => false);
}

export function saveClassicLayout(on: boolean): void {
  saveStoredJson(CLASSIC_LAYOUT_KEY, on);
}

/** The Display menu's "Classic layout" switch, persisted in localStorage. */
export function useClassicLayout(): [boolean, (on: boolean) => void] {
  const [classic, setClassic] = React.useState<boolean>(loadClassicLayout);
  const select = React.useCallback((on: boolean) => {
    setClassic(on);
    saveClassicLayout(on);
  }, []);
  return [classic, select];
}

/** The window's width, following resizes. */
export function useViewportWidth(): number {
  const [width, setWidth] = React.useState(() => (typeof window === 'undefined' ? 0 : window.innerWidth));
  React.useEffect(() => {
    const update = () => setWidth(window.innerWidth);
    update();
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, []);
  return width;
}
