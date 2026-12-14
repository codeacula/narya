import { describe, expect, test } from 'bun:test';
import { formatPlayLimit, mediaEmptyCopy, newFilePlaceholder, parseStopAfter } from './ContentSection';

describe('newFilePlaceholder', () => {
  // The bug: after a failed media load the New form's picker said there were no files.
  test('a file list that never loaded is unavailable, not empty', () => {
    expect(newFilePlaceholder(false, 0)).toBe('File list unavailable');
  });

  test('only a loaded empty list says no files were found', () => {
    expect(newFilePlaceholder(true, 0)).toBe('No files found under public/');
    expect(newFilePlaceholder(true, 3)).toBe('Select a file…');
  });
});

describe('parseStopAfter', () => {
  test('blank clears the limit', () => {
    expect(parseStopAfter('')).toBeNull();
    expect(parseStopAfter('   ')).toBeNull();
  });

  test('seconds become whole milliseconds', () => {
    expect(parseStopAfter('8')).toBe(8000);
    expect(parseStopAfter(' 1.25 ')).toBe(1250);
  });

  test('zero, negatives, and words are invalid', () => {
    expect(parseStopAfter('0')).toBe('invalid');
    expect(parseStopAfter('-3')).toBe('invalid');
    expect(parseStopAfter('ten')).toBe('invalid');
  });
});

describe('formatPlayLimit', () => {
  test('reads as seconds under a minute and minutes past it', () => {
    expect(formatPlayLimit(8000)).toBe('8s');
    expect(formatPlayLimit(1500)).toBe('1.5s');
    expect(formatPlayLimit(150000)).toBe('2m 30s');
    expect(formatPlayLimit(120000)).toBe('2m');
  });
});

describe('Media empty state', () => {
  test('an empty library says to start with assets, then the pads and steps that use them', () => {
    const copy = mediaEmptyCopy();
    expect(copy.title).toBe('No media yet');
    expect(copy.body).toMatch(/^Start with assets/);
    expect(copy.body.indexOf('assets')).toBeLessThan(copy.body.indexOf('New pad'));
    // The sound and clip button lists are gone: nothing may still send the operator there.
    expect(copy.body).not.toMatch(/button/i);
  });
});
