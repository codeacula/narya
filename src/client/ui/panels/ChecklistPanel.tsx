import React from 'react';
import { CHECKLIST_ITEM_TEXT_MAX } from '../../../shared/api';
import { activeChecklist, checklistProgress, type useChecklistControls } from '../../checklists';
import { liveValueProblem } from '../../controlFaces';
import { ControlProblem } from '../controlProblem';
import { useDirtyGuard } from '../dirtyGuard';
import { SettingsLink } from '../settingsLink';

export type ChecklistControls = ReturnType<typeof useChecklistControls>;

/**
 * The dashboard's checklist, in the Live controls column (it was a tab of the tabbed
 * panel until the 2026-12 redesign): which list is active (switchable), whether it is on
 * stream, its items to tick, and a one-line add. Everything else — renaming, linked
 * games, reordering, clearing — lives in Settings → Checklists, so this stays as
 * dense as the rest of the column.
 *
 * Until the state is known nothing is drawn as if it were: an unread show switch is
 * not "off", and an unread list is not "no list" (a list may be on stream).
 */
export function ChecklistPanel({ controls }: { controls: ChecklistControls }) {
  const { state, status, stale, retry, busy, setActive, setShow, setDone, addItem } = controls;
  const known = status === 'loaded';
  const active = activeChecklist(state);
  const [draft, setDraft] = React.useState('');
  useDirtyGuard(draft.trim() !== '', 'the new checklist item');
  const progress = active ? checklistProgress(active) : null;

  return (
    <div className="ctrl-panel checklist-panel">
      <div className="ctrl-section checklist-head">
        <label className="ctrl-label" htmlFor="checklist-active">list</label>
        <select
          id="checklist-active"
          className="checklist-select"
          value={known ? state.activeChecklistId ?? '' : ''}
          disabled={busy || !known}
          onChange={event => { void setActive(event.target.value || null); }}
        >
          {!known ? <option value="">{status === 'failed' ? 'unknown' : 'loading…'}</option> : null}
          {known ? <option value="">No list</option> : null}
          {state.lists.map(list => (
            <option key={list.id} value={list.id}>{list.title}</option>
          ))}
        </select>
        {progress ? <span className="checklist-progress" aria-label={`${progress.done} of ${progress.total} done`}>{progress.done}/{progress.total}</span> : null}
        <label className={'ctrl-toggle' + (known && state.showOnStream ? ' is-on-stream' : '')}>
          <input
            type="checkbox"
            checked={known && state.showOnStream}
            disabled={busy || !known}
            onChange={event => { void setShow(event.target.checked); }}
          />
          <span>On stream</span>
        </label>
      </div>

      {known && !active ? (
        <p className="checklist-note">
          {state.lists.length === 0
            ? <>No checklists yet. Make one in <SettingsLink section="checklists" />.</>
            : 'No list active. Pick one above, or switch to a game with a linked list.'}
        </p>
      ) : null}
      {known && active && active.items.length === 0 ? (
        <p className="checklist-note">Nothing on {active.title} yet. Add an item below.</p>
      ) : null}

      {active && active.items.length > 0 ? (
        <ul className="checklist-live" aria-label={`${active.title} items`}>
          {active.items.map(item => (
            <li key={item.id}>
              <label className={'checklist-live-item' + (item.done ? ' is-done' : '')}>
                <input
                  type="checkbox"
                  checked={item.done}
                  disabled={busy}
                  onChange={event => { void setDone(active.id, item.id, event.target.checked); }}
                />
                <span>{item.text}</span>
              </label>
            </li>
          ))}
        </ul>
      ) : null}

      {active ? (
        <form
          className="ctrl-section checklist-add-row"
          onSubmit={event => {
            event.preventDefault();
            void addItem(active.id, draft).then(added => { if (added) setDraft(''); });
          }}
        >
          <label className="ctrl-label" htmlFor="checklist-add">add</label>
          <input
            id="checklist-add"
            className="ctrl-holding-input"
            type="text"
            maxLength={CHECKLIST_ITEM_TEXT_MAX}
            placeholder={`Add to ${active.title}`}
            value={draft}
            onChange={event => setDraft(event.target.value)}
          />
          <button className="ctrl-scene-button" type="submit" disabled={busy || draft.trim() === ''}>add</button>
        </form>
      ) : null}

      <ControlProblem
        unreadable={liveValueProblem({ status, stale }, 'the checklists')}
        error={null}
        onRetry={retry}
      />
    </div>
  );
}
