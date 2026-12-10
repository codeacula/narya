import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CHECKLIST_ITEM_TEXT_MAX,
  CHECKLIST_TITLE_MAX,
  type Checklist,
  type ChecklistInput,
  type ChecklistItem,
  type ChecklistsState,
} from '../../../shared/api';
import {
  addChecklistItem,
  createChecklist,
  deleteChecklist,
  setActiveChecklist,
  deleteChecklistItem,
  removeCompletedChecklistItems,
  reorderChecklistItems,
  uncheckAllChecklistItems,
  updateChecklist,
  updateChecklistItem,
} from '../../services/dashboard';
import { checklistDraftDirty, checklistProgress, movedItemIds, useChecklistControls } from '../../checklists';
import { GamePicker } from './GamePicker';
import { ListUnavailable, SettingsHeader, SettingsStatus } from './shared';
import { listFace } from './listState';
import { useConfirm } from '../../ui/confirm';
import { useDirtyGuard, useDraft } from '../../ui/dirtyGuard';
import { errorMessage } from '../../errors';
import { EmptyState } from '../../ui/emptyState';
import { Icon } from '../../ui/icons';

const EMPTY_DRAFT: ChecklistInput = { title: '', games: [] };

function listToInput(list: Checklist): ChecklistInput {
  return { title: list.title, games: list.games };
}

/**
 * Settings → Checklists. The list on the left, the open list on the right: its title
 * and linked games are a draft saved with "Save list", while its items act at once
 * (add, tick, edit, move, delete), the way they will mid-stream from the dashboard.
 */
export function ChecklistsPage() {
  const confirm = useConfirm();
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const onError = useCallback((text: string) => { setMessage(null); setError(text); }, []);
  const controls = useChecklistControls(onError);
  const { state, setState, status, retry, busy: liveBusy, run } = controls;

  const { draft, setDraft, baseline, resetDraft } = useDraft<ChecklistInput | null>(null);
  const draftDirty = checklistDraftDirty(draft, baseline);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [newItem, setNewItem] = useState('');
  const [editItem, setEditItem] = useState<{ id: string; text: string; original: string } | null>(null);

  const editingList = editingId ? state.lists.find(list => list.id === editingId) ?? null : null;
  const busy = saving || liveBusy || status !== 'loaded';
  const face = listFace({ loading: status === 'loading', loadFailed: status === 'failed', count: state.lists.length });

  const { discardThen } = useDirtyGuard(
    draftDirty,
    editingId ? `the checklist "${baseline?.title || 'Untitled checklist'}"` : 'the new checklist',
  );
  useDirtyGuard(
    newItem.trim() !== '' || (editItem !== null && editItem.text !== editItem.original),
    'a checklist item',
  );

  // A list deleted elsewhere (another tab) closes its editor rather than leaving a
  // form that would save into nothing.
  useEffect(() => {
    if (editingId && status === 'loaded' && !editingList) {
      setEditingId(null);
      resetDraft(null);
    }
  }, [editingId, editingList, status, resetDraft]);

  /** Games linked to some OTHER list — what the server would 409 on. */
  const linkedElsewhere = useMemo(() => {
    const owners = new Map<string, string>();
    for (const list of state.lists) {
      if (list.id === editingId) continue;
      for (const game of list.games) owners.set(game.id, list.title);
    }
    return owners;
  }, [state.lists, editingId]);

  const clearFeedback = () => { setMessage(null); setError(null); };

  const resetItemInputs = () => { setNewItem(''); setEditItem(null); };

  const startCreate = () => discardThen(() => {
    setEditingId(null);
    resetDraft({ ...EMPTY_DRAFT });
    resetItemInputs();
    clearFeedback();
  });

  const startEdit = (list: Checklist) => discardThen(() => {
    setEditingId(list.id);
    resetDraft(listToInput(list));
    resetItemInputs();
    clearFeedback();
  });

  const closeEditor = () => {
    setEditingId(null);
    resetDraft(null);
    resetItemInputs();
  };

  /** Runs an item or list write, applies the state it returns, and reports here. */
  const write = (request: () => Promise<ChecklistsState>, fallback: string, success?: string) => {
    clearFeedback();
    return run(request, fallback).then(ok => {
      if (ok && success) setMessage(success);
      return ok;
    });
  };

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!draft || !draft.title.trim()) return;
    setSaving(true);
    clearFeedback();
    const request: Promise<{ state: ChecklistsState; id: string }> = editingId
      ? updateChecklist(editingId, draft).then(next => ({ state: next, id: editingId }))
      : createChecklist(draft).then(created => ({ state: created.state, id: created.checklist.id }));
    void request
      .then(({ state: next, id }) => {
        setState(next);
        const saved = next.lists.find(list => list.id === id);
        // Stay on the saved list: after a create, a second Save must update this one
        // rather than make a duplicate.
        setEditingId(id);
        resetDraft(saved ? listToInput(saved) : draft);
        setMessage(editingId ? 'Checklist saved' : 'Checklist created. Add its items below.');
      })
      // A 409 arrives as a sentence naming the other list, so show it as-is.
      .catch(caught => setError(errorMessage(caught, 'Could not save the checklist')))
      .finally(() => setSaving(false));
  };

  const handleDelete = async (list: Checklist) => {
    const ok = await confirm({
      title: `Delete "${list.title}"?`,
      body: `The list, its ${list.items.length} item${list.items.length === 1 ? '' : 's'} and its linked games are removed. `
        + (list.id === state.activeChecklistId ? 'It is the active list, so no list will be active. ' : '')
        + 'This cannot be undone.',
      confirmLabel: 'Delete checklist',
      tone: 'danger',
    });
    if (!ok) return;
    const deleted = await write(() => deleteChecklist(list.id), 'Could not delete the checklist', 'Checklist deleted');
    if (deleted && editingId === list.id) closeEditor();
  };

  const handleRemoveCompleted = async (list: Checklist) => {
    const { done } = checklistProgress(list);
    const ok = await confirm({
      title: `Remove ${done} completed item${done === 1 ? '' : 's'}?`,
      body: 'Ticked items are deleted from the list. Uncheck all keeps them instead.',
      confirmLabel: 'Remove completed',
      tone: 'danger',
    });
    if (!ok) return;
    void write(() => removeCompletedChecklistItems(list.id), 'Could not remove the completed items', 'Completed items removed');
  };

  const addItem = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!editingList || !newItem.trim()) return;
    void write(() => addChecklistItem(editingList.id, newItem), 'Could not add the item')
      .then(ok => { if (ok) setNewItem(''); });
  };

  const saveItemEdit = (list: Checklist, event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!editItem || !editItem.text.trim()) return;
    void write(() => updateChecklistItem(list.id, editItem.id, { text: editItem.text }), 'Could not save the item')
      .then(ok => { if (ok) setEditItem(null); });
  };

  const move = (list: Checklist, index: number, delta: number) => {
    const ids = movedItemIds(list.items, index, delta);
    if (ids) void write(() => reorderChecklistItems(list.id, ids), 'Could not move the item');
  };

  const isActive = (list: Checklist) => list.id === state.activeChecklistId;

  return (
    <>
      <SettingsHeader
        section="checklists"
        counts={status === 'failed' ? undefined : [{ value: state.lists.length, one: 'checklist' }]}
      />

      <SettingsStatus message={message} error={error} />

      <div className="set-group">
        <div className="set-group-label">Checklists</div>

        <div className="settings-split">
          <div className="settings-split-list">
            <div className="split-list-head">
              <div className="set-sub">Pick a list to edit its items and the games that switch to it.</div>
              <button className="modbtn gold" type="button" disabled={busy} onClick={startCreate}>New</button>
            </div>

            <div className="settings-mini-list">
              {face === 'loading' ? (
                <EmptyState size="compact" title="Loading checklists…" />
              ) : face === 'unavailable' ? (
                <ListUnavailable size="compact" title="Checklists unavailable" onRetry={retry} retrying={status === 'loading'} />
              ) : face === 'empty' ? (
                <EmptyState size="compact" title="No checklists yet">
                  New makes one. Link it to a game and it shows up when you switch to that game.
                </EmptyState>
              ) : state.lists.map(list => {
                const { done, total } = checklistProgress(list);
                return (
                  <button
                    type="button"
                    key={list.id}
                    className={'settings-item-row' + (editingId === list.id ? ' is-selected' : '')}
                    aria-current={editingId === list.id ? 'true' : undefined}
                    onClick={() => startEdit(list)}
                  >
                    <div className="settings-item-main">
                      <b>{list.title}</b>
                      <div className="media-asset-tags">
                        <span className="media-asset-tag">{done}/{total} done</span>
                        {isActive(list) && <span className="module-status module-status--live">active</span>}
                        {isActive(list) && state.showOnStream && <span className="module-status module-status--active">on stream</span>}
                      </div>
                      <span>{list.games.length > 0 ? list.games.map(game => game.name).join(', ') : 'no linked games'}</span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="settings-split-detail">
            {!draft ? (
              <EmptyState size="pane" title="Nothing selected">
                Pick a checklist on the left to edit its items and linked games. New adds one.
              </EmptyState>
            ) : (
              <div className="checklist-editor">
                <form className="settings-editor-section" onSubmit={handleSubmit}>
                  <div className="command-editor-head">
                    <div>
                      <div className="set-label">{draft.title || 'Untitled checklist'}</div>
                      <div className="set-sub">
                        {editingList
                          ? isActive(editingList)
                            ? `The active list${state.showOnStream ? ', on stream now' : ', hidden from stream'}.`
                            : 'Not the active list.'
                          : 'Save the list, then add its items.'}
                      </div>
                    </div>
                    <div className="command-row-actions">
                      {editingList && !isActive(editingList) && (
                        <button
                          className="modbtn"
                          type="button"
                          disabled={busy}
                          onClick={() => { void write(() => setActiveChecklist(editingList.id), 'Could not switch the checklist', 'Now the active list'); }}
                        >
                          Make active
                        </button>
                      )}
                      {editingList && (
                        <button className="modbtn danger" type="button" disabled={busy} onClick={() => { void handleDelete(editingList); }}>
                          Delete
                        </button>
                      )}
                      <button className="modbtn" type="button" disabled={saving} onClick={() => discardThen(closeEditor)}>Close</button>
                    </div>
                  </div>

                  <div className="settings-mini-form">
                    <label className="field">
                      <span>Title</span>
                      <input
                        value={draft.title}
                        disabled={busy}
                        maxLength={CHECKLIST_TITLE_MAX}
                        placeholder="Factorio goals"
                        onChange={event => setDraft(current => (current ? { ...current, title: event.target.value } : current))}
                      />
                    </label>

                    <GamePicker
                      label="Games that switch to this list"
                      emptyText="No games linked. Pick this list by hand from the dashboard."
                      hint="When the stream switches to a linked game, this list becomes the active one. A game links to one checklist at most."
                      conflictVerb="linked to"
                      games={draft.games}
                      claimedElsewhere={linkedElsewhere}
                      disabled={busy}
                      onChange={games => setDraft(current => (current ? { ...current, games } : current))}
                    />
                  </div>

                  <div className="command-settings-actions">
                    <button className="modbtn gold" type="submit" disabled={busy || !draft.title.trim() || (editingList !== null && !draftDirty)}>
                      {saving ? 'Saving…' : editingList ? 'Save list' : 'Create list'}
                    </button>
                  </div>
                </form>

                {editingList && (
                  <ChecklistItemsEditor
                    list={editingList}
                    busy={busy}
                    newItem={newItem}
                    onNewItemChange={setNewItem}
                    onAdd={addItem}
                    editItem={editItem}
                    onEditItem={setEditItem}
                    onSaveEdit={event => saveItemEdit(editingList, event)}
                    onToggle={(item) => { void write(() => updateChecklistItem(editingList.id, item.id, { done: !item.done }), 'Could not change the item'); }}
                    onMove={(index, delta) => move(editingList, index, delta)}
                    onDelete={(item) => { void write(() => deleteChecklistItem(editingList.id, item.id), 'Could not delete the item'); }}
                    onUncheckAll={() => { void write(() => uncheckAllChecklistItems(editingList.id), 'Could not uncheck the items', 'All items unchecked'); }}
                    onRemoveCompleted={() => { void handleRemoveCompleted(editingList); }}
                  />
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </>
  );
}

function ChecklistItemsEditor({
  list,
  busy,
  newItem,
  onNewItemChange,
  onAdd,
  editItem,
  onEditItem,
  onSaveEdit,
  onToggle,
  onMove,
  onDelete,
  onUncheckAll,
  onRemoveCompleted,
}: {
  list: Checklist;
  busy: boolean;
  newItem: string;
  onNewItemChange: (text: string) => void;
  onAdd: (event: React.FormEvent<HTMLFormElement>) => void;
  editItem: { id: string; text: string; original: string } | null;
  onEditItem: (next: { id: string; text: string; original: string } | null) => void;
  onSaveEdit: (event: React.FormEvent<HTMLFormElement>) => void;
  onToggle: (item: ChecklistItem) => void;
  onMove: (index: number, delta: number) => void;
  onDelete: (item: ChecklistItem) => void;
  onUncheckAll: () => void;
  onRemoveCompleted: () => void;
}) {
  const { done, total } = checklistProgress(list);
  return (
    <div className="settings-editor-section">
      <div className="command-editor-head">
        <div>
          <div className="set-label">Items</div>
          <div className="set-sub">{total === 0 ? 'Nothing on this list yet.' : `${done} of ${total} done. Changes here apply right away.`}</div>
        </div>
        <div className="command-row-actions">
          <button className="modbtn" type="button" disabled={busy || done === 0} onClick={onUncheckAll}>Uncheck all</button>
          <button className="modbtn danger" type="button" disabled={busy || done === 0} onClick={onRemoveCompleted}>Remove completed</button>
        </div>
      </div>

      {total > 0 && (
        <ol className="checklist-items">
          {list.items.map((item, index) => {
            const editing = editItem?.id === item.id;
            return (
              <li className={'checklist-item' + (item.done ? ' is-done' : '')} key={item.id}>
                <input
                  type="checkbox"
                  checked={item.done}
                  disabled={busy}
                  aria-label={`${item.done ? 'Untick' : 'Tick'} ${item.text}`}
                  onChange={() => onToggle(item)}
                />
                {editing ? (
                  <form className="checklist-item-edit" onSubmit={onSaveEdit}>
                    <input
                      value={editItem.text}
                      maxLength={CHECKLIST_ITEM_TEXT_MAX}
                      disabled={busy}
                      aria-label="Item text"
                      autoFocus
                      onChange={event => onEditItem({ ...editItem, text: event.target.value })}
                      onKeyDown={event => { if (event.key === 'Escape') onEditItem(null); }}
                    />
                    <button className="modbtn gold" type="submit" disabled={busy || !editItem.text.trim() || editItem.text === editItem.original}>Save</button>
                    <button className="modbtn" type="button" onClick={() => onEditItem(null)}>Cancel</button>
                  </form>
                ) : (
                  <span className="checklist-item-text">{item.text}</span>
                )}
                {!editing && (
                  <div className="checklist-item-actions">
                    <button
                      className="checklist-icon-btn"
                      type="button"
                      disabled={busy || index === 0}
                      aria-label={`Move ${item.text} up`}
                      title="Move up"
                      onClick={() => onMove(index, -1)}
                    >
                      ▲
                    </button>
                    <button
                      className="checklist-icon-btn"
                      type="button"
                      disabled={busy || index === list.items.length - 1}
                      aria-label={`Move ${item.text} down`}
                      title="Move down"
                      onClick={() => onMove(index, 1)}
                    >
                      ▼
                    </button>
                    <button
                      className="checklist-icon-btn"
                      type="button"
                      disabled={busy}
                      aria-label={`Edit ${item.text}`}
                      title="Edit"
                      onClick={() => onEditItem({ id: item.id, text: item.text, original: item.text })}
                    >
                      edit
                    </button>
                    <button
                      className="checklist-icon-btn checklist-icon-btn--danger"
                      type="button"
                      disabled={busy}
                      aria-label={`Delete ${item.text}`}
                      title="Delete"
                      onClick={() => onDelete(item)}
                    >
                      <Icon name="x" size={12} aria-hidden="true" />
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ol>
      )}

      <form className="checklist-add" onSubmit={onAdd}>
        <input
          value={newItem}
          disabled={busy}
          maxLength={CHECKLIST_ITEM_TEXT_MAX}
          placeholder="Add an item, e.g. Automate red science"
          aria-label="New item"
          onChange={event => onNewItemChange(event.target.value)}
        />
        <button className="modbtn gold" type="submit" disabled={busy || !newItem.trim()}>Add item</button>
      </form>
    </div>
  );
}
