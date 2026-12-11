import type { TtsEngine, TtsVoice } from '../../../shared/api';
import { kokoroVoiceGroup, kokoroVoiceLabel } from '../../../shared/kokoroVoices';

/** One `<optgroup>` of the voice picker; `label: null` is a flat list with no heading. */
export type VoiceGroup = { label: string | null; voices: TtsVoice[] };

/**
 * Kokoro lists 70-odd voices across nine languages, so its picker is grouped by the
 * id prefix ("US · female", "UK · male", …) with English first. Tengwar's four
 * speakers stay a flat list. Order inside a group is the engine's own.
 */
export function groupVoices(voices: TtsVoice[], engine: TtsEngine): VoiceGroup[] {
  if (engine !== 'kokoro') return voices.length ? [{ label: null, voices }] : [];
  const groups = new Map<string, { rank: number; voices: TtsVoice[] }>();
  for (const voice of voices) {
    const group = kokoroVoiceGroup(voice.id);
    const entry = groups.get(group.label) ?? { rank: group.rank, voices: [] };
    entry.voices.push(voice);
    groups.set(group.label, entry);
  }
  return [...groups.entries()]
    .sort((a, b) => a[1].rank - b[1].rank)
    .map(([label, entry]) => ({ label, voices: entry.voices }));
}

/** "Heart · A" for a graded Kokoro voice; Tengwar's own names as they come. */
export function voiceOptionLabel(voice: TtsVoice, engine: TtsEngine): string {
  if (engine !== 'kokoro') return voice.name;
  const name = kokoroVoiceLabel(voice.id);
  return voice.grade ? `${name} · ${voice.grade}` : name;
}
