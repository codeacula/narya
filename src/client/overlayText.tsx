import React from 'react';
import type { OverlayTextPlayback, PlaybackStop } from '../shared/api';
import { belongsToQueueItem } from '../shared/queueIds';
import { advanceHead, enqueueUnique } from './queue';
import { queueAcker } from './queueAck';
import { useSocket } from './realtime';

/** Cap so a redeem storm can't grow the queue without bound. */
export const MAX_OVERLAY_TEXT_QUEUE = 20;
/** How many received ids are remembered, so a replay after the banner ended cannot re-show it. */
export const OVERLAY_TEXT_SEEN_LIMIT = 100;

/** Append unless the id is already queued — a replayed socket event must not double-show. */
export function enqueueOverlayText(queue: OverlayTextPlayback[], item: OverlayTextPlayback): OverlayTextPlayback[] {
  return enqueueUnique(
    queue,
    item,
    MAX_OVERLAY_TEXT_QUEUE,
    `Overlay text: queue is full (${MAX_OVERLAY_TEXT_QUEUE}), dropping "${item.text}".`,
  );
}

/** Drop the head, but only if `id` still names it. */
export function advanceOverlayText(queue: OverlayTextPlayback[], id: string): OverlayTextPlayback[] {
  return advanceHead(queue, id);
}

/**
 * /overlay/text shows one card at a time, each for its own duration. Queued banners
 * already arrive one at a time per playback queue (the server sends the next alert
 * only when this one is reported done), so this line only fills when banners from
 * different queues, or from Actions with no queue, overlap: they then take turns rather
 * than stack on top of each other.
 */
export type OverlayTextState = {
  /** The head is on screen. */
  queue: OverlayTextPlayback[];
  /** Ids already received, newest last. */
  seen: string[];
};

export type OverlayTextEvent =
  | { type: 'show'; item: OverlayTextPlayback }
  /** The card's display time ended. */
  | { type: 'done'; id: string }
  /** `playback:stop`: the queue cut that item (Skip, Stop all, queue deleted). */
  | { type: 'stop-item'; itemId: string };

export const EMPTY_OVERLAY_TEXT: OverlayTextState = { queue: [], seen: [] };

export function nextOverlayText(state: OverlayTextState, event: OverlayTextEvent): OverlayTextState {
  switch (event.type) {
    case 'show': {
      if (state.seen.includes(event.item.id)) return state;
      return {
        queue: enqueueOverlayText(state.queue, event.item),
        seen: [...state.seen, event.item.id].slice(-OVERLAY_TEXT_SEEN_LIMIT),
      };
    }
    case 'done': {
      const queue = advanceOverlayText(state.queue, event.id);
      return queue === state.queue ? state : { ...state, queue };
    }
    case 'stop-item': {
      const queue = state.queue.filter(item => !belongsToQueueItem(item.queueItemId, event.itemId));
      return queue.length === state.queue.length ? state : { ...state, queue };
    }
  }
}

/**
 * Shows `overlay:text` cards in turn, takes a card down when its queue item is cut
 * (`playback:stop`), and reports a queued card finished (once) when its display time ends.
 */
export function useOverlayTextQueue() {
  const [state, dispatch] = React.useReducer(nextOverlayText, EMPTY_OVERLAY_TEXT);

  useSocket<OverlayTextPlayback>('overlay:text', React.useCallback((item) => {
    dispatch({ type: 'show', item });
  }, []));

  useSocket<PlaybackStop>('playback:stop', React.useCallback((payload) => {
    if (payload?.itemId) dispatch({ type: 'stop-item', itemId: payload.itemId });
  }, []));

  const onFinished = React.useCallback((item: OverlayTextPlayback) => {
    dispatch({ type: 'done', id: item.id });
    queueAcker.ack(item.queueItemId);
  }, []);

  return { current: state.queue[0] ?? null, depth: state.queue.length, onFinished };
}

const ICON_PROPS = {
  width: 28,
  height: 28,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.5,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  'aria-hidden': true,
} as const;

/** Line icon per tone, copied from the Alerts mockup. Unknown or absent tones get none. */
function ToneIcon({ tone }: { tone: string | undefined }) {
  switch (tone) {
    case 'silver':
      return <svg {...ICON_PROPS}><path d="M12 3l2.2 5.8L20 11l-5.8 2.2L12 19l-2.2-5.8L4 11l5.8-2.2z" /></svg>;
    case 'warning':
      return (
        <svg {...ICON_PROPS}>
          <circle cx="12" cy="12" r="6" />
          <ellipse cx="12" cy="12" rx="10" ry="3" transform="rotate(-22 12 12)" />
        </svg>
      );
    case 'note':
      return (
        <svg {...ICON_PROPS}>
          <path d="M4 20L20 4" />
          <path d="M13 4h7v7" />
          <path d="M4 12v8h8" />
        </svg>
      );
    case 'info':
      return (
        <svg {...ICON_PROPS}>
          <path d="M12 3l7 9-7 9-7-9z" />
          <path d="M5 12h14" />
        </svg>
      );
    default:
      return null;
  }
}

/**
 * Shows one Action `show_text` step at a time, for its own duration. Renders
 * nothing when idle so the browser source stays fully transparent. A queued banner is
 * done when its display time ends.
 */
export function OverlayTextStage({ item, onFinished }: { item: OverlayTextPlayback | null; onFinished: (item: OverlayTextPlayback) => void }) {
  React.useEffect(() => {
    if (!item) return;
    const timer = window.setTimeout(() => onFinished(item), item.durationMs);
    return () => window.clearTimeout(timer);
  }, [item, onFinished]);

  if (!item) return null;

  const icon = ToneIcon({ tone: item.tone });

  return (
    <div
      className={`overlay-text-card overlay-text-card--${item.style}${item.tone ? ` overlay-text-card--${item.tone}` : ''}`}
      key={item.id}
    >
      {icon ? <div className="overlay-text-icon">{icon}</div> : null}
      <div className="overlay-text-body">{item.text}</div>
    </div>
  );
}
