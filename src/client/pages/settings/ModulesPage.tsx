import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useConfirm } from '../../ui/confirm';
import type {
  CategoryModule,
  CategoryModuleInput,
  CategoryModulesResponse,
  CategoryModuleStatus,
  ViewerRewardCategory,
} from '../../../shared/api';
import {
  createCategoryModule,
  deleteCategoryModule,
  getCategoryModules,
  getViewerRewards,
  reconcileCategoryModules,
  updateCategoryModule,
} from '../../services/dashboard';
import { useSocket } from '../../realtime';
import { GamePicker } from './GamePicker';
import { ListUnavailable, SettingsAnnouncer, SettingsStatus } from './shared';
import { asSentence, listFace, PICKER_LOADING, type PickerLoad } from './listState';
import { moduleDraftDirty } from './moduleDraft';
import { useDirtyGuard, useDraft } from '../../ui/dirtyGuard';
import { errorMessage } from '../../errors';
import { EmptyState } from '../../ui/emptyState';
import { SettingsLink } from '../../ui/settingsLink';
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

const EMPTY_RESPONSE: CategoryModulesResponse = {
  modules: [],
  activeModuleId: null,
  activeGameId: null,
  activeGameName: null,
  lastSignalSource: null,
  lookupError: null,
  lastReconciledAt: null,
};

const EMPTY_DRAFT: CategoryModuleInput = { name: '', enabled: true, games: [], rewardGroupIds: [] };

const STATUS_HINTS: Record<CategoryModuleStatus, string> = {
  idle: 'Not the active module. Its reward groups are off and its module-scoped triggers are disarmed.',
  active: 'The live Twitch category belongs to this module. Its reward groups are on.',
  degraded: 'The last reconciliation did not complete. The module kept its previous state — retry to re-apply it.',
};

function moduleToInput(module: CategoryModule): CategoryModuleInput {
  return {
    name: module.name,
    enabled: module.enabled,
    games: module.games,
    rewardGroupIds: module.rewardGroups.map(group => group.id),
  };
}

function StatusBadge({ module, active }: { module: CategoryModule; active: boolean }) {
  return (
    <div className="media-asset-tags">
      <span className={`module-status module-status--${module.status}`}>{module.status}</span>
      {active && <span className="module-status module-status--live">live now</span>}
      {!module.enabled && <span className="media-asset-tag media-asset-tag--off">disabled</span>}
    </div>
  );
}

export function ModulesSettingsPage() {
  const confirm = useConfirm();
  const nav = useSettingsNav();
  const [state, setState] = useState<CategoryModulesResponse>(EMPTY_RESPONSE);
  const [rewardGroups, setRewardGroups] = useState<ViewerRewardCategory[]>([]);
  const [groupsLoad, setGroupsLoad] = useState<PickerLoad>(PICKER_LOADING);
  const [groupsAttempt, setGroupsAttempt] = useState(0);
  const { draft, setDraft, baseline, resetDraft } = useDraft<CategoryModuleInput | null>(null);
  // Not useDraft's own `dirty`: games and reward groups are sets, and the editor appends
  // to them, so re-ticking a group must not read as an edit (moduleDraft.ts).
  const dirty = moduleDraftDirty(draft, baseline);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [reconciling, setReconciling] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // A failed load is not "no modules yet" (listState.ts). Any later successful load —
  // after a save, a delete, a Retry — clears it.
  const [loadFailed, setLoadFailed] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  // Whether `state` came from the server (a load or a push) rather than EMPTY_RESPONSE.
  // Until it has, the Live state block has nothing to report: "No module active" off a
  // failed load is a claim about live rewards that nobody read.
  const [stateKnown, setStateKnown] = useState(false);

  const load = useCallback(async () => {
    setState(await getCategoryModules());
    setStateKnown(true);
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
        setError(errorMessage(caught, 'Could not load category modules'));
      })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [load, loadAttempt]);

  // Reward groups come from the Viewer rewards categories; without Twitch they are
  // unavailable and the module can still be edited — its saved groups ride along in
  // the draft untouched. A failure must say so rather than read as "no reward groups",
  // which would send the operator off to create groups that already exist.
  useEffect(() => {
    let cancelled = false;
    setGroupsLoad(PICKER_LOADING);
    void getViewerRewards()
      .then(response => {
        if (cancelled) return;
        setRewardGroups(response.categories);
        setGroupsLoad({ status: 'loaded' });
      })
      .catch(caught => {
        if (!cancelled) setGroupsLoad({ status: 'failed', error: errorMessage(caught, 'Could not load reward groups') });
      });
    return () => { cancelled = true; };
  }, [groupsAttempt]);

  // Status changes when the category flips mid-stream, so take the push rather than
  // leaving a stale `idle` on screen.
  useSocket<CategoryModulesResponse>('category-modules:updated', useCallback((payload) => {
    setState(payload);
    setStateKnown(true);
  }, []));

  const busy = loading || saving || reconciling;
  const moduleFace = listFace({ loading, loadFailed, count: state.modules.length });
  const activeModule = state.modules.find(module => module.id === state.activeModuleId) ?? null;
  const degraded = state.modules.filter(module => module.status === 'degraded');
  // Delete and Retry act on the saved module, so they only exist while one is open.
  const editingModule = editingId ? state.modules.find(module => module.id === editingId) ?? null : null;

  /** Categories owned by some OTHER module — what the server would 409 on. */
  const claimedElsewhere = useMemo(() => {
    const owners = new Map<string, string>();
    for (const module of state.modules) {
      if (module.id === editingId) continue;
      for (const game of module.games) owners.set(game.id, module.name);
    }
    return owners;
  }, [state.modules, editingId]);

  /** Groups already claimed by another module — flagged with a warning badge, but
   *  the checkbox stays enabled: unlike games, the server does not reject a shared group. */
  const groupOwners = useMemo(() => {
    const owners = new Map<string, string>();
    for (const module of state.modules) {
      if (module.id === editingId) continue;
      for (const group of module.rewardGroups) owners.set(group.id, module.name);
    }
    return owners;
  }, [state.modules, editingId]);

  const { discardThen } = useDirtyGuard(
    dirty,
    editingId ? `the module "${baseline?.name || 'Untitled module'}"` : 'the new module',
  );

  const startCreate = () => discardThen(() => {
    setEditingId(null);
    resetDraft({ ...EMPTY_DRAFT });
    setMessage(null);
    setError(null);
  });

  const startEdit = (module: CategoryModule) => discardThen(() => {
    setEditingId(module.id);
    resetDraft(moduleToInput(module));
    setMessage(null);
    setError(null);
  });

  const closeEditor = () => {
    setEditingId(null);
    resetDraft(null);
  };

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!draft || !draft.name.trim()) return;
    setSaving(true);
    setMessage(null);
    setError(null);

    const request = editingId ? updateCategoryModule(editingId, draft) : createCategoryModule(draft);
    void request
      .then(async saved => {
        await load();
        // Stay on the saved module: the editor is the right pane now, and after a create
        // a second Save would otherwise make a duplicate rather than update this one.
        setEditingId(saved.id);
        resetDraft(moduleToInput(saved));
        setMessage('Module saved');
        nav.refreshRail();
      })
      // A 409 arrives as a plain sentence from the server ("X is already claimed by
      // another category module."), so show it as-is.
      .catch(caught => setError(errorMessage(caught, 'Could not save the module')))
      .finally(() => setSaving(false));
  };

  const handleDelete = async (module: CategoryModule) => {
    // The server refuses to delete a module a trigger still scopes to and names the
    // trigger, so this only has to cover the unreferenced case.
    const ok = await confirm({
      title: `Delete "${module.name}"?`,
      body: 'The module and its category and reward-group assignments are removed. This cannot be undone.',
      confirmLabel: 'Delete module',
      tone: 'danger',
    });
    if (!ok) return;
    setSaving(true);
    setMessage(null);
    setError(null);
    void deleteCategoryModule(module.id)
      .then(() => load())
      .then(() => {
        if (editingId === module.id) closeEditor();
        setMessage('Module deleted');
        nav.refreshRail();
      })
      .catch(caught => setError(errorMessage(caught, 'Could not delete the module')))
      .finally(() => setSaving(false));
  };

  const handleReconcile = () => {
    setReconciling(true);
    setMessage(null);
    setError(null);
    void reconcileCategoryModules()
      .then(next => {
        setState(next);
        setStateKnown(true);
        const stillDegraded = next.modules.some(module => module.status === 'degraded');
        setMessage(stillDegraded ? 'Reconciled, but a module is still degraded.' : 'Reconciled with Twitch.');
      })
      .catch(caught => setError(errorMessage(caught, 'Could not reconcile with Twitch')))
      .finally(() => setReconciling(false));
  };

  const toggleGroup = (groupId: string) => {
    setMessage(null);
    setDraft(current => {
      if (!current) return current;
      const has = current.rewardGroupIds.includes(groupId);
      return {
        ...current,
        rewardGroupIds: has
          ? current.rewardGroupIds.filter(id => id !== groupId)
          : [...current.rewardGroupIds, groupId],
      };
    });
  };

  const [filter, setFilter] = useState('');
  const editDraft = (change: (current: CategoryModuleInput) => CategoryModuleInput) => {
    setMessage(null);
    setDraft(current => (current ? change(current) : current));
  };
  // Modules have no kinds; group them by what each is doing right now, so a degraded
  // one is at the top where it gets seen.
  const groups = useMemo(() => groupRows(state.modules, {
    groups: [
      { key: 'degraded', label: 'Degraded' },
      { key: 'active', label: 'Active' },
      { key: 'idle', label: 'Idle' },
    ],
    groupOf: module => module.status,
    text: module => [module.name, module.status, ...module.games.map(game => game.name), ...module.rewardGroups.map(group => group.name)],
    query: filter,
  }), [state.modules, filter]);

  const problem = draft && !draft.name.trim() ? 'Give the module a name.' : null;
  const bar = actionBarState({
    isNew: editingId === null,
    // Games and reward groups are sets (moduleDraftDirty): re-ticking one is no change.
    changes: dirty ? Math.max(1, changedFieldCount(draft, baseline)) : 0,
    saving,
    problem,
    savedNote: message,
  });

  const newButton = (
    <button className="modbtn gold" type="button" disabled={busy} onClick={startCreate}>+ New</button>
  );

  // What is live now, in one block above the list: the active module and the category,
  // a Reconcile, and either failure Narya knows about.
  const liveState = (
    <div className="module-live module-live--compact">
      <div className="module-live-text">
        {stateKnown ? (
          <>
            <div className="set-label">{activeModule ? `Live: ${activeModule.name}` : 'No module active'}</div>
            <div className="set-sub">
              {state.activeGameName ? `Streaming ${state.activeGameName}.` : 'No Twitch category established.'}{' '}
              {activeModule ? 'Its reward groups are on.' : 'Only global triggers are armed.'}
              {state.lastReconciledAt && ` Reconciled ${new Date(state.lastReconciledAt).toLocaleTimeString()}`}
              {state.lastSignalSource && ` (${state.lastSignalSource}).`}
            </div>
          </>
        ) : (
          <>
            <div className="set-label">{loading && !loadFailed ? 'Reading live state…' : 'Live state unknown'}</div>
            <div className="set-sub">
              {loading && !loadFailed
                ? 'Asking Narya which module is active.'
                : 'Narya could not read the modules, so it cannot say which is active. Nothing was changed.'}
            </div>
          </>
        )}
      </div>
      <button className="modbtn" type="button" disabled={busy} onClick={handleReconcile}>
        {reconciling ? 'Reconciling…' : 'Reconcile now'}
      </button>
      {/* Both lines stay mounted with nothing to say, so their live regions exist before
          the text arrives (SettingsAnnouncer). */}
      <SettingsStatus
        error={state.lookupError ? <>
          Could not establish the live Twitch category, so no reward state was changed:{' '}
          {state.lookupError} Modules stay as they were until a Reconcile succeeds.
        </> : null}
      />
      <SettingsStatus
        error={degraded.length > 0 ? <>
          {degraded.length} module{degraded.length === 1 ? '' : 's'} degraded. Twitch did not fully accept the
          last reward change — retry to re-apply it.
        </> : null}
      />
    </div>
  );

  if (moduleFace === 'empty' && !draft) {
    return (
      <>
        <SettingsAnnouncer message={message} error={error} />
        <WorkbenchEmpty section="modules" title="No category modules yet" action={newButton} message={message} error={error}>
          A module owns Twitch categories and the reward groups that go with them, and switches them when
          you change game. New makes one.
        </WorkbenchEmpty>
      </>
    );
  }

  const list = (
    <WorkbenchList
      title="Modules"
      count={moduleFace === 'items' ? state.modules.length : undefined}
      filter={filter}
      onFilter={setFilter}
      filterLabel={moduleFace === 'items' ? `Filter ${state.modules.length} modules` : 'Filter modules'}
      newControl={newButton}
      top={liveState}
    >
      {moduleFace === 'loading' ? (
        <EmptyState size="compact" title="Loading modules…" />
      ) : moduleFace === 'unavailable' ? (
        <ListUnavailable size="compact" title="Modules unavailable" onRetry={() => setLoadAttempt(n => n + 1)} retrying={loading} />
      ) : groups.length === 0 ? (
        <WorkbenchNoMatch query={filter} noun="modules" />
      ) : groups.map(group => (
        <WorkbenchGroup key={group.key} label={group.label} count={group.items.length}>
          {group.items.map(module => {
            const selected = editingId === module.id;
            return (
              <WorkbenchRow
                key={module.id}
                selected={selected}
                muted={!module.enabled}
                title={`${module.games.length > 0 ? module.games.map(game => game.name).join(', ') : 'no categories claimed'} · ${
                  module.rewardGroups.length > 0 ? `owns ${module.rewardGroups.map(g => g.name).join(', ')}` : 'owns no reward groups'
                }. ${STATUS_HINTS[module.status]}`}
                onClick={() => startEdit(module)}
                name={module.name}
                chips={<>
                  {selected && dirty ? <Chip tone="gold">unsaved</Chip> : null}
                  {!module.enabled ? <Chip tone="off">disabled</Chip> : null}
                  {module.id === state.activeModuleId ? <Chip tone="ok">live now</Chip> : null}
                  {module.status === 'degraded' ? <Chip tone="bad">degraded</Chip> : null}
                  <Chip>{module.games.length} categor{module.games.length === 1 ? 'y' : 'ies'}</Chip>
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
        {!draft ? (
          <WorkbenchIdle
            section="modules"
            message={message}
            error={error}
            hint="Pick a module on the left to edit the Twitch categories it claims and the reward groups it switches. New adds one."
          />
        ) : (
          <WorkbenchEditor
            eyebrow="category module"
            title={draft.name.trim() || (editingId ? 'Untitled module' : 'New module')}
            chips={<>
              {editingModule ? <StatusBadge module={editingModule} active={editingModule.id === state.activeModuleId} /> : <Chip tone="gold">new</Chip>}
            </>}
            headActions={
              <button className="modbtn" type="button" disabled={saving} onClick={() => discardThen(closeEditor)}>Close</button>
            }
            bar={
              <EditorActionBar
                formId="module-editor-form"
                noun="module"
                state={bar}
                saving={saving}
                deleteDisabled={busy}
                onDelete={editingModule ? () => void handleDelete(editingModule) : undefined}
                extra={editingModule && editingModule.status === 'degraded' ? (
                  <button className="modbtn gold" type="button" disabled={busy} onClick={handleReconcile}>
                    {reconciling ? 'Retrying…' : 'Retry'}
                  </button>
                ) : undefined}
                onDiscard={() => {
                  setMessage(null);
                  if (editingId) setDraft(baseline);
                  else closeEditor();
                }}
              />
            }
          >
            <p className="wb-editor-sub">
              {editingModule ? STATUS_HINTS[editingModule.status] : 'A disabled module never activates, whatever category is live.'}
            </p>
            {editingModule?.status === 'degraded' && editingModule.statusDetail ? (
              <div className="module-status-detail">{editingModule.statusDetail}</div>
            ) : null}
            <SettingsStatus error={error} announce={false} />

            <form id="module-editor-form" className="settings-editor-section" onSubmit={handleSubmit}>
              <div className="settings-mini-form">
                <label className="field">
                  <span>Name</span>
                  <input
                    value={draft.name}
                    disabled={busy}
                    maxLength={60}
                    placeholder="Minecraft"
                    onChange={event => editDraft(current => ({ ...current, name: event.target.value }))}
                  />
                </label>
                <label className="command-enabled">
                  <input
                    type="checkbox"
                    checked={draft.enabled}
                    disabled={busy}
                    onChange={event => editDraft(current => ({ ...current, enabled: event.target.checked }))}
                  />
                  <span>Enabled</span>
                </label>

                <GamePicker
                  label="Twitch categories that activate this module"
                  emptyText="No categories claimed. This module can never become active."
                  hint="A Twitch category belongs to at most one module. Claiming one that another module already owns is refused."
                  games={draft.games}
                  claimedElsewhere={claimedElsewhere}
                  disabled={busy}
                  onChange={games => editDraft(current => ({ ...current, games }))}
                />

                <div className="field settings-wide-field">
                  <span>Reward groups this module owns</span>
                  <div className="module-group-list">
                    {groupsLoad.status === 'loading' && rewardGroups.length === 0 ? (
                      <div className="command-empty">Loading reward groups…</div>
                    ) : groupsLoad.status === 'failed' && rewardGroups.length === 0 ? (
                      <EmptyState
                        size="note"
                        title="Reward groups unavailable"
                        action={<button className="modbtn" type="button" onClick={() => setGroupsAttempt(n => n + 1)}>Retry</button>}
                      >
                        {asSentence(groupsLoad.error)} Saving keeps the groups this module already owns.
                      </EmptyState>
                    ) : rewardGroups.length === 0 ? (
                      <div className="command-empty">
                        No reward groups. Create them in <SettingsLink section="rewards" />, then claim them here.
                      </div>
                    ) : rewardGroups.map(group => {
                      const owner = groupOwners.get(group.id);
                      return (
                        <label className={'module-group' + (owner ? ' module-group--conflict' : '')} key={group.id}>
                          <input
                            type="checkbox"
                            checked={draft.rewardGroupIds.includes(group.id)}
                            disabled={busy}
                            onChange={() => toggleGroup(group.id)}
                          />
                          <span>{group.name}</span>
                          <span className="media-asset-tag">{group.rewardCount} rewards</span>
                          {owner && <span className="media-asset-tag media-asset-tag--broken">owned by {owner}</span>}
                        </label>
                      );
                    })}
                  </div>
                  <small className="action-hint">
                    A module-owned group is switched on and off by the module, so it can no longer be toggled by hand
                    in <SettingsLink section="rewards" />.
                  </small>
                </div>
              </div>
            </form>
          </WorkbenchEditor>
        )}
      </Workbench>
    </>
  );
}
