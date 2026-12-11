import { describe, expect, test } from 'bun:test';
import { overflowBelow, overflowLabel, sameOverflow, type ListRow } from './attentionOverflow';

// Five 68px rows, the shape the dashboard's attention list measured at 1600x1000.
function rows(unacked: boolean[] = [true, true, true, true, true]): ListRow[] {
  return unacked.map((flag, index) => ({ top: index * 68, bottom: (index + 1) * 68, unacked: flag }));
}

test('nothing is below when every row fits', () => {
  expect(overflowBelow(rows(), { scrollTop: 0, clientHeight: 400 }).count).toBe(0);
  expect(overflowBelow(rows(), { scrollTop: 0, clientHeight: 400 }).scrollTarget).toBeNull();
});

test('a row cut by the bottom edge counts as below, along with everything after it', () => {
  // 281px viewport: rows 0-3 end at 272, row 4 (272-340) is cut.
  const result = overflowBelow(rows(), { scrollTop: 0, clientHeight: 281 });
  expect(result.count).toBe(1);
  expect(result.scrollTarget).toBe(272);

  const shorter = overflowBelow(rows(), { scrollTop: 0, clientHeight: 150 });
  expect(shorter.count).toBe(3);
  expect(shorter.scrollTarget).toBe(136);
});

test('scrolling to the end clears the cue', () => {
  const result = overflowBelow(rows(), { scrollTop: 59, clientHeight: 281 });
  expect(result.count).toBe(0);
});

test('a sub-pixel overhang on the last row is not "1 more"', () => {
  expect(overflowBelow(rows(), { scrollTop: 0, clientHeight: 339.5 }).count).toBe(0);
});

test('unacked rows below are counted separately from acked ones', () => {
  const result = overflowBelow(rows([true, true, false, true, false]), { scrollTop: 0, clientHeight: 140 });
  expect(result.count).toBe(3);
  expect(result.unacked).toBe(1);
});

test('a row taller than the viewport pages down instead of scrolling backwards', () => {
  const tall: ListRow[] = [{ top: 0, bottom: 600, unacked: true }];
  const result = overflowBelow(tall, { scrollTop: 100, clientHeight: 200 });
  expect(result.count).toBe(1);
  expect(result.scrollTarget).toBe(300);
});

test('the label names the new ones only when there are some', () => {
  expect(overflowLabel({ count: 3, unacked: 0, scrollTarget: 0, firstIndex: 0, cut: 0 })).toBe('3 more below');
  expect(overflowLabel({ count: 3, unacked: 2, scrollTarget: 0, firstIndex: 0, cut: 0 })).toBe('3 more below · 2 new');
});

test('the first row below the fold is named, so "show me" can move focus onto it', () => {
  // Rows 0-1 fit in 150px; row 2 (136-204) is cut, so focus belongs on row 2.
  expect(overflowBelow(rows(), { scrollTop: 0, clientHeight: 150 }).firstIndex).toBe(2);
  // Scrolled one row down: rows 1-3 fit, row 4 is the first one below.
  expect(overflowBelow(rows(), { scrollTop: 68, clientHeight: 210 }).firstIndex).toBe(4);
  expect(overflowBelow(rows(), { scrollTop: 0, clientHeight: 400 }).firstIndex).toBeNull();
});

test('a change in which row is first below is a change, even when the counts match', () => {
  const a = { count: 2, unacked: 0, scrollTarget: 136, firstIndex: 2, cut: 14 };
  expect(sameOverflow(a, { ...a })).toBe(true);
  expect(sameOverflow(a, { ...a, firstIndex: 3 })).toBe(false);
  expect(sameOverflow(a, { ...a, cut: 0 })).toBe(false);
});

// The tablet's Needs you at 1368x912 showed two whole rows and the top of a third, whose
// "thank in chat" button was cut in half by the "more below" bar. `cut` is how much of the
// viewport only that half row fills, so the bar can cover it and sit under a whole row.
describe('cut: the part of the viewport below the last whole row', () => {
  test('is the gap between the last whole row and the bottom edge', () => {
    // 150px viewport: rows 0-1 end at 136, row 2 (136-204) shows 14px.
    expect(overflowBelow(rows(), { scrollTop: 0, clientHeight: 150 }).cut).toBe(14);
    // Scrolled 20px: rows 1-2 are whole up to 204, the viewport ends at 220.
    expect(overflowBelow(rows(), { scrollTop: 20, clientHeight: 200 }).cut).toBe(16);
  });

  test('is 0 when the edge falls on a row boundary or nothing is below', () => {
    expect(overflowBelow(rows(), { scrollTop: 0, clientHeight: 136 }).cut).toBe(0);
    expect(overflowBelow(rows(), { scrollTop: 0, clientHeight: 400 }).cut).toBe(0);
  });

  test('never covers more than half the list', () => {
    // One whole row (0-68) in a 130px viewport: covering the 62px rest is under half.
    expect(overflowBelow(rows(), { scrollTop: 0, clientHeight: 130 }).cut).toBe(62);
    // A row taller than the viewport leaves nothing whole to snap to.
    expect(overflowBelow([{ top: 0, bottom: 600, unacked: true }], { scrollTop: 100, clientHeight: 200 }).cut).toBe(0);
    // The last whole row ends 10px into a 200px viewport: snapping would hide the other 190px.
    const twoRows: ListRow[] = [{ top: 0, bottom: 136, unacked: true }, { top: 136, bottom: 400, unacked: true }];
    expect(overflowBelow(twoRows, { scrollTop: 126, clientHeight: 200 }).cut).toBe(0);
  });
});
