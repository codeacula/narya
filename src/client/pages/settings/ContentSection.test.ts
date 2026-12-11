import { describe, expect, test } from 'bun:test';
import type { MediaFile } from '../../../shared/api';
import { fileBinding, formatPlayLimit, mediaEmptyCopy, newFilePlaceholder, parseStopAfter } from './ContentSection';

const quack = { src: '/sounds/quack.mp3', label: 'quack.mp3', kind: 'audio' } as MediaFile;

describe('fileBinding', () => {
  // The bug: a failed file-list load set the list to [] and every saved button's file
  // read as "(missing)".
  test('a file list that failed or is loading cannot call a saved file missing', () => {
    expect(fileBinding('/sounds/quack.mp3', [], { status: 'failed', error: 'boom' })).toBe('unknown');
    expect(fileBinding('/sounds/quack.mp3', [], { status: 'loading' })).toBe('unknown');
  });

  test('only a loaded list that lacks the file says off-catalog', () => {
    expect(fileBinding('/sounds/gone.mp3', [quack], { status: 'loaded' })).toBe('off-catalog');
  });

  test('a listed file is in the catalog, and no file is none', () => {
    expect(fileBinding('/sounds/quack.mp3', [quack], { status: 'loaded' })).toBe('catalog');
    expect(fileBinding('', [], { status: 'failed', error: 'boom' })).toBe('none');
  });
});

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

describe('Media empty states', () => {
  test('an empty asset list says to start with assets, then the buttons that use them', () => {
    const copy = mediaEmptyCopy('assets', 0);
    expect(copy.title).toBe('No media yet');
    expect(copy.body).toMatch(/^Start with assets/);
    expect(copy.body.indexOf('assets')).toBeLessThan(copy.body.indexOf('buttons'));
  });

  test('an empty button list sends you back to assets only while there are none', () => {
    expect(mediaEmptyCopy('sounds', 0).body).toMatch(/^Add assets first/);
    expect(mediaEmptyCopy('clips', 0).body).toMatch(/^Add assets first/);
    expect(mediaEmptyCopy('sounds', 4).body).not.toMatch(/assets first/);
    // Not known yet is not "none": no detour while the asset list is still loading.
    expect(mediaEmptyCopy('clips', undefined).body).not.toMatch(/assets first/);
  });
});
