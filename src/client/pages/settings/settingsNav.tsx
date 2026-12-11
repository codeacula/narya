import React from 'react';
import type { SettingsRoute } from '../../routing';

/**
 * Cross-section links inside Settings, and the rail's refresh.
 *
 * - `openIn(route, id)` goes to another section with one item open in its editor: the
 *   trigger editor's "open action →". Navigation goes through the shell's own
 *   `onNavigate`, so the unsaved-edit guard asks first; a refused move drops the request.
 * - The target page reads its request with `useOpenRequest(route, ready, open)` and
 *   opens the item once its list has loaded.
 * - `refreshRail()` re-reads the rail's counts and dots after a page saved or deleted.
 *
 * The default (no provider) does nothing, so a page renders the same in a test.
 */
export type OpenRequest = { route: SettingsRoute; id: string; nonce: number };

export type SettingsNav = {
  openIn: (route: SettingsRoute, id: string) => void;
  /** Go to another section, through the same guard as the rail. */
  goTo: (route: SettingsRoute) => void;
  openRequest: OpenRequest | null;
  clearOpenRequest: (nonce: number) => void;
  refreshRail: () => void;
};

const NOOP: SettingsNav = {
  openIn: () => undefined,
  goTo: () => undefined,
  openRequest: null,
  clearOpenRequest: () => undefined,
  refreshRail: () => undefined,
};

export const SettingsNavContext = React.createContext<SettingsNav>(NOOP);

export function useSettingsNav(): SettingsNav {
  return React.useContext(SettingsNavContext);
}

/**
 * Open the item another section asked for, once `ready` (the list has loaded). The
 * request is cleared once acted on, so it opens once and never again on a reload.
 */
export function useOpenRequest(route: SettingsRoute, ready: boolean, open: (id: string) => void): void {
  const { openRequest, clearOpenRequest } = useSettingsNav();
  const openRef = React.useRef(open);
  openRef.current = open;
  React.useEffect(() => {
    if (!openRequest || openRequest.route !== route || !ready) return;
    clearOpenRequest(openRequest.nonce);
    openRef.current(openRequest.id);
  }, [openRequest, route, ready, clearOpenRequest]);
}

/** The provider state the settings shell owns. */
export function useSettingsNavState(
  onNavigate: (route: SettingsRoute) => Promise<boolean> | void,
  refreshRail: () => void,
): SettingsNav {
  const [openRequest, setOpenRequest] = React.useState<OpenRequest | null>(null);
  const nonceRef = React.useRef(0);

  const clearOpenRequest = React.useCallback((nonce: number) => {
    setOpenRequest(current => (current && current.nonce === nonce ? null : current));
  }, []);

  const openIn = React.useCallback((route: SettingsRoute, id: string) => {
    nonceRef.current += 1;
    const nonce = nonceRef.current;
    setOpenRequest({ route, id, nonce });
    void Promise.resolve(onNavigate(route)).then(moved => {
      if (moved === false) clearOpenRequest(nonce);
    });
  }, [onNavigate, clearOpenRequest]);

  const goTo = React.useCallback((route: SettingsRoute) => { void onNavigate(route); }, [onNavigate]);

  return React.useMemo(
    () => ({ openIn, goTo, openRequest, clearOpenRequest, refreshRail }),
    [openIn, goTo, openRequest, clearOpenRequest, refreshRail],
  );
}
