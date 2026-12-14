import React from 'react';
import { Icon } from '../icons';
import { EmptyState } from '../emptyState';
import { loadPhase, type RefreshHealth } from '../../refreshHealth';
import { StaleNotice } from '../staleNotice';
import { formatAgo } from '../../../shared/time';
import { DEFAULT_ATTENTION_TAG, isAttentionAcked, type AttentionItem, type AttentionSettings } from '../../attention';
import {
  ACTION_LABELS,
  ATTENTION_ICON,
  attentionActions,
  attentionContext,
  attentionLabel,
  attentionTone,
  DEFAULT_CHAT_LINES,
  runAttentionAction,
  type AttentionAction,
  type AttentionActionDeps,
  type ChatLineTemplates,
} from '../../attentionRows';
import { NOTHING_BELOW, overflowBelow, overflowLabel, sameOverflow, type OverflowBelow } from '../../attentionOverflow';
import {
  actionLogin,
  OUTWARD_IDLE,
  outwardDisabled,
  outwardLabel,
  useOutwardAction,
  type OutwardState,
} from '../outwardAction';

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * Tracks what is below the fold of a scrolling list: re-measured on scroll, on resize
 * (the panel is resizable and can pop out), and whenever the items or their
 * highlights change. Rows are the list's direct children, in order.
 */
function useOverflowBelow(
  listRef: React.RefObject<HTMLDivElement | null>,
  unackedFlags: readonly boolean[],
): [OverflowBelow, () => void] {
  const [overflow, setOverflow] = React.useState<OverflowBelow>(NOTHING_BELOW);
  const frameRef = React.useRef(0);
  const flagsRef = React.useRef(unackedFlags);
  flagsRef.current = unackedFlags;

  const measure = React.useCallback(() => {
    const list = listRef.current;
    if (!list) {
      setOverflow(NOTHING_BELOW);
      return;
    }
    const rows = Array.from(list.children as HTMLCollectionOf<HTMLElement>).map((row, index) => ({
      top: row.offsetTop,
      bottom: row.offsetTop + row.offsetHeight,
      unacked: flagsRef.current[index] ?? false,
    }));
    const next = overflowBelow(rows, { scrollTop: list.scrollTop, clientHeight: list.clientHeight });
    setOverflow(previous => (sameOverflow(previous, next) ? previous : next));
  }, [listRef]);

  // Scroll events arrive faster than frames; measure once per frame.
  const schedule = React.useCallback(() => {
    if (frameRef.current) return;
    frameRef.current = requestAnimationFrame(() => {
      frameRef.current = 0;
      measure();
    });
  }, [measure]);

  React.useLayoutEffect(measure, [measure, unackedFlags]);

  // The list box (panel resize, pop-out) and each row (a late web font, a wrapped
  // detail line). Re-attached when the rows change, which also covers the list
  // mounting for the first time after the feed was empty.
  React.useEffect(() => {
    const list = listRef.current;
    if (!list || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(schedule);
    observer.observe(list);
    for (const row of Array.from(list.children)) observer.observe(row);
    return () => observer.disconnect();
  }, [listRef, schedule, unackedFlags]);

  React.useEffect(() => () => cancelAnimationFrame(frameRef.current), []);

  return [overflow, schedule];
}

export function AttentionDismissAll({ disabled, onDismiss }: { disabled: boolean; onDismiss: () => void }) {
  return (
    <button
      className="att-dismiss"
      type="button"
      disabled={disabled}
      onClick={onDismiss}
      title="Mark every row done (AutoMod holds still need Allow or Deny)"
    >
      Dismiss all
    </button>
  );
}

const CHAT_LINE_FIELDS: Array<{ key: keyof ChatLineTemplates; label: string }> = [
  { key: 'raid', label: 'Thank a raid' },
  { key: 'sub', label: 'Thank a sub' },
  { key: 'gift', label: 'Thank gifted subs' },
  { key: 'welcome', label: 'Welcome a first message' },
];
/** Roughly the settings menu's full height, to decide whether it opens up or down. */
const SETTINGS_MENU_HEIGHT = 440;

/**
 * The queue's settings, from a button in the panel head. The menu is fixed-positioned
 * under the button so a short panel (two columns at 1440) cannot clip it: `.panel`
 * hides its overflow.
 */
export function AttentionSettingsButton({
  settings,
  onSettingsChange,
}: {
  settings: AttentionSettings;
  onSettingsChange: (patch: Partial<AttentionSettings>) => void;
}) {
  const [open, setOpen] = React.useState(false);
  const [place, setPlace] = React.useState<React.CSSProperties>({});
  const anchorRef = React.useRef<HTMLDivElement>(null);
  const buttonRef = React.useRef<HTMLButtonElement>(null);

  const toggle = () => {
    const box = buttonRef.current?.getBoundingClientRect();
    if (!open && box) {
      // Below the button when it fits; above it when the panel sits low on the screen
      // (two columns at 1440) and there is more room up there. Either way it scrolls
      // rather than running off the window.
      const below = window.innerHeight - box.bottom - 16;
      const above = box.top - 16;
      const right = Math.max(8, window.innerWidth - box.right);
      setPlace(below >= SETTINGS_MENU_HEIGHT || below >= above
        ? { position: 'fixed', top: box.bottom + 4, right, maxHeight: Math.max(160, below) }
        : { position: 'fixed', bottom: window.innerHeight - box.top + 4, top: 'auto', right, maxHeight: Math.max(160, above) });
    }
    setOpen(o => !o);
  };

  React.useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      if (anchorRef.current && !anchorRef.current.contains(e.target as Node)) setOpen(false);
    };
    const keyHandler = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    // The menu is placed once; a resize would leave it hanging off the button.
    const close = () => setOpen(false);
    document.addEventListener('mousedown', handler);
    document.addEventListener('keydown', keyHandler);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('mousedown', handler);
      document.removeEventListener('keydown', keyHandler);
      window.removeEventListener('resize', close);
    };
  }, [open]);

  const setLine = (key: keyof ChatLineTemplates, value: string) =>
    onSettingsChange({ chatLines: { ...settings.chatLines, [key]: value } });

  return (
    <div className="evt-filter-anchor" ref={anchorRef}>
      <button
        ref={buttonRef}
        className={'att-dismiss' + (open ? ' open' : '')}
        onClick={toggle}
        title="Needs-you settings"
        aria-expanded={open}
        type="button"
      >
        Settings
      </button>
      {open && (
        <div className="evt-filter-menu att-settings" style={place} role="dialog" aria-label="Needs-you settings">
          <label className="att-settings-field">
            <span>Route chat from viewers tagged</span>
            <input
              type="text"
              value={settings.tag}
              placeholder={DEFAULT_ATTENTION_TAG}
              onChange={e => onSettingsChange({ tag: e.target.value })}
            />
          </label>
          <label className="evt-filter-item">
            <input
              type="checkbox"
              checked={settings.soundEnabled}
              onChange={e => onSettingsChange({ soundEnabled: e.target.checked })}
            />
            Chime on new items
          </label>
          <label className="evt-filter-item">
            <input
              type="checkbox"
              checked={settings.mentionSoundEnabled}
              onChange={e => onSettingsChange({ mentionSoundEnabled: e.target.checked })}
            />
            Sound when chat @mentions you
          </label>
          <div className="att-settings-group">
            <span className="att-settings-heading">Chat lines</span>
            <span className="att-settings-hint">{'{name}'} is the viewer. Blank uses the default.</span>
          </div>
          {CHAT_LINE_FIELDS.map(field => (
            <label className="att-settings-field" key={field.key}>
              <span>{field.label}</span>
              <input
                type="text"
                maxLength={500}
                value={settings.chatLines[field.key]}
                placeholder={DEFAULT_CHAT_LINES[field.key]}
                onChange={e => setLine(field.key, e.target.value)}
              />
            </label>
          ))}
        </div>
      )}
    </div>
  );
}

type OutwardAction = Exclude<AttentionAction, 'done'>;

/** One outward button on a row. Reports each state change up, so the row can say what happened. */
function RowActionButton({
  action,
  run,
  onState,
}: {
  action: OutwardAction;
  run: () => Promise<string | null>;
  onState: (state: OutwardState) => void;
}) {
  const { state, onClick } = useOutwardAction(run, `Could not ${ACTION_LABELS[action].idle}`);
  React.useEffect(() => {
    if (state.phase !== 'idle') onState(state);
  }, [state, onState]);
  const tone = action === 'shoutout' ? ' gold' : action === 'allow' ? ' success' : action === 'deny' ? ' danger' : '';
  return (
    <button
      type="button"
      className={`modbtn out-btn out-btn--${state.phase}${tone} att-act att-act--${action}`}
      disabled={outwardDisabled(state.phase)}
      onClick={onClick}
      title={state.message ?? undefined}
    >
      {outwardLabel(state.phase, ACTION_LABELS[action])}
    </button>
  );
}

/** The line under a row's context that says how its last action went. */
export function resultLine(state: OutwardState): string | null {
  switch (state.phase) {
    case 'sent': return state.message;
    case 'cooldown': return `On cooldown: ${state.message ?? 'Twitch is rate-limiting this.'}`;
    case 'failed': return `Failed: ${state.message ?? 'something went wrong.'}`;
    default: return null;
  }
}

export function AttentionRow({
  item,
  handled,
  chatLines,
  deps,
  onAck,
}: {
  item: AttentionItem;
  handled: boolean;
  chatLines: ChatLineTemplates;
  deps: AttentionActionDeps;
  onAck: (id: string) => void;
}) {
  const [last, setLast] = React.useState<OutwardState>(OUTWARD_IDLE);
  const login = actionLogin(item.login);
  const actions = attentionActions(item, { handled, canShoutout: login !== null });
  // Read at press time, so a template edited while the row is on screen is the one sent.
  const ctxRef = React.useRef({ login, templates: chatLines, deps });
  ctxRef.current = { login, templates: chatLines, deps };
  const runners = React.useMemo(() => {
    const make = (action: OutwardAction) => () => runAttentionAction(action, item, ctxRef.current);
    return {
      shoutout: make('shoutout'), thank: make('thank'), welcome: make('welcome'),
      pin: make('pin'), allow: make('allow'), deny: make('deny'),
    };
  }, [item]);
  const result = resultLine(last);

  return (
    <div
      className={`att-row tone-${attentionTone(item)} att-row--${item.kind}${handled ? ' att-row--handled' : ' att-row--unacked'}`}
      data-kind={item.kind}
    >
      <span className="evt-icon">
        <Icon name={handled ? 'check' : ATTENTION_ICON[item.kind] ?? 'star'} />
      </span>
      {/* Read like the overlay's alert cards: mono eyebrow, italic name, detail. */}
      <span className="evt-body">
        <span className="att-eyebrow">{handled ? `handled · ${attentionLabel(item)}` : attentionLabel(item)}</span>
        <span className="att-actor">{item.actor}</span>
        <span className="evt-detail">{attentionContext(item)}</span>
        {result ? (
          <span className={`att-result att-result--${last.phase}`} role="status">{result}</span>
        ) : null}
      </span>
      {actions.length > 0 ? (
        <span className="att-acts">
          {actions.map(action => action === 'done' ? (
            <button
              key="done"
              type="button"
              className="modbtn att-act att-act--done"
              onClick={() => onAck(item.id)}
              title="Done: clear the highlight"
              aria-label={`Mark ${item.actor} done`}
            >
              ✓
            </button>
          ) : (
            <React.Fragment key={action}>
              {/* Deny sits at the far edge with a clear gap: never beside Allow. */}
              {action === 'deny' ? <span className="att-act-gap" aria-hidden="true" /> : null}
              <RowActionButton action={action} run={runners[action]} onState={setLast} />
            </React.Fragment>
          ))}
        </span>
      ) : null}
      <span className="evt-ago">{item.at ? formatAgo(item.at) : ''}</span>
    </div>
  );
}

export function AttentionPanel({
  items,
  acked,
  settings,
  onAck,
  deps,
  health,
  onRetry,
  snapRows = false,
  before,
  after,
}: {
  items: AttentionItem[];
  acked: Set<string>;
  settings: AttentionSettings;
  onAck: (id: string) => void;
  /** What the rows' Shout out, Thank, Pin, Allow and Deny call. */
  deps: AttentionActionDeps;
  /**
   * How the dashboard load behind `items` (its events and chat) stands. Without it a
   * failed first load drew "Nothing needs you" over a stream that may have had a
   * raid in it.
   */
  health?: RefreshHealth;
  onRetry?: () => void;
  /**
   * Snap the visible rows (the tablet): the "more below" bar also covers a row the
   * list's edge cuts, so it sits under the last whole row and a half-shown row's
   * buttons are never left to be tapped half-hidden.
   */
  snapRows?: boolean;
  /** Notices above the rows (the dashboard's AutoMod scope and load problems). */
  before?: React.ReactNode;
  /** A section under the rows (the dashboard's AutoMod detail and recently resolved). */
  after?: React.ReactNode;
}) {
  const listRef = React.useRef<HTMLDivElement>(null);
  // A fresh array only when a highlight actually changes, so the measuring effect
  // does not re-run on every parent render.
  const unackedFlags = React.useMemo(() => items.map(item => !isAttentionAcked(item, acked)), [items, acked]);
  const [below, onListScroll] = useOverflowBelow(listRef, unackedFlags);

  const showBelow = React.useCallback(() => {
    const list = listRef.current;
    if (!list || below.scrollTarget === null) return;
    list.scrollTo({ top: below.scrollTarget, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
    // Reaching the end unmounts this footer while it has focus, which drops focus to
    // <body>. Land it on the first button of the first row just revealed, so this adds
    // no tab stop. preventScroll leaves the scroll above in charge, smooth or not.
    const row = below.firstIndex === null ? null : list.children[below.firstIndex];
    const target = row instanceof HTMLElement ? row.querySelector('button') : null;
    if (target instanceof HTMLElement) target.focus({ preventScroll: true });
  }, [below.scrollTarget, below.firstIndex]);

  const phase = health ? loadPhase(health) : 'fresh';

  return (
    <div className="att-feed">
      {health ? <div className="feed-stale"><StaleNotice health={health} onRetry={onRetry} /></div> : null}
      {before}
      {items.length === 0 && phase === 'failed' ? (
        <EmptyState
          title="Needs-you queue unavailable"
          action={onRetry ? <button className="modbtn" type="button" onClick={onRetry}>Retry</button> : undefined}
        >
          Narya could not load recent events and chat. New ones still land here as they arrive.
        </EmptyState>
      ) : items.length === 0 && phase === 'loading' ? (
        <EmptyState title="Loading what needs you…" />
      ) : items.length === 0 ? (
        <EmptyState title="Nothing needs you">
          Raids, subs, questions, first messages and AutoMod holds land here.
        </EmptyState>
      ) : (
        <div className="att-list-wrap">
          <div className="att-list" ref={listRef} onScroll={onListScroll}>
            {items.map(item => (
              <AttentionRow
                key={item.id}
                item={item}
                handled={isAttentionAcked(item, acked)}
                chatLines={settings.chatLines}
                deps={deps}
                onAck={onAck}
              />
            ))}
          </div>
          {/* The list is clipped at the panel edge; without this the last row is simply
              cut, with nothing to say whether it is the last. A footer in flow rather
              than a chip over the list, so the cue never covers a row it is pointing at;
              its ::before is the fade over the clipped edge. */}
          {below.count > 0 && (
            <button
              type="button"
              className={'att-more' + (snapRows && below.cut > 0 ? ' att-more--snapped' : '')}
              onClick={showBelow}
              // Pulled up over the cut row and grown by the same amount (panel.css), so
              // the list keeps its height (no re-measure loop) and the label sits under a
              // whole row.
              style={snapRows && below.cut > 0 ? { '--att-cut': `${below.cut}px` } as React.CSSProperties : undefined}
            >
              <Icon name="chevron-down" size={11} />
              {overflowLabel(below)}
            </button>
          )}
        </div>
      )}
      {after}
    </div>
  );
}
