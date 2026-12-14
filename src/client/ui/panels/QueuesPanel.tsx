import React from 'react';
import type { PlaybackQueueHistoryItem, PlaybackQueueItemView, PlaybackQueueView } from '../../../shared/api';
import {
  ackProblem,
  commandKey,
  formatClock,
  heldCount,
  itemTitle,
  itemViewer,
  OUTCOME_LABELS,
  OUTCOME_TONES,
  playingClock,
  queueChip,
  sheetOwnsEscape,
  triggerText,
  redemptionText,
  useSecondTick,
  type PlaybackQueuesController,
  type QueueCommand,
} from '../../playbackQueues';
import { EmptyState } from '../emptyState';
import { SettingsLink } from '../settingsLink';

/**
 * The playback queues, live (playbackQueues.ts): per queue its name, a paused badge and
 * Pause/Resume, what is playing with Skip, what is waiting (oldest first) with Remove
 * and Clear, and a History view with each finished item's outcome. Any item opens to
 * its detail. The dashboard's Queues tab shows every queue open. The tablet
 * (`variant="tablet"`) shows one slim row of chips, one per queue (state, name, how
 * many wait); a chip opens that queue as a sheet laid over the column below the strip,
 * so opening a queue never takes layout height from chat (TabletQueuesCard).
 */
export function QueuesPanel({
  controller,
  variant = 'dashboard',
}: {
  controller: PlaybackQueuesController;
  variant?: 'dashboard' | 'tablet';
}) {
  const { state, status, retry, error, clearError } = controller;
  const tablet = variant === 'tablet';
  // Which item rows are open (by id), and which queues show History instead of the line.
  const [open, setOpen] = React.useState<ReadonlySet<string>>(() => new Set());
  const [historyOf, setHistoryOf] = React.useState<ReadonlySet<string>>(() => new Set());
  // The tablet opens one queue at a time; null = all summaries.
  const [focused, setFocused] = React.useState<string | null>(null);
  const anyPlaying = state.queues.some(queue => queue.current !== null);
  const now = useSecondTick(anyPlaying);

  const toggle = React.useCallback((set: React.Dispatch<React.SetStateAction<ReadonlySet<string>>>, id: string) => {
    set(current => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  if (state.queues.length === 0) {
    if (status === 'loading') return <EmptyState title="Loading queues…" size={tablet ? 'compact' : 'panel'} />;
    if (status === 'failed') {
      return (
        <EmptyState
          title="Queues unavailable"
          size={tablet ? 'compact' : 'panel'}
          action={<button className="modbtn qp-btn" type="button" onClick={retry}>Retry</button>}
        >
          Narya could not read the playback queues.
        </EmptyState>
      );
    }
    return (
      <EmptyState title="No queues" size={tablet ? 'compact' : 'panel'}>
        Add one in <SettingsLink section="queues" />.
      </EmptyState>
    );
  }

  const errorLine = error ? (
    <p className="qp-error" role="alert">
      <span>{error}</span>
      <button className="modbtn qp-btn" type="button" onClick={clearError}>dismiss</button>
    </p>
  ) : null;

  const block = (queue: PlaybackQueueView, onClose?: () => void) => (
    <QueueBlock
      key={queue.id}
      queue={queue}
      controller={controller}
      now={now}
      onClose={onClose}
      showHistory={historyOf.has(queue.id)}
      onToggleHistory={() => toggle(setHistoryOf, queue.id)}
      open={open}
      onToggleItem={id => toggle(setOpen, id)}
    />
  );

  if (tablet) {
    const shown = state.queues.find(queue => queue.id === focused) ?? null;
    const close = () => setFocused(null);
    return (
      <div className="qp qp--tablet">
        <QueueChips
          queues={state.queues}
          openId={shown?.id ?? null}
          onToggle={id => setFocused(current => (current === id ? null : id))}
        />
        {shown ? (
          <QueueSheet onClose={close}>
            {errorLine}
            {block(shown, close)}
          </QueueSheet>
        ) : errorLine ? <div className="qp-sheet qp-sheet--error">{errorLine}</div> : null}
      </div>
    );
  }

  return (
    <div className="qp">
      {errorLine}
      {state.queues.map(queue => block(queue))}
    </div>
  );
}

const QUEUE_SHEET_ID = 'tb-queue-sheet';

/**
 * The tablet's collapsed queues: one 44px chip per queue (playing ▶ / paused ⏸ / idle,
 * the name, how many wait, and a ! when its items time out), in a row that scrolls
 * sideways inside itself when they don't fit. A chip opens its queue's sheet; tapping
 * the open chip again closes it.
 */
function QueueChips({
  queues,
  openId,
  onToggle,
}: {
  queues: ReadonlyArray<PlaybackQueueView>;
  openId: string | null;
  onToggle: (id: string) => void;
}) {
  return (
    <div className="qp-chips">
      {queues.map(queue => {
        const chip = queueChip(queue);
        const isOpen = openId === queue.id;
        return (
          <button
            key={queue.id}
            type="button"
            className={`qp-chip is-${chip.state}` + (isOpen ? ' is-open' : '') + (chip.timingOut ? ' has-problem' : '')}
            aria-expanded={isOpen}
            aria-controls={isOpen ? QUEUE_SHEET_ID : undefined}
            aria-label={chip.label}
            title={chip.label}
            onClick={() => onToggle(queue.id)}
          >
            <span className="qp-chip-state" aria-hidden="true">{chip.state === 'paused' ? '⏸' : chip.state === 'playing' ? '▶' : '·'}</span>
            <span className="qp-chip-name" aria-hidden="true">{queue.name}</span>
            {chip.waiting > 0 ? <span className="qp-chip-count" aria-hidden="true">{chip.waiting}</span> : null}
            {chip.timingOut ? <span className="qp-chip-warn" aria-hidden="true">!</span> : null}
          </button>
        );
      })}
    </div>
  );
}

/**
 * The open queue on the tablet, laid over the column under the chips (tablet.css places
 * it) so chat keeps its layout height. It scrolls inside itself; its ✕, its chip or
 * Escape closes it. Escape only when it is the sheet's (sheetOwnsEscape): not while the
 * break sheet or a text field has focus and handles its own.
 */
function QueueSheet({ onClose, children }: { onClose: () => void; children: React.ReactNode }) {
  // The latest onClose without re-subscribing on every render (the clock ticks each second).
  const closeRef = React.useRef(onClose);
  closeRef.current = onClose;
  const sheetRef = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const panel = sheetRef.current?.closest('.qp--tablet') ?? sheetRef.current;
      if (sheetOwnsEscape(event, panel ?? null, document.activeElement, document.body)) closeRef.current();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
  return (
    <div id={QUEUE_SHEET_ID} className="qp-sheet" ref={sheetRef}>
      {children}
    </div>
  );
}

function QueueBlock({
  queue,
  controller,
  now,
  onClose,
  showHistory,
  onToggleHistory,
  open,
  onToggleItem,
}: {
  queue: PlaybackQueueView;
  controller: PlaybackQueuesController;
  now: number;
  /** Tablet sheet: a ✕ that closes it. */
  onClose?: () => void;
  showHistory: boolean;
  onToggleHistory: () => void;
  open: ReadonlySet<string>;
  onToggleItem: (id: string) => void;
}) {
  const { pending, run } = controller;
  const held = heldCount(queue);
  const problem = ackProblem(queue);
  const busy = (command: QueueCommand) => pending.has(commandKey(command));
  const press = (command: QueueCommand) => (event: React.MouseEvent<HTMLButtonElement>) => run(command, event.detail);
  const pauseCommand: QueueCommand = { kind: queue.paused ? 'resume' : 'pause', queueId: queue.id };
  const pauseBusy = busy({ kind: 'pause', queueId: queue.id }) || busy({ kind: 'resume', queueId: queue.id });

  return (
    <section className={'qp-queue' + (queue.paused ? ' is-paused' : '')} aria-label={`${queue.name} queue`}>
      <header className="qp-head">
        <h3 className="qp-name">{queue.name}</h3>
        {queue.paused ? <span className="qp-badge qp-badge--paused">paused</span> : null}
        {held ? <span className="qp-held">{held}</span> : null}
        {!queue.paused && queue.waitingForVideo ? <span className="qp-badge" title="Another queue's video is on screen; this one's next video waits for it.">waiting for the screen</span> : null}
        <span className="qp-spacer" />
        <button
          type="button"
          className={'modbtn qp-btn' + (showHistory ? ' is-on' : '')}
          aria-pressed={showHistory}
          onClick={onToggleHistory}
        >
          History{queue.history.length > 0 ? ` (${queue.history.length})` : ''}
        </button>
        <button
          type="button"
          className={'modbtn qp-btn qp-pause' + (queue.paused ? ' gold' : '')}
          disabled={pauseBusy}
          onClick={press(pauseCommand)}
        >
          {queue.paused ? 'Resume' : 'Pause'}
        </button>
        {onClose ? (
          <button type="button" className="modbtn qp-btn qp-close" aria-label={`Close ${queue.name}`} onClick={onClose}>✕</button>
        ) : null}
      </header>

      {problem ? <p className="qp-warn" role="status">{problem}</p> : null}

      {showHistory ? (
        <QueueHistory history={queue.history} open={open} onToggleItem={onToggleItem} />
      ) : (
        <>
          <div className="qp-now">
            <div className="qp-label">
              <span>now playing</span>
              {queue.current ? null : (
                <span className="qp-label-note">
                  {queue.paused && queue.waiting.length > 0 ? 'nothing: paused, nothing starts until you resume' : 'nothing'}
                </span>
              )}
            </div>
            {queue.current ? (
              <ItemRow
                item={queue.current}
                open={open.has(queue.current.id)}
                onToggle={() => onToggleItem(queue.current!.id)}
                meta={<PlayingClock item={queue.current} now={now} />}
                action={(
                  <button
                    type="button"
                    className="modbtn qp-btn"
                    disabled={busy({ kind: 'skip', queueId: queue.id })}
                    onClick={press({ kind: 'skip', queueId: queue.id })}
                  >
                    Skip
                  </button>
                )}
                playing
              />
            ) : null}
          </div>

          <div className="qp-waiting">
            <div className="qp-label">
              <span>waiting{queue.waiting.length > 0 ? ` · ${queue.waiting.length}` : ''}</span>
              {queue.waiting.length === 0 ? <span className="qp-label-note">nothing</span> : (
                <button
                  type="button"
                  className="modbtn danger qp-btn qp-clear"
                  disabled={busy({ kind: 'clear', queueId: queue.id })}
                  onClick={press({ kind: 'clear', queueId: queue.id })}
                >
                  Clear
                </button>
              )}
            </div>
            {queue.waiting.length === 0 ? null : (
              <ol className="qp-list">
                {queue.waiting.map(item => {
                  const remove: QueueCommand = { kind: 'remove', queueId: queue.id, itemId: item.id };
                  return (
                    <li key={item.id}>
                      <ItemRow
                        item={item}
                        open={open.has(item.id)}
                        onToggle={() => onToggleItem(item.id)}
                        meta={<span>queued {formatTime(item.enqueuedAt)}</span>}
                        action={(
                          <button
                            type="button"
                            className="modbtn qp-btn"
                            disabled={busy(remove)}
                            onClick={press(remove)}
                            aria-label={`Remove ${itemTitle(item)}`}
                          >
                            Remove
                          </button>
                        )}
                      />
                    </li>
                  );
                })}
              </ol>
            )}
          </div>
        </>
      )}
    </section>
  );
}

function PlayingClock({ item, now }: { item: PlaybackQueueItemView; now: number }) {
  const clock = playingClock(item, now);
  return <span className="qp-clock">{clock.elapsed} · {clock.left}</span>;
}

function QueueHistory({
  history,
  open,
  onToggleItem,
}: {
  history: PlaybackQueueHistoryItem[];
  open: ReadonlySet<string>;
  onToggleItem: (id: string) => void;
}) {
  if (history.length === 0) return <p className="qp-empty">Nothing has finished here since Narya started.</p>;
  return (
    <ol className="qp-list qp-history">
      {history.map(entry => (
        <li key={`${entry.id}-${entry.finishedAt}`}>
          <ItemRow
            item={entry}
            open={open.has(`h:${entry.id}`)}
            onToggle={() => onToggleItem(`h:${entry.id}`)}
            meta={<span>{formatTime(entry.finishedAt)}</span>}
            action={<span className={`qp-outcome tone-${OUTCOME_TONES[entry.outcome]}`}>{OUTCOME_LABELS[entry.outcome]}</span>}
            finished={entry}
          />
        </li>
      ))}
    </ol>
  );
}

function ItemRow({
  item,
  open,
  onToggle,
  meta,
  action,
  playing = false,
  finished,
}: {
  item: PlaybackQueueItemView;
  open: boolean;
  onToggle: () => void;
  meta: React.ReactNode;
  action: React.ReactNode;
  playing?: boolean;
  finished?: PlaybackQueueHistoryItem;
}) {
  const viewer = itemViewer(item);
  const detailId = `qp-detail-${finished ? 'h-' : ''}${item.id}`;
  return (
    <div className={'qp-item' + (open ? ' is-open' : '') + (playing ? ' is-playing' : '')}>
      <div className="qp-item-row">
        <button type="button" className="qp-item-main" aria-expanded={open} aria-controls={detailId} onClick={onToggle}>
          <span className="qp-item-title">
            {item.video ? <span className="qp-kind" title="A video: it holds the one on-screen video slot">video</span> : null}
            {itemTitle(item)}
          </span>
          <span className="qp-item-sub">
            {viewer ? <span className="qp-viewer">{viewer}</span> : null}
            {meta}
          </span>
        </button>
        <span className="qp-item-action">{action}</span>
      </div>
      {open ? <ItemDetail id={detailId} item={item} finished={finished} /> : null}
    </div>
  );
}

function ItemDetail({ id, item, finished }: { id: string; item: PlaybackQueueItemView; finished?: PlaybackQueueHistoryItem }) {
  const rows: Array<[string, React.ReactNode]> = [];
  if (item.action) rows.push(['Action', item.action.name]);
  if (item.trigger) rows.push(['Trigger', triggerText(item.trigger)]);
  else if (item.source) rows.push(['From', item.source]);
  const viewer = itemViewer(item);
  if (viewer) rows.push(['Viewer', viewer]);
  if (item.plays.length > 0) {
    rows.push(['Plays', (
      <ul className="qp-plays">
        {item.plays.map((part, index) => (
          <li key={index}>
            {part.kind === 'media'
              ? <>{part.video ? 'Video' : 'Sound'}: {part.label} <code>{part.src}</code></>
              : part.kind === 'text'
                ? <>Text: “{part.text}”</>
                : <>Speaks: “{part.text}”</>}
          </li>
        ))}
      </ul>
    )]);
  }
  // The texts are in Plays already; the preview line is for an item with no parts listed.
  if (item.preview && !item.plays.some(part => part.kind !== 'media')) rows.push(['Says', <>“{item.preview}”</>]);
  rows.push(['Queued', formatTime(item.enqueuedAt)]);
  if (item.startedAt) rows.push(['Started', formatTime(item.startedAt)]);
  if (finished) rows.push(['Finished', `${formatTime(finished.finishedAt)} · ${OUTCOME_LABELS[finished.outcome]}`]);
  if (finished?.outcome === 'stopped') rows.push(['Stopped', 'Stop all cut it and put it back at the front of its queue, so it plays again on resume (unless its queue was deleted)']);
  const redeem = redemptionText(item);
  if (redeem) {
    rows.push(['Redeem', item.redemption?.status === 'error' || item.redemption?.status === 'unconfirmed'
      ? <span className="qp-problem">{redeem}</span>
      : redeem]);
  }
  rows.push(['Length', item.expectedMs !== null
    ? `${formatClock(item.expectedMs)} (gives up after ${formatClock(item.timeoutMs)})`
    : `unknown (gives up after ${formatClock(item.timeoutMs)})`]);
  rows.push(['Screen', item.video ? 'Video: holds the one on-screen video slot' : 'No video']);
  if (finished?.error) rows.push(['Problem', <span className="qp-problem">{finished.error}</span>]);
  return (
    <div id={id} className="qp-detail">
      <dl>
        {rows.map(([label, value]) => (
          <React.Fragment key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </React.Fragment>
        ))}
      </dl>
      {item.plays.some(part => part.kind !== 'media') || item.preview ? (
        <p className="qp-note">Text as of when it was queued. The overlay shows it as it is when it plays, so a counter can differ.</p>
      ) : null}
    </div>
  );
}

/** Local wall-clock time, "7:42:05 PM". */
function formatTime(iso: string): string {
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? '—' : at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' });
}
