import React from 'react';
import type { SettingsRoute } from '../../routing';
import { EmptyState } from '../../ui/emptyState';
import { SettingsHeader, SettingsStatus } from './shared';
import type { ActionBarState } from './workbenchLogic';

/**
 * The settings workbench (2026-12): a list/editor page that uses the whole canvas.
 *
 *   ┌ list ───────────┐┌ editor ─────────────────────────────┐
 *   │ Title  16       ││ eyebrow · kind                       │
 *   │ [filter] [+ new]││ Name                          chips  │
 *   │ GROUP · 4       │├──────────────────────────────────────┤
 *   │ row        chip ││ fields (scroll on their own)         │
 *   │ row        chip ││                                      │
 *   │ … own scroll    │├──────────────────────────────────────┤
 *   │                 ││ Delete     ● 2 unsaved  Test Discard Save │
 *   └─────────────────┘└──────────────────────────────────────┘
 *
 * The list and the editor body each scroll on their own; the action bar sits outside
 * the editor's scroller, so Save is on screen whatever the editor's length. With
 * nothing in the list there is no editor pane at all, only `WorkbenchEmpty`.
 *
 * Pages opt in through `settingsSection(route).workbench`, which drops the canvas's
 * padding and scroll (`.settings-canvas--workbench`).
 */
export function Workbench({ list, children }: { list: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="wb">
      {list}
      <section className="wb-detail">{children}</section>
    </div>
  );
}

export function WorkbenchList({
  title,
  count,
  filter,
  onFilter,
  filterLabel,
  newControl,
  top,
  children,
}: {
  title: string;
  /** The list's size, shown beside the title. Leave out while it is not known. */
  count?: number;
  filter: string;
  onFilter: (next: string) => void;
  /** "Filter 16 triggers". */
  filterLabel: string;
  /** "+ new", or a kind picker where the kind has to be chosen first. */
  newControl: React.ReactNode;
  /** Anything that belongs above the rows (a module page's live state). */
  top?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <aside className="wb-list" aria-label={title}>
      <div className="wb-list-head">
        <div className="wb-list-title">
          <h2>{title}</h2>
          {count !== undefined ? <span className="wb-list-count">{count}</span> : null}
        </div>
        <div className="wb-list-tools">
          <input
            type="search"
            className="wb-filter"
            value={filter}
            placeholder={filterLabel}
            aria-label={filterLabel}
            onChange={event => onFilter(event.target.value)}
            onKeyDown={event => { if (event.key === 'Escape' && filter) { event.stopPropagation(); onFilter(''); } }}
          />
          {newControl}
        </div>
        {top}
      </div>
      <div className="wb-list-body">{children}</div>
    </aside>
  );
}

/** A heading over one kind of row: "twitch event · 5". */
export function WorkbenchGroup({ label, count, children }: { label: string; count: number; children: React.ReactNode }) {
  return (
    <div className="wb-group" role="group" aria-label={`${label}, ${count}`}>
      <div className="wb-group-label" aria-hidden="true">{label} · {count}</div>
      {children}
    </div>
  );
}

export type ChipTone = 'plain' | 'gold' | 'note' | 'off' | 'bad' | 'ok';

export function Chip({ tone = 'plain', title, children }: { tone?: ChipTone; title?: string; children: React.ReactNode }) {
  return <span className={`wb-chip wb-chip--${tone}`} title={title}>{children}</span>;
}

/**
 * One line, about 36px: the name, then the row's kind and scope as chips. Anything that
 * does not fit a chip belongs in the editor, not the row.
 */
export function WorkbenchRow({
  name,
  chips,
  selected,
  muted = false,
  title,
  onClick,
}: {
  name: React.ReactNode;
  chips?: React.ReactNode;
  selected: boolean;
  /** Disabled items read dimmer, so the armed ones stand out. */
  muted?: boolean;
  /** The row's longer description, for the tooltip. */
  title?: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className={'wb-row' + (selected ? ' is-selected' : '') + (muted ? ' is-muted' : '')}
      aria-current={selected ? 'true' : undefined}
      title={title}
      onClick={onClick}
    >
      <span className="wb-row-name">{name}</span>
      {chips ? <span className="wb-row-chips">{chips}</span> : null}
    </button>
  );
}

/** A filter that matched nothing, inside the list. */
export function WorkbenchNoMatch({ query, noun }: { query: string; noun: string }) {
  return <p className="wb-no-match">No {noun} match “{query.trim()}”.</p>;
}

/**
 * The editor: a head (what it is, its name, its state chips), a body that scrolls on its
 * own, and the action bar. The fields live in a `<form id={formId}>` inside the body,
 * and the bar's Save submits it by id, so Enter in a field still saves and the body
 * can also hold things that are not part of this form (the test values).
 */
export function WorkbenchEditor({
  eyebrow,
  title,
  chips,
  headActions,
  children,
  bar,
}: {
  eyebrow: string;
  title: React.ReactNode;
  chips?: React.ReactNode;
  headActions?: React.ReactNode;
  children: React.ReactNode;
  bar: React.ReactNode;
}) {
  return (
    <div className="wb-editor">
      <header className="wb-editor-head">
        <div className="wb-editor-titles">
          <div className="settings-eyebrow">{eyebrow}</div>
          <h2 className="wb-editor-title">{title}</h2>
        </div>
        {chips ? <div className="wb-editor-chips">{chips}</div> : null}
        {headActions ? <div className="wb-editor-head-actions">{headActions}</div> : null}
      </header>
      <div className="wb-editor-body">{children}</div>
      {bar}
    </div>
  );
}

/**
 * The bottom bar: Delete alone at the far left, then the unsaved-changes line, Test,
 * Discard and Save. Save is always drawn; `state` (workbench.ts) decides whether it
 * takes a press and what the line says.
 */
export function EditorActionBar({
  formId,
  noun,
  state,
  saving,
  onDelete,
  deleteDisabled = false,
  onTest,
  testing = false,
  testTitle,
  onDiscard,
  extra,
}: {
  /** The `<form>` Save submits. */
  formId: string;
  /** "trigger": the buttons read "Delete trigger", "Save trigger". */
  noun: string;
  state: ActionBarState;
  saving: boolean;
  /** Absent for an item that is not saved yet: there is nothing to delete. */
  onDelete?: () => void;
  deleteDisabled?: boolean;
  /** Absent where a dry run does not exist, or for an unsaved item. */
  onTest?: () => void;
  testing?: boolean;
  testTitle?: string;
  onDiscard: () => void;
  /** A page's own extra control, beside Test (a module's Retry, an asset's Disable). */
  extra?: React.ReactNode;
}) {
  return (
    <div className="wb-actionbar">
      {onDelete ? (
        <button className="modbtn danger wb-delete" type="button" disabled={saving || deleteDisabled} onClick={onDelete}>
          Delete {noun}
        </button>
      ) : null}
      <span className="wb-spacer" />
      <span className={`wb-status wb-status--${state.tone}`} title={state.status}>
        {state.tone === 'dirty' ? <span className="wb-status-dot" aria-hidden="true">●</span> : null}
        {state.status}
      </span>
      {extra}
      {onTest ? (
        <button className="modbtn" type="button" disabled={saving || testing} title={testTitle} onClick={onTest}>
          {testing ? 'Running…' : 'Test (dry run)'}
        </button>
      ) : null}
      <button className="modbtn" type="button" disabled={!state.canDiscard} onClick={onDiscard}>
        Discard
      </button>
      <button className="btn-primary wb-save" type="submit" form={formId} disabled={!state.canSave}>
        {saving ? 'Saving…' : `Save ${noun}`}
      </button>
    </div>
  );
}

/**
 * The detail pane with nothing open: the section's own header (so its explanation is
 * still on the page), one line on what to do next, and the page's last outcome.
 */
export function WorkbenchIdle({
  section,
  hint,
  message,
  error,
  children,
}: {
  section: SettingsRoute;
  hint: React.ReactNode;
  message?: React.ReactNode;
  error?: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    <div className="wb-idle">
      <SettingsHeader section={section} />
      <SettingsStatus message={message} error={error} announce={false} />
      <p className="wb-idle-hint">{hint}</p>
      {children}
    </div>
  );
}

/**
 * An empty list: no list column and no editor pane, one centered state with the one
 * control that ends it. (Two empty states side by side, one pointing at the other, was
 * finding #10 of the 2026-12 UX review.)
 */
export function WorkbenchEmpty({
  section,
  title,
  action,
  children,
  message,
  error,
  top,
}: {
  section: SettingsRoute;
  title: string;
  action: React.ReactNode;
  children: React.ReactNode;
  message?: React.ReactNode;
  error?: React.ReactNode;
  /** Anything that stays above the empty state (Media's list switcher). */
  top?: React.ReactNode;
}) {
  return (
    <div className="wb-empty">
      {top}
      <SettingsHeader section={section} />
      <SettingsStatus message={message} error={error} announce={false} />
      <EmptyState size="pane" title={title} action={action}>{children}</EmptyState>
    </div>
  );
}
