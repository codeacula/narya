import { describe, expect, test } from 'bun:test';
import type { TtsVoice } from '../../../shared/api';
import { groupVoices, voiceOptionLabel } from './ttsVoices';

function voice(id: string, extra: Partial<TtsVoice> = {}): TtsVoice {
  return { id, name: id, category: '', languageId: '', createdAt: null, ...extra };
}

describe('groupVoices', () => {
  test('Kokoro voices are grouped by prefix, English groups first', () => {
    const voices = ['ef_dora', 'bm_george', 'af_heart', 'am_puck', 'af_bella', 'zf_xiaobei'].map(id => voice(id));
    expect(groupVoices(voices, 'kokoro').map(group => [group.label, group.voices.map(v => v.id)])).toEqual([
      ['US · female', ['af_heart', 'af_bella']],
      ['US · male', ['am_puck']],
      ['UK · male', ['bm_george']],
      ['Spanish · female', ['ef_dora']],
      ['Mandarin · female', ['zf_xiaobei']],
    ]);
  });

  test('Tengwar\'s speakers stay one flat list', () => {
    const voices = [voice('usFemale'), voice('ukMale')];
    expect(groupVoices(voices, 'tengwar')).toEqual([{ label: null, voices }]);
  });

  test('no voices, no groups', () => {
    expect(groupVoices([], 'kokoro')).toEqual([]);
    expect(groupVoices([], 'tengwar')).toEqual([]);
  });
});

describe('voiceOptionLabel', () => {
  test('a Kokoro voice reads as its name and grade', () => {
    expect(voiceOptionLabel(voice('af_heart', { grade: 'A' }), 'kokoro')).toBe('Heart · A');
    expect(voiceOptionLabel(voice('af_jadzia'), 'kokoro')).toBe('Jadzia');
  });

  test('a Tengwar voice keeps the name Tengwar gave it', () => {
    expect(voiceOptionLabel(voice('ukMale', { name: 'UK male' }), 'tengwar')).toBe('UK male');
  });
});
