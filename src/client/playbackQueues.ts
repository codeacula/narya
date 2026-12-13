import React from 'react';
import type {
  PlaybackQueueHistoryItem,
  PlaybackQueueItemView,
  PlaybackQueueOutcome,
  PlaybackQueuesState,
  PlaybackQueueView,
} from '../shared/api';
import { errorMessage } from './errors';
import { useLiveValueState, type LiveValueStatus } from './liveValue';
import {
  clearPlaybackQueue,
  getPlaybackQueues,
  pausePlaybackQueue,
  removePlaybackQueueItem,
  resumePlaybackQueue,
  skipPlaybackQueue,
} from './services/dashboard';

/**
 * The playback queues as the operator sees them (dashboard Queues tab, tablet card):
 * the REST seed plus `queues:updated`, the controls that act on them, and the pure
 * wording the panels show. The engine and its rules are server/playbackQueue.ts.
 */

export const EMPTY_QUEUES: PlaybackQueuesState = { queues: [] };

/** "0:07", "4:05", "1:02:03". Negative and non-finite read as 0:00. */
export function formatClock(ms: number): string {
  const total = Number.isFinite(ms) && ms > 0 ? Math.floor(ms / 1000) : 0;
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = String(total % 60).padStart(2, '0');
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, '0')}:${seconds}` : `${minutes}:${seconds}`;
}

/** How long it has played. 0 while waiting, or when the clocks disagree. */
export function elapsedMs(startedAt: string | null, nowMs: number): number {
  if (!startedAt) return 0;
  const started = Date.parse(startedAt);
  return Number.isFinite(started) ? Math.max(0, nowMs - started) : 0;
}

/**
 * The now-playing clock: elapsed, and either the time left (its length is known) or
 * when the queue gives up waiting for the overlay (it is not).
 */
export function playingClock(item: PlaybackQueueItemView, nowMs: number): { elapsed: string; left: string } {
  const elapsed = elapsedMs(item.startedAt, nowMs);
  const left = item.expectedMs !== null
    ? `${formatClock(item.expectedMs - elapsed)} left`
    : `gives up in ${formatClock(item.timeoutMs - elapsed)}`;
  return { elapsed: formatClock(elapsed), left };
}

/** The item's name: its Action's, else the label the server gave it. */
export function itemTitle(item: PlaybackQueueItemView): string {
  return item.action?.name ?? item.label;
}

/** "Subs (twitch event)", but "Manual run" and "!tts (chat)" without repeating the kind. */
export function triggerText(trigger: { name: string; kind: string }): string {
  const kind = trigger.kind.replace(/_/g, ' ');
  return trigger.name.toLowerCase().includes(kind.toLowerCase()) ? trigger.name : `${trigger.name} (${kind})`;
}

/** Who it is for: "Ada (ada)", "ada", or null when no viewer is known. */
export function itemViewer(item: PlaybackQueueItemView): string | null {
  const viewer = item.viewer;
  if (!viewer) return null;
  const { displayName, login } = viewer;
  if (displayName && login && displayName.toLowerCase() !== login.toLowerCase()) return `${displayName} (${login})`;
  return displayName || login || null;
}

export const OUTCOME_LABELS: Record<PlaybackQueueOutcome, string> = {
  played: 'played',
  timed_out: 'timed out',
  skipped: 'skipped',
  removed: 'removed',
  cleared: 'cleared',
  stopped: 'stopped',
  failed: 'failed',
};

/** Badge colour: good (it played), warn (nothing acked it), bad (it broke), off (you stopped it). */
export const OUTCOME_TONES: Record<PlaybackQueueOutcome, 'good' | 'warn' | 'bad' | 'off'> = {
  played: 'good',
  timed_out: 'warn',
  failed: 'bad',
  skipped: 'off',
  removed: 'off',
  cleared: 'off',
  stopped: 'off',
};

/** "3 waiting" while paused; null otherwise (the list says it). */
export function heldCount(queue: PlaybackQueueView): string | null {
  if (!queue.paused || queue.waiting.length === 0) return null;
  return `${queue.waiting.length} waiting`;
}

/** What a queue's tablet chip shows, and its spoken label (the chip's glyphs are hidden). */
export type QueueChip = {
  state: 'playing' | 'paused' | 'idle';
  waiting: number;
  timingOut: boolean;
  label: string;
};

/** Paused wins over playing: a paused queue's current item still plays out, but nothing follows it. */
export function queueChip(queue: PlaybackQueueView): QueueChip {
  const state = queue.paused ? 'paused' : queue.current ? 'playing' : 'idle';
  const timingOut = ackProblem(queue) !== null;
  const label = [
    queue.name,
    queue.paused ? 'paused' : null,
    queue.current ? `playing ${itemTitle(queue.current)}` : queue.paused ? null : 'idle',
    queue.waiting.length > 0 ? `${queue.waiting.length} waiting` : null,
    timingOut ? 'items are timing out' : null,
  ].filter(Boolean).join(', ');
  return { state, waiting: queue.waiting.length, timingOut, label };
}

/** Which OBS browser source plays what: media → Clips, banners → Text, speech → Sounds. */
export type OverlaySource = 'Clips' | 'Text' | 'Sounds';

const SOURCE_ORDER: OverlaySource[] = ['Clips', 'Text', 'Sounds'];

export function overlaySources(items: ReadonlyArray<PlaybackQueueItemView>): OverlaySource[] {
  const found = new Set<OverlaySource>();
  for (const item of items) {
    if (item.plays.length > 0) {
      for (const part of item.plays) found.add(part.kind === 'media' ? 'Clips' : part.kind === 'text' ? 'Text' : 'Sounds');
      continue;
    }
    // No parts recorded: go by its kind.
    if (item.kind === 'clip' || item.kind === 'sound') found.add('Clips');
    else if (item.kind === 'text') found.add('Text');
    else if (item.kind === 'tts') found.add('Sounds');
    else if (item.kind === 'alert') { found.add('Text'); found.add('Clips'); }
  }
  return SOURCE_ORDER.filter(source => found.has(source));
}

/** How many recent items the ack check looks at. */
export const ACK_CHECK_WINDOW = 5;

/**
 * The thing the operator most needs from the history: nothing is reporting items done.
 * Looks at the last few items that ended on their own (played or timed out; a skip or
 * a removal says nothing about the overlay) and speaks up when two or more of them, or
 * every one, timed out, naming the OBS source(s) that should have reported them.
 */
export function ackProblem(queue: Pick<PlaybackQueueView, 'history'>): string | null {
  const recent = queue.history
    .filter((entry): entry is PlaybackQueueHistoryItem => entry.outcome === 'played' || entry.outcome === 'timed_out')
    .slice(0, ACK_CHECK_WINDOW);
  const timedOut = recent.filter(entry => entry.outcome === 'timed_out');
  if (timedOut.length === 0 || (timedOut.length < 2 && timedOut.length < recent.length)) return null;
  const sources = overlaySources(timedOut);
  const where = sources.length === 0
    ? 'are the overlay sources loaded in OBS?'
    : sources.length === 1
      ? `is the ${sources[0]} source loaded in OBS?`
      : `are the ${sources.slice(0, -1).join(', ')} and ${sources.at(-1)} sources loaded in OBS?`;
  const count = recent.length === 1 ? 'The last one timed out' : `${timedOut.length} of the last ${recent.length} timed out`;
  return `${count} — ${where}`;
}

/**
 * The once-guard for queue controls: one request per control at a time, and the second
 * click of a double-click (`detail > 1`) never sends. Without it a double-click on Pause
 * sends pause then (once the button reads Resume) resume.
 */
export function createInFlightGuard() {
  const busy = new Set<string>();
  return {
    tryStart(key: string, detail = 1): boolean {
      if (detail > 1 || busy.has(key)) return false;
      busy.add(key);
      return true;
    },
    done(key: string): void {
      busy.delete(key);
    },
    has: (key: string) => busy.has(key),
  };
}

export type QueueCommand =
  | { kind: 'pause' | 'resume' | 'skip' | 'clear'; queueId: string }
  | { kind: 'remove'; queueId: string; itemId: string };

export function commandKey(command: QueueCommand): string {
  return command.kind === 'remove' ? `remove:${command.queueId}:${command.itemId}` : `${command.kind}:${command.queueId}`;
}

function send(command: QueueCommand): Promise<PlaybackQueuesState> {
  switch (command.kind) {
    case 'pause': return pausePlaybackQueue(command.queueId);
    case 'resume': return resumePlaybackQueue(command.queueId);
    case 'skip': return skipPlaybackQueue(command.queueId);
    case 'clear': return clearPlaybackQueue(command.queueId);
    case 'remove': return removePlaybackQueueItem(command.queueId, command.itemId);
  }
}

export type PlaybackQueuesController = {
  state: PlaybackQueuesState;
  status: LiveValueStatus;
  stale: boolean;
  retry: () => void;
  /** Keys of commands in flight (commandKey), so their buttons can say so. */
  pending: ReadonlySet<string>;
  error: string | null;
  clearError: () => void;
  /** Sends once; a double-click's second click and a repeat while in flight are ignored. */
  run: (command: QueueCommand, detail?: number) => void;
  /**
   * Sends and resolves once the server has it (or rejects), for a caller that must know:
   * the Media pause control and the tablet's break. A failure is the caller's to report;
   * it does not set `error`. No once-guard: the caller decides whether to send.
   */
  request: (command: QueueCommand) => Promise<void>;
};

/** The queues, live: seeded from GET /api/queues and replaced by every `queues:updated`. */
export function usePlaybackQueues(): PlaybackQueuesController {
  const live = useLiveValueState<PlaybackQueuesState>(getPlaybackQueues, 'queues:updated', EMPTY_QUEUES);
  const guard = React.useRef(createInFlightGuard());
  const [pending, setPending] = React.useState<ReadonlySet<string>>(() => new Set());
  const [error, setError] = React.useState<string | null>(null);
  const { setValue } = live;

  const run = React.useCallback((command: QueueCommand, detail = 1) => {
    const key = commandKey(command);
    if (!guard.current.tryStart(key, detail)) return;
    setPending(current => new Set(current).add(key));
    setError(null);
    send(command)
      .then(next => setValue(next))
      .catch((caught: unknown) => setError(errorMessage(caught, 'The queue did not take that.')))
      .finally(() => {
        guard.current.done(key);
        setPending(current => {
          const next = new Set(current);
          next.delete(key);
          return next;
        });
      });
  }, [setValue]);

  const request = React.useCallback(async (command: QueueCommand) => {
    const key = commandKey(command);
    setPending(current => new Set(current).add(key));
    try {
      setValue(await send(command));
    } finally {
      setPending(current => {
        const next = new Set(current);
        next.delete(key);
        return next;
      });
    }
  }, [setValue]);

  const clearError = React.useCallback(() => setError(null), []);

  return { state: live.value, status: live.status, stale: live.stale, retry: live.retry, pending, error, clearError, run, request };
}

/** A clock that ticks once a second while `active`, for elapsed times. */
export function useSecondTick(active: boolean): number {
  const [now, setNow] = React.useState(() => Date.now());
  React.useEffect(() => {
    if (!active) return undefined;
    setNow(Date.now());
    const handle = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(handle);
  }, [active]);
  return now;
}

/** Waiting items across every queue: the tab's badge. */
export function totalWaiting(state: PlaybackQueuesState): number {
  return state.queues.reduce((sum, queue) => sum + queue.waiting.length, 0);
}

/**
 * Whether Escape is the tablet's open queue sheet's to take. Its listener is on the
 * document, so without this an Escape meant for something else (the break sheet's
 * cancel, the status field's revert) also closed the queue sheet. It takes Escape only
 * when nothing has handled it yet and focus is nowhere in particular (the page body)
 * or inside the queues panel itself (the chip strip or the sheet).
 */
export function sheetOwnsEscape(
  event: { key: string; defaultPrevented: boolean },
  panel: { contains: (node: Node | null) => boolean } | null,
  active: Element | null,
  body: Element | null,
): boolean {
  if (event.key !== 'Escape' || event.defaultPrevented) return false;
  if (active === null || active === body) return true;
  return panel !== null && panel.contains(active);
}
