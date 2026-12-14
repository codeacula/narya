import { describe, expect, test } from 'bun:test';
import type { PlaybackQueueHistoryItem, PlaybackQueueItemView, PlaybackQueueOutcome, PlaybackQueueView } from '../shared/api';
import {
  ackProblem,
  commandKey,
  createInFlightGuard,
  elapsedMs,
  formatClock,
  heldCount,
  heldQueues,
  holdLine,
  itemTitle,
  itemViewer,
  overlaySources,
  playingClock,
  queueChip,
  redemptionText,
  sheetOwnsEscape,
  totalWaiting,
  triggerText,
} from './playbackQueues';

describe('the tablet queue sheet and Escape', () => {
  // Stand-ins for DOM nodes: identity is all sheetOwnsEscape compares.
  const body = { id: 'body' } as unknown as Element;
  const chip = { id: 'chip' } as unknown as Element;
  const sheetButton = { id: 'skip' } as unknown as Element;
  const breakButton = { id: 'break-5-min' } as unknown as Element;
  const statusField = { id: 'status' } as unknown as Element;
  const panel = { contains: (node: Node | null) => node === (chip as unknown) || node === (sheetButton as unknown) };
  const escape = { key: 'Escape', defaultPrevented: false };

  test('closes on Escape from the page, the chip strip or the sheet itself', () => {
    expect(sheetOwnsEscape(escape, panel, body, body)).toBe(true);
    expect(sheetOwnsEscape(escape, panel, null, body)).toBe(true);
    expect(sheetOwnsEscape(escape, panel, chip, body)).toBe(true);
    expect(sheetOwnsEscape(escape, panel, sheetButton, body)).toBe(true);
  });

  test('leaves an Escape that is the break sheet\'s or a text field\'s alone', () => {
    // Focus is in the break sheet (it focuses its first length) or the status field.
    expect(sheetOwnsEscape(escape, panel, breakButton, body)).toBe(false);
    expect(sheetOwnsEscape(escape, panel, statusField, body)).toBe(false);
    // Already handled (the status field blurs itself on Escape, then focus is the body).
    expect(sheetOwnsEscape({ key: 'Escape', defaultPrevented: true }, panel, body, body)).toBe(false);
  });

  test('other keys never close it', () => {
    expect(sheetOwnsEscape({ key: 'Enter', defaultPrevented: false }, panel, body, body)).toBe(false);
  });
});

function item(overrides: Partial<PlaybackQueueItemView> = {}): PlaybackQueueItemView {
  return {
    id: 'item-1',
    label: 'Sub alert · ada',
    kind: 'alert',
    source: null,
    video: false,
    enqueuedAt: '2026-12-13T20:00:00.000Z',
    startedAt: null,
    preview: null,
    plays: [],
    action: null,
    trigger: null,
    viewer: null,
    expectedMs: null,
    timeoutMs: 60_000,
    runId: null,
    redemption: null,
    ...overrides,
  };
}

function finished(outcome: PlaybackQueueOutcome, overrides: Partial<PlaybackQueueItemView> = {}): PlaybackQueueHistoryItem {
  return { ...item(overrides), finishedAt: '2026-12-13T20:01:00.000Z', outcome, error: null };
}

function queue(overrides: Partial<PlaybackQueueView> = {}): PlaybackQueueView {
  return {
    id: 'media', name: 'Media', position: 0, paused: false, heldByStopAll: false, maxWaiting: null, current: null, waiting: [], waitingForVideo: false,
    history: [], createdAt: '', updatedAt: '', ...overrides,
  };
}

describe('clock', () => {
  test('formatClock reads m:ss, then h:mm:ss, and never goes negative', () => {
    expect(formatClock(7_400)).toBe('0:07');
    expect(formatClock(245_000)).toBe('4:05');
    expect(formatClock(3_723_000)).toBe('1:02:03');
    expect(formatClock(-5)).toBe('0:00');
    expect(formatClock(Number.NaN)).toBe('0:00');
  });

  test('elapsedMs is 0 while waiting and when the clocks disagree', () => {
    const start = Date.parse('2026-12-13T20:00:00.000Z');
    expect(elapsedMs(null, start)).toBe(0);
    expect(elapsedMs('2026-12-13T20:00:00.000Z', start + 4_000)).toBe(4_000);
    expect(elapsedMs('2026-12-13T20:00:10.000Z', start)).toBe(0);
    expect(elapsedMs('not a date', start)).toBe(0);
  });

  test('playingClock gives the time left when the length is known, else when it gives up', () => {
    const now = Date.parse('2026-12-13T20:00:05.000Z');
    const started = '2026-12-13T20:00:00.000Z';
    expect(playingClock(item({ startedAt: started, expectedMs: 8_000, timeoutMs: 10_000 }), now)).toEqual({ elapsed: '0:05', left: '0:03 left' });
    expect(playingClock(item({ startedAt: started, expectedMs: null, timeoutMs: 62_000 }), now)).toEqual({ elapsed: '0:05', left: 'gives up in 0:57' });
  });
});

describe('wording', () => {
  test('itemTitle prefers the Action name', () => {
    expect(itemTitle(item({ action: { id: 'a', name: 'Sub alert' } }))).toBe('Sub alert');
    expect(itemTitle(item({ label: '!tts · ada' }))).toBe('!tts · ada');
  });

  test('itemViewer names the viewer once, with the login when it differs', () => {
    expect(itemViewer(item())).toBeNull();
    expect(itemViewer(item({ viewer: { login: 'ada', displayName: 'Ada' } }))).toBe('Ada');
    expect(itemViewer(item({ viewer: { login: 'gwendolyn_x', displayName: 'Gwen' } }))).toBe('Gwen (gwendolyn_x)');
    expect(itemViewer(item({ viewer: { login: 'bo', displayName: null } }))).toBe('bo');
  });

  test('triggerText does not repeat the kind', () => {
    expect(triggerText({ name: 'Manual run', kind: 'manual' })).toBe('Manual run');
    expect(triggerText({ name: 'Subs', kind: 'twitch_event' })).toBe('Subs (twitch event)');
  });

  test('heldCount speaks only while paused with something held', () => {
    expect(heldCount(queue({ paused: true, waiting: [item(), item({ id: 'b' }), item({ id: 'c' })] }))).toBe('3 waiting');
    expect(heldCount(queue({ paused: true }))).toBeNull();
    expect(heldCount(queue({ waiting: [item()] }))).toBeNull();
  });

  test('totalWaiting counts across queues', () => {
    expect(totalWaiting({ queues: [queue({ waiting: [item()] }), queue({ id: 'tts', waiting: [item(), item()] })] })).toBe(3);
  });
});

describe('overlaySources', () => {
  test('media plays on Clips, banners on Text, speech on Sounds', () => {
    expect(overlaySources([item({ plays: [{ kind: 'text', text: 'hi' }, { kind: 'media', label: 'Horn', src: '/s.mp3', video: false }] })]))
      .toEqual(['Clips', 'Text']);
    expect(overlaySources([item({ plays: [{ kind: 'tts', text: 'hi' }] })])).toEqual(['Sounds']);
  });

  test('falls back to the kind when no parts were recorded', () => {
    expect(overlaySources([item({ kind: 'clip' })])).toEqual(['Clips']);
    expect(overlaySources([item({ kind: 'alert' })])).toEqual(['Clips', 'Text']);
    expect(overlaySources([item({ kind: 'action' })])).toEqual([]);
  });
});

describe('ackProblem: nothing is acking', () => {
  const banner = { plays: [{ kind: 'text' as const, text: 'Bo followed!' }] };

  test('says how many of the recent items timed out and which source to check', () => {
    const history = [
      finished('timed_out', banner), finished('timed_out', banner), finished('skipped'),
      finished('timed_out', banner), finished('played'), finished('played'), finished('timed_out', banner),
    ];
    expect(ackProblem({ history })).toBe('3 of the last 5 timed out — is the Text source loaded in OBS?');
  });

  test('names every source the timed-out items needed', () => {
    const alert = { plays: [{ kind: 'text' as const, text: 'Sub!' }, { kind: 'media' as const, label: 'Horn', src: '/h.mp3', video: false }] };
    expect(ackProblem({ history: [finished('timed_out', alert), finished('timed_out', alert)] }))
      .toBe('2 of the last 2 timed out — are the Clips and Text sources loaded in OBS?');
  });

  test('a lone timeout among played items is not a problem; a lone item that timed out is', () => {
    expect(ackProblem({ history: [finished('timed_out', banner), finished('played'), finished('played')] })).toBeNull();
    expect(ackProblem({ history: [finished('timed_out', { kind: 'clip' })] })).toBe('The last one timed out — is the Clips source loaded in OBS?');
  });

  test('skips, removals, Stop all and failures say nothing about the overlay', () => {
    expect(ackProblem({ history: [finished('skipped'), finished('removed'), finished('stopped'), finished('failed'), finished('cleared')] })).toBeNull();
    expect(ackProblem({ history: [] })).toBeNull();
  });
});

describe('queueChip: the tablet strip', () => {
  test('idle, playing and paused, with what waits', () => {
    expect(queueChip(queue())).toEqual({ state: 'idle', waiting: 0, timingOut: false, label: 'Media, idle' });
    const playing = queueChip(queue({ current: item({ label: 'Clip · bo' }), waiting: [item({ id: 'b' })] }));
    expect(playing.state).toBe('playing');
    expect(playing.waiting).toBe(1);
    expect(playing.label).toBe('Media, playing Clip · bo, 1 waiting');
  });

  test('paused wins over a current item that is still playing out', () => {
    const chip = queueChip(queue({ paused: true, current: item(), waiting: [item({ id: 'b' }), item({ id: 'c' })] }));
    expect(chip.state).toBe('paused');
    expect(chip.waiting).toBe(2);
    expect(chip.label).toBe('Media, paused, playing Sub alert · ada, 2 waiting');
    expect(queueChip(queue({ paused: true })).label).toBe('Media, paused');
  });

  test('a queue whose items time out says so', () => {
    const chip = queueChip(queue({ history: [finished('timed_out', { kind: 'clip' })] }));
    expect(chip.timingOut).toBe(true);
    expect(chip.label).toBe('Media, idle, items are timing out');
  });
});

describe('the once-guard (Pause, Skip, Remove, Clear)', () => {
  test('the second click of a double-click never sends', () => {
    const guard = createInFlightGuard();
    expect(guard.tryStart('pause:media', 1)).toBe(true);
    guard.done('pause:media');
    expect(guard.tryStart('resume:media', 2)).toBe(false);
  });

  test('one request per control while it is in flight; others are free', () => {
    const guard = createInFlightGuard();
    expect(guard.tryStart('pause:media')).toBe(true);
    expect(guard.tryStart('pause:media')).toBe(false);
    expect(guard.tryStart('pause:tts')).toBe(true);
    guard.done('pause:media');
    expect(guard.tryStart('pause:media')).toBe(true);
  });

  test('commandKey keeps each item its own control', () => {
    expect(commandKey({ kind: 'pause', queueId: 'media' })).toBe('pause:media');
    expect(commandKey({ kind: 'remove', queueId: 'media', itemId: 'a' })).not.toBe(commandKey({ kind: 'remove', queueId: 'media', itemId: 'b' }));
  });

  test('Stop all and Resume all are one control each, apart from any queue pause', () => {
    expect(commandKey({ kind: 'stop-all' })).toBe('stop-all');
    expect(commandKey({ kind: 'resume-all' })).toBe('resume-all');
    expect(commandKey({ kind: 'resume-all' })).not.toBe(commandKey({ kind: 'resume', queueId: 'media' }));
  });
});

describe('what Stop all holds', () => {
  const alerts = (overrides: Partial<PlaybackQueueView> = {}) => queue({ id: 'alerts', name: 'Alerts', ...overrides });

  test('only queues Stop all paused are held; one the operator paused is not', () => {
    const state = {
      queues: [
        alerts({ paused: true, heldByStopAll: true, waiting: [item({ id: 'cut' })] }),
        queue({ paused: true, heldByStopAll: false, waiting: [item({ id: 'mine' })] }),
        queue({ id: 'speech', name: 'Speech' }),
      ],
    };
    expect(heldQueues(state).map(entry => entry.id)).toEqual(['alerts']);
    expect(holdLine(state)).toBe('Stop all paused Alerts · 1 waiting');
  });

  test('names every held queue and counts their waiting items (the cut one included)', () => {
    const state = {
      queues: [
        alerts({ paused: true, heldByStopAll: true, waiting: [item({ id: 'a' }), item({ id: 'b' })] }),
        queue({ paused: true, heldByStopAll: true, waiting: [item({ id: 'c' })] }),
        queue({ id: 'speech', name: 'Speech', paused: true, heldByStopAll: true }),
      ],
    };
    expect(holdLine(state)).toBe('Stop all paused Alerts, Media and Speech · 3 waiting');
  });

  test('nothing held (Resume all hidden): no queues, none paused, or only operator pauses', () => {
    expect(holdLine({ queues: [] })).toBeNull();
    expect(holdLine({ queues: [queue(), alerts()] })).toBeNull();
    expect(holdLine({ queues: [queue({ paused: true })] })).toBeNull();
    // A stale mark on a running queue holds nothing.
    expect(holdLine({ queues: [queue({ paused: false, heldByStopAll: true })] })).toBeNull();
  });
});

describe('a redeem on a queue item', () => {
  test('says what Narya did with its Twitch status, with the reason when there is one', () => {
    expect(redemptionText(item({ redemption: null }))).toBeNull();
    expect(redemptionText(item({ redemption: { id: 'r1', status: 'fulfilled', detail: null } }))).toBe('fulfilled in Twitch');
    expect(redemptionText(item({ redemption: { id: 'r1', status: 'refunded', detail: null } }))).toContain('refunded');
    expect(redemptionText(item({ redemption: { id: 'r1', status: 'unconfirmed', detail: null } }))).toBe("not confirmed — left in Twitch's queue");
    expect(redemptionText(item({ redemption: { id: 'r1', status: 'error', detail: 'Twitch said 403' } }))).toBe('Twitch did not take the status change: Twitch said 403');
  });
});
