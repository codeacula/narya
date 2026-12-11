/**
 * Kokoro voice ids carry their language and gender in a two-letter prefix:
 * `af_heart` is American English, female; `bm_george` is British English, male.
 * Settings groups the picker by it, English first, because a voice from another
 * language reads English text with that language's phonemes.
 */
const LANGUAGES: ReadonlyArray<{ code: string; label: string; languageId: string }> = [
  { code: 'a', label: 'US', languageId: 'en-us' },
  { code: 'b', label: 'UK', languageId: 'en-gb' },
  { code: 'e', label: 'Spanish', languageId: 'es' },
  { code: 'f', label: 'French', languageId: 'fr' },
  { code: 'h', label: 'Hindi', languageId: 'hi' },
  { code: 'i', label: 'Italian', languageId: 'it' },
  { code: 'j', label: 'Japanese', languageId: 'ja' },
  { code: 'p', label: 'Portuguese (BR)', languageId: 'pt-br' },
  { code: 'z', label: 'Mandarin', languageId: 'zh' },
];

const GENDERS: Record<string, string> = { f: 'female', m: 'male' };

export type KokoroVoiceGroup = {
  /** "US · female"; "Other" when the prefix is not one Kokoro documents. */
  label: string;
  languageId: string;
  /** Sort key: US female, US male, UK female, UK male, … then Other. */
  rank: number;
};

export function kokoroVoiceGroup(id: string): KokoroVoiceGroup {
  const match = /^([a-z])([fm])_/.exec(id);
  const language = match ? LANGUAGES.findIndex(entry => entry.code === match[1]) : -1;
  if (!match || language < 0) return { label: 'Other', languageId: '', rank: LANGUAGES.length * 2 };
  const entry = LANGUAGES[language]!;
  const gender = match[2]!;
  return {
    label: `${entry.label} · ${GENDERS[gender]}`,
    languageId: entry.languageId,
    rank: language * 2 + (gender === 'f' ? 0 : 1),
  };
}

/** `af_heart` → "Heart", `am_v0adam` → "V0adam": the id without its group prefix. */
export function kokoroVoiceLabel(id: string): string {
  const name = id.replace(/^[a-z][fm]_/, '').replace(/_/g, ' ');
  return name ? name.charAt(0).toUpperCase() + name.slice(1) : id;
}
