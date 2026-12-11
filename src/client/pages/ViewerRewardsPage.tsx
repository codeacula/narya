import React, { useEffect, useMemo, useState } from 'react';
import { Icon } from '../ui/icons';
import { useConfirm } from '../ui/confirm';
import type { RewardStreamCategory, SavedStreamCategory, SavedStreamCategoryInput, TwitchCategorySuggestion, ViewerReward, ViewerRewardCategory, ViewerRewardsResponse, ViewerRewardUpsert } from '../../shared/api';
import {
  addSavedStreamCategory,
  applyViewerRewardCategoryColor,
  createViewerReward,
  getApps,
  getCategorySuggestions,
  getSavedStreamCategories,
  setSavedStreamCategoryHidden,
  createViewerRewardCategory,
  deleteViewerReward,
  deleteViewerRewardCategory,
  getViewerRewards,
  updateViewerReward,
  updateViewerRewardCategory,
} from '../services/dashboard';
import { useSocket } from '../realtime';
import { errorMessage } from '../errors';
import { formatBoxArtUrl, suggestionFace, suggestionFailedText, useDebouncedSuggestions } from '../suggestions';
import { SUGGESTION_DISMISS_MS } from '../../shared/constants';
import { ListUnavailable, SettingsHeader, SettingsStatus } from './settings/shared';
import { StaleNotice, useRefreshHealth } from '../ui/staleNotice';
import { neverLoaded } from './settings/listState';
import { useDirtyGuard, useDraft } from '../ui/dirtyGuard';
import { EmptyState } from '../ui/emptyState';
import { SettingsLink } from '../ui/settingsLink';
import { TRIGGER_KIND_LABELS } from './settings/automation';

/**
 * "Category" is the Twitch stream category everywhere in Narya. The groups this page
 * sorts rewards into are reward groups, as Modules and Stream categories already call
 * them; this page used to say "category" for both. Copy only: the stored and API names
 * (`categoryId`, `/reward-categories`) keep theirs.
 */
const NO_GROUP = 'No group';

const EMPTY_REWARD: ViewerRewardUpsert = {
  title: '',
  prompt: '',
  cost: 100,
  isEnabled: true,
  isPaused: false,
  categoryId: null,
  isUserInputRequired: false,
  skipQueue: false,
  backgroundColor: '#9147FF',
  globalCooldown: { enabled: false, seconds: 60 },
  maxPerStream: { enabled: false, max: 1 },
  maxPerUserPerStream: { enabled: false, max: 1 },
};

const COOLDOWN_UNITS = [
  { id: 'seconds', label: 'seconds', mult: 1 },
  { id: 'minutes', label: 'minutes', mult: 60 },
  { id: 'hours', label: 'hours', mult: 3600 },
] as const;
type CooldownUnit = typeof COOLDOWN_UNITS[number]['id'];

// Show a cooldown in the largest unit that divides evenly, so 300s reads as "5 minutes" not "300 seconds".
function splitCooldown(seconds: number): { value: number; unit: CooldownUnit } {
  const total = Math.max(1, Math.round(seconds || 0));
  if (total % 3600 === 0) return { value: total / 3600, unit: 'hours' };
  if (total % 60 === 0) return { value: total / 60, unit: 'minutes' };
  return { value: total, unit: 'seconds' };
}

function cooldownToSeconds(value: number, unit: CooldownUnit): number {
  const mult = COOLDOWN_UNITS.find(entry => entry.id === unit)?.mult ?? 1;
  return Math.max(1, Math.round(value || 1)) * mult;
}

function formatCooldown(seconds: number): string {
  const { value, unit } = splitCooldown(seconds);
  return `${value}${unit === 'seconds' ? 's' : unit === 'minutes' ? 'm' : 'h'}`;
}

function formFromReward(reward: ViewerReward): ViewerRewardUpsert {
  return {
    title: reward.title,
    prompt: reward.prompt,
    cost: reward.cost,
    isEnabled: reward.isEnabled,
    isPaused: reward.isPaused,
    categoryId: reward.categoryId,
    isUserInputRequired: reward.isUserInputRequired,
    skipQueue: reward.skipQueue,
    backgroundColor: reward.backgroundColor,
    // Twitch reports 0s for a never-set cooldown; seed a sane value so the picker isn't stuck at "0".
    globalCooldown: reward.globalCooldown.seconds > 0 ? reward.globalCooldown : { ...reward.globalCooldown, seconds: 60 },
    maxPerStream: reward.maxPerStream,
    maxPerUserPerStream: reward.maxPerUserPerStream,
  };
}

function SwitchRow({
  label,
  hint,
  badge,
  checked,
  disabled,
  onToggle,
  children,
}: {
  label: string;
  hint?: string;
  badge?: string;
  checked: boolean;
  disabled: boolean;
  onToggle: (next: boolean) => void;
  children?: React.ReactNode;
}) {
  return (
    <div className={'reward-ctrl' + (checked ? ' active' : '')}>
      <label className="reward-switch">
        <input type="checkbox" checked={checked} disabled={disabled} onChange={event => onToggle(event.target.checked)} />
        <span className="reward-switch-track" aria-hidden="true" />
        <span className="reward-ctrl-label">
          <b>{label}{badge ? <span className="reward-new">{badge}</span> : null}</b>
          {hint ? <small>{hint}</small> : null}
        </span>
      </label>
      {children ? <div className="reward-ctrl-value">{children}</div> : null}
    </div>
  );
}

function RewardEditor({
  categories,
  form,
  editing,
  busy,
  onChange,
  onCancel,
  onSubmit,
}: {
  categories: ViewerRewardCategory[];
  form: ViewerRewardUpsert;
  editing: boolean;
  busy: boolean;
  onChange: React.Dispatch<React.SetStateAction<ViewerRewardUpsert>>;
  onCancel: () => void;
  onSubmit: (event: React.FormEvent) => void;
}) {
  const initialCooldown = splitCooldown(form.globalCooldown.seconds);
  const [cooldownValue, setCooldownValue] = useState(initialCooldown.value);
  const [cooldownUnit, setCooldownUnit] = useState<CooldownUnit>(initialCooldown.unit);

  const applyCooldown = (value: number, unit: CooldownUnit) => {
    setCooldownValue(value);
    setCooldownUnit(unit);
    onChange(current => ({ ...current, globalCooldown: { ...current.globalCooldown, seconds: cooldownToSeconds(value, unit) } }));
  };

  return (
    <form className="reward-editor" onSubmit={onSubmit}>
      <div className="reward-editor-head">
        <div>
          <div className="set-label">{editing ? 'Edit reward' : 'New reward'}</div>
          <div className="set-sub">Rewards created here can be edited, grouped, toggled, and removed later.</div>
        </div>
        <button className="modbtn" type="button" disabled={busy} onClick={onCancel}>Cancel</button>
      </div>

      <fieldset className="reward-fieldset">
        <legend className="reward-legend">Basics</legend>
        <div className="reward-form-grid">
          <label className="field reward-form-title">
            <span>Title</span>
            <input
              autoFocus
              required
              maxLength={45}
              disabled={busy}
              value={form.title}
              onChange={event => onChange(current => ({ ...current, title: event.target.value }))}
            />
          </label>
          <label className="field">
            <span>Point cost</span>
            <input
              required
              min={1}
              step={1}
              type="number"
              disabled={busy}
              value={form.cost}
              onChange={event => onChange(current => ({ ...current, cost: Number(event.target.value) }))}
            />
          </label>
          <label className="field reward-form-prompt">
            <span>Description</span>
            <textarea
              maxLength={200}
              rows={3}
              disabled={busy}
              value={form.prompt}
              placeholder="Optional instructions shown to viewers"
              onChange={event => onChange(current => ({ ...current, prompt: event.target.value }))}
            />
          </label>
          <label className="field">
            <span>Reward group</span>
            <select
              disabled={busy}
              value={form.categoryId ?? ''}
              onChange={event => onChange(current => ({ ...current, categoryId: event.target.value || null }))}
            >
              <option value="">{NO_GROUP}</option>
              {categories.map(category => <option key={category.id} value={category.id}>{category.name}</option>)}
            </select>
          </label>
          <label className="field">
            <span>Orb color</span>
            <input
              type="color"
              disabled={busy}
              value={form.backgroundColor}
              onChange={event => onChange(current => ({ ...current, backgroundColor: event.target.value }))}
            />
          </label>
        </div>
      </fieldset>

      <fieldset className="reward-fieldset">
        <legend className="reward-legend">On redeem</legend>
        <div className="set-sub">
          What a redeem does — play a clip or sound, speak with TTS, show overlay text, run several
          of those together — is an <strong>action</strong> now, fired by a “{TRIGGER_KIND_LABELS.reward}”
          trigger. Set it up in <SettingsLink section="automation" />.
          Your existing media and TTS bindings were migrated there automatically.
        </div>
      </fieldset>

      <fieldset className="reward-fieldset">
        <legend className="reward-legend">Availability</legend>
        <SwitchRow
          label="Enabled on Twitch"
          hint="Viewers can see and redeem it now."
          checked={form.isEnabled}
          disabled={busy}
          onToggle={next => onChange(current => ({ ...current, isEnabled: next }))}
        />
        <SwitchRow
          label="Paused"
          badge="new"
          hint="Stays visible but rejects redemptions until you resume."
          checked={form.isPaused}
          disabled={busy}
          onToggle={next => onChange(current => ({ ...current, isPaused: next }))}
        />
        <SwitchRow
          label="Skip the request queue"
          badge="new"
          hint="Mark redemptions fulfilled instantly — no manual approval."
          checked={form.skipQueue}
          disabled={busy}
          onToggle={next => onChange(current => ({ ...current, skipQueue: next }))}
        />
        <SwitchRow
          label="Viewers must enter text"
          hint="Collect a message with each redeem — required to route it to TTS."
          checked={form.isUserInputRequired}
          disabled={busy}
          onToggle={next => onChange(current => ({ ...current, isUserInputRequired: next }))}
        />
      </fieldset>

      <fieldset className="reward-fieldset">
        <legend className="reward-legend">Limits &amp; cooldown</legend>
        <SwitchRow
          label="Max per stream"
          hint="Total redemptions allowed each broadcast."
          checked={form.maxPerStream.enabled}
          disabled={busy}
          onToggle={next => onChange(current => ({ ...current, maxPerStream: { ...current.maxPerStream, enabled: next } }))}
        >
          <input
            type="number"
            min={1}
            step={1}
            aria-label="Max redemptions per stream"
            disabled={busy || !form.maxPerStream.enabled}
            value={form.maxPerStream.max}
            onChange={event => onChange(current => ({ ...current, maxPerStream: { ...current.maxPerStream, max: Number(event.target.value) } }))}
          />
        </SwitchRow>
        <SwitchRow
          label="Max per user each stream"
          hint="Keeps one viewer from taking them all."
          checked={form.maxPerUserPerStream.enabled}
          disabled={busy}
          onToggle={next => onChange(current => ({ ...current, maxPerUserPerStream: { ...current.maxPerUserPerStream, enabled: next } }))}
        >
          <input
            type="number"
            min={1}
            step={1}
            aria-label="Max redemptions per user each stream"
            disabled={busy || !form.maxPerUserPerStream.enabled}
            value={form.maxPerUserPerStream.max}
            onChange={event => onChange(current => ({ ...current, maxPerUserPerStream: { ...current.maxPerUserPerStream, max: Number(event.target.value) } }))}
          />
        </SwitchRow>
        <SwitchRow
          label="Global cooldown"
          badge="new"
          hint="Lock the reward briefly after each redeem."
          checked={form.globalCooldown.enabled}
          disabled={busy}
          onToggle={next => onChange(current => ({ ...current, globalCooldown: { ...current.globalCooldown, enabled: next } }))}
        >
          <input
            type="number"
            min={1}
            step={1}
            aria-label="Cooldown length"
            disabled={busy || !form.globalCooldown.enabled}
            value={cooldownValue}
            onChange={event => applyCooldown(Number(event.target.value), cooldownUnit)}
          />
          <select
            aria-label="Cooldown unit"
            disabled={busy || !form.globalCooldown.enabled}
            value={cooldownUnit}
            onChange={event => applyCooldown(cooldownValue, event.target.value as CooldownUnit)}
          >
            {COOLDOWN_UNITS.map(unit => <option key={unit.id} value={unit.id}>{unit.label}</option>)}
          </select>
        </SwitchRow>
      </fieldset>

      <div className="command-settings-actions">
        <button className="modbtn gold" type="submit" disabled={busy}>
          {busy ? 'Saving...' : editing ? 'Save reward' : 'Create reward'}
        </button>
      </div>
    </form>
  );
}

function RewardRow({
  reward,
  categories,
  sources,
  busy,
  onEdit,
  onDelete,
  onCategoryChange,
  onSourceChange,
  onPauseToggle,
}: {
  reward: ViewerReward;
  categories: ViewerRewardCategory[];
  sources: string[];
  busy: boolean;
  onEdit: () => void;
  onDelete: () => void;
  onCategoryChange: (categoryId: string | null) => void;
  onSourceChange: (source: string) => void;
  onPauseToggle: () => void;
}) {
  const dimmed = !reward.isEnabled || reward.isPaused;
  return (
    <div className={'reward-row' + (dimmed ? ' disabled' : '')}>
      <div className="reward-orb" style={{ ['--reward-color' as string]: reward.backgroundColor }}>
        {reward.imageUrl ? <img src={reward.imageUrl} alt="" /> : null}
      </div>
      <div className="reward-main">
        <div className="reward-title-line">
          <b>{reward.title}</b>
          <span className={reward.isEnabled ? 'reward-state on' : 'reward-state'}>{reward.isEnabled ? 'On' : 'Off'}</span>
          {reward.isPaused ? <span className="reward-state paused">Paused</span> : null}
          {reward.skipQueue ? <span className="reward-state auto">Auto</span> : null}
          {!reward.canManage ? <span className="reward-state readonly">Twitch-managed</span> : null}
          {reward.source ? <span className="reward-state readonly" title="Reward provenance source">{reward.source}</span> : null}
        </div>
        <div className="reward-meta">
          <span className="reward-meta-cost">{reward.cost.toLocaleString()} pts</span>
          {reward.globalCooldown.enabled ? <span>{formatCooldown(reward.globalCooldown.seconds)} cooldown</span> : null}
          {reward.maxPerStream.enabled ? <span>{reward.maxPerStream.max} / stream</span> : null}
          {reward.maxPerUserPerStream.enabled ? <span>{reward.maxPerUserPerStream.max} / user</span> : null}
          {reward.isUserInputRequired ? <span>text required</span> : null}
          {reward.prompt ? <span className="reward-meta-prompt">{reward.prompt}</span> : null}
        </div>
      </div>
      <label className="reward-category-select">
        <span className="sr-only">Reward group for {reward.title}</span>
        <select
          value={reward.categoryId ?? ''}
          disabled={busy}
          onChange={event => onCategoryChange(event.target.value || null)}
        >
          <option value="">{NO_GROUP}</option>
          {categories.map(category => <option key={category.id} value={category.id}>{category.name}</option>)}
        </select>
      </label>
      <label className="reward-category-select">
        <span className="sr-only">Source for {reward.title}</span>
        <select
          value={reward.source ?? ''}
          disabled={busy}
          onChange={event => onSourceChange(event.target.value)}
        >
          {/* Source is forward-only — there is no "clear source" operation, so this
              placeholder is never a real choice. It only exists so the control has a
              matching option for the (post-self-heal, theoretically unreachable) case
              of a reward whose source is still falsy; picking it must be impossible. */}
          <option value="" disabled>—</option>
          {sources.map(source => <option key={source} value={source}>{source}</option>)}
        </select>
      </label>
      <div className="reward-actions">
        {reward.canManage && (
          <button
            className={'modbtn' + (reward.isPaused ? ' gold' : '')}
            type="button"
            disabled={busy}
            title={reward.isPaused ? 'Resume redemptions' : 'Pause redemptions'}
            onClick={onPauseToggle}
          >
            {reward.isPaused ? 'Resume' : 'Pause'}
          </button>
        )}
        <button className="modbtn" type="button" disabled={busy || !reward.canManage} onClick={onEdit}>Edit</button>
        <button className="modbtn danger" type="button" disabled={busy || !reward.canManage} onClick={onDelete}>Delete</button>
      </div>
    </div>
  );
}

// One box-art row inside the combo dropdown: a clickable art+name pick plus a trailing control
// (a status tag for search hits, or a hide/unhide button for saved entries).
function SavedCategoryRow({
  name,
  boxArtUrl,
  disabled,
  className,
  keepFocus,
  onPick,
  trailing,
}: {
  name: string;
  boxArtUrl: string | null;
  disabled: boolean;
  className?: string;
  keepFocus: (event: React.MouseEvent) => void;
  onPick: () => void;
  trailing?: React.ReactNode;
}) {
  const art = formatBoxArtUrl(boxArtUrl, 36, 48);
  return (
    <div className={'suggestion-item' + (className ? ' ' + className : '')}>
      <button type="button" className="suggestion-pick" disabled={disabled} onMouseDown={keepFocus} onClick={onPick}>
        {art ? <img className="suggestion-art" src={art} alt="" /> : <span className="suggestion-art placeholder" />}
        <span className="suggestion-name">{name}</span>
      </button>
      {trailing}
    </div>
  );
}

function CategoryGamesEditor({
  category,
  busy,
  saved,
  onAssign,
  onAddAndAssign,
  onSetHidden,
}: {
  category: ViewerRewardCategory;
  busy: boolean;
  saved: SavedStreamCategory[];
  onAssign: (games: RewardStreamCategory[]) => void;
  onAddAndAssign: (game: SavedStreamCategoryInput) => void;
  onSetHidden: (id: string, hidden: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [showHidden, setShowHidden] = useState(false);
  const { suggestions, loading: searchLoading, error: searchError } = useDebouncedSuggestions(query, getCategorySuggestions);
  const searchFace = suggestionFace({ loading: searchLoading, error: searchError, count: suggestions.length });

  const assignedIds = new Set(category.games.map(game => game.id));
  const savedIds = new Set(saved.map(cat => cat.id));
  const searching = query.trim().length >= 2;
  const visibleSaved = saved.filter(cat => !cat.hidden && !assignedIds.has(cat.id));
  const hiddenSaved = saved.filter(cat => cat.hidden && !assignedIds.has(cat.id));

  const close = () => { setOpen(false); setQuery(''); setShowHidden(false); };
  const removeGame = (id: string) => onAssign(category.games.filter(game => game.id !== id));
  const assignSaved = (cat: SavedStreamCategory) => { onAssign([...category.games, { id: cat.id, name: cat.name }]); close(); };
  // Always route through the parent: it saves the category, then assigns it only if not already mapped.
  const addFromSearch = (suggestion: TwitchCategorySuggestion) => {
    onAddAndAssign({ id: suggestion.id, name: suggestion.name, boxArtUrl: suggestion.boxArtUrl });
    close();
  };
  const keepFocus = (event: React.MouseEvent) => event.preventDefault();

  return (
    <div className="reward-games">
      <div className="reward-games-head">
        <span className="reward-games-label">Active for stream categories</span>
        <span className="reward-games-hint">On when you stream one of these; off when you switch away. Leave empty to control this group by hand.</span>
      </div>
      <div className="reward-games-row">
        {category.games.map(game => (
          <span className="reward-game-chip" key={game.id}>
            {game.name}
            <button type="button" aria-label={`Remove ${game.name}`} disabled={busy} onClick={() => removeGame(game.id)}><Icon name="x" size={12} aria-hidden="true" /></button>
          </span>
        ))}
        <div className="reward-games-add">
          <button
            type="button"
            className="reward-games-addbtn"
            disabled={busy}
            aria-expanded={open}
            onClick={() => (open ? close() : setOpen(true))}
          >
            + Add
          </button>
          {open && (
            <div className="reward-combo">
              <input
                className="reward-combo-search"
                type="text"
                autoFocus
                disabled={busy}
                value={query}
                placeholder="Search to add a new one…"
                onBlur={() => window.setTimeout(close, SUGGESTION_DISMISS_MS)}
                onChange={event => setQuery(event.target.value)}
              />
              <div className="reward-combo-list" onMouseDown={keepFocus}>
                {searching ? (
                  searchFace === 'searching' ? (
                    <div className="suggestion-empty">Searching categories…</div>
                  ) : searchFace === 'failed' ? (
                    <div className="suggestion-empty suggestion-empty--error">{suggestionFailedText(searchError ?? '')}</div>
                  ) : searchFace === 'none' ? (
                    <div className="suggestion-empty">No matches</div>
                  ) : suggestions.map(suggestion => (
                    <SavedCategoryRow
                      key={suggestion.id}
                      name={suggestion.name}
                      boxArtUrl={suggestion.boxArtUrl}
                      disabled={busy}
                      keepFocus={keepFocus}
                      onPick={() => addFromSearch(suggestion)}
                      trailing={assignedIds.has(suggestion.id) ? <span className="suggestion-tag">added</span>
                        : savedIds.has(suggestion.id) ? <span className="suggestion-tag">saved</span> : null}
                    />
                  ))
                ) : (
                  <>
                    {visibleSaved.length === 0 ? (
                      <div className="suggestion-empty">No saved categories yet — search above to add one.</div>
                    ) : visibleSaved.map(cat => (
                      <SavedCategoryRow
                        key={cat.id}
                        name={cat.name}
                        boxArtUrl={cat.boxArtUrl}
                        disabled={busy}
                        keepFocus={keepFocus}
                        onPick={() => assignSaved(cat)}
                        trailing={<button type="button" className="suggestion-hide" title="Hide from saved categories" disabled={busy} onMouseDown={keepFocus} onClick={() => onSetHidden(cat.id, true)}>Hide</button>}
                      />
                    ))}
                    {hiddenSaved.length > 0 && (
                      <button type="button" className="suggestion-toggle" disabled={busy} onMouseDown={keepFocus} onClick={() => setShowHidden(value => !value)}>
                        {showHidden ? 'Hide hidden' : `Show hidden (${hiddenSaved.length})`}
                      </button>
                    )}
                    {showHidden && hiddenSaved.map(cat => (
                      <SavedCategoryRow
                        key={cat.id}
                        className="is-hidden"
                        name={cat.name}
                        boxArtUrl={cat.boxArtUrl}
                        disabled={busy}
                        keepFocus={keepFocus}
                        onPick={() => assignSaved(cat)}
                        trailing={<button type="button" className="suggestion-hide" title="Show in this list again" disabled={busy} onMouseDown={keepFocus} onClick={() => onSetHidden(cat.id, false)}>Unhide</button>}
                      />
                    ))}
                  </>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export function ViewerRewardsPage() {
  const confirm = useConfirm();
  const [data, setData] = useState<ViewerRewardsResponse>({ categories: [], rewards: [] });
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [categoryName, setCategoryName] = useState('');
  const [showEditor, setShowEditor] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const {
    draft: rewardForm,
    setDraft: setRewardForm,
    baseline: rewardBaseline,
    resetDraft: resetRewardForm,
    dirty: rewardFormDirty,
  } = useDraft<ViewerRewardUpsert>(EMPTY_REWARD);
  const [savedCategories, setSavedCategories] = useState<SavedStreamCategory[]>([]);
  // 'narya' and 'manual' are reserved source sentinels (never rows in the apps registry);
  // the rest come from enabled apps registered in Settings → Apps.
  const [sources, setSources] = useState<string[]>(['narya', 'manual']);

  const groupedRewards = useMemo(() => {
    const groups = new Map<string | null, ViewerReward[]>();
    for (const reward of data.rewards) {
      const current = groups.get(reward.categoryId) ?? [];
      current.push(reward);
      groups.set(reward.categoryId, current);
    }
    for (const rewards of groups.values()) rewards.sort((a, b) => a.title.localeCompare(b.title));
    return groups;
  }, [data.rewards]);

  // Whether the reward list on screen is current; see the rewards:updated refetch.
  const { health: rewardsHealth, succeeded: rewardsSucceeded, failed: rewardsFailed } = useRefreshHealth();
  // Every write returns the whole list from Twitch, so a landed write is as good as a
  // refresh and clears the stale marker too.
  const applyRewards = (next: ViewerRewardsResponse) => {
    setData(next);
    rewardsSucceeded();
  };

  const refresh = async () => {
    setLoading(true);
    setError(null);
    try {
      const [rewards, savedCats, apps] = await Promise.all([getViewerRewards(), getSavedStreamCategories(), getApps()]);
      setData(rewards);
      rewardsSucceeded();
      setSavedCategories(savedCats);
      setSources(['narya', 'manual', ...apps.filter(app => !app.disabledAt).map(app => app.name)]);
    } catch (loadError) {
      rewardsFailed();
      setError(errorMessage(loadError, 'Could not load viewer rewards.'));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { void refresh(); }, []);


  // A stream-category change can auto-toggle reward groups server-side; refetch quietly so
  // the list reflects it. A failed refetch is not an error the operator caused, so it
  // gets the stale marker (with a retry, as the next event may be a stream away) rather
  // than the status line or a toast.
  useSocket<{ at: string }>('rewards:updated', React.useCallback(() => {
    void getViewerRewards()
      .then(next => {
        setData(next);
        rewardsSucceeded();
      })
      .catch(() => rewardsFailed());
  }, [rewardsSucceeded, rewardsFailed]));

  const handlePauseToggle = async (reward: ViewerReward) => {
    setBusyId(reward.id);
    setError(null);
    setMessage(null);
    try {
      applyRewards(await updateViewerReward(reward.id, { isPaused: !reward.isPaused }));
      setMessage(reward.isPaused ? `"${reward.title}" resumed.` : `"${reward.title}" paused.`);
    } catch (pauseError) {
      setError(errorMessage(pauseError, 'Could not update the reward pause state.'));
    } finally {
      setBusyId(null);
    }
  };

  const { discardThen } = useDirtyGuard(
    showEditor && rewardFormDirty,
    editingId ? `the reward "${rewardBaseline.title || 'Untitled reward'}"` : 'the new reward',
  );
  useDirtyGuard(categoryName.trim() !== '', 'the new reward group');

  const startCreate = (categoryId: string | null = null) => discardThen(() => {
    const category = categoryId ? data.categories.find(c => c.id === categoryId) : null;
    const backgroundColor = category?.defaultBackgroundColor ?? EMPTY_REWARD.backgroundColor;
    resetRewardForm({ ...EMPTY_REWARD, categoryId, backgroundColor });
    setEditingId(null);
    setShowEditor(true);
    setError(null);
    setMessage(null);
  });

  const startEdit = (reward: ViewerReward) => discardThen(() => {
    resetRewardForm(formFromReward(reward));
    setEditingId(reward.id);
    setShowEditor(true);
    setError(null);
    setMessage(null);
  });

  const handleRewardSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusyId(editingId ?? 'create-reward');
    setError(null);
    setMessage(null);
    try {
      const next = editingId
        ? await updateViewerReward(editingId, rewardForm)
        : await createViewerReward(rewardForm);
      applyRewards(next);
      setShowEditor(false);
      setEditingId(null);
      resetRewardForm(EMPTY_REWARD);
      setMessage(editingId ? 'Reward updated on Twitch.' : 'Reward created on Twitch.');
    } catch (saveError) {
      setError(errorMessage(saveError, 'Could not save reward.'));
    } finally {
      setBusyId(null);
    }
  };

  const handleRewardDelete = async (reward: ViewerReward) => {
    // Deleting on Twitch cannot be taken back: the reward, its id and any pending
    // redemptions are gone, and a recreated one is a different reward to every binding.
    const ok = await confirm({
      title: `Delete "${reward.title}" from Twitch?`,
      body: 'Twitch removes the reward and its pending redemptions. Triggers bound to it stop firing. This cannot be undone.',
      confirmLabel: 'Delete reward',
      tone: 'danger',
      requireText: reward.title,
    });
    if (!ok) return;
    setBusyId(reward.id);
    setError(null);
    setMessage(null);
    try {
      await deleteViewerReward(reward.id);
      setData(current => ({ ...current, rewards: current.rewards.filter(item => item.id !== reward.id) }));
      setMessage('Reward deleted from Twitch.');
    } catch (deleteError) {
      setError(errorMessage(deleteError, 'Could not delete reward.'));
    } finally {
      setBusyId(null);
    }
  };

  const handleCategoryAssignment = async (reward: ViewerReward, categoryId: string | null) => {
    setBusyId(reward.id);
    setError(null);
    setMessage(null);
    try {
      applyRewards(await updateViewerReward(reward.id, { categoryId }));
      setMessage('Reward\'s group changed.');
    } catch (updateError) {
      setError(errorMessage(updateError, 'Could not change the reward\'s group.'));
    } finally {
      setBusyId(null);
    }
  };

  const handleSourceChange = async (reward: ViewerReward, source: string) => {
    setBusyId(reward.id);
    setError(null);
    setMessage(null);
    try {
      applyRewards(await updateViewerReward(reward.id, { source }));
      setMessage('Reward source updated.');
    } catch (updateError) {
      setError(errorMessage(updateError, 'Could not update reward source.'));
    } finally {
      setBusyId(null);
    }
  };

  const handleCategoryGames = async (
    category: ViewerRewardCategory,
    games: RewardStreamCategory[],
    failureMessage = 'Could not update stream categories.',
  ) => {
    setBusyId(category.id + '-games');
    setError(null);
    setMessage(null);
    try {
      applyRewards(await updateViewerRewardCategory(category.id, { games }));
    } catch (updateError) {
      setError(errorMessage(updateError, failureMessage));
    } finally {
      setBusyId(null);
    }
  };

  const handleAddAndAssign = async (category: ViewerRewardCategory, game: SavedStreamCategoryInput) => {
    setBusyId(category.id + '-games');
    setError(null);
    setMessage(null);
    try {
      setSavedCategories(await addSavedStreamCategory(game));
    } catch (addError) {
      setError(errorMessage(addError, 'Could not add that stream category.'));
      setBusyId(null);
      return;
    }
    // Save always succeeds first; only assign to the group when the game isn't already mapped there.
    if (category.games.some(existing => existing.id === game.id)) {
      setBusyId(null);
      return;
    }
    await handleCategoryGames(
      category,
      [...category.games, { id: game.id, name: game.name }],
      "Saved the stream category, but couldn't link it to this reward group.",
    );
  };

  const handleSetCategoryHidden = async (id: string, hidden: boolean) => {
    setError(null);
    try {
      setSavedCategories(await setSavedStreamCategoryHidden(id, hidden));
    } catch (hideError) {
      setError(errorMessage(hideError, 'Could not update the saved stream category.'));
    }
  };

  const handleCategoryCreate = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusyId('create-category');
    setError(null);
    setMessage(null);
    try {
      const category = await createViewerRewardCategory(categoryName);
      setData(current => ({ ...current, categories: [...current.categories, category].sort((a, b) => a.name.localeCompare(b.name)) }));
      setCategoryName('');
      setMessage('Reward group created.');
    } catch (createError) {
      setError(errorMessage(createError, 'Could not create the reward group.'));
    } finally {
      setBusyId(null);
    }
  };

  const handleCategoryToggle = async (category: ViewerRewardCategory) => {
    setBusyId(category.id);
    setError(null);
    setMessage(null);
    try {
      const next = await updateViewerRewardCategory(category.id, { enabled: !category.enabled });
      applyRewards(next);
      const skipped = next.skippedReadOnlyCount > 0
        ? ` ${next.skippedReadOnlyCount} Twitch-managed reward${next.skippedReadOnlyCount === 1 ? ' was' : 's were'} left unchanged.`
        : '';
      setMessage(`${category.name} turned ${category.enabled ? 'off' : 'on'}; ${next.updatedCount} reward${next.updatedCount === 1 ? '' : 's'} updated.${skipped}`);
    } catch (toggleError) {
      setError(errorMessage(toggleError, 'Could not switch the reward group.'));
      void refresh();
    } finally {
      setBusyId(null);
    }
  };

  const handleCategoryDelete = async (category: ViewerRewardCategory) => {
    const ok = await confirm({
      title: `Delete the "${category.name}" reward group?`,
      body: `Its rewards stay on Twitch and move to ${NO_GROUP}.`,
      confirmLabel: 'Delete group',
      tone: 'danger',
    });
    if (!ok) return;
    setBusyId(category.id);
    setError(null);
    setMessage(null);
    try {
      await deleteViewerRewardCategory(category.id);
      setData(current => ({
        categories: current.categories.filter(item => item.id !== category.id),
        rewards: current.rewards.map(reward => reward.categoryId === category.id ? { ...reward, categoryId: null } : reward),
      }));
      setMessage(`Reward group deleted; its rewards are in ${NO_GROUP} now.`);
    } catch (deleteError) {
      setError(errorMessage(deleteError, 'Could not delete the reward group.'));
    } finally {
      setBusyId(null);
    }
  };

  const handleCategoryColorChange = async (category: ViewerRewardCategory, color: string) => {
    setBusyId(category.id + '-color');
    setError(null);
    setMessage(null);
    try {
      const next = await updateViewerRewardCategory(category.id, { defaultBackgroundColor: color });
      applyRewards(next);
    } catch (updateError) {
      setError(errorMessage(updateError, 'Could not update the group color.'));
    } finally {
      setBusyId(null);
    }
  };

  const handleApplyCategoryColor = async (category: ViewerRewardCategory) => {
    setBusyId(category.id + '-apply');
    setError(null);
    setMessage(null);
    try {
      applyRewards(await applyViewerRewardCategoryColor(category.id));
      setMessage(`Color applied to all manageable rewards in "${category.name}".`);
    } catch (applyError) {
      setError(errorMessage(applyError, 'Could not apply the group color.'));
    } finally {
      setBusyId(null);
    }
  };

  const rewardsUnavailable = data.categories.length === 0 && data.rewards.length === 0 && neverLoaded(rewardsHealth);

  const renderGroup = (category: ViewerRewardCategory | null) => {
    const categoryId = category?.id ?? null;
    const rewards = groupedRewards.get(categoryId) ?? [];
    if (!category && rewards.length === 0) return null;
    return (
      <section className="reward-group" key={categoryId ?? 'uncategorized'}>
        <div className="reward-group-head">
          <div>
            <h3>{category?.name ?? NO_GROUP}</h3>
            <span>{rewards.length} reward{rewards.length === 1 ? '' : 's'}</span>
          </div>
          <div className="reward-group-actions">
            {category ? (
              <>
                <label className="reward-toggle">
                  <input
                    type="checkbox"
                    checked={category.enabled}
                    disabled={Boolean(busyId)}
                    onChange={() => void handleCategoryToggle(category)}
                  />
                  <span>{category.enabled ? 'Enabled' : 'Disabled'}</span>
                </label>
                <label className="reward-category-color" title="Default color for this reward group">
                  <span className="sr-only">Default color</span>
                  <input
                    type="color"
                    value={category.defaultBackgroundColor ?? '#9147FF'}
                    disabled={Boolean(busyId)}
                    onChange={event => void handleCategoryColorChange(category, event.target.value)}
                  />
                </label>
                {category.defaultBackgroundColor ? (
                  <button className="modbtn" type="button" disabled={Boolean(busyId)} onClick={() => void handleApplyCategoryColor(category)}>Apply color to all</button>
                ) : null}
                <button className="modbtn danger" type="button" disabled={Boolean(busyId)} onClick={() => void handleCategoryDelete(category)}>Delete group</button>
              </>
            ) : null}
            <button className="modbtn" type="button" disabled={Boolean(busyId)} onClick={() => startCreate(categoryId)}>Add reward</button>
          </div>
        </div>
        {category ? (
          <CategoryGamesEditor
            category={category}
            busy={Boolean(busyId)}
            saved={savedCategories}
            onAssign={games => void handleCategoryGames(category, games)}
            onAddAndAssign={game => void handleAddAndAssign(category, game)}
            onSetHidden={(id, hidden) => void handleSetCategoryHidden(id, hidden)}
          />
        ) : null}
        <div className="reward-list">
          {rewards.length === 0 ? (
            <EmptyState size="compact" title="No rewards in this group" />
          ) : rewards.map(reward => (
            <RewardRow
              key={reward.id}
              reward={reward}
              categories={data.categories}
              sources={sources}
              busy={Boolean(busyId)}
              onEdit={() => startEdit(reward)}
              onDelete={() => void handleRewardDelete(reward)}
              onCategoryChange={categoryId => void handleCategoryAssignment(reward, categoryId)}
              onSourceChange={source => void handleSourceChange(reward, source)}
              onPauseToggle={() => void handlePauseToggle(reward)}
            />
          ))}
        </div>
      </section>
    );
  };

  return (
    <div className="rewards-page">
        <SettingsHeader
          section="rewards"
          actions={<button className="btn-primary" type="button" disabled={loading || Boolean(busyId)} onClick={() => startCreate()}>New reward</button>}
        />

        <SettingsStatus message={message} error={error} />
        <StaleNotice health={rewardsHealth} onRetry={() => void refresh()} />

        <div className="set-group reward-category-manager">
          <div className="set-group-label">Reward groups</div>
          <form className="reward-category-form" onSubmit={handleCategoryCreate}>
            <label className="field">
              <span>New reward group name</span>
              <input
                required
                maxLength={60}
                value={categoryName}
                disabled={Boolean(busyId)}
                placeholder="Game integration"
                onChange={event => setCategoryName(event.target.value)}
              />
            </label>
            <button className="modbtn gold" type="submit" disabled={Boolean(busyId)}>Add reward group</button>
          </form>
        </div>

        {showEditor ? (
          <div className="set-group">
            <RewardEditor
              categories={data.categories}
              form={rewardForm}
              editing={Boolean(editingId)}
              busy={Boolean(busyId)}
              onChange={setRewardForm}
              // Cancel throws the draft away, so it asks first, as New and Edit do.
              onCancel={() => discardThen(() => { setShowEditor(false); setEditingId(null); })}
              onSubmit={handleRewardSubmit}
            />
          </div>
        ) : null}

        {loading && !rewardsUnavailable ? (
          <EmptyState title="Loading rewards from Twitch…" />
        ) : (
          <>
            {data.categories.map(category => renderGroup(category))}
            {renderGroup(null)}
            {rewardsUnavailable ? (
              // Never loaded: "Create first reward" here would invite duplicating rewards
              // that are all still on Twitch. Kept mounted through a retry so the
              // Retry button the operator pressed keeps focus (see listFace).
              <ListUnavailable title="Viewer rewards unavailable" onRetry={() => void refresh()} retrying={loading} />
            ) : data.categories.length === 0 && data.rewards.length === 0 ? (
              <EmptyState
                title="No viewer rewards yet"
                action={<button className="btn-primary" type="button" onClick={() => startCreate()}>Create first reward</button>}
              >
                Create a reward group for an integration, then add its rewards.
              </EmptyState>
            ) : null}
          </>
        )}

        <p className="reward-api-note">Twitch only lets an app edit or delete rewards created by that same app. Rewards created in Twitch are still listed and can be put in a reward group here, but remain read-only.</p>
    </div>
  );
}
