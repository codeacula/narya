import React from 'react';
import type { DashboardStatus } from '../../../shared/api';
import type { SettingsRoute } from '../../routing';
import { isRailSearchShortcut, railGroups, settingsSection } from './sections';
import { SettingsHeader } from './shared';
import { connectionsRailWarning, type ConnectionsFreshness } from './connectionCopy';
import { railFacts, type RailFacts, type RailFactsInput } from './railFacts';
import { SettingsNavContext, useSettingsNavState } from './settingsNav';
import {
  getActions,
  getAutomationTriggers,
  getCategoryModules,
  getCounters,
  getMediaAssets,
  getQuotes,
} from '../../services/dashboard';
import { ConnectionsSettingsPage } from '../SettingsPage';
import { AppsPage } from './AppsPage';
import { GoLiveSection } from './GoLiveSection';
import { WindDownSection } from './WindDownSection';
import { SceneTextSection } from './SceneTextSection';
import { ContentSection } from './ContentSection';
import { TtsSection } from './TtsSection';
import { LlmSection } from './LlmSection';
import { ActionsSettingsPage } from './ActionsPage';
import { AutomationSettingsPage } from './AutomationPage';
import { ModulesSettingsPage } from './ModulesPage';
import { CountersPage } from './CountersPage';
import { ChecklistsPage } from './ChecklistsPage';
import { ViewerRewardsPage } from '../ViewerRewardsPage';
import { StreamCategoriesPage } from '../StreamCategoriesPage';
import { QuotesPage } from './QuotesPage';
import { QueuesPage } from './QueuesPage';

/**
 * Counts and dots for the rail, read from the same list endpoints the pages use. Each
 * list stands alone: one that fails just shows no count. Viewer rewards are left out
 * on purpose: their list is a Twitch API call, and the rail should not spend one on
 * every visit to Settings.
 */
function useRailFacts(route: SettingsRoute): { facts: RailFacts; refresh: () => void } {
  const [facts, setFacts] = React.useState<RailFacts>({ counts: {}, attention: {} });
  const [attempt, setAttempt] = React.useState(0);
  const refresh = React.useCallback(() => setAttempt(n => n + 1), []);

  // Re-read on every section change too: whatever the last page saved shows up as soon
  // as the operator moves on.
  React.useEffect(() => {
    let cancelled = false;
    const settle = <T,>(promise: Promise<T>) => promise.then(value => value, () => undefined);
    void Promise.all([
      settle(getAutomationTriggers()),
      settle(getActions()),
      settle(getCategoryModules().then(response => response.modules)),
      settle(getCounters().then(response => response.counters)),
      settle(getQuotes()),
      settle(getMediaAssets()),
    ]).then(([triggers, actions, modules, counters, quotes, assets]) => {
      if (cancelled) return;
      const input: RailFactsInput = { triggers, actions, modules, counters, quotes, assets };
      setFacts(railFacts(input));
    });
    return () => { cancelled = true; };
  }, [route, attempt]);

  return { facts, refresh };
}

/**
 * The left rail: a search box (`/` jumps to it), then the sections grouped by job.
 * Sections hang off a single hairline meridian; the active one lights its node gold.
 * A list section shows how many items it holds, and a section Narya knows needs you
 * carries a warning dot, said again in words at the foot of the rail.
 */
function SettingsRail({
  active,
  onNavigate,
  attention,
  counts,
}: {
  active: SettingsRoute;
  onNavigate: (route: SettingsRoute) => void;
  attention: Partial<Record<SettingsRoute, string>>;
  counts: Partial<Record<SettingsRoute, number>>;
}) {
  const [query, setQuery] = React.useState('');
  const searchRef = React.useRef<HTMLInputElement>(null);
  const groups = railGroups(query);
  const firstMatch = groups[0]?.sections[0] ?? null;

  React.useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (!isRailSearchShortcut({
        key: event.key,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
        altKey: event.altKey,
        targetTag: target?.tagName,
        targetEditable: target?.isContentEditable,
      })) return;
      // A dialog (the unsaved-changes confirm) owns the keyboard while it is open.
      if (document.querySelector('[role="dialog"][aria-modal="true"], [role="alertdialog"]')) return;
      event.preventDefault();
      searchRef.current?.focus();
      searchRef.current?.select();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  const notes = groups.length === 0 && query
    ? []
    : (Object.entries(attention) as Array<[SettingsRoute, string]>);

  return (
    <nav className="settings-rail" aria-label="Settings sections">
      <div className="rail-search">
        <input
          ref={searchRef}
          type="search"
          className="rail-search-input"
          placeholder="Search settings"
          aria-label="Search settings"
          aria-keyshortcuts="/"
          value={query}
          onChange={event => setQuery(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Escape') {
              if (query) setQuery('');
              else event.currentTarget.blur();
            } else if (event.key === 'Enter' && firstMatch) {
              event.preventDefault();
              onNavigate(firstMatch.id);
            }
          }}
        />
        {query ? null : <kbd className="rail-search-kbd" aria-hidden="true">/</kbd>}
      </div>
      <div className="rail-meridian">
        {groups.length === 0 ? (
          <p className="rail-no-match" role="status">No section matches “{query.trim()}”.</p>
        ) : groups.map(group => (
          <div className="rail-group" key={group.id}>
            <h2 className="rail-group-label">{group.label}</h2>
            <ul className="rail-list">
              {group.sections.map(section => {
                const warning = attention[section.id];
                const count = counts[section.id];
                return (
                  <li key={section.id}>
                    <button
                      type="button"
                      className={'rail-item' + (active === section.id ? ' active' : '') + (warning ? ' warn' : '')}
                      aria-current={active === section.id ? 'page' : undefined}
                      title={warning ?? undefined}
                      onClick={() => onNavigate(section.id)}
                    >
                      <span className="rail-node" aria-hidden="true" />
                      <span className="rail-label">{section.label}</span>
                      {count !== undefined ? (
                        <span className="rail-count" aria-label={`${count} ${count === 1 ? 'item' : 'items'}`}>{count}</span>
                      ) : null}
                      {warning ? <span className="rail-warn" role="img" aria-label={warning} /> : null}
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>
      {notes.length > 0 ? (
        <ul className="rail-notes" aria-label="Needs attention">
          {notes.map(([route, text]) => (
            <li key={route}>
              <button type="button" className="rail-note" onClick={() => onNavigate(route)}>
                <b>{settingsSection(route).label}:</b> {text}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </nav>
  );
}

function SettingsBody({
  route,
  status,
  freshness,
  onTwitchDisconnected,
}: {
  route: SettingsRoute;
  status: DashboardStatus;
  freshness: ConnectionsFreshness;
  onTwitchDisconnected: () => void;
}) {
  switch (route) {
    case 'settings':
      return (
        <ConnectionsSettingsPage
          status={status}
          freshness={freshness}
          onTwitchDisconnected={onTwitchDisconnected}
        />
      );
    case 'apps':
      return <AppsPage />;
    case 'golive':
      return <><SettingsHeader section="golive" /><GoLiveSection /></>;
    case 'winddown':
      return <><SettingsHeader section="winddown" /><WindDownSection /></>;
    case 'scenes':
      return <><SettingsHeader section="scenes" /><SceneTextSection /></>;
    case 'categories':
      return <StreamCategoriesPage />;
    case 'rewards':
      return <ViewerRewardsPage />;
    case 'quotes':
      return <QuotesPage />;
    case 'actions':
      return <ActionsSettingsPage />;
    case 'automation':
      return <AutomationSettingsPage />;
    case 'modules':
      return <ModulesSettingsPage />;
    case 'counters':
      return <CountersPage />;
    case 'content':
      return <ContentSection />;
    case 'checklists':
      return <ChecklistsPage />;
    case 'speech':
      return <><SettingsHeader section="speech" /><TtsSection /></>;
    case 'queues':
      return <QueuesPage />;
    case 'ai':
      return <><SettingsHeader section="ai" /><LlmSection /></>;
  }
}

export function SettingsShell({
  route,
  status,
  freshness,
  onNavigate,
  onTwitchDisconnected,
}: {
  route: SettingsRoute;
  status: DashboardStatus;
  /** Whether `status` is something Narya reported, and recently (connectionCopy.ts). */
  freshness: ConnectionsFreshness;
  /** Resolves false when the unsaved-edit guard kept the operator where they were. */
  onNavigate: (route: SettingsRoute) => Promise<boolean> | void;
  onTwitchDisconnected: () => void;
}) {
  const { facts, refresh } = useRailFacts(route);
  const nav = useSettingsNavState(onNavigate, refresh);

  // Twitch auth is the one settings failure the operator can be looking away from: every
  // other section is inert until it works. Flag it on the rail from wherever they are.
  const attention: Partial<Record<SettingsRoute, string>> = {};
  const connectionsWarning = connectionsRailWarning(status, freshness);
  if (connectionsWarning) attention.settings = connectionsWarning;
  Object.assign(attention, facts.attention);

  const workbench = settingsSection(route).workbench === true;

  return (
    <SettingsNavContext.Provider value={nav}>
      <div className="settings-shell">
        <SettingsRail
          active={route}
          onNavigate={next => { void onNavigate(next); }}
          attention={attention}
          counts={facts.counts}
        />
        <div className={'settings-canvas' + (workbench ? ' settings-canvas--workbench' : '')}>
          {/* Keyed by route so switching sections replays the rise-in, and so a section
              never inherits the scroll-restored state of the one before it. */}
          <div className="settings-measure" key={route}>
            <SettingsBody
              route={route}
              status={status}
              freshness={freshness}
              onTwitchDisconnected={onTwitchDisconnected}
            />
          </div>
        </div>
      </div>
    </SettingsNavContext.Provider>
  );
}
