import { holdingAct } from './holdingDisclosure';
import { errorMessage } from './errors';
import { loadStoredJson, saveStoredJson } from './storage';

/**
 * The tablet's break: tapping BRB opens a sheet (3 / 5 / 10 min / no timer, plus "Mute
 * media commands while away" and "Run a 3m ad now") instead of switching at once.
 * Confirming sets the BRB countdown, switches to the BRB scene, and only then mutes and
 * runs the ad, so a failed switch leaves the stream exactly as it was.
 *
 * "While away" is undone by the tablet, not the server: when the program scene leaves
 * the BRB scene, the mute goes back to what it was before the break. That is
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
export type BreakDefaults = { minutes: BreakMinutes; muteWhileAway: boolean; runAd: boolean };

export const DEFAULT_BREAK_DEFAULTS: BreakDefaults = { minutes: 5, muteWhileAway: true, runAd: false };

const DEFAULTS_KEY = 'tabletBreakDefaults';
const RECORD_KEY = 'tabletBreak';

function isBreakMinutes(value: unknown): value is BreakMinutes {
  return BREAK_MINUTES.includes(value as BreakMinutes);
}

/** Each field on its own: a missing or junk one falls back to its default alone. */
export function parseBreakDefaults(raw: unknown): BreakDefaults {
  const stored = (raw && typeof raw === 'object' ? raw : {}) as Partial<Record<keyof BreakDefaults, unknown>>;
  return {
    minutes: isBreakMinutes(stored.minutes) ? stored.minutes : DEFAULT_BREAK_DEFAULTS.minutes,
    muteWhileAway: typeof stored.muteWhileAway === 'boolean' ? stored.muteWhileAway : DEFAULT_BREAK_DEFAULTS.muteWhileAway,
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
   * The mute to put back when the break ends. False: the break muted media commands
   * that were on, so leaving BRB unmutes them. Null: nothing to undo (they were already
   * muted, or "while away" was off, or the mute could not be read or set).
   */
  restoreMuteTo: false | null;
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
  const value = raw as Partial<Record<keyof BreakRecord, unknown>>;
  if (typeof value.brbScene !== 'string' || value.brbScene === '') return null;
  return {
    brbScene: value.brbScene,
    returnScene: typeof value.returnScene === 'string' && value.returnScene !== '' ? value.returnScene : null,
    restoreMuteTo: value.restoreMuteTo === false ? false : null,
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
  setMuted: (muted: boolean) => Promise<unknown>;
  runAd: () => Promise<unknown>;
  remember: (record: BreakRecord | null) => void;
};

export type BreakRequest = {
  brbScene: string;
  /** The program scene when the sheet was confirmed. */
  currentScene: string | null;
  scenePrefix: string;
  minutes: BreakMinutes;
  muteWhileAway: boolean;
  runAd: boolean;
  /** The mute as last read; null when it is not known. */
  mutedNow: boolean | null;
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
 * break's clock, then the switch. If the switch fails nothing else happens: no mute,
 * no ad, no record. A failed countdown, mute or ad is reported and the rest goes on.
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
  // Only a mute this break turns on is undone afterwards: media commands already
  // muted stay muted, and an unknown state is never guessed at.
  const mutes = request.muteWhileAway && request.mutedNow !== true;
  const record: BreakRecord = {
    brbScene: request.brbScene,
    returnScene,
    restoreMuteTo: mutes && request.mutedNow === false ? false : null,
    reached: programAfter === request.brbScene,
    startedAt: new Date(request.nowMs).toISOString(),
  };
  // Remembered before the mute goes on, so a reload in between still undoes it.
  deps.remember(record);
  if (mutes) {
    try {
      await deps.setMuted(true);
    } catch (caught) {
      deps.remember({ ...record, restoreMuteTo: null });
      problems.push(failure('Media commands were not muted', caught));
    }
  }

  if (request.runAd && request.adAvailable) {
    try {
      await deps.runAd();
    } catch (caught) {
      problems.push(failure('The ad break did not start', caught));
    }
  }
  return { switched: true, problems };
}

/** A break whose switch never landed (the scene never became BRB) is over after this long. */
export const UNREACHED_BREAK_TTL_MS = 30 * 60_000;

/**
 * What to do about a remembered break, given the program scene and the mute now.
 *
 * - `none`: no break remembered.
 * - `arrived`: the program scene just became the break's scene: mark it `reached`.
 * - `wait`: on the break's scene, or not there yet, or the scene or mute is unknown.
 * - `unmute`: the break is over and it muted media commands that were on: unmute them.
 * - `forget`: the break is over and there is nothing to undo (or someone already did).
 */
export function breakMuteOnSceneChange(
  record: BreakRecord | null,
  scene: { known: boolean; current: string | null },
  muted: boolean | null,
  nowMs: number,
): 'none' | 'arrived' | 'wait' | 'unmute' | 'forget' {
  if (!record) return 'none';
  if (!scene.known || scene.current === null) return 'wait';
  if (scene.current === record.brbScene) return record.reached ? 'wait' : 'arrived';
  if (!record.reached) {
    // Not there yet (studio mode waits for Transition). Past the TTL the switch never
    // landed, so the break is over all the same and its mute is undone below.
    const started = Date.parse(record.startedAt);
    if (Number.isFinite(started) && nowMs - started < UNREACHED_BREAK_TTL_MS) return 'wait';
  }
  if (record.restoreMuteTo === null) return 'forget';
  if (muted === null) return 'wait';
  return muted ? 'unmute' : 'forget';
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
