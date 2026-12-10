import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useConfirm } from '../../ui/confirm';
import type { MediaAsset, MediaFile, MediaKind } from '../../../shared/api';
import { errorMessage } from '../../errors';
import { ListUnavailable, SettingsStatus } from './shared';
import { asSentence, listFace, PICKER_LOADING, type PickerLoad } from './listState';
import {
  createClipButton,
  createMediaAsset,
  createSoundButton,
  deleteClipButton,
  deleteMediaAsset,
  deleteSoundButton,
  getClipButtons,
  getDiscoveredMedia,
  getMediaAssets,
  getMediaFiles,
  getSoundButtons,
  updateClipButton,
  updateMediaAsset,
  updateSoundButton,
} from '../../services/dashboard';
import { EmptyState } from '../../ui/emptyState';
import { useDirtyGuard, useDraft } from '../../ui/dirtyGuard';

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

function MediaLibrary() {
  const confirm = useConfirm();
  const [assets, setAssets] = useState<MediaAsset[]>([]);
  const [discovered, setDiscovered] = useState<MediaFile[]>([]);
  const [configuredSrcs, setConfiguredSrcs] = useState<string[]>([]);
  const [selection, setSelection] = useState<Selection>({ mode: 'none' });
  const { draft: edit, setDraft: setEdit, baseline: editBaseline, resetDraft: resetEdit, dirty: editDirty } = useDraft<AssetForm | null>(null);
  const { draft: newForm, setDraft: setNewForm, resetDraft: resetNewForm, dirty: newFormDirty } = useDraft<NewForm>(EMPTY_NEW);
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
   * `SettingsStatus` line at the top of the editor pane (the feedback rule in shared.tsx).
   * It sits in the same place whatever the pane shows, so a delete that empties the pane
   * still says it worked, and its live region is the same node before and after.
   */
  const run = <T,>(work: Promise<T>, done: string, failed: string): Promise<T> => {
    setSaving(true);
    setMessage(null);
    setError(null);
    return work
      .then(async result => {
        await load();
        setMessage(done);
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
    if (maxDurationMs === 'invalid') {
      setMessage(null);
      setError('Stop after must be a number of seconds, or blank to play the whole thing.');
      return;
    }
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
      .then(() => {
        setSelection({ mode: 'none' });
        resetEdit(null);
      })
      .catch(() => undefined);
  };

  const editing = selection.mode === 'edit' ? assets.find(asset => asset.id === selection.id) ?? null : null;
  /** Repair targets for a broken local asset: the files actually on disk. */
  const repairOptions = discovered.filter(file => edit !== null && file.kind === edit.kind);
  const assetFace = listFace({ loading, loadFailed, count: assets.length });

  return (
    <div className="set-group">
      <div className="set-group-label">Media library</div>

      <div className="settings-split">
        <div className="settings-split-list">
          <div className="split-list-head">
            <div>
              <div className="set-label">Assets</div>
              <div className="set-sub">
                Rewards, alerts, Actions, commands, and the tablet play these by name — nothing plays
                a file straight off disk.
              </div>
            </div>
            <button className="modbtn gold" type="button" disabled={busy || !filesLoaded} onClick={openNew}>New</button>
          </div>

          <div className="settings-mini-list">
            {assetFace === 'unavailable' ? (
              <ListUnavailable size="compact" title="Media library unavailable" onRetry={() => setLoadAttempt(n => n + 1)} retrying={loading} />
            ) : assetFace === 'loading' ? (
              <EmptyState size="compact" title="Loading the media library…" />
            ) : assetFace === 'empty' ? (
              <EmptyState size="compact" title="No media yet">Add a clip or sound with New.</EmptyState>
            ) : assets.map(asset => (
              <button
                type="button"
                className={'settings-item-row' + (selection.mode === 'edit' && selection.id === asset.id ? ' is-selected' : '')}
                key={asset.id}
                aria-current={selection.mode === 'edit' && selection.id === asset.id ? 'true' : undefined}
                onClick={() => openAsset(asset)}
              >
                <div className="settings-item-main">
                  <b>{asset.label}</b>
                  <span>{asset.src}</span>
                  <div className="media-asset-tags">
                    <span className="media-asset-tag">{asset.kind}</span>
                    <span className="media-asset-tag">{asset.sourceType}</span>
                    <span className="media-asset-tag">{volumePercent(asset.volume)}</span>
                    {asset.maxDurationMs !== null && (
                      <span className="media-asset-tag">first {formatPlayLimit(asset.maxDurationMs)}</span>
                    )}
                    {!asset.enabled && <span className="media-asset-tag media-asset-tag--off">disabled</span>}
                    {!asset.available && (
                      <span className="media-asset-tag media-asset-tag--broken">file missing</span>
                    )}
                  </div>
                </div>
              </button>
            ))}
          </div>
        </div>

        <div className="settings-split-detail">
          {selection.mode === 'none' ? (
            <EmptyState size="pane" title="Nothing selected">
              Pick an asset to rename it, re-point it, or set its volume and how long it plays. New adds a file
              from public/clips and public/sounds, or a remote URL.
            </EmptyState>
          ) : selection.mode === 'new' ? (
            <div className="command-editor-head">
              <div>
                <div className="set-label">New asset</div>
                <div className="set-sub">
                  {newForm.sourceType === 'local'
                    ? 'The only place raw files from public/clips and public/sounds appear.'
                    : 'An http(s) URL hosted elsewhere. Nothing else is accepted.'}
                </div>
              </div>
              <button className="modbtn" type="button" disabled={saving} onClick={() => setSelection({ mode: 'none' })}>
                Cancel
              </button>
            </div>
          ) : !edit ? null : (
            <div className="command-editor-head">
              <div>
                <div className="set-label">{edit.label || 'Asset'}</div>
                <div className="set-sub">
                  {editing && !editing.available
                    ? 'This asset’s file is missing. Point it at a file that exists, or disable it.'
                    : 'Rename, re-point, or set the volume and how long it plays. The limit also applies to tablet buttons for this file.'}
                </div>
              </div>
              <div className="command-row-actions">
                {editing && (
                  <button className="modbtn" type="button" disabled={busy} onClick={() => handleToggle(editing)}>
                    {editing.enabled ? 'Disable' : 'Enable'}
                  </button>
                )}
                {editing && (
                  <button className="modbtn danger" type="button" disabled={busy} onClick={() => handleDelete(editing)}>
                    Delete
                  </button>
                )}
              </div>
            </div>
          )}

          <SettingsStatus message={message} error={error} />

          {selection.mode === 'new' ? (
            <form className="settings-mini-form" onSubmit={handleCreate}>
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

              <div className="command-settings-actions">
                <button
                  className="modbtn gold"
                  type="submit"
                  disabled={busy || (newForm.sourceType === 'local'
                    ? !pickedFile
                    : !newForm.label.trim() || !newForm.src.trim())}
                >
                  {saving ? 'Adding...' : 'Add to library'}
                </button>
              </div>
            </form>
          ) : selection.mode === 'edit' && edit ? (
            <form className="settings-mini-form" onSubmit={handleSaveEdit}>
              <label className="command-enabled">
                <input
                  type="checkbox"
                  checked={edit.enabled}
                  disabled={busy}
                  onChange={event => setEdit(current => (current ? { ...current, enabled: event.target.checked } : current))}
                />
                <span>Enabled</span>
              </label>

              <label className="field">
                <span>Label</span>
                <input
                  value={edit.label}
                  disabled={busy}
                  maxLength={60}
                  onChange={event => setEdit(current => (current ? { ...current, label: event.target.value } : current))}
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
                    onChange={event => setEdit(current => (current ? { ...current, src: event.target.value } : current))}
                  />
                ) : (
                  <select
                    value={edit.src}
                    disabled={busy}
                    onChange={event => setEdit(current => (current ? { ...current, src: event.target.value } : current))}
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
                  onChange={event => setEdit(current => (current ? { ...current, volume: Number(event.target.value) } : current))}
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
                  onChange={event => setEdit(current => (current ? { ...current, stopAfter: event.target.value } : current))}
                />
              </label>

              <div className="command-settings-actions">
                <button className="modbtn gold" type="submit" disabled={busy}>
                  {saving ? 'Saving...' : 'Save asset'}
                </button>
              </div>
            </form>
          ) : null}
        </div>
      </div>
    </div>
  );
}

/** Sound and clip buttons share this shape, so one manager drives both. */
type MediaButtonItem = { id: string; label: string; filename: string };
type MediaButtonInput = { label: string; filename: string };

type MediaButtonApi = {
  list: () => Promise<MediaButtonItem[]>;
  create: (body: MediaButtonInput) => Promise<MediaButtonItem>;
  update: (id: string, body: MediaButtonInput) => Promise<MediaButtonItem>;
  remove: (id: string) => Promise<void>;
};

type ManagerCopy = {
  noun: string;           // "sound" — used in messages
  heading: string;        // "Sound buttons"
  sub: string;            // helper text under the heading
  labelPlaceholder: string;
  filePlaceholder: string;
  /** Sounds allow a custom path or URL (the server permits http(s):// and
   *  unscanned paths); clips are catalog-only. */
  allowCustomPath: boolean;
};

type Form = { id: string | null; label: string; filename: string };
const EMPTY_FORM: Form = { id: null, label: '', filename: '' };

/** Sentinel select value that reveals the free-text path/URL field. */
const CUSTOM_VALUE = '__custom__';

function sortItems(items: MediaButtonItem[]): MediaButtonItem[] {
  return [...items].sort((a, b) => a.label.localeCompare(b.label));
}

function formFrom(item: MediaButtonItem): Form {
  return { id: item.id, label: item.label, filename: item.filename };
}

/**
 * Where a button's saved file stands against the file list. Only a list that loaded can
 * call a file off-catalog: a failed or pending load used to mark every saved clip
 * "(missing)", switch every saved sound to its custom-path field, and disable the
 * picker for clips.
 */
export function fileBinding(filename: string, files: readonly MediaFile[], load: PickerLoad): 'none' | 'catalog' | 'off-catalog' | 'unknown' {
  if (!filename) return 'none';
  if (files.some(file => file.src === filename)) return 'catalog';
  return load.status === 'loaded' ? 'off-catalog' : 'unknown';
}

function MediaButtonManager({
  api,
  copy,
  mediaFiles,
  filesLoad,
  onRetryFiles,
}: {
  api: MediaButtonApi;
  copy: ManagerCopy;
  mediaFiles: MediaFile[];
  filesLoad: PickerLoad;
  onRetryFiles: () => void;
}) {
  const confirm = useConfirm();
  const [items, setItems] = useState<MediaButtonItem[]>([]);
  const { draft: form, setDraft: setForm, baseline: formBaseline, resetDraft: resetForm, dirty: formDirty } = useDraft<Form | null>(null);
  // True once the operator picks "Custom…" so the text field shows even before
  // they type anything. Editing an existing off-catalog value shows it anyway.
  const [customMode, setCustomMode] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // A failed load is not an empty list (listState.ts); the next successful load clears it.
  const [loadFailed, setLoadFailed] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    // Cleared so a retry that fails the same way still changes the alert, and is
    // announced again rather than leaving the reader with nothing.
    setError(null);
    void api.list()
      .then(next => {
        if (!cancelled) {
          setItems(sortItems(next));
          setLoadFailed(false);
          setError(null);
        }
      })
      .catch(caught => {
        if (cancelled) return;
        setLoadFailed(true);
        setError(errorMessage(caught, `Could not load ${copy.noun}s`));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => { cancelled = true; };
  }, [api, copy.noun, loadAttempt]);

  const noun = `${copy.noun.charAt(0).toUpperCase()}${copy.noun.slice(1)}`;

  const { discardThen } = useDirtyGuard(
    formDirty,
    formBaseline?.id ? `the ${copy.noun} button "${formBaseline.label || copy.noun}"` : `the new ${copy.noun} button`,
  );

  const loadForm = (next: Form | null) => {
    resetForm(next);
    setCustomMode(false);
    setMessage(null);
    setError(null);
  };

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!form) return;
    setSaving(true);
    setMessage(null);
    setError(null);
    const payload = { label: form.label, filename: form.filename };
    const request = form.id ? api.update(form.id, payload) : api.create(payload);

    void request
      .then(saved => {
        setItems(current => sortItems([...current.filter(item => item.id !== saved.id), saved]));
        // Stay on what was just saved — including a brand-new one, so the next Save
        // edits it rather than silently adding a second copy.
        resetForm(formFrom(saved));
        setCustomMode(false);
        setMessage(`${noun} saved`);
      })
      .catch(caught => {
        setError(errorMessage(caught, `Could not save ${copy.noun}`));
      })
      .finally(() => setSaving(false));
  };

  const handleDelete = async (id: string) => {
    const item = items.find(entry => entry.id === id);
    if (!item) return;
    const ok = await confirm({
      title: `Delete ${item.label}?`,
      body: `The ${copy.noun} is removed. The file on disk is not touched.`,
      confirmLabel: `Delete ${copy.noun}`,
      tone: 'danger',
    });
    if (!ok) return;
    setSaving(true);
    setMessage(null);
    setError(null);
    void api.remove(id)
      .then(() => {
        setItems(current => current.filter(entry => entry.id !== id));
        loadForm(null);
        // After loadForm, which clears the line: the pane is empty now, and this is
        // what says the delete went through.
        setMessage(`${noun} deleted`);
      })
      .catch(caught => {
        setError(errorMessage(caught, `Could not delete ${copy.noun}`));
      })
      .finally(() => setSaving(false));
  };

  const binding = form !== null ? fileBinding(form.filename, mediaFiles, filesLoad) : 'none';
  // Off-catalog values (a custom URL, or a file deleted from public/) still need
  // to show. Sounds reveal the text field; clips just flag the value as missing.
  const offCatalog = binding === 'off-catalog';
  const showCustomInput = copy.allowCustomPath && (customMode || offCatalog);
  const selectValue = showCustomInput ? CUSTOM_VALUE : form?.filename ?? '';

  const onSelectFile = (value: string) => {
    if (value === CUSTOM_VALUE) {
      setCustomMode(true);
      return;
    }
    setCustomMode(false);
    setForm(current => (current ? { ...current, filename: value } : current));
  };

  const itemFace = listFace({ loading, loadFailed, count: items.length });

  return (
    <div className="set-group">
      <div className="set-group-label">{copy.heading}</div>

      <div className="settings-split">
        <div className="settings-split-list">
          <div className="split-list-head">
            <div className="set-sub">{copy.sub}</div>
            <button className="modbtn gold" type="button" disabled={saving} onClick={() => discardThen(() => loadForm(EMPTY_FORM))}>
              New
            </button>
          </div>

          <div className="settings-mini-list">
            {itemFace === 'unavailable' ? (
              <ListUnavailable size="compact" title={`${noun} buttons unavailable`} onRetry={() => setLoadAttempt(n => n + 1)} retrying={loading} />
            ) : itemFace === 'loading' ? (
              <EmptyState size="compact" title={`Loading ${copy.noun} buttons…`} />
            ) : itemFace === 'empty' ? (
              <EmptyState size="compact" title={`No ${copy.noun} buttons yet`}>Add one with New.</EmptyState>
            ) : items.map(item => (
              <button
                type="button"
                className={'settings-item-row' + (form?.id === item.id ? ' is-selected' : '')}
                key={item.id}
                aria-current={form?.id === item.id ? 'true' : undefined}
                onClick={() => discardThen(() => loadForm(formFrom(item)))}
              >
                <div className="settings-item-main">
                  <b>{item.label}</b>
                  <span>{item.filename}</span>
                </div>
              </button>
            ))}
          </div>
        </div>

        <div className="settings-split-detail">
          {!form ? (
            <EmptyState size="pane" title="Nothing selected">
              Pick a {copy.noun} button to rename it or re-point it, or hit New to add one.
            </EmptyState>
          ) : (
            <div className="command-editor-head">
              <div>
                <div className="set-label">{form.id ? (form.label || noun) : `New ${copy.noun} button`}</div>
                <div className="set-sub">{copy.sub}</div>
              </div>
              <div className="command-row-actions">
                {form.id && (
                  <button className="modbtn danger" type="button" disabled={saving} onClick={() => handleDelete(form.id!)}>
                    Delete
                  </button>
                )}
                <button className="modbtn" type="button" disabled={saving} onClick={() => discardThen(() => loadForm(null))}>
                  Close
                </button>
              </div>
            </div>
          )}

          {/* One status node in one slot whatever the pane shows, so a delete that
              empties the pane still reports, through the same live region. */}
          <SettingsStatus message={message} error={error} />

          {form ? (
            <form className="settings-mini-form" onSubmit={handleSubmit}>
              <label className="field">
                <span>Label</span>
                <input
                  value={form.label}
                  disabled={loading || saving}
                  maxLength={60}
                  placeholder={copy.labelPlaceholder}
                  onChange={event => setForm(current => (current ? { ...current, label: event.target.value } : current))}
                />
              </label>
              <label className="field">
                <span>File</span>
                <select
                  value={selectValue}
                  disabled={loading || saving || (filesLoad.status === 'loaded' && mediaFiles.length === 0 && !copy.allowCustomPath && !offCatalog)}
                  onChange={event => onSelectFile(event.target.value)}
                >
                  <option value="">Select a file…</option>
                  {/* The file list is not known: keep the saved file selected, unjudged. */}
                  {binding === 'unknown' && <option value={form.filename}>{form.filename}</option>}
                  {/* Keep a deleted/off-catalog binding visible for catalog-only managers. */}
                  {!copy.allowCustomPath && offCatalog && (
                    <option value={form.filename}>{form.filename} (missing)</option>
                  )}
                  {mediaFiles.map(file => (
                    <option key={file.src} value={file.src}>{file.label}</option>
                  ))}
                  {copy.allowCustomPath && <option value={CUSTOM_VALUE}>Custom path or URL…</option>}
                </select>
                {filesLoad.status === 'failed' && (
                  <small className="error">
                    {asSentence(filesLoad.error)} The saved file is kept.{' '}
                    <button type="button" className="stale-notice-retry" onClick={onRetryFiles}>Retry</button>
                  </small>
                )}
              </label>
              {showCustomInput && (
                <label className="field">
                  <span>Custom path or URL</span>
                  <input
                    value={form.filename}
                    disabled={loading || saving}
                    maxLength={240}
                    placeholder={copy.filePlaceholder}
                    onChange={event => setForm(current => (current ? { ...current, filename: event.target.value } : current))}
                  />
                </label>
              )}
              <div className="command-settings-actions">
                <button className="modbtn gold" type="submit" disabled={loading || saving}>
                  {saving ? 'Saving...' : `Save ${copy.noun}`}
                </button>
              </div>
            </form>
          ) : null}
        </div>
      </div>
    </div>
  );
}

const SOUND_API: MediaButtonApi = {
  list: getSoundButtons,
  create: createSoundButton,
  update: updateSoundButton,
  remove: deleteSoundButton,
};

const CLIP_API: MediaButtonApi = {
  list: getClipButtons,
  create: createClipButton,
  update: updateClipButton,
  remove: deleteClipButton,
};

export function ContentSection() {
  const [mediaFiles, setMediaFiles] = useState<MediaFile[]>([]);
  // `[]` cannot say whether there are no files or the list failed (fileBinding).
  const [filesLoad, setFilesLoad] = useState<PickerLoad>(PICKER_LOADING);
  const [filesAttempt, setFilesAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setFilesLoad(PICKER_LOADING);
    void getMediaFiles()
      .then(next => {
        if (cancelled) return;
        setMediaFiles(next);
        setFilesLoad({ status: 'loaded' });
      })
      .catch(caught => {
        if (!cancelled) setFilesLoad({ status: 'failed', error: errorMessage(caught, 'Could not load the media files') });
      });
    return () => { cancelled = true; };
  }, [filesAttempt]);
  const retryFiles = useCallback(() => setFilesAttempt(n => n + 1), []);

  const byKind = (kind: MediaKind) => mediaFiles.filter(file => file.kind === kind);
  const soundFiles = useMemo(() => byKind('audio'), [mediaFiles]);
  const clipFiles = useMemo(() => byKind('video'), [mediaFiles]);

  return (
    <>
      <MediaLibrary />

      {/* Legacy: these still store a raw src rather than an asset id. They move to
          asset ids when the tablet migrates to Actions. */}
      <MediaButtonManager
        api={SOUND_API}
        mediaFiles={soundFiles}
        filesLoad={filesLoad}
        onRetryFiles={retryFiles}
        copy={{
          noun: 'sound',
          heading: 'Sound buttons',
          sub: 'Buttons available on the tablet and in bot command sound actions.',
          labelPlaceholder: 'Quack 1',
          filePlaceholder: '/sounds/quacks/duck-quack.mp3',
          allowCustomPath: true,
        }}
      />

      <MediaButtonManager
        api={CLIP_API}
        mediaFiles={clipFiles}
        filesLoad={filesLoad}
        onRetryFiles={retryFiles}
        copy={{
          noun: 'clip',
          heading: 'Clip buttons',
          sub: 'Video clips on the tablet Media panel. Tapping one plays it on the stream overlay.',
          labelPlaceholder: 'Dinosaur',
          filePlaceholder: '/clips/dinosaur.mp4',
          allowCustomPath: false,
        }}
      />
    </>
  );
}
