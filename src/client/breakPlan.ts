import { holdingAct } from './holdingDisclosure';
import { errorMessage } from './errors';
import { loadStoredJson, saveStoredJson } from './storage';

/**
 * The tablet's break: tapping BRB opens a sheet (3 / 5 / 10 min / no timer, plus "Pause
 * Media queue while away" and "Run a 3m ad now") instead of switching at once.
 * Confirming sets the BRB countdown, switches to the BRB scene, and only then pauses the
 * Media queue and runs the ad, so a failed switch leaves the stream exactly as it was.
 * A paused Media queue holds redeems rather than dropping them: they play, in order,
 * once it is resumed.
 *
 * "While away" is undone by the tablet, not the server: when the program scene leaves
 * the BRB scene, the Media queue goes back to what it was before the break. That is
 * remembered in localStorage (`BreakRecord`), so a reload in the middle of a break, or
 * a break ended from the dashboard while the tablet slept, still restores it the next
 * time the tablet sees a scene that is not BRB.
 */

export type BreakMinutes = 3 | 5 | 10 | null;

/** The sheet's choices, in order. Null is "no timer" (the countdown is cleared). */
export const BREAK_MINUTES: readonly BreakMinutes[] = [3, 5, 10, null];

export function breakMinutesLabel(minutes: BreakMinutes): string {
  return minutes === null ? 'no timer' : `${minutes} min`;
}

/** What the sheet opens with: the last choice of each, so a routine break is one tap. */
export type BreakDefaults = { minutes: BreakMinutes; pauseWhileAway: boolean; runAd: boolean };

export const DEFAULT_BREAK_DEFAULTS: BreakDefaults = { minutes: 5, pauseWhileAway: true, runAd: false };

const DEFAULTS_KEY = 'tabletBreakDefaults';
const RECORD_KEY = 'tabletBreak';

function isBreakMinutes(value: unknown): value is BreakMinutes {
  return BREAK_MINUTES.includes(value as BreakMinutes);
}

/**
 * Each field on its own: a missing or junk one falls back to its default alone. A choice
 * saved before the Media queue replaced the media mute is under `muteWhileAway`; it is
 * the same switch, so it is kept.
 */
export function parseBreakDefaults(raw: unknown): BreakDefaults {
  const stored = (raw && typeof raw === 'object' ? raw : {}) as Partial<Record<keyof BreakDefaults | 'muteWhileAway', unknown>>;
  const pauseWhileAway = typeof stored.pauseWhileAway === 'boolean' ? stored.pauseWhileAway : stored.muteWhileAway;
  return {
    minutes: isBreakMinutes(stored.minutes) ? stored.minutes : DEFAULT_BREAK_DEFAULTS.minutes,
    pauseWhileAway: typeof pauseWhileAway === 'boolean' ? pauseWhileAway : DEFAULT_BREAK_DEFAULTS.pauseWhileAway,
    runAd: typeof stored.runAd === 'boolean' ? stored.runAd : DEFAULT_BREAK_DEFAULTS.runAd,
  };
}

export function loadBreakDefaults(): BreakDefaults {
  return loadStoredJson(DEFAULTS_KEY, parseBreakDefaults, () => ({ ...DEFAULT_BREAK_DEFAULTS }));
}

export function saveBreakDefaults(defaults: BreakDefaults): void {
  saveStoredJson(DEFAULTS_KEY, defaults);
}

/** What the tablet remembers about a break it started. */
export type BreakRecord = {
  /** The OBS scene the break switched to. Leaving it ends the break. */
  brbScene: string;
  /** Where "I'm back" goes: the scene before the break, unless that was a holding act. */
  returnScene: string | null;
  /**
   * The Media queue's paused switch to put back when the break ends. False: the break
   * paused a Media queue that was playing, so leaving BRB resumes it. Null: nothing to
   * undo (it was already paused, or "while away" was off, or the queue could not be read
   * or paused). Only what the break changed is ever undone.
   */
  restorePausedTo: false | null;
  /**
   * The program scene has been the break's scene since it started. Until then a
   * different scene means the switch has not landed yet (studio mode switches the
   * preview until Transition), not that the break is over.
   */
  reached: boolean;
  startedAt: string;
};

export function parseBreakRecord(raw: unknown): BreakRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Partial<Record<keyof BreakRecord | 'restoreMuteTo', unknown>>;
  if (typeof value.brbScene !== 'string' || value.brbScene === '') return null;
  // A break remembered before the upgrade says `restoreMuteTo`. The mute it turned on
  // came back as a paused Media queue (the server's media-mute migration), so undoing
  // it is resuming Media: the same rule under its new name.
  const restore = 'restorePausedTo' in value ? value.restorePausedTo : value.restoreMuteTo;
  return {
    brbScene: value.brbScene,
    returnScene: typeof value.returnScene === 'string' && value.returnScene !== '' ? value.returnScene : null,
    restorePausedTo: restore === false ? false : null,
    reached: value.reached === true,
    startedAt: typeof value.startedAt === 'string' ? value.startedAt : '',
  };
}

export function loadBreakRecord(): BreakRecord | null {
  return loadStoredJson(RECORD_KEY, parseBreakRecord, () => null);
}

export function saveBreakRecord(record: BreakRecord | null): void {
  saveStoredJson(RECORD_KEY, record);
}

/** The calls a break makes. Injected so a test can see which fired, in what order. */
export type BreakDeps = {
  setCountdown: (minutes: number | null) => Promise<unknown>;
  /** Switch, resolving to the program scene OBS reports after it (null if it did not say). */
  switchScene: (scene: string) => Promise<string | null>;
  /** Pause (true) or resume (false) the Media queue. */
  setPaused: (paused: boolean) => Promise<unknown>;
  runAd: () => Promise<unknown>;
  remember: (record: BreakRecord | null) => void;
};

export type BreakRequest = {
  brbScene: string;
  /** The program scene when the sheet was confirmed. */
  currentScene: string | null;
  scenePrefix: string;
  minutes: BreakMinutes;
  pauseWhileAway: boolean;
  runAd: boolean;
  /** Whether the Media queue is paused, as last read; null when it is not known. */
  pausedNow: boolean | null;
  /** Whether Twitch will take an ad right now (useStatBarModel's prerollAvailable). */
  adAvailable: boolean;
  nowMs: number;
};

export type BreakOutcome = { switched: boolean; problems: string[] };

function failure(what: string, caught: unknown): string {
  return `${what}: ${errorMessage(caught, 'no answer from Narya')}`;
}

/**
 * Start a break. The countdown goes first so the BRB scene never shows the last
 * break's clock, then the switch. If the switch fails nothing else happens: no pause,
 * no ad, no record. A failed countdown, pause or ad is reported and the rest goes on.
 */
export async function startBreak(request: BreakRequest, deps: BreakDeps): Promise<BreakOutcome> {
  const problems: string[] = [];
  try {
    await deps.setCountdown(request.minutes);
  } catch (caught) {
    problems.push(failure('The BRB countdown was not set', caught));
  }

  let programAfter: string | null;
  try {
    programAfter = await deps.switchScene(request.brbScene);
  } catch (caught) {
    problems.push(failure('Could not switch to BRB', caught));
    return { switched: false, problems };
  }

  const returnScene = request.currentScene && request.currentScene !== request.brbScene
    && holdingAct(request.currentScene, request.scenePrefix) === null
    ? request.currentScene
    : null;
  // Only a pause this break makes is undone afterwards: a Media queue already paused
  // stays paused, and an unknown state is never guessed at.
  const pauses = request.pauseWhileAway && request.pausedNow !== true;
  const record: BreakRecord = {
    brbScene: request.brbScene,
    returnScene,
    restorePausedTo: pauses && request.pausedNow === false ? false : null,
    reached: programAfter === request.brbScene,
    startedAt: new Date(request.nowMs).toISOString(),
  };
  // Remembered before the pause goes on, so a reload in between still undoes it.
  deps.remember(record);
  if (pauses) {
    try {
      await deps.setPaused(true);
    } catch (caught) {
      deps.remember({ ...record, restorePausedTo: null });
      problems.push(failure('The Media queue was not paused', caught));
    }
  }

  if (request.runAd && request.adAvailable) {
    try {
      await deps.runAd();
    } catch (caught) {
      problems.push(failure('The ad did not start', caught));
    }
  }
  return { switched: true, problems };
}

/** A break whose switch never landed (the scene never became BRB) is over after this long. */
export const UNREACHED_BREAK_TTL_MS = 30 * 60_000;

/**
 * What to do about a remembered break, given the program scene and whether the Media
 * queue is paused now.
 *
 * - `none`: no break remembered.
 * - `arrived`: the program scene just became the break's scene: mark it `reached`.
 * - `wait`: on the break's scene, or not there yet, or the scene or queue is unknown.
 * - `resume`: the break is over and it paused a Media queue that was playing: resume it.
 * - `forget`: the break is over and there is nothing to undo (or someone already did).
 */
export function breakPauseOnSceneChange(
  record: BreakRecord | null,
  scene: { known: boolean; current: string | null },
  paused: boolean | null,
  nowMs: number,
): 'none' | 'arrived' | 'wait' | 'resume' | 'forget' {
  if (!record) return 'none';
  if (!scene.known || scene.current === null) return 'wait';
  if (scene.current === record.brbScene) return record.reached ? 'wait' : 'arrived';
  if (!record.reached) {
    // Not there yet (studio mode waits for Transition). Past the TTL the switch never
    // landed, so the break is over all the same and its pause is undone below.
    const started = Date.parse(record.startedAt);
    if (Number.isFinite(started) && nowMs - started < UNREACHED_BREAK_TTL_MS) return 'wait';
  }
  if (record.restorePausedTo === null) return 'forget';
  if (paused === null) return 'wait';
  return paused ? 'resume' : 'forget';
}

/**
 * Where "I'm back" goes: the scene the break started from, if it still exists, or else
 * the first scene that is not a holding act. Null when there is no such scene.
 */
export function backScene(record: BreakRecord | null, scenes: readonly string[], scenePrefix: string): string | null {
  if (record?.returnScene && scenes.includes(record.returnScene)) return record.returnScene;
  return scenes.find(scene => holdingAct(scene, scenePrefix) === null) ?? null;
}

/**
 * The break card's −1m / +1m / +5m. With a countdown running they move it; with no
 * timer, + starts one that long and − has nothing to take from.
 */
export function breakNudge(timerSet: boolean, deltaMinutes: number): { kind: 'adjust'; deltaMinutes: number } | { kind: 'start'; minutes: number } | null {
  if (timerSet) return { kind: 'adjust', deltaMinutes };
  return deltaMinutes > 0 ? { kind: 'start', minutes: deltaMinutes } : null;
}
