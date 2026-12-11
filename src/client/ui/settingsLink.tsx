import React from 'react';
import type { SettingsRoute } from '../routing';
import { settingsLink } from '../pages/settings/sections';

/**
 * A link to a settings section that reads the way the rail does ("Settings → Media")
 * and goes where the rail goes. The label and the path both come from
 * `SETTINGS_SECTIONS` (`settingsLink`), so renaming or moving a section moves every
 * pointer to it; there is deliberately no way to pass other words.
 *
 * Inside the dashboard a plain click changes page the dashboard's way, through the
 * unsaved-edit guard (`useSettingsLinkNavigation`). Anywhere else (the tablet, a
 * modified click) it is an ordinary link to the same URL.
 */

type Navigate = (route: SettingsRoute) => void;

// The dashboard page's guarded page change, while one is mounted. Module state rather
// than context: toasts render above the dashboard page (main.tsx), outside any
// provider it could offer.
let navigateInApp: Navigate | null = null;

/** Called once by the dashboard page so settings links change page without a reload. */
export function useSettingsLinkNavigation(navigate: Navigate): void {
  React.useEffect(() => {
    navigateInApp = navigate;
    return () => {
      if (navigateInApp === navigate) navigateInApp = null;
    };
  }, [navigate]);
}

export function SettingsLink({ section, className }: { section: SettingsRoute; className?: string }) {
  const link = settingsLink(section);
  const onClick = (event: React.MouseEvent<HTMLAnchorElement>) => {
    const navigate = navigateInApp;
    if (!navigate || event.defaultPrevented || event.button !== 0) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    navigate(section);
  };
  return (
    <a className={'settings-link' + (className ? ` ${className}` : '')} href={link.href} onClick={onClick}>
      {link.label}
    </a>
  );
}
