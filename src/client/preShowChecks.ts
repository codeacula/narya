import type { ChecklistsState, GoLiveSettings, DiscordStatus, StreamInfo } from '../shared/api';
import type { SettingsRoute } from './routing';
import type { LiveValueStatus } from './liveValue';

/**
 * The pre-show "ready to go live" list at the top of Live controls while offline. Built
 * only from state Narya already has; nothing here is a new probe. Each check is ok, a
 * warning with a one-tap fix, or unknown (its source could not be read, which is not
 * the same as failing it).
 */

export type PreShowFix =
  | { kind: 'settings'; route: SettingsRoute; label: string }
  | { kind: 'stream-info'; label: string }
  | { kind: 'checklist-on'; checklistId: string; label: string };

export type PreShowCheck = {
  id: 'obs' | 'twitch' | 'stream-info' | 'discord' | 'checklist';
  state: 'ok' | 'warn' | 'unknown';
  label: string;
  /** A short fact beside the label: the category, the channel, the list. */
  detail?: string;
  fix?: PreShowFix;
};

/** A fetched value with its load state. `value` is meaningful only when `loaded`. */
export type Loaded<T> = { status: LiveValueStatus; value: T | null };

export type PreShowInputs = {
  /** False until the first dashboard status lands: its OBS/Twitch flags are placeholders. */
  statusKnown: boolean;
  obsConnected: boolean;
  twitchAuthenticated: boolean;
  streamInfo: Loaded<Pick<StreamInfo, 'title' | 'category'>>;
  goLive: Loaded<Pick<GoLiveSettings, 'discordChannelId' | 'discordChannelName'>>;
  discord: Loaded<Pick<DiscordStatus, 'botTokenConfigured'>>;
  checklists: Loaded<ChecklistsState>;
  /** The live Twitch category as the module coordinator last established it. */
  gameId: string | null;
  gameName: string | null;
};

const CONNECTIONS: PreShowFix = { kind: 'settings', route: 'settings', label: 'connections' };

function obsCheck({ statusKnown, obsConnected }: PreShowInputs): PreShowCheck {
  if (!statusKnown) return { id: 'obs', state: 'unknown', label: 'OBS' };
  return obsConnected
    ? { id: 'obs', state: 'ok', label: 'OBS connected' }
    : { id: 'obs', state: 'warn', label: 'OBS not connected', fix: CONNECTIONS };
}

function twitchCheck({ statusKnown, twitchAuthenticated }: PreShowInputs): PreShowCheck {
  if (!statusKnown) return { id: 'twitch', state: 'unknown', label: 'Twitch sign-in' };
  return twitchAuthenticated
    ? { id: 'twitch', state: 'ok', label: 'Twitch signed in' }
    : { id: 'twitch', state: 'warn', label: 'Twitch not signed in', fix: { kind: 'settings', route: 'settings', label: 'sign in' } };
}

function streamInfoCheck({ streamInfo }: PreShowInputs): PreShowCheck {
  const fix: PreShowFix = { kind: 'stream-info', label: 'edit' };
  if (streamInfo.status !== 'loaded' || !streamInfo.value) {
    return { id: 'stream-info', state: 'unknown', label: 'Title & category', detail: streamInfo.status === 'failed' ? 'could not read' : undefined, fix };
  }
  const title = streamInfo.value.title.trim();
  const category = streamInfo.value.category.trim();
  if (title && category) return { id: 'stream-info', state: 'ok', label: 'Title & category', detail: category };
  const label = !title && !category ? 'No title or category' : !title ? 'No stream title' : 'No category set';
  return { id: 'stream-info', state: 'warn', label, fix };
}

function discordCheck({ goLive, discord }: PreShowInputs): PreShowCheck {
  if (goLive.status === 'failed' || discord.status === 'failed') {
    return { id: 'discord', state: 'unknown', label: 'Discord go-live post', detail: 'could not read' };
  }
  if (goLive.status !== 'loaded' || discord.status !== 'loaded' || !goLive.value || !discord.value) {
    return { id: 'discord', state: 'unknown', label: 'Discord go-live post' };
  }
  if (!goLive.value.discordChannelId) {
    return { id: 'discord', state: 'warn', label: 'No Discord go-live channel', fix: { kind: 'settings', route: 'golive', label: 'set up' } };
  }
  if (!discord.value.botTokenConfigured) {
    return { id: 'discord', state: 'warn', label: 'Discord bot not set up', fix: CONNECTIONS };
  }
  const name = goLive.value.discordChannelName;
  return { id: 'discord', state: 'ok', label: 'Discord go-live post', detail: name ? `#${name}` : undefined };
}

/**
 * The current game's checklist on stream. "The current game's" list is the one linked
 * to the live category, else the active list; with neither there is nothing to check
 * and the row is left out rather than passed.
 */
function checklistCheck({ checklists, gameId, gameName }: PreShowInputs): PreShowCheck | null {
  if (checklists.status === 'failed') return { id: 'checklist', state: 'unknown', label: 'Checklist on stream', detail: 'could not read' };
  if (checklists.status !== 'loaded' || !checklists.value) return null;
  const state = checklists.value;
  const linked = gameId ? state.lists.find(list => list.games.some(game => game.id === gameId)) : undefined;
  const target = linked ?? state.lists.find(list => list.id === state.activeChecklistId);
  if (!target) return null;
  const onStream = state.activeChecklistId === target.id && state.showOnStream;
  if (onStream) return { id: 'checklist', state: 'ok', label: 'Checklist on stream', detail: target.title };
  const forWhat = linked && gameName ? gameName : target.title;
  return {
    id: 'checklist',
    state: 'warn',
    label: `Checklist for ${forWhat} not on stream`,
    fix: { kind: 'checklist-on', checklistId: target.id, label: 'turn on' },
  };
}

export function preShowChecks(inputs: PreShowInputs): PreShowCheck[] {
  const checks: Array<PreShowCheck | null> = [
    obsCheck(inputs),
    twitchCheck(inputs),
    streamInfoCheck(inputs),
    discordCheck(inputs),
    checklistCheck(inputs),
  ];
  return checks.filter((check): check is PreShowCheck => check !== null);
}

/** "3 of 4 ready" for the section head; unknown checks are not counted as ready. */
export function preShowTally(checks: readonly PreShowCheck[]): string {
  const ok = checks.filter(check => check.state === 'ok').length;
  return ok === checks.length ? 'all set' : `${ok} of ${checks.length} ready`;
}
