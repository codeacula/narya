/**
 * Paces the bot's chat lines so Twitch never shuts it out.
 *
 * Every line the bot sends goes through `sendTwitchChatMessage` (twitch/api.ts): command
 * replies, alert chat lines, quotes, LLM replies. Twitch allows an ordinary account 20
 * messages per 30 seconds and a broadcaster, moderator or VIP 100; past that it ignores
 * the account for a while (30 minutes on IRC), which on stream reads as "the bot died".
 * A burst of all of the above can get there, so the bot keeps a margin: 18 per 30 s, or
 * 90 once it is known to be a mod/VIP/broadcaster in the channel.
 *
 * It is a token bucket where each token comes back exactly 30 s after it was spent,
 * which means no 30-second window ever holds more than the limit (a bucket that refills
 * continuously would allow nearly twice the limit in the first window). A line that
 * finds no token waits its turn, oldest first. A line that has waited more than 10 s is
 * dropped and logged: an answer that late reads as a glitch, and a backlog would only
 * push every later line later too.
 *
 * Deliberately not a setting and not a playback queue (both reviews: a Commands queue
 * would not throttle anything, a chat-only item finishes as soon as it is sent).
 */

/** Twitch's window for chat rate limits. */
export const BOT_CHAT_WINDOW_MS = 30_000;
/** Lines per window for an ordinary account (Twitch allows 20; two spare). */
export const BOT_CHAT_LIMIT = 18;
/** Lines per window when the bot is the broadcaster, a moderator or a VIP (Twitch: 100). */
export const BOT_CHAT_PRIVILEGED_LIMIT = 90;
/** A line that has waited this long is dropped instead of sent. */
export const BOT_CHAT_MAX_WAIT_MS = 10_000;

/** The line waited too long for a slot and was not sent. */
export class ChatLineDroppedError extends Error {
  constructor(public waitedMs: number, public limit: number) {
    super(
      `Not sent: the bot's chat line waited ${Math.round(waitedMs / 1000)} s for Twitch's chat limit `
      + `(${limit} lines per ${BOT_CHAT_WINDOW_MS / 1000} s), so it was dropped.`,
    );
    this.name = 'ChatLineDroppedError';
  }
}

export type PacerTimers = {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
};

export type ChatPacerDeps = {
  /** Lines allowed per window; read on every decision, so a role change applies at once. */
  limit?: () => number;
  windowMs?: number;
  maxWaitMs?: number;
  now?: () => number;
  timers?: PacerTimers;
  log?: (message: string) => void;
};

export type ChatPacer = {
  /**
   * Waits for a slot. Resolves when the line may go now; rejects with
   * ChatLineDroppedError when it waited more than the max. `label` is for the log.
   */
  acquire(label?: string): Promise<void>;
  /** Lines waiting for a slot. */
  waiting(): number;
  /** Re-checks the waiting lines now (the limit went up). */
  refresh(): void;
};

const realTimers: PacerTimers = {
  set: (fn, ms) => {
    const handle = setTimeout(fn, ms);
    // A waiting line must never keep the process (or a test run) alive.
    (handle as { unref?: () => void }).unref?.();
    return handle;
  },
  clear: handle => { clearTimeout(handle as ReturnType<typeof setTimeout>); },
};

type Waiter = {
  since: number;
  label: string;
  resolve: () => void;
  reject: (error: Error) => void;
  dropTimer: unknown;
};

export function createChatPacer(deps: ChatPacerDeps = {}): ChatPacer {
  const {
    limit = () => BOT_CHAT_LIMIT,
    windowMs = BOT_CHAT_WINDOW_MS,
    maxWaitMs = BOT_CHAT_MAX_WAIT_MS,
    now = () => Date.now(),
    timers = realTimers,
    log = message => { console.warn(message); },
  } = deps;

  /** When each token in use was spent, oldest first. A token comes back windowMs later. */
  const spent: number[] = [];
  const queue: Waiter[] = [];
  let wake: unknown = null;

  const currentLimit = () => Math.max(1, Math.floor(limit()));

  function reclaim(at: number) {
    while (spent.length > 0 && spent[0]! <= at - windowMs) spent.shift();
  }

  /** Hands free tokens to the waiting lines, oldest first, then sleeps until the next one is back. */
  function serve() {
    if (wake !== null) {
      timers.clear(wake);
      wake = null;
    }
    const at = now();
    reclaim(at);
    while (queue.length > 0 && spent.length < currentLimit()) {
      const waiter = queue.shift()!;
      timers.clear(waiter.dropTimer);
      spent.push(at);
      waiter.resolve();
    }
    if (queue.length > 0 && spent.length > 0) {
      wake = timers.set(() => { wake = null; serve(); }, Math.max(0, spent[0]! + windowMs - at));
    }
  }

  return {
    acquire(label = 'a chat line') {
      const at = now();
      reclaim(at);
      if (queue.length === 0 && spent.length < currentLimit()) {
        spent.push(at);
        return Promise.resolve();
      }
      return new Promise<void>((resolve, reject) => {
        const waiter: Waiter = { since: at, label, resolve, reject, dropTimer: null };
        waiter.dropTimer = timers.set(() => {
          const index = queue.indexOf(waiter);
          if (index < 0) return;
          queue.splice(index, 1);
          const error = new ChatLineDroppedError(now() - waiter.since, currentLimit());
          log(`Bot chat: dropped ${waiter.label}. ${error.message}`);
          reject(error);
        }, maxWaitMs);
        queue.push(waiter);
        serve();
      });
    },
    waiting: () => queue.length,
    refresh: () => { if (queue.length > 0) serve(); },
  };
}

/** Twitch's higher limit applies to the broadcaster, moderators and VIPs. */
export function botChatLimitForRole(role: string | null): number {
  return role === 'broadcaster' || role === 'moderator' || role === 'vip' ? BOT_CHAT_PRIVILEGED_LIMIT : BOT_CHAT_LIMIT;
}
