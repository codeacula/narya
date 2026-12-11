import { sceneLabel } from './scenes';
import type { LiveValueStatus } from './liveValue';

/**
 * Live controls' "Scenes & holding" disclosure: the Starting soon / Be right back
 * countdowns, the Ending scene's next-stream line and the pinned card, folded into one
 * row so they stop taking permanent space.
 *
 * It opens by itself while the program scene is a holding act (Starting, BRB, Ending),
 * where those controls are the ones the operator needs, and stays closed otherwise. A
 * manual open or close is remembered until the scene changes; then the act decides
 * again.
 */

export type HoldingAct = 'starting' | 'brb' | 'ending';

const ACT_PATTERNS: ReadonlyArray<[HoldingAct, RegExp]> = [
  ['brb', /\bbrb\b|\bbe right back\b|\bbreak\b|\baway\b/],
  ['starting', /\bstart(ing)?\b|\bintro\b|\bpre-?show\b/],
  ['ending', /\bend(ing)?\b|\boutro\b|\bwrap(ping)?[ -]?up\b|\bgoodbye\b/],
];

/**
 * Which holding act an OBS scene is, read from its button label (prefix and order
 * number stripped, the same label the scene button shows). Narya has no scene → act
 * setting: OBS owns the scene list, and the operator's names are the only signal.
 */
export function holdingAct(scene: string | null, scenePrefix: string): HoldingAct | null {
  if (!scene) return null;
  const label = sceneLabel(scene, scenePrefix).toLowerCase();
  for (const [act, pattern] of ACT_PATTERNS) {
    if (pattern.test(label)) return act;
  }
  return null;
}

/** The scene the disclosure last saw, and a manual choice made while on it (null = none). */
export type HoldingDisclosureState = { scene: string | null; manual: boolean | null };

export type HoldingDisclosureEvent =
  | { type: 'scene'; scene: string | null }
  | { type: 'toggle'; scenePrefix: string };

export function initialHoldingDisclosure(scene: string | null): HoldingDisclosureState {
  return { scene, manual: null };
}

export function holdingDisclosureOpen(state: HoldingDisclosureState, scenePrefix: string): boolean {
  return state.manual ?? holdingAct(state.scene, scenePrefix) !== null;
}

/** A scene change forgets the manual choice; a toggle records the opposite of what is shown. */
export function nextHoldingDisclosure(state: HoldingDisclosureState, event: HoldingDisclosureEvent): HoldingDisclosureState {
  if (event.type === 'scene') {
    return event.scene === state.scene ? state : { scene: event.scene, manual: null };
  }
  return { ...state, manual: !holdingDisclosureOpen(state, event.scenePrefix) };
}

/**
 * The closed disclosure's one line: "BRB 04:12 · next: Fri 7pm · no pin". Only what is
 * known: a clock or card that could not be read says so rather than "none".
 */
export function holdingSummary({
  holdingStatus,
  starting,
  brb,
  nextStream,
  pinStatus,
  pinned,
}: {
  holdingStatus: LiveValueStatus;
  /** Ticking labels ("04:12", "-00:30"), null when that scene has no countdown. */
  starting: string | null;
  brb: string | null;
  nextStream: string;
  pinStatus: LiveValueStatus;
  pinned: boolean;
}): string {
  const parts: string[] = [];
  if (holdingStatus === 'failed') parts.push('countdowns unknown');
  else if (holdingStatus === 'loaded') {
    if (starting !== null) parts.push(`Starting ${starting}`);
    if (brb !== null) parts.push(`BRB ${brb}`);
    if (starting === null && brb === null) parts.push('no countdown');
    parts.push(nextStream.trim() ? `next: ${nextStream.trim()}` : 'no next stream');
  }
  if (pinStatus === 'failed') parts.push('pin unknown');
  else if (pinStatus === 'loaded') parts.push(pinned ? 'pinned' : 'no pin');
  return parts.length > 0 ? parts.join(' · ') : 'checking…';
}
