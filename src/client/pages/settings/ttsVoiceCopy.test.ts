import { describe, expect, test } from 'bun:test';
import { emptyVoicesCopy } from './ttsVoiceCopy';

describe('emptyVoicesCopy', () => {
  // The alert above the picker says "Speech engine offline"; the picker must use the same word.
  test('an unreachable engine is "offline", never "unreachable"', () => {
    const copy = emptyVoicesCopy(false);
    expect(copy.option).toContain('Speech engine offline');
    expect(`${copy.option} ${copy.hint}`).not.toMatch(/unreachable|unavailable/i);
  });

  test('a probe still in flight does not claim the engine is offline', () => {
    expect(emptyVoicesCopy(null).option).not.toMatch(/offline/i);
  });

  test('a connected engine with no voices does not say offline', () => {
    const copy = emptyVoicesCopy(true);
    expect(`${copy.option} ${copy.hint}`).not.toMatch(/offline/i);
    expect(copy.hint).toContain('Speech engine connected');
  });

  // Either engine can sit behind this picker, so the copy names neither.
  test('names no engine', () => {
    for (const reachable of [null, false, true]) {
      const copy = emptyVoicesCopy(reachable);
      expect(`${copy.option} ${copy.hint}`).not.toMatch(/tengwar|kokoro/i);
    }
  });
});
