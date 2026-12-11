import { serviceStateTitle } from '../../connectionWords';

/** What Settings calls whichever engine is chosen. The engine's own name is an option label only. */
export const SPEECH_ENGINE = 'Speech engine';

/**
 * What the voice picker says when it has no voices to offer, in the same
 * connected/offline words the speech engine alert above it uses (connectionWords.ts).
 * An empty list is not always "offline": the probe may not have answered yet, or the
 * engine may be up and simply have no voices, and the picker must not contradict the
 * alert.
 *
 * `reachable` is the probe's verdict: null while it has not answered.
 */
export function emptyVoicesCopy(reachable: boolean | null): { option: string; hint: string } {
  if (reachable === null) {
    return { option: 'Checking the speech engine…', hint: 'Voices load once the speech engine answers.' };
  }
  if (!reachable) {
    return {
      option: `No voices: ${serviceStateTitle(SPEECH_ENGINE, false)}`,
      hint: 'Check the engine URL above, then save to retry.',
    };
  }
  return {
    option: 'No voices from the speech engine',
    hint: `${serviceStateTitle(SPEECH_ENGINE, true)}, but it listed no voices.`,
  };
}
