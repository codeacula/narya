import React from 'react';
import { Icon } from './icons';
import { Brand, NavLinks, NavTools, StreamLifecycleZone, type StatBar } from './shell';
import { useStatBarModel } from './statBarModel';
import { adCountdownValue, adGaugeSub, healthShortSub, NEXT_AD_LABEL, RUN_AD_ARMED_TITLE, runAdButtonText, STALE_SUB, streamStatusSub, UNKNOWN_VALUE } from './statBarText';
import type { DashboardRoute } from '../routing';

type StatBarProps = React.ComponentProps<typeof StatBar>;

export type StatusBarProps = Omit<StatBarProps, 'starfield'> & {
  page: DashboardRoute;
  setPage: (page: string) => void;
  tweaksOpen: boolean;
  onTweaksToggle: () => void;
  channel: string;
  /** The held-messages alert, shown among the nav tools when AutoMod is holding messages. */
  alert?: React.ReactNode;
  /** The OBS program scene (sceneReading). */
  scene: { value: string; sub: string | null };
  /** The live Twitch category (categoryReading). */
  category: { value: string; sub: string | null; title?: string };
};

/**
 * One reading in the status strip: a small label over a value, and a sub-line only when
 * it says something. The sub-line's words sit in `.sb-sub-text`, which ellipsizes when
 * the bar is short of room (its full text is the tooltip); `subAction` (EventSub's retry)
 * sits after it and never shrinks. The reading itself never gets narrower than its
 * label and value, so nothing draws into the next cell (see the status bar CSS).
 */
function Reading({
  label,
  icon,
  className = '',
  title,
  sub,
  subAction,
  children,
}: {
  label: string;
  icon?: React.ReactNode;
  className?: string;
  title?: string;
  sub?: string | null;
  subAction?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className={'sb-reading ' + className} title={title}>
      <div className="sb-label">{icon}{label}</div>
      <div className="sb-value">{children}</div>
      {sub ? (
        <div className="sb-sub">
          <span className="sb-sub-text" title={title ? undefined : sub}>{sub}</span>
          {subAction}
        </div>
      ) : null}
    </div>
  );
}

/**
 * The dashboard's one-row header (2026-12 redesign): brand and nav, then what is true
 * about the stream right now (uptime, scene, category, viewers, health, the next ad
 * with its armed 3m-ads press, local time), the nav tools, and End Stream alone at the
 * far right. Every reading is something Narya actually knows; an unknown is a dash
 * with its reason underneath.
 */
export function StatusBar(props: StatusBarProps) {
  const {
    page,
    setPage,
    tweaksOpen,
    onTweaksToggle,
    channel,
    alert,
    scene,
    category,
    onGoLive,
    onEndStream,
    onOpenStreamInfo,
    goLiveBusy,
    endStreamBusy,
    prerollBusy,
    actionMessage,
    streamActive,
    chatConnection,
    obsConnected,
    eventSubConnected,
    eventSubError,
    onReconnectEventSub,
    stale,
  } = props;
  const {
    currentTime,
    uptime,
    uptimeSourceLabel,
    streamClass,
    adCountdown,
    adClass,
    viewers,
    health,
    healthDotClass,
    healthBars,
    prerollAvailable,
    prerollDisabledReason,
    preroll,
  } = useStatBarModel(props);
  const adSub = adGaugeSub({
    mode: adCountdown?.mode ?? null,
    adScheduleStatus: props.adScheduleStatus,
    adScheduleError: props.adScheduleError,
    adBreakDurationSeconds: props.adBreakDurationSeconds,
    snoozeCount: props.snoozeCount,
    compact: true,
  });
  const healthSub = healthShortSub(props);

  const liveLabel = streamActive === true ? 'live' : 'stream';
  const streamValue = streamActive === null ? UNKNOWN_VALUE : streamActive ? uptime : 'OFFLINE';
  const showEventSubRetry = !stale && eventSubError !== null && !eventSubConnected;

  return (
    <header className={'statusbar' + (stale ? ' is-stale' : '')}>
      <Brand />
      <NavLinks page={page} setPage={setPage} />
      <div className="sb-strip">
        <Reading
          label={liveLabel}
          className={'sb-stream ' + streamClass}
          icon={<span className={'live-dot' + (streamActive ? '' : ' offline')} />}
          sub={stale ? STALE_SUB : streamStatusSub({ uptimeSourceLabel, chatConnection, eventSubConnected })}
          subAction={showEventSubRetry && (
            <button
              className="eventsub-retry-btn"
              type="button"
              title="Re-authorize Twitch, then click to retry EventSub"
              onClick={onReconnectEventSub}
            >
              retry
            </button>
          )}
        >
          {streamValue}
        </Reading>
        {/* Always mounted, so going stale is announced (a region inserted with its text often is not). */}
        <span className="sr-only" role="status">{stale ? 'Narya is not answering. The status bar shows last known values.' : ''}</span>
        <span className="sb-sep" aria-hidden="true" />
        <Reading label="Scene" sub={scene.sub}>{scene.value}</Reading>
        <Reading label="Category" className="sb-category" title={category.title} sub={category.sub}>
          <span className="sb-ellipsis">{category.value}</span>
          <button className="sb-inline-btn" type="button" title="Edit stream information" aria-label="Edit stream information" onClick={onOpenStreamInfo}>
            <Icon name="edit" size={12} />
            <span>Info</span>
          </button>
        </Reading>
        <Reading label="Viewers" sub={viewers.value === UNKNOWN_VALUE ? viewers.sub : null}>{viewers.value}</Reading>
        <Reading label="Health" className="sb-health" title={health.sub} sub={healthSub}>
          <span className={'health-dot ' + healthDotClass} />
          <span>{health.value}<small>{health.unit}</small></span>
          <span className="health-bars" aria-hidden="true">
            {healthBars.map((h, i) => <i key={i} style={{ height: h }} />)}
          </span>
        </Reading>
        <span className="sb-sep" aria-hidden="true" />
        <Reading label={NEXT_AD_LABEL} className={'sb-ad ' + adClass} title={adSub.title} sub={adSub.text}>
          {adCountdownValue(adCountdown)}
        </Reading>
        <button
          className={'stat-action sb-run-ad' + (preroll.armed ? ' armed' : '')}
          type="button"
          title={preroll.armed ? RUN_AD_ARMED_TITLE : prerollDisabledReason}
          disabled={!prerollAvailable || prerollBusy}
          onClick={preroll.onClick}
          onBlur={preroll.onBlur}
        >
          <Icon name="play" size={12} />
          <span>{runAdButtonText({ busy: prerollBusy, armed: preroll.armed })}</span>
        </button>
        {actionMessage && <span className="sb-message" role="status" title={actionMessage}>{actionMessage}</span>}
        <Reading label="Local" className="sb-clock">{currentTime}</Reading>
      </div>
      <div className="sb-tools">
        <NavTools tweaksOpen={tweaksOpen} onTweaksToggle={onTweaksToggle} channel={channel} alert={alert} />
      </div>
      <StreamLifecycleZone
        streamActive={streamActive}
        obsConnected={obsConnected}
        goLiveBusy={goLiveBusy}
        endStreamBusy={endStreamBusy}
        onGoLive={onGoLive}
        onEndStream={onEndStream}
      />
    </header>
  );
}
