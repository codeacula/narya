import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { PLAYBACK_QUEUE_MAX_WAITING_LIMIT, type Action, type PlaybackQueuesState, type PlaybackQueueView } from '../../../shared/api';
import {
  createPlaybackQueue,
  deletePlaybackQueue,
  getActions,
  getPlaybackQueues,
  renamePlaybackQueue,
  reorderPlaybackQueues,
  setPlaybackQueueMaxWaiting,
} from '../../services/dashboard';
import { useSocket } from '../../realtime';
import { useConfirm } from '../../ui/confirm';
import { EmptyState } from '../../ui/emptyState';
import { errorMessage } from '../../errors';
import { actionsByQueue, maxWaitingField, maxWaitingNote, moveQueueId, parseMaxWaitingField } from './queueSettings';
import { ListUnavailable, SettingsHeader, SettingsStatus } from './shared';
import { listFace } from './listState';
import { useSettingsNav } from './settingsNav';

/** Mirrors QUEUE_NAME_MAX in src/server/queues.ts; the server stays the authority. */
const QUEUE_NAME_MAX = 40;

/**
 * The playback queues themselves: create, rename, reorder, delete, and each one's max
 * waiting (an arrival beyond it is dropped; a redeem is refunded). What is in them, and
 * pausing them, is the dashboard's Queues tab and the tablet; which queue an Action uses
 * is its editor's Queue picker. A delete is refused while Actions use the queue, and the
 * server's refusal names them.
 */
export function QueuesPage() {
  const confirm = useConfirm();
  const nav = useSettingsNav();
  const [state, setState] = useState<PlaybackQueuesState>({ queues: [] });
  const [actions, setActions] = useState<Action[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [newName, setNewName] = useState('');
  // The queue being renamed, and its draft name.
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    void getPlaybackQueues()
      .then(next => {
        if (cancelled) return;
        setState(next);
        setLoadFailed(false);
      })
      .catch(caught => {
        if (cancelled) return;
        setLoadFailed(true);
        setError(errorMessage(caught, 'Could not load the queues'));
      })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [loadAttempt]);

  // Which Actions use each queue. Tolerant: without it the page still edits queues,
  // and a delete is still refused (and explained) by the server.
  const loadActions = useCallback(() => {
    void getActions().then(setActions, () => setActions(null));
  }, []);
  useEffect(() => { loadActions(); }, [loadActions]);

  useSocket<PlaybackQueuesState>('queues:updated', useCallback((next: PlaybackQueuesState) => setState(next), []));

  const users = useMemo(() => actionsByQueue(actions ?? []), [actions]);
  const face = listFace({ loading, loadFailed, count: state.queues.length });

  const act = (request: Promise<PlaybackQueuesState>, done: string, fallback: string) => {
    setBusy(true);
    setMessage(null);
    setError(null);
    return request
      .then(next => {
        setState(next);
        setMessage(done);
        nav.refreshRail();
        return true;
      })
      .catch(caught => {
        setError(errorMessage(caught, fallback));
        return false;
      })
      .finally(() => setBusy(false));
  };

  const create = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const name = newName.trim();
    if (!name) return;
    void act(createPlaybackQueue(name), `Added "${name}".`, 'Could not add the queue').then(ok => { if (ok) setNewName(''); });
  };

  const saveRename = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!renaming) return;
    const name = renaming.name.trim();
    void act(renamePlaybackQueue(renaming.id, name), `Renamed to "${name}".`, 'Could not rename the queue')
      .then(ok => { if (ok) setRenaming(null); });
  };

  // Max-waiting drafts by queue id; a queue with no draft shows its stored cap.
  const [capDrafts, setCapDrafts] = useState<Record<string, string>>({});
  const capDraft = (queue: PlaybackQueueView) => capDrafts[queue.id] ?? maxWaitingField(queue.maxWaiting);
  const saveCap = (queue: PlaybackQueueView) => {
    const parsed = parseMaxWaitingField(capDraft(queue), PLAYBACK_QUEUE_MAX_WAITING_LIMIT);
    if (!parsed.ok) {
      setMessage(null);
      setError(parsed.error);
      return;
    }
    const done = parsed.value === null ? `"${queue.name}" has no limit now.` : `"${queue.name}" holds at most ${parsed.value} waiting now.`;
    void act(setPlaybackQueueMaxWaiting(queue.id, parsed.value), done, 'Could not save the max waiting')
      .then(ok => { if (ok) setCapDrafts(({ [queue.id]: _saved, ...rest }) => rest); });
  };

  const move = (queue: PlaybackQueueView, delta: -1 | 1) => {
    const order = moveQueueId(state.queues.map(entry => entry.id), queue.id, delta);
    void act(reorderPlaybackQueues(order), `Moved "${queue.name}" ${delta < 0 ? 'up' : 'down'}.`, 'Could not reorder the queues');
  };

  const remove = async (queue: PlaybackQueueView) => {
    const held = (queue.current ? 1 : 0) + queue.waiting.length;
    const ok = await confirm({
      title: `Delete "${queue.name}"?`,
      body: held > 0
        ? `It is holding ${held} item${held === 1 ? '' : 's'} right now; ${held === 1 ? 'it is' : 'they are'} stopped and dropped.`
        : 'Its history goes with it.',
      confirmLabel: 'Delete queue',
      tone: 'danger',
    });
    if (!ok) return;
    void act(deletePlaybackQueue(queue.id), `Deleted "${queue.name}".`, 'Could not delete the queue').then(() => loadActions());
  };

  return (
    <>
      <SettingsHeader
        section="queues"
        counts={loadFailed ? undefined : [{ value: state.queues.length, one: 'queue' }]}
      />
      <SettingsStatus message={message} error={error} />

      <form className="queue-new" onSubmit={create}>
        <label className="field">
          <span>New queue</span>
          <input
            value={newName}
            maxLength={QUEUE_NAME_MAX}
            disabled={busy || loadFailed}
            placeholder="Shoutouts"
            onChange={event => setNewName(event.target.value)}
          />
        </label>
        <button className="modbtn gold" type="submit" disabled={busy || loadFailed || !newName.trim()}>Add queue</button>
      </form>

      <ol className="queue-settings-list">
        {state.queues.map((queue, index) => {
          const usedBy = users[queue.id] ?? [];
          const editing = renaming?.id === queue.id;
          return (
            <li className="queue-settings-row" key={queue.id}>
              <span className="queue-settings-pos" aria-hidden="true">{index + 1}</span>
              <div className="queue-settings-main">
                {editing ? (
                  <form className="queue-rename" onSubmit={saveRename}>
                    <input
                      aria-label={`New name for ${queue.name}`}
                      value={renaming.name}
                      maxLength={QUEUE_NAME_MAX}
                      disabled={busy}
                      autoFocus
                      onChange={event => setRenaming({ id: queue.id, name: event.target.value })}
                      onKeyDown={event => { if (event.key === 'Escape') setRenaming(null); }}
                    />
                    <button className="modbtn gold" type="submit" disabled={busy || !renaming.name.trim() || renaming.name.trim() === queue.name}>Save</button>
                    <button className="modbtn" type="button" disabled={busy} onClick={() => setRenaming(null)}>Cancel</button>
                  </form>
                ) : (
                  <div className="queue-settings-name">
                    {queue.name}
                    {queue.paused ? <span className="queue-settings-paused">paused</span> : null}
                  </div>
                )}
                <div className="queue-settings-sub">
                  {actions === null
                    ? 'Could not read which Actions use it.'
                    : usedBy.length === 0
                      ? 'No Action uses it.'
                      : `Used by ${usedBy.length} Action${usedBy.length === 1 ? '' : 's'}: ${usedBy.join(', ')}`}
                </div>
                <form className="queue-cap" onSubmit={event => { event.preventDefault(); saveCap(queue); }}>
                  <label>
                    <span>Max waiting</span>
                    <input
                      type="number"
                      inputMode="numeric"
                      min={1}
                      max={PLAYBACK_QUEUE_MAX_WAITING_LIMIT}
                      placeholder="no limit"
                      aria-label={`Max waiting for ${queue.name}`}
                      value={capDraft(queue)}
                      disabled={busy}
                      onChange={event => setCapDrafts(drafts => ({ ...drafts, [queue.id]: event.target.value }))}
                    />
                  </label>
                  <button className="modbtn" type="submit" disabled={busy || capDraft(queue) === maxWaitingField(queue.maxWaiting)}>Save</button>
                  <span className="queue-cap-note">{maxWaitingNote(queue.maxWaiting)}</span>
                </form>
              </div>
              <div className="queue-settings-actions">
                <button
                  className="modbtn"
                  type="button"
                  disabled={busy || index === 0}
                  aria-label={`Move ${queue.name} up`}
                  onClick={() => move(queue, -1)}
                >
                  ↑
                </button>
                <button
                  className="modbtn"
                  type="button"
                  disabled={busy || index === state.queues.length - 1}
                  aria-label={`Move ${queue.name} down`}
                  onClick={() => move(queue, 1)}
                >
                  ↓
                </button>
                <button
                  className="modbtn"
                  type="button"
                  disabled={busy || editing}
                  onClick={() => { setMessage(null); setError(null); setRenaming({ id: queue.id, name: queue.name }); }}
                >
                  Rename
                </button>
                <button
                  className="modbtn danger"
                  type="button"
                  disabled={busy}
                  title={usedBy.length > 0 ? `Move ${usedBy.length === 1 ? 'that Action' : 'those Actions'} to another queue first` : undefined}
                  onClick={() => { void remove(queue); }}
                >
                  Delete
                </button>
              </div>
            </li>
          );
        })}
      </ol>

      {face === 'unavailable' && <ListUnavailable title="Queues unavailable" onRetry={() => setLoadAttempt(n => n + 1)} retrying={loading} />}
      {face === 'empty' && (
        <EmptyState title="No queues">Add one above. Actions with no queue play at once.</EmptyState>
      )}
    </>
  );
}
