import {
  PLAYBACK_QUEUE_HISTORY_LIMIT,
  type PlaybackQueueHistoryItem,
  type PlaybackQueueItemKind,
  type PlaybackQueueItemView,
  type PlaybackQueueOutcome,
  type PlaybackQueuePlayPart,
  type PlaybackQueueRedemption,
  type PlaybackQueuesState,
  type PlaybackQueueView,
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
 *  - A paused queue holds what arrives, and plays it in order on resume. Pausing does not
 *    cut the item already playing.
 *  - A queue may have a max waiting (Alerts 15, Media 10, TTS 10 by default). An item
 *    that arrives when that many already wait is dropped at once (`dropped`, with the
 *    reason), so a follow-bot flood cannot build a twenty-minute backlog. Only arrivals
 *    are checked: nothing already waiting is ever dropped, paused or held or not.
 *  - An item ends when the overlay acknowledges it (`finish`), when the operator skips
 *    it, or on its timeout. The timeout is what keeps a queue from wedging when no
 *    overlay is loaded to acknowledge anything.
 *  - Stop all is a hold, not a clear: it pauses every queue not already paused, cuts what
 *    each plays and puts it back at the front of its queue, so it plays again on resume.
 *    Resume all resumes only the queues Stop all paused.
 *  - Every item that leaves a queue, played or not, goes into that queue's history with
 *    how it left (PlaybackQueueOutcome), newest first, the last 50. That is what lets the
 *    operator see that nothing is acking ("3 of the last 5 timed out"). An item that
 *    leaves for good is also told (`onSettled`), which is how a redeem gets fulfilled or
 *    refunded and its run row its final outcome.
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
   *  itself off screen. Not called when it finishes or times out on its own. After a Stop
   *  all cut, `run` is called again (with a new id) when its queue resumes. */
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
  /** The rest is display detail for the queue panel (operator-only, never an overlay's). */
  plays?: PlaybackQueuePlayPart[];
  action?: { id: string; name: string } | null;
  trigger?: { name: string; kind: string } | null;
  viewer?: { login: string | null; displayName: string | null } | null;
  /** How long it should play when every part's length is known; null otherwise. */
  expectedMs?: number | null;
  /** The automation run this item belongs to, for the queue panel. */
  runId?: string | null;
  /** The redemption behind it, as of when it was queued (setRedemption updates it). */
  redemption?: PlaybackQueueRedemption | null;
  /**
   * Told once, when the item leaves its queue for good, with how it left (`failed` when a
   * part failed). Not called when Stop all cuts it, because it goes back in line then
   * (`onRequeued`). A throw is logged and changes nothing.
   */
  onSettled?: (itemId: string, outcome: PlaybackQueueOutcome, error: string | null) => void;
  /**
   * Stop all cut it while it played and put it back at the front of its queue under a
   * new id (`itemId`), so it plays again on resume. The old id is in the history as
   * `stopped`, and its late acks reach nothing.
   */
  onRequeued?: (previousId: string, itemId: string) => void;
};

export type QueueRow = {
  id: string;
  name: string;
  position: number;
  paused: boolean;
  /** Paused by Stop all, so Resume all may resume it. Absent reads as false. */
  heldByStopAll?: boolean;
  /** The most items it holds waiting; an arrival beyond that is dropped. Absent/null = no limit. */
  maxWaiting?: number | null;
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
  /**
   * Persists "Stop all paused this", so Resume all still knows after a restart. A store
   * without it (a test's) keeps the mark in the engine's memory only.
   */
  setHeldByStopAll?(id: string, held: boolean): void;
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
  /**
   * Adds an item to a queue and returns its id. Throws UnknownQueueError. When the queue
   * already holds its max waiting, the item is not added: it goes straight to the history
   * as `dropped` (its onSettled is told before this returns) and never runs.
   */
  enqueue(queueId: string, item: PlaybackItem): string;
  /** The overlay reports an item done. False (and no change) unless it is playing. */
  finish(itemId: string): boolean;
  /**
   * A part of the item failed to play (a step threw, the engine refused). Kept on the
   * item; when it then ends on its own (finish or timeout) its outcome is `failed`, or
   * `partial` when another part reached the viewer (markDelivered).
   * False when the id is not in any queue.
   */
  reportError(itemId: string, message: string): boolean;
  /**
   * An overlay reported a part of the playing item done: the viewer got something. An
   * item that then ends with a failed part is `partial` (it counts as delivered, so its
   * redeem is fulfilled), not `failed`. False unless the id is playing.
   */
  markDelivered(itemId: string): boolean;
  pause(queueId: string): boolean;
  resume(queueId: string): boolean;
  /** Ends the playing item and moves on. False when nothing was playing. */
  skip(queueId: string): boolean;
  /** Drops a waiting item. A playing item is refused (skip it instead). */
  remove(queueId: string, itemId: string): RemoveResult;
  /** Drops every waiting item; the playing one keeps playing. Returns how many. */
  clear(queueId: string): number;
  /**
   * Stop all, a hold (Code's rule, 2026-12): every queue that is not paused is paused
   * (and remembered as paused by Stop all), then whatever each queue is playing is cut
   * (`stopped` in its history, `playback:stop` to the overlays) and put back at the
   * front of its own queue under a new id, so it plays again on resume. Waiting items
   * stay where they are. Returns the queues it paused.
   */
  stopAll(): { held: string[] };
  /**
   * Resume all: resumes only the queues Stop all paused and are still paused, and
   * forgets the mark. A queue the operator had paused stays paused. Returns the queues
   * it resumed.
   */
  resumeAll(): string[];
  /**
   * End everything playing and drop everything waiting, in every queue (`stopped`), for
   * good; nothing is requeued and no paused switch changes. What Stop all did before it
   * became a hold; tests use it to leave the shared engine empty.
   */
  dropAll(): void;
  /** A queue was deleted from the store: end and drop whatever it held. */
  forgetQueue(queueId: string): void;
  /**
   * What Narya did with the item's redemption on Twitch, shown on the item (playing,
   * waiting or in history). False when the id is nowhere.
   */
  setRedemption(itemId: string, redemption: PlaybackQueueRedemption): boolean;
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

/** A queue's cap on waiting items, or null for none (absent, null, or not a positive number). */
export function maxWaitingOf(row: Pick<QueueRow, 'maxWaiting'>): number | null {
  const cap = positive(row.maxWaiting);
  return cap === null ? null : Math.floor(cap);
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
  errors: string[];
  /** An overlay acked a part of this play: the viewer got something (markDelivered). */
  delivered: boolean;
  /** The item's redemption as it stands now (setRedemption), carried onto a requeue. */
  redemption: PlaybackQueueRedemption | null;
};

type Lane = {
  current: Entry | null;
  waiting: Entry[];
  /** Newest first, at most PLAYBACK_QUEUE_HISTORY_LIMIT. */
  history: PlaybackQueueHistoryItem[];
};

/** How a playing item ended, before its errors are taken into account. */
type Ending = 'finished' | 'timed_out' | 'skipped' | 'stopped' | 'failed';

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
  /**
   * Queues Stop all paused (and Resume all may resume), for a store that does not keep
   * the mark itself. A store whose rows carry `heldByStopAll` (the SQLite one) is the
   * truth, so a restart or a reset table never leaves a stale mark here.
   */
  const held = new Set<string>();
  const isHeld = (row: QueueRow): boolean => row.paused && (row.heldByStopAll ?? held.has(row.id));
  /** Items that left for good during this operation, told once it is done. */
  let settled: Array<{ entry: Entry; outcome: PlaybackQueueOutcome; error: string | null }> = [];
  let seq = 0;
  let depth = 0;
  let dirty = false;
  let pumping = false;
  let pumpAgain = false;

  function lane(queueId: string): Lane {
    let found = lanes.get(queueId);
    if (!found) {
      found = { current: null, waiting: [], history: [] };
      lanes.set(queueId, found);
    }
    return found;
  }

  function markHeld(queueId: string, value: boolean) {
    if (value) held.add(queueId);
    else held.delete(queueId);
    try {
      store.setHeldByStopAll?.(queueId, value);
    } catch (error) {
      log('Playback queues: could not save the Stop all mark:', error);
    }
    dirty = true;
  }

  /**
   * Every public operation runs inside this, so the state is announced once, after the
   * whole operation (and the starts it caused) — and so a `run()` that reports its own
   * item finished from inside the start does not announce a half-done state. Items that
   * left for good are told (onSettled) after the announcement, so a listener sees the
   * finished state and can act on the engine again.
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
      if (depth === 0 && settled.length > 0) {
        const told = settled;
        settled = [];
        for (const { entry, outcome, error } of told) {
          try {
            entry.item.onSettled?.(entry.id, outcome, error);
          } catch (caught) {
            log(`Playback queues: the end of "${entry.item.label}" could not be reported:`, caught);
          }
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

  /**
   * Into the history, newest first. `final` (every ending but a Stop all cut, which puts
   * the item back in line) also queues the item's onSettled for the end of the operation.
   */
  function remember(target: Lane, entry: Entry, outcome: PlaybackQueueOutcome, error: string | null = null, final = true) {
    const errors = error ? [...entry.errors, error] : entry.errors;
    const joined = errors.length > 0 ? errors.join(' · ') : null;
    target.history.unshift({
      ...view(entry),
      finishedAt: now().toISOString(),
      outcome,
      error: joined,
    });
    if (target.history.length > PLAYBACK_QUEUE_HISTORY_LIMIT) target.history.length = PLAYBACK_QUEUE_HISTORY_LIMIT;
    dirty = true;
    if (final) settled.push({ entry, outcome, error: joined });
  }

  /**
   * An item that ends on its own (the overlay acked it, or it timed out) after a part
   * failed is `failed`: the failure is the reason, not the ack or the timeout. Unless a
   * part reached the viewer first: then it is `partial`, which counts as delivered (Code's
   * rule, 2026-12: a clip that played is not refunded because its chat line failed).
   */
  function outcomeOf(entry: Entry, ending: Ending): PlaybackQueueOutcome {
    const broke = entry.delivered ? 'partial' : 'failed';
    if (ending === 'finished') return entry.errors.length > 0 ? broke : 'played';
    if (ending === 'timed_out') return entry.errors.length > 0 ? broke : 'timed_out';
    if (ending === 'failed') return broke;
    return ending;
  }

  /** `final` false: a Stop all cut, which puts the item back in line (see stopAll). */
  function end(target: Lane, ending: Ending, error: string | null = null, final = true) {
    const entry = target.current;
    if (!entry) return;
    timers.clear(entry.timer);
    target.current = null;
    dirty = true;
    remember(target, entry, outcomeOf(entry, ending), error, final);
    const cut = ending === 'skipped' || ending === 'stopped';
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

  function endById(itemId: string, ending: Ending, error: string | null = null): boolean {
    for (const target of lanes.values()) {
      if (target.current?.id === itemId) {
        end(target, ending, error);
        return true;
      }
    }
    return false;
  }

  function errorText(error: unknown): string {
    if (error instanceof Error && error.message) return error.message;
    return typeof error === 'string' && error ? error : 'It failed to start.';
  }

  function start(target: Lane, entry: Entry) {
    target.waiting.shift();
    target.current = entry;
    entry.startedAt = now().toISOString();
    entry.timer = timers.set(() => {
      operate(() => { endById(entry.id, 'timed_out'); });
    }, itemTimeoutMs(entry.item));
    dirty = true;
    let result: void | Promise<void>;
    try {
      result = entry.item.run(entry.id);
    } catch (error) {
      log(`Playback queues: "${entry.item.label}" failed to start:`, error);
      endById(entry.id, 'failed', errorText(error));
      return;
    }
    if (result && typeof (result as Promise<void>).then === 'function') {
      (result as Promise<void>).then(undefined, (error: unknown) => {
        log(`Playback queues: "${entry.item.label}" failed to start:`, error);
        operate(() => { endById(entry.id, 'failed', errorText(error)); });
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
    const { item } = entry;
    return {
      id: entry.id,
      label: item.label,
      kind: item.kind,
      source: item.source ?? null,
      video: item.video,
      enqueuedAt: entry.enqueuedAt,
      startedAt: entry.startedAt,
      preview: item.preview ?? null,
      plays: item.plays ? item.plays.map(part => ({ ...part })) : [],
      action: item.action ? { ...item.action } : null,
      trigger: item.trigger ? { ...item.trigger } : null,
      viewer: item.viewer ? { ...item.viewer } : null,
      expectedMs: positive(item.expectedMs),
      timeoutMs: itemTimeoutMs(item),
      runId: item.runId ?? null,
      redemption: entry.redemption ? { ...entry.redemption } : null,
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
        heldByStopAll: isHeld(row),
        maxWaiting: maxWaitingOf(row),
        current: state?.current ? view(state.current) : null,
        waiting: (state?.waiting ?? []).map(view),
        waitingForVideo: Boolean(!row.paused && head?.item.video && !state?.current && busy),
        history: state ? state.history.map(entry => ({ ...entry })) : [],
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      };
    });
    return { queues };
  }

  return {
    enqueue(queueId, item) {
      const row = store.get(queueId);
      if (!row) throw new UnknownQueueError(queueId);
      return operate(() => {
        const entry: Entry = {
          id: newId(),
          seq: ++seq,
          item,
          enqueuedAt: now().toISOString(),
          startedAt: null,
          timer: null,
          errors: [],
          delivered: false,
          redemption: item.redemption ? { ...item.redemption } : null,
        };
        const target = lane(queueId);
        // Only an arrival is checked against the cap, so nothing already waiting (a Stop
        // all hold's put-back item included) is ever dropped.
        const cap = maxWaitingOf(row);
        if (cap !== null && target.waiting.length >= cap) {
          remember(target, entry, 'dropped', `${row.name} was full: ${target.waiting.length} waiting, max ${cap}`);
          return entry.id;
        }
        target.waiting.push(entry);
        dirty = true;
        return entry.id;
      });
    },

    finish(itemId) {
      return operate(() => endById(itemId, 'finished'));
    },

    reportError(itemId, message) {
      return operate(() => {
        for (const target of lanes.values()) {
          const entry = target.current?.id === itemId
            ? target.current
            : target.waiting.find(candidate => candidate.id === itemId);
          if (!entry) continue;
          entry.errors.push(message.trim() || 'A part failed to play.');
          return true;
        }
        return false;
      });
    },

    markDelivered(itemId) {
      return operate(() => {
        for (const target of lanes.values()) {
          if (target.current?.id !== itemId) continue;
          target.current.delivered = true;
          return true;
        }
        return false;
      });
    },

    pause(queueId) {
      return operate(() => {
        const row = store.get(queueId);
        if (!row) return false;
        if (!row.paused) {
          store.setPaused(queueId, true);
          dirty = true;
        }
        // The operator pausing it makes the pause theirs: Resume all leaves it alone.
        if (row.heldByStopAll || held.has(queueId)) markHeld(queueId, false);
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
        if (row.heldByStopAll || held.has(queueId)) markHeld(queueId, false);
        return true;
      });
    },

    skip(queueId) {
      return operate(() => {
        const target = lanes.get(queueId);
        if (!target?.current) return false;
        end(target, 'skipped');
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
        const [removed] = target.waiting.splice(index, 1);
        remember(target, removed!, 'removed');
        return 'removed';
      });
    },

    clear(queueId) {
      return operate(() => {
        const target = lanes.get(queueId);
        const dropped = target?.waiting.length ?? 0;
        if (target && dropped > 0) {
          const cleared = target.waiting;
          target.waiting = [];
          for (const entry of cleared) remember(target, entry, 'cleared');
        }
        return dropped;
      });
    },

    stopAll() {
      return operate(() => {
        // Pause first: nothing may start in the gap between cutting one item and the next.
        const paused: string[] = [];
        for (const row of store.list()) {
          if (row.paused) continue;
          store.setPaused(row.id, true);
          markHeld(row.id, true);
          paused.push(row.id);
        }
        // Cut what each queue plays and put it back at the front under a new id: the old
        // id is `stopped` in the history and told to stop on the overlays (onCut), so its
        // late acks and its in-flight output reach nothing, and the replay starts clean.
        for (const target of lanes.values()) {
          const cut = target.current;
          if (!cut) continue;
          end(target, 'stopped', null, false);
          const again: Entry = {
            id: newId(),
            seq: cut.seq,
            item: cut.item,
            enqueuedAt: cut.enqueuedAt,
            startedAt: null,
            timer: null,
            errors: [],
            delivered: false,
            redemption: cut.redemption,
          };
          target.waiting.unshift(again);
          try {
            cut.item.onRequeued?.(cut.id, again.id);
          } catch (error) {
            log(`Playback queues: requeueing "${cut.item.label}" could not be reported:`, error);
          }
        }
        return { held: paused };
      });
    },

    resumeAll() {
      return operate(() => {
        const resumed: string[] = [];
        for (const row of store.list()) {
          const marked = row.heldByStopAll || held.has(row.id);
          if (!marked) continue;
          const wasHeld = isHeld(row);
          markHeld(row.id, false);
          if (!wasHeld) continue;
          store.setPaused(row.id, false);
          resumed.push(row.id);
        }
        return resumed;
      });
    },

    dropAll() {
      operate(() => {
        // Empty every queue before ending anything, so ending one item cannot start the
        // next in line.
        for (const target of lanes.values()) {
          if (target.waiting.length > 0) {
            const dropped = target.waiting;
            target.waiting = [];
            for (const entry of dropped) remember(target, entry, 'stopped');
          }
        }
        for (const target of lanes.values()) end(target, 'stopped');
      });
    },

    forgetQueue(queueId) {
      operate(() => {
        held.delete(queueId);
        const target = lanes.get(queueId);
        if (!target) {
          dirty = true;
          return;
        }
        // Gone for good: each item is told (onSettled), though the history goes with it.
        const dropped = target.waiting;
        target.waiting = [];
        for (const entry of dropped) remember(target, entry, 'stopped');
        end(target, 'stopped');
        lanes.delete(queueId);
        dirty = true;
      });
    },

    setRedemption(itemId, redemption) {
      return operate(() => {
        for (const target of lanes.values()) {
          const entry = target.current?.id === itemId
            ? target.current
            : target.waiting.find(candidate => candidate.id === itemId);
          if (entry) {
            entry.redemption = { ...redemption };
            dirty = true;
            return true;
          }
          // Newest first: the latest record under this id is the one to mark.
          const finished = target.history.find(candidate => candidate.id === itemId);
          if (finished) {
            finished.redemption = { ...redemption };
            dirty = true;
            return true;
          }
        }
        return false;
      });
    },

    notify() {
      operate(() => { dirty = true; });
    },

    snapshot,
  };
}
