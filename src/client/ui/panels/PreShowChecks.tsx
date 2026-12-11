import React from 'react';
import type { GoLiveSettings, DiscordStatus, StreamInfo } from '../../../shared/api';
import { getDiscordStatus, getGoLiveSettings, getStreamInfo } from '../../services/dashboard';
import { preShowChecks, preShowTally, type Loaded, type PreShowCheck, type PreShowFix, type PreShowInputs } from '../../preShowChecks';
import type { ChecklistControls } from './ChecklistPanel';
import type { SettingsRoute } from '../../routing';

/** One fetch per mount (and per `version` bump), with its load state. */
function useFetched<T>(fetcher: () => Promise<T>, version: number): Loaded<T> {
  const [state, setState] = React.useState<Loaded<T>>({ status: 'loading', value: null });
  const fetchRef = React.useRef(fetcher);
  fetchRef.current = fetcher;
  React.useEffect(() => {
    let cancelled = false;
    // A re-read keeps the value it had: a check does not flicker to unknown and back.
    setState(current => ({ status: current.status === 'loaded' ? 'loaded' : 'loading', value: current.value }));
    fetchRef.current()
      .then(value => { if (!cancelled) setState({ status: 'loaded', value }); })
      .catch((caught: unknown) => {
        console.error('Pre-show check could not read its source:', caught);
        if (!cancelled) setState({ status: 'failed', value: null });
      });
    return () => { cancelled = true; };
  }, [version]);
  return state;
}

const GLYPH: Record<PreShowCheck['state'], string> = { ok: '✓', warn: '!', unknown: '?' };

/**
 * The pre-show "ready to go live" list, shown at the top of Live controls while the
 * stream is offline. Each row is a check from preShowChecks (state Narya already has)
 * with a one-tap fix: a settings page, the stream-info editor, or the checklist's
 * on-stream switch.
 *
 * Title & category and the Discord go-live settings are read once when this mounts
 * (the dashboard page) and again after a stream-info save (`streamInfoVersion`).
 */
export function PreShowChecks({
  statusKnown,
  obsConnected,
  twitchAuthenticated,
  checklistControls,
  gameId,
  gameName,
  streamInfoVersion,
  onNavigate,
  onOpenStreamInfo,
}: {
  statusKnown: boolean;
  obsConnected: boolean;
  twitchAuthenticated: boolean;
  checklistControls: ChecklistControls;
  gameId: string | null;
  gameName: string | null;
  streamInfoVersion: number;
  onNavigate: (route: SettingsRoute) => void;
  onOpenStreamInfo: () => void;
}) {
  const streamInfo = useFetched<StreamInfo>(getStreamInfo, streamInfoVersion);
  const goLive = useFetched<GoLiveSettings>(getGoLiveSettings, 0);
  const discord = useFetched<DiscordStatus>(getDiscordStatus, 0);
  const checklists = checklistControls;
  const inputs: PreShowInputs = {
    statusKnown,
    obsConnected,
    twitchAuthenticated,
    streamInfo,
    goLive,
    discord,
    checklists: { status: checklists.status, value: checklists.status === 'loaded' ? checklists.state : null },
    gameId,
    gameName,
  };
  const checks = preShowChecks(inputs);

  const runFix = (fix: PreShowFix) => {
    if (fix.kind === 'settings') onNavigate(fix.route);
    else if (fix.kind === 'stream-info') onOpenStreamInfo();
    else {
      const turnOn = () => checklists.setShow(true);
      if (checklists.state.activeChecklistId === fix.checklistId) void turnOn();
      else void checklists.setActive(fix.checklistId).then(ok => (ok ? turnOn() : false));
    }
  };

  return (
    <section className="lc-section lc-preshow" aria-label="Ready to go live">
      <div className="lc-eyebrow">
        <span>ready to go live</span>
        <span>{preShowTally(checks)}</span>
      </div>
      <ul className="lc-checks">
        {checks.map(check => (
          <li key={check.id} className={`lc-check lc-check--${check.state}`}>
            <span className="lc-check-glyph" aria-hidden="true">{GLYPH[check.state]}</span>
            <span className="lc-check-text">
              <span className="lc-check-label">{check.label}</span>
              {check.detail ? <em className="lc-check-detail">{check.detail}</em> : null}
            </span>
            {check.fix ? (
              <button type="button" className="lc-check-fix" disabled={check.fix.kind === 'checklist-on' && checklists.busy} onClick={() => runFix(check.fix!)}>
                {check.fix.label}
              </button>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
