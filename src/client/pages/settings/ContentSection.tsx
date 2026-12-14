import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useConfirm } from '../../ui/confirm';
import type { MediaAsset, MediaFile, MediaKind } from '../../../shared/api';
import { errorMessage } from '../../errors';
import { ListUnavailable, SettingsAnnouncer, SettingsStatus } from './shared';
import { listFace } from './listState';
import {
  createMediaAsset,
  deleteMediaAsset,
  getDiscoveredMedia,
  getMediaAssets,
  updateMediaAsset,
} from '../../services/dashboard';
import { EmptyState } from '../../ui/emptyState';
import { settingsSection } from './sections';
import { useDirtyGuard, useDraft } from '../../ui/dirtyGuard';
import {
  Chip,
  EditorActionBar,
  Workbench,
  WorkbenchEditor,
  WorkbenchEmpty,
  WorkbenchGroup,
  WorkbenchIdle,
  WorkbenchList,
  WorkbenchNoMatch,
  WorkbenchRow,
} from './Workbench';
import { actionBarState, changedFieldCount, groupRows } from './workbenchLogic';
import { useSettingsNav } from './settingsNav';

const DEFAULT_VOLUME = 0.8;

/** Everything that plays media references one of these by id. */
type AssetForm = {
  id: string;
  label: string;
  volume: number;
  enabled: boolean;
  src: string;
  kind: MediaKind;
  /** "Stop after" in seconds, as typed. Blank = play to the end. */
  stopAfter: string;
};

/** What the right-hand pane is showing: nothing, a new asset, or an existing one. */
type Selection =
  | { mode: 'none' }
  | { mode: 'new' }
  | { mode: 'edit'; id: string };

/** The new-asset form. A local asset picks a discovered file; a remote one is a URL. */
type NewForm = { sourceType: 'local' | 'remote'; src: string; label: string; kind: MediaKind };

const EMPTY_NEW: NewForm = { sourceType: 'local', src: '', label: '', kind: 'audio' };

function formFromAsset(asset: MediaAsset): AssetForm {
  return {
    id: asset.id,
    label: asset.label,
    volume: asset.volume,
    enabled: asset.enabled,
    src: asset.src,
    kind: asset.kind,
    stopAfter: asset.maxDurationMs === null ? '' : String(asset.maxDurationMs / 1000),
  };
}

/** Blank clears the limit; anything else must be a positive number of seconds. */
export function parseStopAfter(text: string): number | null | 'invalid' {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const seconds = Number(trimmed);
  if (!Number.isFinite(seconds) || seconds <= 0) return 'invalid';
  return Math.round(seconds * 1000);
}

/** "8s", "1.5s", "2m 30s" for the list tag. */
export function formatPlayLimit(ms: number): string {
  const seconds = Math.round(ms / 100) / 10;
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const rest = Math.round((seconds - minutes * 60) * 10) / 10;
  return rest ? `${minutes}m ${rest}s` : `${minutes}m`;
}

function sortAssets(assets: MediaAsset[]): MediaAsset[] {
  return [...assets].sort((a, b) => a.label.localeCompare(b.label));
}

function volumePercent(volume: number): string {
  return `${Math.round(volume * 100)}%`;
}

/**
 * The New form's file picker's first line. Only a file list that loaded may be called
 * empty: "No files found under public/" off a failed load sent the operator looking
 * for files that are there.
 */
export function newFilePlaceholder(filesLoaded: boolean, count: number): string {
  if (!filesLoaded) return 'File list unavailable';
  return count === 0 ? 'No files found under public/' : 'Select a file…';
}

// --- The Media page's empty state ------------------------------------------------

/**
 * What the empty library says. Assets come first, because every play-media step (and so
 * every pad) points at one.
 */
export function mediaEmptyCopy(): { title: string; body: string } {
  return {
    title: 'No media yet',
    body: 'Start with assets: add the clips and sounds Narya may play, from public/clips and public/sounds or a URL. '
      + `Then make tablet pads from them with New pad in ${settingsSection('automation').label}, `
      + `and point play-media steps at them in ${settingsSection('actions').label}.`,
  };
}

// --- Asset library -----------------------------------------------------------------

function MediaLibrary() {
  const confirm = useConfirm();
  const nav = useSettingsNav();
  const [assets, setAssets] = useState<MediaAsset[]>([]);
  const [discovered, setDiscovered] = useState<MediaFile[]>([]);
  const [configuredSrcs, setConfiguredSrcs] = useState<string[]>([]);
  const [selection, setSelection] = useState<Selection>({ mode: 'none' });
  const { draft: edit, setDraft: setEdit, baseline: editBaseline, resetDraft: resetEdit, dirty: editDirty } = useDraft<AssetForm | null>(null);
  const { draft: newForm, setDraft: setNewForm, baseline: newBaseline, resetDraft: resetNewForm, dirty: newFormDirty } = useDraft<NewForm>(EMPTY_NEW);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // A failed load is not an empty list (listState.ts); the next successful load clears it.
  const [loadFailed, setLoadFailed] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  // Whether `discovered` is a list the server sent. New needs it — its picker is the
  // only way to name a local file — so New waits for it rather than offering an
  // empty picker that reads as "no files".
  const [filesLoaded, setFilesLoaded] = useState(false);
  const [filter, setFilter] = useState('');

  const load = useCallback(async () => {
    const [nextAssets, nextDiscovered] = await Promise.all([getMediaAssets(), getDiscoveredMedia()]);
    setAssets(sortAssets(nextAssets));
    setDiscovered(nextDiscovered.files);
    setConfiguredSrcs(nextDiscovered.configuredSrcs);
    setFilesLoaded(true);
    setLoadFailed(false);
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    // Cleared so a retry that fails the same way still changes the alert, and is
    // announced again rather than leaving the reader with nothing.
    setError(null);
    void load()
      .then(() => { if (!cancelled) setError(null); })
      .catch(caught => {
        if (cancelled) return;
        setLoadFailed(true);
        setError(errorMessage(caught, 'Could not load the media library'));
      })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [load, loadAttempt]);

  const claimed = useMemo(() => new Set(configuredSrcs), [configuredSrcs]);
  const busy = loading || saving;

  // A src the catalog already claims can still be added again (a second asset can
  // wrap the same file at a different volume), so the picker marks rather than hides.
  const pickedFile = discovered.find(file => file.src === newForm.src) ?? null;

  /**
   * Every write goes through here, so every write reports itself the same way: one
   * status line in the pane (the feedback rule in shared.tsx), and a re-read of the
   * rail's counts and dots.
   */
  const run = <T,>(work: Promise<T>, done: string, failed: string): Promise<T> => {
    setSaving(true);
    setMessage(null);
    setError(null);
    return work
      .then(async result => {
        await load();
        setMessage(done);
        nav.refreshRail();
        return result;
      })
      .catch(caught => {
        setError(errorMessage(caught, failed));
        throw caught;
      })
      .finally(() => setSaving(false));
  };

  // The pane shows one form at a time, so only the visible one can hold unsaved work.
  const { discardThen } = useDirtyGuard(
    selection.mode === 'edit' ? editDirty : selection.mode === 'new' ? newFormDirty : false,
    selection.mode === 'new' ? 'the new asset' : `the asset "${editBaseline?.label || 'Asset'}"`,
  );

  const openNew = () => discardThen(() => {
    setSelection({ mode: 'new' });
    resetNewForm(EMPTY_NEW);
    resetEdit(null);
    setMessage(null);
    setError(null);
  });

  const openAsset = (asset: MediaAsset) => discardThen(() => {
    setSelection({ mode: 'edit', id: asset.id });
    resetEdit(formFromAsset(asset));
    setMessage(null);
    setError(null);
  });

  const closePane = () => {
    setSelection({ mode: 'none' });
    resetEdit(null);
    resetNewForm(EMPTY_NEW);
  };

  const handleCreate = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const local = newForm.sourceType === 'local';
    if (local && !pickedFile) return;
    void run(
      createMediaAsset({
        label: (local ? newForm.label.trim() || pickedFile!.label : newForm.label.trim()),
        kind: local ? pickedFile!.kind : newForm.kind,
        sourceType: newForm.sourceType,
        src: local ? pickedFile!.src : newForm.src.trim(),
        volume: DEFAULT_VOLUME,
        enabled: true,
      }),
      'Asset added',
      'Could not add the asset',
    ).then(asset => {
      // Land on the asset just made: it is what the operator wants to tune next, and it
      // is the clearest possible signal that the Add actually did something.
      setSelection({ mode: 'edit', id: asset.id });
      resetEdit(formFromAsset(asset));
      resetNewForm(EMPTY_NEW);
    }).catch(() => undefined);
  };

  const handleSaveEdit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!edit) return;
    const maxDurationMs = parseStopAfter(edit.stopAfter);
    if (maxDurationMs === 'invalid') return;
    void run(
      updateMediaAsset(edit.id, {
        label: edit.label,
        volume: edit.volume,
        maxDurationMs,
        enabled: edit.enabled,
        src: edit.src,
        kind: edit.kind,
      }),
      'Asset saved',
      'Could not save the asset',
    ).then(saved => resetEdit(formFromAsset(saved))).catch(() => undefined);
  };

  // The toggle saves and then reloads the form from the server, which would take an
  // unsaved rename or volume change with it — ask first.
  const handleToggle = (asset: MediaAsset) => discardThen(() => {
    void run(
      updateMediaAsset(asset.id, { enabled: !asset.enabled }),
      asset.enabled ? 'Asset disabled' : 'Asset enabled',
      'Could not update the asset',
    ).then(saved => resetEdit(formFromAsset(saved))).catch(() => undefined);
  });

  // A referenced asset comes back 409; the message tells the operator to disable it.
  const handleDelete = async (asset: MediaAsset) => {
    const ok = await confirm({
      title: `Delete ${asset.label}?`,
      body: 'It leaves the media catalog. The file on disk is not touched.',
      confirmLabel: 'Delete asset',
      tone: 'danger',
    });
    if (!ok) return;
    void run(deleteMediaAsset(asset.id), 'Asset deleted', 'Could not delete the asset')
      .then(closePane)
      .catch(() => undefined);
  };

  const editing = selection.mode === 'edit' ? assets.find(asset => asset.id === selection.id) ?? null : null;
  /** Repair targets for a broken local asset: the files actually on disk. */
  const repairOptions = discovered.filter(file => edit !== null && file.kind === edit.kind);
  const assetFace = listFace({ loading, loadFailed, count: assets.length });

  const groups = useMemo(() => groupRows(assets, {
    groups: [{ key: 'audio', label: 'Sounds' }, { key: 'video', label: 'Clips' }],
    groupOf: asset => asset.kind,
    text: asset => [asset.label, asset.src, asset.kind, asset.sourceType],
    query: filter,
  }), [assets, filter]);

  const newProblem = newForm.sourceType === 'local'
    ? (pickedFile ? null : 'Pick a file to add.')
    : !newForm.src.trim() ? 'Give it a URL.' : !newForm.label.trim() ? 'Give it a label.' : null;
  const editProblem = edit && parseStopAfter(edit.stopAfter) === 'invalid'
    ? 'Stop after must be a number of seconds, or blank to play the whole thing.'
    : null;
  const bar = selection.mode === 'new'
    ? actionBarState({ isNew: true, changes: changedFieldCount(newForm, newBaseline), saving, problem: newProblem, savedNote: message })
    : actionBarState({ isNew: false, changes: changedFieldCount(edit, editBaseline), saving, problem: editProblem, savedNote: message });

  const newButton = (
    <button className="modbtn gold" type="button" disabled={busy || !filesLoaded} onClick={openNew}>+ New</button>
  );

  if (assetFace === 'empty' && selection.mode !== 'new') {
    const copy = mediaEmptyCopy();
    return (
      <>
        <SettingsAnnouncer message={message} error={error} />
        <WorkbenchEmpty
          section="content"
          title={copy.title}
          action={<button className="modbtn gold" type="button" disabled={busy || !filesLoaded} onClick={openNew}>+ New asset</button>}
          message={message}
          error={error}
        >
          {copy.body}
        </WorkbenchEmpty>
      </>
    );
  }

  const list = (
    <WorkbenchList
      title="Media"
      count={assetFace === 'items' ? assets.length : undefined}
      filter={filter}
      onFilter={setFilter}
      filterLabel={assetFace === 'items' ? `Filter ${assets.length} assets` : 'Filter assets'}
      newControl={newButton}
    >
      {assetFace === 'unavailable' ? (
        <ListUnavailable size="compact" title="Media library unavailable" onRetry={() => setLoadAttempt(n => n + 1)} retrying={loading} />
      ) : assetFace === 'loading' ? (
        <EmptyState size="compact" title="Loading the media library…" />
      ) : assetFace === 'empty' ? (
        <EmptyState size="compact" title="No assets yet" />
      ) : groups.length === 0 ? (
        <WorkbenchNoMatch query={filter} noun="assets" />
      ) : groups.map(group => (
        <WorkbenchGroup key={group.key} label={group.label} count={group.items.length}>
          {group.items.map(asset => {
            const selected = selection.mode === 'edit' && selection.id === asset.id;
            return (
              <WorkbenchRow
                key={asset.id}
                selected={selected}
                muted={!asset.enabled}
                title={`${asset.src} · ${asset.sourceType} · ${volumePercent(asset.volume)}`}
                onClick={() => openAsset(asset)}
                name={asset.label}
                chips={<>
                  {selected && editDirty ? <Chip tone="gold">unsaved</Chip> : null}
                  {!asset.available ? <Chip tone="bad">file missing</Chip> : null}
                  {!asset.enabled ? <Chip tone="off">disabled</Chip> : null}
                  {asset.sourceType === 'remote' ? <Chip tone="note">remote</Chip> : null}
                  {asset.maxDurationMs !== null ? <Chip>first {formatPlayLimit(asset.maxDurationMs)}</Chip> : null}
                  <Chip>{volumePercent(asset.volume)}</Chip>
                </>}
              />
            );
          })}
        </WorkbenchGroup>
      ))}
    </WorkbenchList>
  );

  return (
    <>
      <SettingsAnnouncer message={message} error={error} />
      <Workbench list={list}>
        {selection.mode === 'none' || (selection.mode === 'edit' && !edit) ? (
          <WorkbenchIdle
            section="content"
            message={message}
            error={error}
            hint="Pick an asset to rename it, re-point it, or set its volume and how long it plays. New adds a file from public/clips and public/sounds, or a remote URL. Tablet pads are made with New pad in the Triggers settings."
          />
        ) : selection.mode === 'new' ? (
          <WorkbenchEditor
            eyebrow="media asset"
            title={newForm.label.trim() || pickedFile?.label || 'New asset'}
            chips={<Chip tone="gold">new</Chip>}
            headActions={<button className="modbtn" type="button" disabled={saving} onClick={() => discardThen(closePane)}>Close</button>}
            bar={
              <EditorActionBar
                formId="asset-new-form"
                noun="asset"
                state={bar}
                saving={saving}
                onDiscard={() => { setMessage(null); closePane(); }}
              />
            }
          >
            <p className="wb-editor-sub">
              {newForm.sourceType === 'local'
                ? 'The only place raw files from public/clips and public/sounds appear.'
                : 'An http(s) URL hosted elsewhere. Nothing else is accepted.'}
            </p>
            <SettingsStatus error={error} announce={false} />
            <form id="asset-new-form" className="settings-mini-form" onSubmit={handleCreate}>
              <label className="field">
                <span>Source</span>
                <select
                  value={newForm.sourceType}
                  disabled={busy}
                  onChange={event => setNewForm({ ...EMPTY_NEW, sourceType: event.target.value as 'local' | 'remote' })}
                >
                  <option value="local">A file in public/</option>
                  <option value="remote">A remote URL</option>
                </select>
              </label>

              {newForm.sourceType === 'local' ? (
                <label className="field">
                  <span>File</span>
                  <select
                    value={newForm.src}
                    disabled={busy || discovered.length === 0}
                    onChange={event => setNewForm(current => ({ ...current, src: event.target.value, label: '' }))}
                  >
                    <option value="">
                      {newFilePlaceholder(filesLoaded, discovered.length)}
                    </option>
                    {discovered.map(file => (
                      <option key={file.src} value={file.src}>
                        {file.label} ({file.kind}){claimed.has(file.src) ? ' — already in library' : ''}
                      </option>
                    ))}
                  </select>
                </label>
              ) : (
                <>
                  <label className="field">
                    <span>URL</span>
                    <input
                      value={newForm.src}
                      disabled={busy}
                      maxLength={500}
                      placeholder="https://cdn.example/horn.mp3"
                      onChange={event => setNewForm(current => ({ ...current, src: event.target.value }))}
                    />
                  </label>
                  <label className="field">
                    <span>Kind</span>
                    <select
                      value={newForm.kind}
                      disabled={busy}
                      onChange={event => setNewForm(current => ({ ...current, kind: event.target.value as MediaKind }))}
                    >
                      <option value="audio">Audio</option>
                      <option value="video">Video</option>
                    </select>
                  </label>
                </>
              )}

              <label className="field">
                <span>Label</span>
                <input
                  value={newForm.label}
                  disabled={busy || (newForm.sourceType === 'local' && !pickedFile)}
                  maxLength={60}
                  placeholder={newForm.sourceType === 'local'
                    ? (pickedFile ? pickedFile.label : 'Pick a file first')
                    : 'Air horn'}
                  onChange={event => setNewForm(current => ({ ...current, label: event.target.value }))}
                />
              </label>
            </form>
          </WorkbenchEditor>
        ) : edit ? (
          <WorkbenchEditor
            eyebrow={`media asset · ${edit.kind === 'video' ? 'clip' : 'sound'}`}
            title={edit.label.trim() || 'Asset'}
            chips={editing ? <>
              {!editing.available ? <Chip tone="bad">file missing</Chip> : null}
              {!editing.enabled ? <Chip tone="off">disabled</Chip> : null}
              <Chip tone={editing.sourceType === 'remote' ? 'note' : 'plain'}>{editing.sourceType}</Chip>
            </> : null}
            headActions={<button className="modbtn" type="button" disabled={saving} onClick={() => discardThen(closePane)}>Close</button>}
            bar={
              <EditorActionBar
                formId="asset-edit-form"
                noun="asset"
                state={bar}
                saving={saving}
                deleteDisabled={busy}
                onDelete={editing ? () => void handleDelete(editing) : undefined}
                extra={editing ? (
                  <button className="modbtn" type="button" disabled={busy} onClick={() => handleToggle(editing)}>
                    {editing.enabled ? 'Disable' : 'Enable'}
                  </button>
                ) : undefined}
                onDiscard={() => { setMessage(null); setEdit(editBaseline); }}
              />
            }
          >
            <p className="wb-editor-sub">
              {editing && !editing.available
                ? 'This asset’s file is missing. Point it at a file that exists, or disable it.'
                : 'Rename, re-point, or set the volume and how long it plays. The limit also applies to tablet buttons for this file.'}
            </p>
            <SettingsStatus error={error} announce={false} />
            <form id="asset-edit-form" className="settings-mini-form" onSubmit={handleSaveEdit}>
              <label className="command-enabled">
                <input
                  type="checkbox"
                  checked={edit.enabled}
                  disabled={busy}
                  onChange={event => { setMessage(null); setEdit(current => (current ? { ...current, enabled: event.target.checked } : current)); }}
                />
                <span>Enabled</span>
              </label>

              <label className="field">
                <span>Label</span>
                <input
                  value={edit.label}
                  disabled={busy}
                  maxLength={60}
                  onChange={event => { setMessage(null); setEdit(current => (current ? { ...current, label: event.target.value } : current)); }}
                />
              </label>

              <label className="field">
                <span>{editing?.sourceType === 'remote' ? 'URL' : 'File'}</span>
                {editing?.sourceType === 'remote' ? (
                  <input
                    value={edit.src}
                    disabled={busy}
                    maxLength={500}
                    placeholder="https://cdn.example/horn.mp3"
                    onChange={event => { setMessage(null); setEdit(current => (current ? { ...current, src: event.target.value } : current)); }}
                  />
                ) : (
                  <select
                    value={edit.src}
                    disabled={busy}
                    onChange={event => { setMessage(null); setEdit(current => (current ? { ...current, src: event.target.value } : current)); }}
                  >
                    {/* Keep the missing src selected so saving other fields doesn't silently re-point it. */}
                    {!repairOptions.some(file => file.src === edit.src) && (
                      <option value={edit.src}>{edit.src} (missing)</option>
                    )}
                    {repairOptions.map(file => (
                      <option key={file.src} value={file.src}>{file.label}</option>
                    ))}
                  </select>
                )}
              </label>

              <label className="field">
                <span>Volume ({volumePercent(edit.volume)})</span>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={edit.volume}
                  disabled={busy}
                  onChange={event => { setMessage(null); setEdit(current => (current ? { ...current, volume: Number(event.target.value) } : current)); }}
                />
              </label>

              <label className="field">
                <span>Stop after (seconds)</span>
                <input
                  type="number"
                  inputMode="decimal"
                  min={0.1}
                  step={0.1}
                  value={edit.stopAfter}
                  disabled={busy}
                  placeholder="Blank plays the whole thing"
                  onChange={event => { setMessage(null); setEdit(current => (current ? { ...current, stopAfter: event.target.value } : current)); }}
                />
              </label>
            </form>
          </WorkbenchEditor>
        ) : null}
      </Workbench>
    </>
  );
}

/**
 * Settings → Media: the media library, the one list of what Narya may play. The sound and
 * clip button lists that used to sit beside it are gone: a pad is a Manual button trigger
 * now (New pad, in the Triggers settings), playing an asset from here.
 */
export function ContentSection() {
  return <MediaLibrary />;
}
