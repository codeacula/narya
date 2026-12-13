import type {
  PlaybackQueueItemKind,
  PlaybackQueueItemView,
  PlaybackQueuesState,
  PlaybackQueueView,
} from '../shared/api';

/**
 * The playback queue engine: what may take the screen or the speakers, and when.
 *
 * Rules (Code's decisions, 2026-12):
 *  - Each queue plays at most one item at a time, oldest first.
 *  - Queues play side by side.
 *  - Only one video is on screen at a time, across every queue. A queue whose next item
 *    is a video waits while another video plays; it does not let the audio behind it
 *    jump ahead (that would break its order). Audio in *another* queue never waits.
 *  - A paused queue holds what arrives, and plays it in order on resume. Nothing is
 *    dropped. Pausing does not cut the item already playing.
 *  - An item ends when the overlay acknowledges it (`finish`), when the operator skips
 *    it, on Stop all, or on its timeout. The timeout is what keeps a queue from wedging
 *    when no overlay is loaded to acknowledge anything.
 *
 * Queue metadata (name, order, the paused switch) lives in the store, so the paused flag
 * survives a restart. The items themselves are in memory only: an item is a closure that
 * starts playback, and a restart forgets whatever was waiting — the same rule as an
 * Action's pending delays.
 */

export type PlaybackItem = {
  /** Starts the item (broadcasts to the overlay, speaks, …). Handed its own item id,
   *  which is the id the overlay later reports finished. A throw or rejection ends the
   *  item at once, so a broken item cannot hold its queue. */
  run: (itemId: string) => void | Promise<void>;
  /** Told when the item is cut short (skip, Stop all, its queue deleted) so it can take
   *  itself off screen. Not called when it finishes or times out on its own. */
  stop?: (itemId: string) => void;
  /** True when the item puts a video on screen: it takes the one video slot. */
  video: boolean;
  /** The asset's play limit, when it has one. Bounds the timeout. */
  maxDurationMs?: number | null;
  /** The item's known length, when known. Used for the timeout when there is no limit. */
  durationMs?: number | null;
  label: string;
  kind: PlaybackQueueItemKind;
  source?: string | null;
  /**
   * What the item will show or say, rendered when it was queued, for display in the
   * queue panel only. The overlay gets the play-time render, which can differ (a counter
   * that moved while the item waited).
   */
  preview?: string | null;
};

export type QueueRow = {
  id: string;
  name: string;
  position: number;
  paused: boolean;
  createdAt: string;
  updatedAt: string;
};

/** Where the queues themselves live (queues.ts is the SQLite one). */
export type QueueStore = {
  /** Every queue, ordered by position. */
  list(): QueueRow[];
  get(id: string): QueueRow | null;
  /** Persists the switch; null when the queue does not exist. */
  setPaused(id: string, paused: boolean): QueueRow | null;
};

export type TimerPort = {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
};

export type PlaybackEngineDeps = {
  store: QueueStore;
  /** Seam for tests; defaults to setTimeout/clearTimeout. */
  timers?: TimerPort;
  now?: () => Date;
  newId?: () => string;
  /** Called once per operation that changed something, with the full state. */
  onChange?: (state: PlaybackQueuesState) => void;
  /**
   * Called for every item cut short (skip, Stop all, its queue deleted), after the item's
   * own `stop`. The composition root tells the overlays (`playback:stop`), so what is on
   * screen or in the speakers for that item stops too. Not called when an item finishes
   * or times out.
   */
  onCut?: (itemId: string) => void;
  log?: (message: string, error: unknown) => void;
};

export type RemoveResult = 'removed' | 'playing' | 'not_found';

export type PlaybackEngine = {
  /** Adds an item to a queue and returns its id. Throws UnknownQueueError. */
  enqueue(queueId: string, item: PlaybackItem): string;
  /** The overlay reports an item done. False (and no change) unless it is playing. */
  finish(itemId: string): boolean;
  pause(queueId: string): boolean;
  resume(queueId: string): boolean;
  /** Ends the playing item and moves on. False when nothing was playing. */
  skip(queueId: string): boolean;
  /** Drops a waiting item. A playing item is refused (skip it instead). */
  remove(queueId: string, itemId: string): RemoveResult;
  /** Drops every waiting item; the playing one keeps playing. Returns how many. */
  clear(queueId: string): number;
  /** Stop all: end everything playing and drop everything waiting, in every queue. */
  stopAll(): void;
  /** A queue was deleted from the store: end and drop whatever it held. */
  forgetQueue(queueId: string): void;
  /** Re-announce after a store-only change (create, rename, reorder). */
  notify(): void;
  snapshot(): PlaybackQueuesState;
};

export class UnknownQueueError extends Error {
  constructor(public queueId: string) {
    super(`Unknown playback queue: ${queueId}`);
  }
}

/** The cap for an item with no known length. */
export const DEFAULT_ITEM_TIMEOUT_MS = 60_000;
/**
 * Added to a known length before the timeout gives up on the overlay. An overlay starts
 * a clip a beat after the broadcast (load, decode), so timing out at exactly the length
 * would start the next video while the last one is still on screen.
 */
export const ITEM_TIMEOUT_GRACE_MS = 2_000;

function positive(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

/** The asset's max duration, else the known duration (each plus grace), else 60 s. */
export function itemTimeoutMs(item: Pick<PlaybackItem, 'maxDurationMs' | 'durationMs'>): number {
  const known = positive(item.maxDurationMs) ?? positive(item.durationMs);
  return known === null ? DEFAULT_ITEM_TIMEOUT_MS : known + ITEM_TIMEOUT_GRACE_MS;
}

/** Speaking rate for the estimate: about 150 words a minute. */
export const SPEECH_MS_PER_WORD = 400;
/**
 * Added to every spoken line: the engine has to synthesize it before a word is heard,
 * and the overlay has to load the audio. Also the floor for a one-word line.
 */
export const SPEECH_LEAD_MS = 3_000;

/**
 * How long a TTS line should take, for its item's timeout when no overlay acks it. A
 * flat 60 s would hold the TTS queue a minute after a short line, and cut a long one off
 * while it is still speaking.
 */
export function estimateSpeechMs(text: string): number {
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  return SPEECH_LEAD_MS + words * SPEECH_MS_PER_WORD;
}

type Entry = {
  id: string;
  seq: number;
  item: PlaybackItem;
  enqueuedAt: string;
  startedAt: string | null;
  timer: unknown;
};

type Lane = {
  current: Entry | null;
  waiting: Entry[];
};

const realTimers: TimerPort = {
  set: (fn, ms) => {
    const handle = setTimeout(fn, ms);
    // A pending timeout must never keep the process (or a test run) alive.
    (handle as { unref?: () => void }).unref?.();
    return handle;
  },
  clear: handle => { clearTimeout(handle as ReturnType<typeof setTimeout>); },
};

export function createPlaybackEngine(deps: PlaybackEngineDeps): PlaybackEngine {
  const {
    store,
    timers = realTimers,
    now = () => new Date(),
    newId = () => crypto.randomUUID(),
    onChange = () => {},
    onCut = () => {},
    log = (message, error) => { console.error(message, error); },
  } = deps;

  const lanes = new Map<string, Lane>();
  let seq = 0;
  let depth = 0;
  let dirty = false;
  let pumping = false;
  let pumpAgain = false;

  function lane(queueId: string): Lane {
    let found = lanes.get(queueId);
    if (!found) {
      found = { current: null, waiting: [] };
      lanes.set(queueId, found);
    }
    return found;
  }

  /**
   * Every public operation runs inside this, so the state is announced once, after the
   * whole operation (and the starts it caused) — and so a `run()` that reports its own
   * item finished from inside the start does not announce a half-done state.
   */
  function operate<T>(fn: () => T): T {
    depth++;
    try {
      const result = fn();
      pump();
      return result;
    } finally {
      depth--;
      if (depth === 0 && dirty) {
        dirty = false;
        try {
          onChange(snapshot());
        } catch (error) {
          log('Playback queues: change listener failed:', error);
        }
      }
    }
  }

  function videoPlaying(): boolean {
    for (const entry of lanes.values()) {
      if (entry.current?.item.video) return true;
    }
    return false;
  }

  function end(target: Lane, cut: boolean) {
    const entry = target.current;
    if (!entry) return;
    timers.clear(entry.timer);
    target.current = null;
    dirty = true;
    // Ending frees a queue (and maybe the video slot): if a pump is running, go round again.
    if (pumping) pumpAgain = true;
    if (!cut) return;
    if (entry.item.stop) {
      try {
        entry.item.stop(entry.id);
      } catch (error) {
        log(`Playback queues: stopping "${entry.item.label}" failed:`, error);
      }
    }
    try {
      onCut(entry.id);
    } catch (error) {
      log(`Playback queues: telling the overlays to stop "${entry.item.label}" failed:`, error);
    }
  }

  function endById(itemId: string): boolean {
    for (const target of lanes.values()) {
      if (target.current?.id === itemId) {
        end(target, false);
        return true;
      }
    }
    return false;
  }

  function start(target: Lane, entry: Entry) {
    target.waiting.shift();
    target.current = entry;
    entry.startedAt = now().toISOString();
    entry.timer = timers.set(() => {
      operate(() => { endById(entry.id); });
    }, itemTimeoutMs(entry.item));
    dirty = true;
    let result: void | Promise<void>;
    try {
      result = entry.item.run(entry.id);
    } catch (error) {
      log(`Playback queues: "${entry.item.label}" failed to start:`, error);
      endById(entry.id);
      return;
    }
    if (result && typeof (result as Promise<void>).then === 'function') {
      (result as Promise<void>).then(undefined, (error: unknown) => {
        log(`Playback queues: "${entry.item.label}" failed to start:`, error);
        operate(() => { endById(entry.id); });
      });
    }
  }

  /** Start whatever may start now. Re-entrant calls (a run that finishes itself) loop. */
  function pump() {
    if (pumping) {
      pumpAgain = true;
      return;
    }
    pumping = true;
    try {
      do {
        pumpAgain = false;
        // Oldest head first, so waiting videos take the screen in the order they arrived.
        const ready = store.list()
          .filter(row => !row.paused)
          .map(row => lanes.get(row.id))
          .filter((candidate): candidate is Lane => Boolean(candidate && !candidate.current && candidate.waiting.length > 0))
          .sort((a, b) => a.waiting[0]!.seq - b.waiting[0]!.seq);
        for (const target of ready) {
          const head = target.waiting[0];
          if (target.current || !head) continue;
          if (head.item.video && videoPlaying()) continue;
          start(target, head);
        }
      } while (pumpAgain);
    } finally {
      pumping = false;
    }
  }

  function view(entry: Entry): PlaybackQueueItemView {
    return {
      id: entry.id,
      label: entry.item.label,
      kind: entry.item.kind,
      source: entry.item.source ?? null,
      video: entry.item.video,
      enqueuedAt: entry.enqueuedAt,
      startedAt: entry.startedAt,
    };
  }

  function snapshot(): PlaybackQueuesState {
    const busy = videoPlaying();
    const queues: PlaybackQueueView[] = store.list().map(row => {
      const state = lanes.get(row.id);
      const head = state?.waiting[0];
      return {
        id: row.id,
        name: row.name,
        position: row.position,
        paused: row.paused,
        current: state?.current ? view(state.current) : null,
        waiting: (state?.waiting ?? []).map(view),
        waitingForVideo: Boolean(!row.paused && head?.item.video && !state?.current && busy),
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      };
    });
    return { queues };
  }

  return {
    enqueue(queueId, item) {
      if (!store.get(queueId)) throw new UnknownQueueError(queueId);
      return operate(() => {
        const entry: Entry = {
          id: newId(),
          seq: ++seq,
          item,
          enqueuedAt: now().toISOString(),
          startedAt: null,
          timer: null,
        };
        lane(queueId).waiting.push(entry);
        dirty = true;
        return entry.id;
      });
    },

    finish(itemId) {
      return operate(() => endById(itemId));
    },

    pause(queueId) {
      return operate(() => {
        const row = store.get(queueId);
        if (!row) return false;
        if (!row.paused) {
          store.setPaused(queueId, true);
          dirty = true;
        }
        return true;
      });
    },

    resume(queueId) {
      return operate(() => {
        const row = store.get(queueId);
        if (!row) return false;
        if (row.paused) {
          store.setPaused(queueId, false);
          dirty = true;
        }
        return true;
      });
    },

    skip(queueId) {
      return operate(() => {
        const target = lanes.get(queueId);
        if (!target?.current) return false;
        end(target, true);
        return true;
      });
    },

    remove(queueId, itemId) {
      return operate((): RemoveResult => {
        const target = lanes.get(queueId);
        if (!target) return 'not_found';
        if (target.current?.id === itemId) return 'playing';
        const index = target.waiting.findIndex(entry => entry.id === itemId);
        if (index < 0) return 'not_found';
        target.waiting.splice(index, 1);
        dirty = true;
        return 'removed';
      });
    },

    clear(queueId) {
      return operate(() => {
        const target = lanes.get(queueId);
        const dropped = target?.waiting.length ?? 0;
        if (target && dropped > 0) {
          target.waiting = [];
          dirty = true;
        }
        return dropped;
      });
    },

    stopAll() {
      operate(() => {
        // Empty every queue before ending anything, so ending one item cannot start the
        // next in line.
        for (const target of lanes.values()) {
          if (target.waiting.length > 0) {
            target.waiting = [];
            dirty = true;
          }
        }
        for (const target of lanes.values()) end(target, true);
      });
    },

    forgetQueue(queueId) {
      operate(() => {
        const target = lanes.get(queueId);
        if (!target) {
          dirty = true;
          return;
        }
        target.waiting = [];
        end(target, true);
        lanes.delete(queueId);
        dirty = true;
      });
    },

    notify() {
      operate(() => { dirty = true; });
    },

    snapshot,
  };
}
