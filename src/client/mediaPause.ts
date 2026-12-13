import React from 'react';
import { MEDIA_QUEUE_ID, type PlaybackQueuesState, type PlaybackQueueView } from '../shared/api';
import { errorMessage } from './errors';
import type { LiveValueStatus } from './liveValue';
import type { PlaybackQueuesController, QueueCommand } from './playbackQueues';

/**
 * Pause/Resume Media queue: the dashboard's Live controls switch and the tablet's top-bar
 * button. It replaced the master media mute ("drop media commands") in the playback-queue
 * work: pausing the Media queue holds a redeem in the queue, and it plays, in order, when
 * the queue is resumed. It is the same pause as the Media queue's own Pause button in the
 * Queues panel, kept on the surfaces where the mute used to be one tap away.
 */

/** The control's two faces: it is named for what a press does. */
export const MEDIA_PAUSE_LABEL = 'Pause Media queue';
export const MEDIA_RESUME_LABEL = 'Resume Media queue';

/** The Media queue may have been deleted: then there is nothing to pause. */
export const NO_MEDIA_QUEUE = 'There is no Media queue to pause.';

export function mediaQueueOf(state: PlaybackQueuesState): PlaybackQueueView | null {
  return state.queues.find(queue => queue.id === MEDIA_QUEUE_ID) ?? null;
}

export function mediaPauseLabel(paused: boolean): string {
  return paused ? MEDIA_RESUME_LABEL : MEDIA_PAUSE_LABEL;
}

/** What a press sends: pause a playing Media queue, resume a paused one. Null when unknown. */
export function mediaToggleCommand(paused: boolean | null): QueueCommand | null {
  if (paused === null) return null;
  return { kind: paused ? 'resume' : 'pause', queueId: MEDIA_QUEUE_ID };
}

/** "Media queue paused", "Media queue paused · 3 waiting". */
export function mediaPausedLine(waiting: number): string {
  return waiting > 0 ? `Media queue paused · ${waiting} waiting` : 'Media queue paused';
}

/**
 * The Media queue's paused switch as the tablet's break reads it: null while the queues
 * are unknown (never guessed at), and false when there is no Media queue, so a break
 * neither waits forever to resume one nor thinks it is already paused (a pause attempt
 * then fails and is reported).
 */
export function mediaPausedForBreak(media: Pick<MediaPause, 'status' | 'exists' | 'paused'>): boolean | null {
  if (media.status !== 'loaded') return null;
  return media.exists ? media.paused : false;
}

export type MediaPause = {
  status: LiveValueStatus;
  /** A refetch since the queues were known failed; `paused` is only last-known. */
  stale: boolean;
  retry: () => void;
  /** The queues are known and one of them is Media. */
  exists: boolean;
  /** Whether Media is paused. Null while the queues are unknown or there is no Media queue. */
  paused: boolean | null;
  /** Items waiting in Media (held, while paused). */
  waiting: number;
  busy: boolean;
  /** The last failed press, cleared by the next one. */
  error: string | null;
  clearError: () => void;
  /** Flip it. A double-click's second click (`detail > 1`) and a press in flight are ignored. */
  toggle: (detail?: number) => void;
  /**
   * Pause or resume, resolving once the server has it (or rejecting), for a caller that
   * must know: the tablet's break pauses Media as one step of several. A failure is the
   * caller's to report and does not set `error`.
   */
  setPaused: (paused: boolean) => Promise<void>;
};

/**
 * The Media queue's paused switch, read from the page's one queues controller (so the
 * control, the Queues panel and the break agree, and `queues:updated` lights every
 * surface at once).
 */
export function useMediaPause(queues: PlaybackQueuesController): MediaPause {
  const known = queues.status === 'loaded';
  const media = known ? mediaQueueOf(queues.state) : null;
  const paused = media ? media.paused : null;
  const busy = queues.pending.has(`pause:${MEDIA_QUEUE_ID}`) || queues.pending.has(`resume:${MEDIA_QUEUE_ID}`);
  const [error, setError] = React.useState<string | null>(null);
  const inFlight = React.useRef(false);
  const exists = media !== null;
  // The latest answer, for a break that started before the queues were read.
  const existsRef = React.useRef(exists);
  existsRef.current = exists;
  const knownRef = React.useRef(known);
  knownRef.current = known;
  const { request } = queues;

  const setPaused = React.useCallback(async (next: boolean) => {
    if (knownRef.current && !existsRef.current) throw new Error(NO_MEDIA_QUEUE);
    await request({ kind: next ? 'pause' : 'resume', queueId: MEDIA_QUEUE_ID });
  }, [request]);

  const toggle = React.useCallback((detail = 1) => {
    const command = mediaToggleCommand(paused);
    if (!command || detail > 1 || inFlight.current || busy) return;
    inFlight.current = true;
    setError(null);
    setPaused(command.kind === 'pause')
      .catch((caught: unknown) => setError(errorMessage(caught, command.kind === 'pause' ? 'Could not pause the Media queue' : 'Could not resume the Media queue')))
      .finally(() => { inFlight.current = false; });
  }, [paused, busy, setPaused]);

  const clearError = React.useCallback(() => setError(null), []);

  return {
    status: queues.status,
    stale: queues.stale,
    retry: queues.retry,
    exists,
    paused,
    waiting: media?.waiting.length ?? 0,
    busy,
    error,
    clearError,
    toggle,
    setPaused,
  };
}
