import { describe, expect, test } from 'bun:test';
import { streamStatusDirty } from './streamStatus';

describe('streamStatusDirty', () => {
  test('nothing is dirty before the saved text has been read', () => {
    expect(streamStatusDirty('anything', null)).toBe(false);
  });

  test('a changed draft is dirty, the saved text is not', () => {
    expect(streamStatusDirty('Fighting biters', 'Building trains')).toBe(true);
    expect(streamStatusDirty('Building trains', 'Building trains')).toBe(false);
  });

  test('whitespace the server would trim away is not an unsaved change', () => {
    expect(streamStatusDirty('  Building trains ', 'Building trains')).toBe(false);
  });

  test('emptying a saved status is a change', () => {
    expect(streamStatusDirty('', 'Building trains')).toBe(true);
  });
});
