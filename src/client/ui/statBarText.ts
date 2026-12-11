import type { CategoryModulesResponse, DashboardStatus, ObsStatus } from '../../shared/api';
import { chatConnectionWord, connectionWord, OBS_OFFLINE } from '../connectionWords';
import { sceneLabel } from '../scenes';

/**
 * What the stat bar's gauges say, kept apart from `StatBar` so the wording rule is
 * written down once and tested.
 *
 * The rule: a value the dashboard does not know is an em dash, never "N/A", and the
 * gauge's sub-line says why in plain words ("OBS offline", "sign in to Twitch to see
 * ads"). A sub-line never carries a "Status:" prefix — it sits under a labelled gauge
 * already. Lower case, except names (Twitch, OBS).
 */
export const UNKNOWN_VALUE = '—';

/**
 * Whether the stat bar's values are only last-known: the socket that carries the status
 * heartbeat is down, or the last full refresh failed and no status has arrived since.
 * Either way the backend is not answering, and "connected" or "live" is a claim nobody
 * has made recently.
 */
export function statusIsStale({
  socket,
  refreshFailed,
}: {
  socket: 'connecting' | 'open' | 'closed';
  /** The last full refresh failed, and no status has arrived since. */
  refreshFailed: boolean;
}): boolean {
  return socket === 'closed' || refreshFailed;
}

/** What a gauge's sub-line says in place of its reading while the values are stale. */
export const STALE_SUB = 'last known · Narya not answering';

export type AdCountdownMode = 'active' | 'next' | 'preroll';

/**
 * The ad words, one set for the status bar, the classic stat bar and the tablet. They
 * were "3m ads" / "Run ads?" on the button, "Ad break" and "Next ad" on the two bars'
 * readings, "ad in 16m" on the tablet and "3m ads started" after a press.
 */
export const RUN_AD_LABEL = 'Run ad';
export const NEXT_AD_LABEL = 'Next ad';
/** A running ad, on every surface: the status bar's sub-line, the tablet's top bar and its break sheet. */
export const AD_RUNNING = 'ad running';

/** The run-an-ad button's tooltip: idle (and able to run), then armed. Same words as its face. */
export const RUN_AD_IDLE_TITLE = 'Run a 3m ad (press twice)';
export const RUN_AD_ARMED_TITLE = 'Press again to run a 3m ad';

/** The run-an-ad button's face: idle, armed (press again), or waiting on Twitch. */
export function runAdButtonText({ busy, armed }: { busy: boolean; armed: boolean }): string {
  if (busy) return 'Running';
  return armed ? 'Run 3m ad?' : RUN_AD_LABEL;
}

/** What the bar says once Twitch has taken the request. */
export function adStartedMessage(minutes: number): string {
  return `${minutes}m ad started`;
}

function formatShortDuration(sec: number): string {
  if (sec >= 60) return `${Math.round(sec / 60)}m`;
  return `${sec}s`;
}

/** A remaining time as "45s", "16m" or "1h 05m": whole units, rounded down. */
function formatRemaining(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  if (s < 60) return `${s}s`;
  const minutes = Math.floor(s / 60);
  if (minutes < 60) return `${minutes}m`;
  return `${Math.floor(minutes / 60)}h ${(minutes % 60).toString().padStart(2, '0')}m`;
}

/**
 * The Ad break gauge's value. It sits beside the Local time gauge, so it must never
 * read like a time of day (a bare "16:56" did): a coming ad is "in 16m", and a running
 * break or the pre-roll-free window counts down as "… left".
 */
export function adCountdownValue(countdown: { seconds: number; mode: AdCountdownMode } | null): string {
  if (countdown === null) return UNKNOWN_VALUE;
  const { seconds, mode } = countdown;
  if (mode === 'next') return `in ${formatRemaining(seconds)}`;
  if (mode === 'active') {
    // A break is at most a few minutes and the operator is waiting it out: keep seconds.
    const s = Math.max(0, Math.floor(seconds));
    return `${Math.floor(s / 60)}:${(s % 60).toString().padStart(2, '0')} left`;
  }
  return `${formatRemaining(seconds)} left`;
}

/**
 * The tablet top bar's ad line: "next ad in 16m", "ad running · 2:41 left",
 * "pre-roll off · 3m left"; null when nothing is known.
 */
export function tabletAdLine(countdown: { seconds: number; mode: AdCountdownMode } | null): string | null {
  if (!countdown) return null;
  const value = adCountdownValue(countdown);
  if (countdown.mode === 'active') return `${AD_RUNNING} · ${value}`;
  if (countdown.mode === 'preroll') return `pre-roll off · ${value}`;
  return `${NEXT_AD_LABEL.toLowerCase()} ${value}`;
}

/**
 * The Ad break gauge's sub-line, plus a `title` carrying the server's longer
 * explanation when the schedule could not be read.
 */
export function adGaugeSub({
  mode,
  adScheduleStatus,
  adScheduleError,
  adBreakDurationSeconds,
  snoozeCount,
  compact = false,
}: {
  mode: AdCountdownMode | null;
  adScheduleStatus: DashboardStatus['adScheduleStatus'];
  adScheduleError: string | null;
  adBreakDurationSeconds: number | null;
  snoozeCount: number | null;
  /** Under a "Next ad" label, which already says an ad is scheduled (the status bar). */
  compact?: boolean;
}): { text: string; title?: string } {
  if (mode === 'active') return { text: AD_RUNNING };
  if (mode === 'preroll') return { text: 'pre-roll off' };
  if (mode === 'next') {
    const text = [
      compact ? null : 'next ad scheduled',
      adBreakDurationSeconds !== null ? `${formatShortDuration(adBreakDurationSeconds)} break` : null,
      snoozeCount !== null ? `${snoozeCount} snooze${snoozeCount === 1 ? '' : 's'}` : null,
    ].filter(Boolean).join(' · ');
    return { text: text || 'scheduled' };
  }
  switch (adScheduleStatus) {
    case 'available':
      return { text: 'no ad scheduled' };
    case 'not_configured':
      return { text: 'sign in to Twitch to see ads', title: adScheduleError ?? undefined };
    case 'missing_scope':
      return { text: 'reconnect Twitch to see ads', title: adScheduleError ?? undefined };
    case 'unauthorized':
      return { text: 'Twitch refused the ad schedule', title: adScheduleError ?? undefined };
    default:
      return { text: 'ad schedule unavailable', title: adScheduleError ?? undefined };
  }
}

/** The Viewers gauge: the count, or a dash with the reason it is missing. */
export function viewersGauge(viewerCount: number | null, streamActive: boolean | null): { value: string; sub: string } {
  if (viewerCount !== null) return { value: String(viewerCount), sub: 'concurrent viewers' };
  return {
    value: UNKNOWN_VALUE,
    sub: streamActive === false ? 'stream offline' : 'Twitch viewer count unavailable',
  };
}

/**
 * The Stream health gauge. OBS down and OBS idle are different reasons and say so;
 * an unknown lag count inside a known reading is a dash like any other unknown.
 */
export function healthGauge({
  obsConnected,
  bitrateKbps,
  totalFrames,
  droppedFrames,
  laggedFrames,
}: {
  obsConnected: boolean;
  bitrateKbps: number | null;
  totalFrames: number | null;
  droppedFrames: number | null;
  laggedFrames: number | null;
}): { value: string; unit: string; sub: string } {
  const value = bitrateKbps === null ? UNKNOWN_VALUE : String(bitrateKbps);
  const unit = bitrateKbps === null ? '' : ' kbps';
  if (!obsConnected) return { value, unit, sub: OBS_OFFLINE };
  // Throughput, not frame counts, is the idle signal: a connected but idle OBS still
  // reports skipped/lagged frame numbers, and obs.ts only derives a bitrate while the
  // output is active (the same rule the stat bar's health meter keys off).
  if (bitrateKbps === null) return { value, unit, sub: 'not streaming' };
  const frameBase = totalFrames && totalFrames > 0 ? totalFrames : 1;
  const dropped = droppedFrames ?? 0;
  const dropPct = (dropped / frameBase) * 100;
  const lag = laggedFrames !== null ? `${laggedFrames} frames` : UNKNOWN_VALUE;
  return { value, unit, sub: `drop: ${dropped} (${dropPct.toFixed(2)}%) · lag: ${lag}` };
}

/**
 * The Stream gauge's connection read-out, after the uptime source: "chat connected ·
 * events offline". Same words as the toasts and the Display panel (connectionWords.ts).
 * An EventSub failure is still "offline" here; the retry button beside it is what
 * says it needs a hand.
 */
export function connectionsLine({
  chatConnection,
  eventSubConnected,
}: {
  chatConnection: DashboardStatus['chatConnection'];
  eventSubConnected: boolean;
}): string {
  return `chat ${chatConnectionWord(chatConnection)} · events ${connectionWord(eventSubConnected)}`;
}

/**
 * The Display panel's Live Data list. Until the first status arrives every value is a
 * dash: the placeholder status says "no channel" and "OBS offline", which nobody has
 * claimed yet. After that, services use the shared connected/offline words, and an
 * empty channel is one that has not been set in Settings.
 */
export function liveDataRows(
  status: Pick<DashboardStatus, 'channel' | 'chatConnection' | 'eventSubConnected' | 'obsConnected'>,
  known: boolean,
): Array<{ label: string; value: string }> {
  const rows = [
    { label: 'Channel', value: status.channel || 'not set' },
    { label: 'Chat', value: chatConnectionWord(status.chatConnection) },
    { label: 'EventSub', value: connectionWord(status.eventSubConnected) },
    { label: 'OBS', value: connectionWord(status.obsConnected) },
  ];
  return known ? rows : rows.map(row => ({ ...row, value: UNKNOWN_VALUE }));
}

/**
 * The status bar's Scene reading: the OBS program scene, labelled the way the scene
 * buttons label it (prefix and order number stripped). `sub` is set only when the
 * scene is unknown, and says why.
 */
export function sceneReading(
  obs: Pick<ObsStatus, 'connected' | 'currentProgramScene' | 'scenePrefix'>,
): { value: string; sub: string | null } {
  if (!obs.connected) return { value: UNKNOWN_VALUE, sub: OBS_OFFLINE };
  if (!obs.currentProgramScene) return { value: UNKNOWN_VALUE, sub: 'no scene reported' };
  return { value: sceneLabel(obs.currentProgramScene, obs.scenePrefix), sub: null };
}

/**
 * The status bar's Category reading: the live Twitch category the category-module
 * coordinator last established. A failed lookup is not "no category" and says so.
 */
export function categoryReading(
  modules: Pick<CategoryModulesResponse, 'activeGameName' | 'lookupError'> | null,
  status: 'loading' | 'loaded' | 'failed',
): { value: string; sub: string | null; title?: string } {
  if (status === 'failed' && modules === null) return { value: UNKNOWN_VALUE, sub: 'unavailable' };
  if (modules === null) return { value: UNKNOWN_VALUE, sub: null };
  if (modules.lookupError) return { value: modules.activeGameName ?? UNKNOWN_VALUE, sub: 'lookup failed', title: modules.lookupError };
  if (!modules.activeGameName) return { value: UNKNOWN_VALUE, sub: 'none set' };
  return { value: modules.activeGameName, sub: null };
}

/**
 * The status bar's sub-line under the uptime: where the uptime comes from, plus the
 * chat/events read-out only when one of them is not connected. The full read-out is
 * always in the Display menu's Live Data list.
 */
export function streamStatusSub({
  uptimeSourceLabel,
  chatConnection,
  eventSubConnected,
}: {
  uptimeSourceLabel: string;
  chatConnection: DashboardStatus['chatConnection'];
  eventSubConnected: boolean;
}): string {
  const allConnected = chatConnectionWord(chatConnection) === 'connected' && eventSubConnected;
  return allConnected ? uptimeSourceLabel : `${uptimeSourceLabel} · ${connectionsLine({ chatConnection, eventSubConnected })}`;
}

/**
 * The status bar's Health sub-line: the reason there is no reading, or the share of
 * dropped frames. `healthGauge`'s full drop/lag line goes in the reading's title.
 */
export function healthShortSub({
  obsConnected,
  bitrateKbps,
  totalFrames,
  droppedFrames,
}: {
  obsConnected: boolean;
  bitrateKbps: number | null;
  totalFrames: number | null;
  droppedFrames: number | null;
}): string {
  if (!obsConnected) return OBS_OFFLINE;
  if (bitrateKbps === null) return 'not streaming';
  const frameBase = totalFrames && totalFrames > 0 ? totalFrames : 1;
  return `${(((droppedFrames ?? 0) / frameBase) * 100).toFixed(2)}% dropped`;
}
