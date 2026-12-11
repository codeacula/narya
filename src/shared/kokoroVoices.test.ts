import { describe, expect, test } from 'bun:test';
import { kokoroVoiceGroup, kokoroVoiceLabel } from './kokoroVoices';

describe('kokoroVoiceGroup', () => {
  test('names the English groups the way Settings shows them', () => {
    expect(kokoroVoiceGroup('af_heart').label).toBe('US · female');
    expect(kokoroVoiceGroup('am_michael').label).toBe('US · male');
    expect(kokoroVoiceGroup('bf_emma').label).toBe('UK · female');
    expect(kokoroVoiceGroup('bm_george').label).toBe('UK · male');
  });

  test('orders English first, then the other languages', () => {
    const ids = ['zf_xiaobei', 'bm_george', 'ef_dora', 'am_adam', 'af_heart', 'bf_emma', 'jm_kumo'];
    const sorted = [...ids].sort((a, b) => kokoroVoiceGroup(a).rank - kokoroVoiceGroup(b).rank);
    expect(sorted.slice(0, 4)).toEqual(['af_heart', 'am_adam', 'bf_emma', 'bm_george']);
  });

  test('an id with no known prefix is Other, and sorts last', () => {
    expect(kokoroVoiceGroup('my_blend')).toMatchObject({ label: 'Other', languageId: '' });
    expect(kokoroVoiceGroup('af_heart+bf_emma').label).toBe('US · female');
    expect(kokoroVoiceGroup('xf_unknown').rank).toBeGreaterThan(kokoroVoiceGroup('zm_yunxi').rank);
  });
});

describe('kokoroVoiceLabel', () => {
  test('drops the prefix and capitalizes', () => {
    expect(kokoroVoiceLabel('af_heart')).toBe('Heart');
    expect(kokoroVoiceLabel('af_amelia_inno')).toBe('Amelia inno');
    expect(kokoroVoiceLabel('custom')).toBe('Custom');
  });
});
