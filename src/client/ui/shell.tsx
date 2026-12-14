import React, { useState, useRef, useCallback } from 'react';
import { Icon } from './icons';
import { CrystalOrb } from '../crystalOrb';
import { isSettingsRoute, type DashboardRoute } from '../routing';
import { adCountdownValue, connectionsLine, NEXT_AD_LABEL, RUN_AD_ARMED_TITLE, RUN_AD_LABEL, runAdButtonText, STALE_SUB, UNKNOWN_VALUE } from './statBarText';
import { useHoldPress } from './armedPress';
import { useStatBarModel } from './statBarModel';
import type { DashboardStatus } from '../../shared/api';

type DragPos = { x: number; y: number; w: number; h: number };
type DragMemo = { sx: number; sy: number; ox: number; oy: number };

export function useDrag(initial: DragPos) {
  const [pos, setPos] = useState<DragPos>(initial);
  const [dragging, setDragging] = useState(false);
  const memo = useRef<DragMemo>({ sx: 0, sy: 0, ox: 0, oy: 0 });

  const onPointerDown = useCallback((e: React.PointerEvent) => {
    if ((e.target as HTMLElement).closest('.icon-btn, .popwin-resize')) return;
    const startX = e.clientX, startY = e.clientY;
    setDragging(true);
    setPos(p => {
      memo.current = { sx: startX, sy: startY, ox: p.x, oy: p.y };
      return p;
    });
    const move = (ev: PointerEvent) => {
      const m = memo.current;
      const nx = Math.max(4, Math.min(window.innerWidth - 120, m.ox + (ev.clientX - m.sx)));
      const ny = Math.max(48, Math.min(window.innerHeight - 60, m.oy + (ev.clientY - m.sy)));
      setPos(p => ({ ...p, x: nx, y: ny }));
    };
    const up = () => {
      setDragging(false);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }, []);

  return { pos, setPos, dragging, onPointerDown };
}

/* ---------------- NavBar ---------------- */

/** The classic layout's nav row. The default layout puts Brand, NavLinks and NavTools in the StatusBar (statusBar.tsx). */
export function NavBar({
  page,
  setPage,
  tweaksOpen,
  onTweaksToggle,
  channel,
  alert,
}: {
  page: DashboardRoute;
  setPage: (p: string) => void;
  tweaksOpen: boolean;
  onTweaksToggle: () => void;
  channel: string;
  alert?: React.ReactNode;
}) {
  const channelName = channel.trim();
  return (
    <div className="navbar">
      <Brand />
      <NavLinks page={page} setPage={setPage} />
      <div className="nav-spacer" />
      <NavTools tweaksOpen={tweaksOpen} onTweaksToggle={onTweaksToggle} channel={channelName} alert={alert} />
    </div>
  );
}

export function Brand() {
  return (
    <div className="brand">
      {/* The overlay's crystal orb; the mark.svg this replaced was never shipped and 404'd. */}
      <CrystalOrb variant="arcane" size={18} />
      <span className="wm">Narya</span>
    </div>
  );
}

export function NavLinks({ page, setPage }: { page: DashboardRoute; setPage: (p: string) => void }) {
  // Every settings section lives behind this one link now — the rail inside the settings
  // shell navigates between them, so the top nav stays three fixed destinations.
  const settingsActive = isSettingsRoute(page);
  return (
    <div className="navlinks">
      <button
        className={'navlink' + (page === 'dashboard' ? ' active' : '')}
        onClick={() => setPage('dashboard')}
      >
        dashboard
      </button>
      <button
        className={'navlink' + (page === 'viewers' || page === 'viewer' ? ' active' : '')}
        onClick={() => setPage('viewers')}
      >
        viewers
      </button>
      <button
        className={'navlink' + (settingsActive ? ' active' : '')}
        onClick={() => setPage('settings')}
      >
        settings
      </button>
    </div>
  );
}

/** The held-messages alert, the tablet link, the Display menu button and the channel initial. */
export function NavTools({
  tweaksOpen,
  onTweaksToggle,
  channel,
  alert,
}: {
  tweaksOpen: boolean;
  onTweaksToggle: () => void;
  channel: string;
  alert?: React.ReactNode;
}) {
  const channelName = channel.trim();
  return (
    <>
      {alert}
      <a className="nav-icon" href="/tablet" title="Tablet mode" aria-label="Tablet mode">
        <Icon name="dock" size={15} />
      </a>
      <button
        className={'nav-icon' + (tweaksOpen ? ' active' : '')}
        title="Display"
        aria-label="Display"
        aria-expanded={tweaksOpen}
        onClick={onTweaksToggle}
      >
        <Icon name="grid" size={15} />
      </button>
      {/* The channel's initial; with no channel set yet (a fresh install), a person
          outline rather than a "?" glyph standing in for an icon. */}
      <div className="nav-avatar" title={channelName ? undefined : 'No channel set'}>
        {channelName ? channelName.charAt(0).toUpperCase() : <Icon name="user" size={15} aria-hidden="true" />}
      </div>
    </>
  );
}

/* ---------------- StatBar ---------------- */

function Gauge({
  label,
  icon,
  className = '',
  children,
}: {
  label: string;
  icon?: React.ReactNode;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div className={'gauge ' + className}>
      <div className="gauge-label">{icon}{label}</div>
      {children}
    </div>
  );
}
/**
 * Go Live / End Stream, alone at the stat bar's far right, away from the routine
 * buttons. Ending the stream cannot be undone, so it is hold-to-confirm
 * (ui/armedPress.ts): no click or double-click can fire it. Going live is reversible
 * and stays a single press. A disabled button says why in its own visible sub-line.
 */
export function StreamLifecycleZone({
  streamActive,
  obsConnected,
  goLiveBusy,
  endStreamBusy,
  onGoLive,
  onEndStream,
}: {
  streamActive: boolean | null;
  obsConnected: boolean;
  goLiveBusy: boolean;
  endStreamBusy: boolean;
  onGoLive: () => void;
  onEndStream: () => void;
}) {
  return (
    <div className="stat-endzone">
      {/* One slot for both ends of the stream: OBS output decides which. */}
      {streamActive === true ? (
        <EndStreamHoldButton obsConnected={obsConnected} busy={endStreamBusy} onEndStream={onEndStream} />
      ) : (
        <button
          className="stat-lifecycle gold"
          type="button"
          title={obsConnected ? 'Switch to the starting scene and start OBS streaming' : 'OBS must be connected'}
          disabled={!obsConnected || goLiveBusy}
          onClick={onGoLive}
        >
          <span className="stat-lifecycle-label"><Icon name="play" size={13} />{goLiveBusy ? 'Starting' : 'Go Live'}</span>
          <small>{obsConnected ? 'starts OBS streaming' : 'OBS offline'}</small>
        </button>
      )}
    </div>
  );
}

function EndStreamHoldButton({ obsConnected, busy, onEndStream }: {
  obsConnected: boolean;
  busy: boolean;
  onEndStream: () => void;
}) {
  const disabled = !obsConnected || busy;
  const hold = useHoldPress({ onConfirm: onEndStream, disabled });
  const seconds = (hold.holdMs / 1000).toLocaleString('en-US');
  const sub = busy ? 'ending…' : !obsConnected ? 'OBS offline' : hold.holding ? 'keep holding…' : `hold ${seconds}s`;
  return (
    <button
      className={'stat-lifecycle danger stat-hold' + (hold.holding ? ' holding' : '')}
      type="button"
      title={!obsConnected ? 'OBS must be connected' : `Press and hold for ${seconds} seconds to stop OBS streaming`}
      aria-label={`End stream: press and hold for ${seconds} seconds`}
      disabled={disabled}
      style={{ '--hold-ms': `${hold.holdMs}ms` } as React.CSSProperties}
      {...hold.bind}
    >
      <span className="stat-hold-fill" aria-hidden="true" />
      <span className="stat-lifecycle-label"><Icon name="stop" size={13} />{busy ? 'Ending' : 'End Stream'}</span>
      <small>{sub}</small>
    </button>
  );
}

/** The classic layout's stat bar. The default layout's one-row header is StatusBar (statusBar.tsx). */
export function StatBar({
  clock24,
  starfield,
  onGoLive,
  onEndStream,
  onRunPreroll,
  onOpenStreamInfo,
  goLiveBusy,
  endStreamBusy,
  prerollBusy,
  actionMessage,
  twitchMissingScopes,
  streamActive,
  uptimeSeconds,
  uptimeSource,
  viewerCount,
  bitrateKbps,
  congestion,
  totalFrames,
  droppedFrames,
  laggedFrames,
  adBreakEndsAt,
  adScheduleStatus,
  adScheduleError,
  nextAdAt,
  adBreakDurationSeconds,
  prerollFreeTimeSeconds,
  snoozeCount,
  chatConnection,
  obsConnected,
  eventSubConnected,
  eventSubError,
  onReconnectEventSub,
  stale,
}: {
  clock24: boolean;
  starfield: boolean;
  onGoLive: () => void;
  onEndStream: () => void;
  onRunPreroll: () => void;
  onOpenStreamInfo: () => void;
  goLiveBusy: boolean;
  endStreamBusy: boolean;
  prerollBusy: boolean;
  actionMessage: string | null;
  twitchMissingScopes: string[];
  streamActive: boolean | null;
  uptimeSeconds: number | null;
  uptimeSource: 'twitch' | 'obs' | null;
  viewerCount: number | null;
  bitrateKbps: number | null;
  congestion: number | null;
  totalFrames: number | null;
  droppedFrames: number | null;
  laggedFrames: number | null;
  adBreakEndsAt: string | null;
  adScheduleStatus: 'available' | 'not_configured' | 'missing_scope' | 'unauthorized' | 'unavailable';
  adScheduleError: string | null;
  nextAdAt: string | null;
  adBreakDurationSeconds: number | null;
  prerollFreeTimeSeconds: number | null;
  snoozeCount: number | null;
  chatConnection: DashboardStatus['chatConnection'];
  obsConnected: boolean;
  eventSubConnected: boolean;
  eventSubError: string | null;
  onReconnectEventSub: () => void;
  /**
   * The backend is not answering (statusIsStale): every reading is last-known, so the
   * values dim and the sub-lines say so instead of claiming connected, live or a count.
   */
  stale: boolean;
}) {
  const {
    currentTime,
    uptime,
    uptimeSourceLabel,
    streamClass,
    adCountdown,
    adClass,
    adSub,
    viewers,
    health,
    healthDotClass,
    healthBars,
    prerollAvailable,
    prerollDisabledReason,
    preroll,
  } = useStatBarModel({
    clock24,
    onRunPreroll,
    prerollBusy,
    twitchMissingScopes,
    streamActive,
    uptimeSeconds,
    uptimeSource,
    viewerCount,
    bitrateKbps,
    congestion,
    totalFrames,
    droppedFrames,
    laggedFrames,
    adBreakEndsAt,
    adScheduleStatus,
    adScheduleError,
    nextAdAt,
    adBreakDurationSeconds,
    prerollFreeTimeSeconds,
    snoozeCount,
    obsConnected,
  });
  const streamLabel = streamActive === null ? UNKNOWN_VALUE : streamActive ? uptime : 'OFFLINE';

  return (
    <div className={'statbar' + (starfield ? ' starfield' : '') + (stale ? ' is-stale' : '')}>
      <Gauge label="Stream" className={'stream-gauge ' + streamClass} icon={<span className={'live-dot' + (streamActive ? '' : ' offline')} />}>
        <div className="gauge-value">{streamLabel}</div>
        {/* Always mounted, so going stale is announced (a region inserted with its text often is not). */}
        <span className="sr-only" role="status">{stale ? 'Narya is not answering. The stat bar shows last known values.' : ''}</span>
        <div className="gauge-sub">
          {stale ? STALE_SUB : `${uptimeSourceLabel} · ${connectionsLine({ chatConnection, eventSubConnected })}`}
          {!stale && eventSubError && !eventSubConnected && (
            <button
              className="eventsub-retry-btn"
              title="Re-authorize Twitch, then click to retry EventSub"
              onClick={onReconnectEventSub}
            >
              retry
            </button>
          )}
        </div>
      </Gauge>
      <Gauge label="Local time">
        <div className="gauge-value">{currentTime}</div>
      </Gauge>
      <Gauge label={NEXT_AD_LABEL} className={adClass}>
        <div className="gauge-value">{adCountdownValue(adCountdown)}</div>
        <div className="gauge-sub" title={stale ? undefined : adSub.title}>{stale ? STALE_SUB : adSub.text}</div>
      </Gauge>
      <Gauge label="Actions">
        <div className="stat-actions">
          <button
            className={'stat-action' + (preroll.armed ? ' armed' : '')}
            type="button"
            title={preroll.armed ? RUN_AD_ARMED_TITLE : prerollDisabledReason}
            disabled={!prerollAvailable || prerollBusy}
            onClick={preroll.onClick}
            onBlur={preroll.onBlur}
          >
            <Icon name="play" size={13} />
            <span>{runAdButtonText({ busy: prerollBusy, armed: preroll.armed })}</span>
          </button>
          <button
            className="stat-action"
            type="button"
            title="Edit stream information"
            onClick={onOpenStreamInfo}
          >
            <Icon name="edit" size={13} />
            <span>Info</span>
          </button>
        </div>
        <div className="gauge-sub">{actionMessage ?? `${RUN_AD_LABEL.toLowerCase()} · stream info`}</div>
      </Gauge>
      <Gauge label="Viewers" icon={<Icon name="users" size={11} />}>
        <div className="gauge-value">{viewers.value}</div>
        <div className="gauge-sub">{stale ? STALE_SUB : viewers.sub}</div>
      </Gauge>
      <Gauge label="Stream health">
        <div className="gauge-value health">
          <span className={'health-dot ' + healthDotClass} />
          <span className="health-value">
            {health.value}<small>{health.unit}</small>
          </span>
          <span className="health-bars">
            {healthBars.map((h, i) => (
              <i key={i} style={{ height: h }} />
            ))}
          </span>
        </div>
        <div className="gauge-sub">{stale ? STALE_SUB : health.sub}</div>
      </Gauge>
      <StreamLifecycleZone
        streamActive={streamActive}
        obsConnected={obsConnected}
        goLiveBusy={goLiveBusy}
        endStreamBusy={endStreamBusy}
        onGoLive={onGoLive}
        onEndStream={onEndStream}
      />
    </div>
  );
}

/* ---------------- Panel ---------------- */

export function Panel({
  id,
  title,
  count,
  dot = true,
  popped,
  onPop,
  className = '',
  bodyClass = '',
  footer,
  tabs,
  activeTab,
  onTabChange,
  headerActions,
  titleHidden = false,
  children,
}: {
  id: string;
  title: string;
  count?: React.ReactNode;
  dot?: boolean;
  popped: boolean;
  onPop: (id: string, on: boolean) => void;
  className?: string;
  bodyClass?: string;
  footer?: React.ReactNode;
  tabs?: Array<{ id: string; label: string; badge?: number }>;
  activeTab?: string;
  onTabChange?: (id: string) => void;
  headerActions?: React.ReactNode;
  /** Drop the header title when a tab strip already names the panel. `title` still labels the popout. */
  titleHidden?: boolean;
  children: React.ReactNode;
}) {
  if (popped) {
    return (
      <div className={'panel ghost ' + className} data-panel-id={id}>
        <div className="ghost-inner">
          <Icon name="popout" size={20} />
          <div className="gi-title">{title} · popped out</div>
          <div className="gi-sub">floating window — drag it anywhere</div>
          <button className="modbtn gold" onClick={() => onPop(id, false)}>re-dock</button>
        </div>
      </div>
    );
  }
  return (
    <div className={'panel ' + className} data-panel-id={id}>
      <div className="panel-head">
        <span className="panel-title">
          {dot && <span className="tdot" />}
          {!titleHidden && title}
        </span>
        {tabs && tabs.length > 0 && (
          <div className="panel-tabs">
            {tabs.map(t => (
              <button
                key={t.id}
                className={'panel-tab' + (activeTab === t.id ? ' active' : '')}
                onClick={() => onTabChange?.(t.id)}
                type="button"
              >
                {t.label}
                {t.badge ? <span className="panel-tab-badge">{t.badge}</span> : null}
              </button>
            ))}
          </div>
        )}
        {count != null && <span className="panel-count">{count}</span>}
        <span className="panel-actions">
          {headerActions}
          <button className="icon-btn" title="Pop out" aria-label="Pop out" onClick={() => onPop(id, true)}>
            <Icon name="popout" />
          </button>
        </span>
      </div>
      <div className={'panel-body ' + bodyClass}>{children}</div>
      {footer}
    </div>
  );
}

/* ---------------- PopWindow ---------------- */

export function PopWindow({
  id,
  title,
  initial,
  onClose,
  footer,
  children,
}: {
  id: string;
  title: string;
  initial: DragPos;
  onClose: (id: string) => void;
  footer?: React.ReactNode;
  children: React.ReactNode;
}) {
  const { pos, setPos, dragging, onPointerDown } = useDrag(initial);

  const startResize = (e: React.PointerEvent) => {
    e.stopPropagation();
    const sx = e.clientX, sy = e.clientY, ow = pos.w, oh = pos.h;
    const move = (ev: PointerEvent) =>
      setPos(p => ({
        ...p,
        w: Math.max(280, ow + (ev.clientX - sx)),
        h: Math.max(200, oh + (ev.clientY - sy)),
      }));
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  return (
    <div
      className={'popwin' + (dragging ? ' dragging' : '')}
      data-pop-id={id}
      style={{ left: pos.x, top: pos.y, width: pos.w, height: pos.h }}
    >
      <div className="popwin-head" onPointerDown={onPointerDown}>
        <span className="grip">
          <i /><i /><i /><i /><i /><i />
        </span>
        <span className="popwin-title">{title}</span>
        <span className="panel-actions">
          <button className="icon-btn" title="Re-dock" aria-label="Re-dock" onClick={() => onClose(id)}>
            <Icon name="dock" />
          </button>
        </span>
      </div>
      <div className="popwin-body">{children}</div>
      {footer}
      <div className="popwin-resize" onPointerDown={startResize} />
    </div>
  );
}
