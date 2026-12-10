import { describe, expect, test } from 'bun:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ChecklistOverlayState } from '../shared/api';
import {
  CHECKLIST_OVERLAY_MAX_ROWS,
  ChecklistCard,
  checklistOverlayView,
  HIDDEN_CHECKLIST_OVERLAY,
} from './checklistOverlay';

const factorio: ChecklistOverlayState = {
  show: true,
  title: 'Factorio goals',
  items: [
    { text: 'Automate red science', done: true },
    { text: 'Oil processing', done: false },
    { text: 'Main bus to 8 lanes', done: true },
    { text: 'Trains to the iron outpost', done: false },
  ],
};

/** n items, every third one done, named by position so order is checkable. */
function longList(n: number): ChecklistOverlayState {
  return {
    show: true,
    title: 'Long',
    items: Array.from({ length: n }, (_, index) => ({ text: `item ${index + 1}`, done: index % 3 === 0 })),
  };
}

const render = (state: ChecklistOverlayState) =>
  renderToStaticMarkup(React.createElement(ChecklistCard, { view: checklistOverlayView(state) }));

describe('checklistOverlayView: hidden states', () => {
  test('draws nothing while the list is off stream', () => {
    expect(checklistOverlayView({ ...factorio, show: false })).toBeNull();
  });

  test('draws nothing when no list is active, even with show on', () => {
    expect(checklistOverlayView({ show: true, title: null, items: [] })).toBeNull();
  });

  test('the fallback before the seed lands is hidden', () => {
    expect(checklistOverlayView(HIDDEN_CHECKLIST_OVERLAY)).toBeNull();
  });

  test('the card renders no markup at all when hidden, so the source stays transparent', () => {
    expect(render({ ...factorio, show: false })).toBe('');
    expect(render({ show: true, title: null, items: [] })).toBe('');
  });

  test('an active list with no items still shows its title', () => {
    const view = checklistOverlayView({ show: true, title: 'Fresh save', items: [] });
    expect(view).toEqual({ title: 'Fresh save', rows: [], more: 0, done: 0, total: 0 });
  });
});

describe('checklistOverlayView: ordering and the cutoff', () => {
  test('a short list keeps the operator order, done items included', () => {
    const view = checklistOverlayView(factorio)!;
    expect(view.rows.map(row => row.text)).toEqual([
      'Automate red science', 'Oil processing', 'Main bus to 8 lanes', 'Trains to the iron outpost',
    ]);
    expect(view.more).toBe(0);
    expect(view.done).toBe(2);
    expect(view.total).toBe(4);
  });

  test('exactly the row limit still fits whole, in order', () => {
    const view = checklistOverlayView(longList(CHECKLIST_OVERLAY_MAX_ROWS))!;
    expect(view.rows).toHaveLength(CHECKLIST_OVERLAY_MAX_ROWS);
    expect(view.rows.map(row => row.text)).toEqual(longList(CHECKLIST_OVERLAY_MAX_ROWS).items.map(item => item.text));
    expect(view.more).toBe(0);
  });

  test('past the limit, open items come first (each group in order), then "+N more"', () => {
    // 12 items: 1, 4, 7, 10 done; 2, 3, 5, 6, 8, 9, 11, 12 open.
    const view = checklistOverlayView(longList(12))!;
    expect(view.rows.map(row => row.text)).toEqual([
      'item 2', 'item 3', 'item 5', 'item 6', 'item 8', 'item 9', 'item 11', 'item 12',
    ]);
    expect(view.rows.every(row => !row.done)).toBe(true);
    expect(view.more).toBe(4);
    expect(view.done).toBe(4);
    expect(view.total).toBe(12);
  });

  test('with fewer open items than rows, done items fill the rest in their own order', () => {
    // 10 items: 1, 4, 7, 10 done -> six open, then done 1 and 4; 7 and 10 are hidden.
    const view = checklistOverlayView(longList(10))!;
    expect(view.rows.map(row => `${row.text}${row.done ? ' ✓' : ''}`)).toEqual([
      'item 2', 'item 3', 'item 5', 'item 6', 'item 8', 'item 9', 'item 1 ✓', 'item 4 ✓',
    ]);
    expect(view.more).toBe(2);
  });

  test('the payload is not mutated by the reordering', () => {
    const state = longList(12);
    const before = JSON.stringify(state);
    checklistOverlayView(state);
    expect(JSON.stringify(state)).toBe(before);
  });
});

describe('ChecklistCard', () => {
  test('draws the title, progress, every row, and marks done rows', () => {
    const html = render(factorio);
    expect(html).toContain('Factorio goals');
    expect(html).toContain('2/4');
    expect(html.match(/class="checklist-card-item is-done"/g)).toHaveLength(2);
    expect(html.match(/class="checklist-card-item"/g)).toHaveLength(2);
    expect(html).not.toContain('more');
  });

  test('ends with "+N more" past the limit', () => {
    const html = render(longList(12));
    expect(html).toContain('+4 more');
    expect(html.match(/<li /g)).toHaveLength(CHECKLIST_OVERLAY_MAX_ROWS);
  });
});
