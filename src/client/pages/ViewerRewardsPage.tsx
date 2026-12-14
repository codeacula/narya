import React, { useEffect, useMemo, useState } from 'react';
import { useConfirm } from '../ui/confirm';
import type {
  Action,
  AutomationTrigger,
  DiscoveredMediaResponse,
  MediaAsset,
  ViewerReward,
  ViewerRewardCategory,
  ViewerRewardsResponse,
  ViewerRewardUpsert,
} from '../../shared/api';
import {
  applyViewerRewardCategoryColor,
  createAction,
  createAutomationTrigger,
  createMediaAsset,
  createViewerReward,
  deleteAction,
  getActions,
  getApps,
  getAutomationTriggers,
  getDiscoveredMedia,
  getMediaAssets,
  createViewerRewardCategory,
  deleteViewerReward,
  deleteViewerRewardCategory,
  getViewerRewards,
  updateViewerReward,
  updateViewerRewardCategory,
} from '../services/dashboard';
import { useSocket } from '../realtime';
import { errorMessage } from '../errors';
import { ListUnavailable, SettingsHeader, SettingsStatus } from './settings/shared';
import { StaleNotice, useRefreshHealth } from '../ui/staleNotice';
import { neverLoaded } from './settings/listState';
import { useDirtyGuard, useDraft } from '../ui/dirtyGuard';
import { EmptyState } from '../ui/emptyState';
import { SettingsLink } from '../ui/settingsLink';
import { useSettingsNav } from './settings/settingsNav';
import { OnRedeem } from './settings/OnRedeem';
import { quickMediaOptions } from './settings/quickMedia';
import {
  createRedeemBinding,
  NOTHING_ON_REDEEM,
  redeemBindings,
  redeemSummary,
  type RedeemChoice,
} from './settings/rewardRedeem';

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
  onRedeem,
  onChange,
  onCancel,
  onSubmit,
}: {
  categories: ViewerRewardCategory[];
  form: ViewerRewardUpsert;
  editing: boolean;
  busy: boolean;
  /** The "On redeem" fieldset's body (OnRedeem, or why it waits for the reward to exist). */
  onRedeem: React.ReactNode;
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
        {onRedeem}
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
  redeem,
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
  /** "on redeem: …" / "nothing on redeem", or null while the triggers are not known. */
  redeem: string | null;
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
          {redeem ? (
            <span className={'reward-meta-redeem' + (redeem === NOTHING_ON_REDEEM ? ' none' : '')} data-testid="reward-redeem">{redeem}</span>
          ) : null}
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
  // 'narya' and 'manual' are reserved source sentinels (never rows in the apps registry);
  // the rest come from enabled apps registered in Settings → Apps.
  const [sources, setSources] = useState<string[]>(['narya', 'manual']);
  const nav = useSettingsNav();

  // "On redeem": the reward triggers and Actions, read beside the rewards. Undefined
  // until loaded (or when the read failed), so a row never claims "nothing on redeem"
  // it does not know. Media is only for the Create pick.
  const [triggers, setTriggers] = useState<AutomationTrigger[] | undefined>(undefined);
  const [actions, setActions] = useState<Action[] | undefined>(undefined);
  const [assets, setAssets] = useState<MediaAsset[] | undefined>(undefined);
  const [discovered, setDiscovered] = useState<DiscoveredMediaResponse | null | undefined>(undefined);
  const [redeemBusy, setRedeemBusy] = useState(false);
  const [automationFailed, setAutomationFailed] = useState(false);
  const loadAutomation = React.useCallback(async () => {
    try {
      const [nextTriggers, nextActions] = await Promise.all([getAutomationTriggers(), getActions()]);
      setTriggers(nextTriggers);
      setActions(nextActions);
      setAutomationFailed(false);
    } catch {
      setAutomationFailed(true);
    }
  }, []);
  useEffect(() => {
    void loadAutomation();
    void getMediaAssets().then(setAssets, () => setAssets([]));
    void getDiscoveredMedia().then(setDiscovered, () => setDiscovered(null));
  }, [loadAutomation]);
  const mediaOptions = useMemo(
    () => (assets === undefined || discovered === undefined
      ? undefined
      : quickMediaOptions(assets, discovered?.files ?? [], discovered?.configuredSrcs ?? [])),
    [assets, discovered],
  );
  const bindingsFor = (rewardId: string) => (triggers && actions ? redeemBindings(rewardId, triggers, actions) : null);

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
      const [rewards, apps] = await Promise.all([getViewerRewards(), getApps()]);
      setData(rewards);
      rewardsSucceeded();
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
      const before = new Set(data.rewards.map(reward => reward.id));
      const next = editingId
        ? await updateViewerReward(editingId, rewardForm)
        : await createViewerReward(rewardForm);
      applyRewards(next);
      // A new reward stays open, now as itself, so "On redeem" can be set right away:
      // one place to make a redeem that does something.
      const created = editingId ? null : next.rewards.find(reward => !before.has(reward.id)) ?? null;
      if (created) {
        setEditingId(created.id);
        resetRewardForm(formFromReward(created));
        setMessage('Reward created on Twitch. Now pick what a redeem does, under On redeem.');
      } else {
        setShowEditor(false);
        setEditingId(null);
        resetRewardForm(EMPTY_REWARD);
        setMessage(editingId ? 'Reward updated on Twitch.' : 'Reward created on Twitch.');
      }
    } catch (saveError) {
      setError(errorMessage(saveError, 'Could not save reward.'));
    } finally {
      setBusyId(null);
    }
  };

  // "On redeem" → Create: the Action (made or reused) and the reward trigger, in one go.
  const handleCreateRedeem = (reward: ViewerReward, choice: RedeemChoice) => {
    if (!triggers || !actions) return;
    setRedeemBusy(true);
    setError(null);
    setMessage(null);
    void createRedeemBinding(reward, choice, { actions, triggers }, { createMediaAsset, createAction, createAutomationTrigger, deleteAction })
      .then(async result => {
        const asset = result.createdAsset;
        if (asset) {
          setAssets(current => (current ? [...current, asset] : [asset]));
          setDiscovered(current => (current ? { ...current, configuredSrcs: [...current.configuredSrcs, asset.src] } : current));
        }
        // Known at once, even if the reload below fails, so a second Create is refused.
        setTriggers(current => (current ? [...current, result.trigger] : current));
        if (result.createdAction) setActions(current => (current ? [...current, result.action] : current));
        await loadAutomation();
        setMessage(`"${reward.title}" now fires the trigger "${result.trigger.name}", which runs "${result.action.name}"${result.createdAction ? ' (new action)' : ''}.`);
        nav.refreshRail();
      })
      .catch(caught => {
        setError(errorMessage(caught, 'Could not set up the redeem.'));
        // A failed Create removes the Action it made, but a loose file it added to the
        // library stays: reload, so the lists match the server and a retry reuses it.
        void loadAutomation();
        void getMediaAssets().then(setAssets, () => undefined);
        void getDiscoveredMedia().then(setDiscovered, () => undefined);
      })
      .finally(() => setRedeemBusy(false));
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
              redeem={(() => { const bindings = bindingsFor(reward.id); return bindings ? redeemSummary(bindings) : null; })()}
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
          <p className="reward-group-switch-note" data-testid="reward-group-switch-note">
            To turn a group on and off with the game you stream, give it to a module in <SettingsLink section="modules" />.
          </p>
        </div>

        {showEditor ? (
          <div className="set-group">
            <RewardEditor
              categories={data.categories}
              form={rewardForm}
              editing={Boolean(editingId)}
              busy={Boolean(busyId)}
              onRedeem={(() => {
                const editingReward = editingId ? data.rewards.find(reward => reward.id === editingId) ?? null : null;
                if (!editingReward) {
                  return <p className="set-sub">Create the reward first. It stays open here, and you pick what a redeem does next.</p>;
                }
                return (
                  <OnRedeem
                    bindings={bindingsFor(editingReward.id) ?? []}
                    listsLoaded={triggers !== undefined && actions !== undefined}
                    listsFailed={automationFailed}
                    onRetry={() => void loadAutomation()}
                    needsInput={editingReward.isUserInputRequired}
                    mediaOptions={mediaOptions}
                    busy={redeemBusy || Boolean(busyId)}
                    onCreate={choice => handleCreateRedeem(editingReward, choice)}
                    onOpenTrigger={id => nav.openIn('automation', id)}
                    onOpenAction={id => nav.openIn('actions', id)}
                  />
                );
              })()}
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
