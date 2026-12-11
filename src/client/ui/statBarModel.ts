import { useEffect, useState } from 'react';
import { adGaugeSub, healthGauge, viewersGauge, type AdCountdownMode } from './statBarText';
import { useArmedPress } from './armedPress';
import type { DashboardStatus } from '../../shared/api';

/**
 * What the dashboard's status readings need: the live values the top bar shows, plus
 * the 3m-ads press. Both top bars read it (the status bar, and the classic stat bar
 * while it lasts), so the ad countdown, the uptime ticker and the armed ad press
 * behave identically in either.
 */
export type StatBarModelInput = {
  clock24: boolean;
  onRunPreroll: () => void;
  prerollBusy: boolean;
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
  adScheduleStatus: DashboardStatus['adScheduleStatus'];
  adScheduleError: string | null;
  nextAdAt: string | null;
  adBreakDurationSeconds: number | null;
  prerollFreeTimeSeconds: number | null;
  snoozeCount: number | null;
  obsConnected: boolean;
};

const BAR_HEIGHTS = ['7px', '10px', '13px', '16px', '12px'];

function formatDuration(sec: number): string {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return `${h}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
}

export function useStatBarModel({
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
}: StatBarModelInput) {
  const [currentTime, setCurrentTime] = useState('');
  const [displaySeconds, setDisplaySeconds] = useState(uptimeSeconds ?? 0);
  const [adCountdown, setAdCountdown] = useState<{ seconds: number; mode: AdCountdownMode } | null>(null);

  useEffect(() => {
    const update = () => {
      const d = new Date();
      if (clock24) {
        setCurrentTime(d.toTimeString().slice(0, 5));
      } else {
        let h = d.getHours();
        const m = d.getMinutes().toString().padStart(2, '0');
        const ampm = h >= 12 ? 'PM' : 'AM';
        h = h % 12 || 12;
        setCurrentTime(`${h}:${m} ${ampm}`);
      }
    };
    update();
    const interval = setInterval(update, 1000);
    return () => clearInterval(interval);
  }, [clock24]);

  // Stream uptime: seed from OBS poll, then count up locally each second
  useEffect(() => {
    if (uptimeSeconds === null || !streamActive) {
      setDisplaySeconds(0);
      return;
    }
    setDisplaySeconds(uptimeSeconds);
    const interval = setInterval(() => setDisplaySeconds(s => s + 1), 1000);
    return () => clearInterval(interval);
  }, [uptimeSeconds, streamActive]);

  // Ad countdown: active ads take warning priority; otherwise show the safest known ad timer.
  useEffect(() => {
    const prerollStartedAt = Date.now();
    const initialPrerollSeconds = prerollFreeTimeSeconds;

    const tick = () => {
      const remainingFrom = (value: string | null) => {
        if (!value) return null;
        const timestamp = new Date(value).getTime();
        if (!Number.isFinite(timestamp)) return null;
        const remaining = Math.floor((timestamp - Date.now()) / 1000);
        return remaining > 0 ? remaining : null;
      };

      const activeSeconds = remainingFrom(adBreakEndsAt);
      if (activeSeconds !== null) {
        setAdCountdown({ seconds: activeSeconds, mode: 'active' });
        return;
      }

      if (initialPrerollSeconds !== null && initialPrerollSeconds > 0) {
        const elapsed = Math.floor((Date.now() - prerollStartedAt) / 1000);
        const prerollSeconds = Math.max(0, initialPrerollSeconds - elapsed);
        setAdCountdown(prerollSeconds > 0 ? { seconds: prerollSeconds, mode: 'preroll' } : null);
        return;
      }

      const nextSeconds = remainingFrom(nextAdAt);
      if (nextSeconds !== null) {
        setAdCountdown({ seconds: nextSeconds, mode: 'next' });
        return;
      }

      setAdCountdown(null);
    };
    tick();
    const interval = setInterval(tick, 1000);
    return () => clearInterval(interval);
  }, [adBreakEndsAt, nextAdAt, prerollFreeTimeSeconds]);

  const streamClass = streamActive ? 'live' : 'offline';
  const uptimeSourceLabel = uptimeSource === 'twitch' ? 'Twitch uptime' : uptimeSource === 'obs' ? 'OBS uptime' : 'uptime unavailable';
  const frameBase = totalFrames && totalFrames > 0 ? totalFrames : 1;
  const droppedFrameCount = droppedFrames ?? 0;
  const dropPct = (droppedFrameCount / frameBase) * 100;

  // Health bars: use OBS congestion (0–1) if available, fall back to dropped frame %
  const healthScore = congestion !== null
    ? 1 - congestion
    : obsConnected
      ? Math.max(0, 1 - dropPct / 5)
      : 0;
  // Bitrate is the truest "actually streaming" signal — a connected but idle OBS
  // still reports dropped/lagged frame counts, so keying off those would light the
  // health meter green while the value reads a dash and the stream is offline.
  const hasThroughput = obsConnected && bitrateKbps !== null;
  const barCount = hasThroughput ? Math.max(1, Math.round(healthScore * 5)) : 0;
  const healthDotClass = !hasThroughput ? 'bad' : healthScore > 0.7 ? 'good' : healthScore > 0.4 ? 'warn' : 'bad';
  // Green only when an ad is actually scheduled/counting down — not merely because
  // the ad system is reachable, which would tint an idle dash green.
  const adClass = adCountdown?.mode === 'active'
    ? 'ad-warn'
    : adCountdown !== null
      ? 'ad-safe'
      : '';
  const adSub = adGaugeSub({
    mode: adCountdown?.mode ?? null,
    adScheduleStatus,
    adScheduleError,
    adBreakDurationSeconds,
    snoozeCount,
  });
  const viewers = viewersGauge(viewerCount, streamActive);
  const health = healthGauge({ obsConnected, bitrateKbps, totalFrames, droppedFrames, laggedFrames });
  const activeAdBreak = (() => {
    if (!adBreakEndsAt) return false;
    const timestamp = new Date(adBreakEndsAt).getTime();
    return Number.isFinite(timestamp) && timestamp > Date.now();
  })();
  const missingCommercialScope = twitchMissingScopes.includes('channel:edit:commercial');
  const prerollAvailable = streamActive === true
    && adScheduleStatus === 'available'
    && !missingCommercialScope
    && !activeAdBreak
    && (prerollFreeTimeSeconds === null || prerollFreeTimeSeconds <= 0);
  const prerollDisabledReason = streamActive !== true
    ? 'Stream must be live'
    : missingCommercialScope
      ? 'Reconnect Twitch to grant channel:edit:commercial'
    : adScheduleStatus !== 'available'
      ? adScheduleError ?? 'Twitch ads are unavailable'
      : activeAdBreak
        ? 'An ad is already running'
        : prerollFreeTimeSeconds !== null && prerollFreeTimeSeconds > 0
          ? 'Pre-roll is already off'
          : 'Run a 3 minute ad break (press twice)';
  // An ad break interrupts every viewer and cannot be called back, so it arms first.
  const preroll = useArmedPress({ onConfirm: onRunPreroll, disabled: !prerollAvailable || prerollBusy });

  return {
    currentTime,
    uptime: formatDuration(displaySeconds),
    uptimeSourceLabel,
    streamClass,
    adCountdown,
    adClass,
    adSub,
    viewers,
    health,
    healthDotClass,
    healthBars: BAR_HEIGHTS.map((height, i) => (i < barCount ? height : '2px')),
    prerollAvailable,
    prerollDisabledReason,
    preroll,
  };
}
