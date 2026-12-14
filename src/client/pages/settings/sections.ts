import { pathForDashboardRoute, type SettingsRoute } from '../../routing';
import { loadStoredJson, saveStoredJson } from '../../storage';

/**
 * Every settings section, in rail order. This is the only place a section is declared:
 * the left rail renders from it, `SettingsHeader` takes each page's eyebrow, title, and
 * intro from it, and `SettingsShell` picks the body by id. Adding a section here and to
 * the shell's switch is the whole job — there is no second list to keep in step.
 *
 * Grouped by job: what you set up for the show, what reacts on its own (AI sits here: it
 * powers a step), what plays and speaks, and how Narya reaches the channel. Advanced holds
 * the sections most installs never use (Apps, Modules): hidden from the rail until the
 * operator shows them or one holds something, and still reachable by URL and search.
 */
export type SettingsGroupId = 'stream' | 'automation' | 'playback' | 'channel' | 'advanced';

export type SettingsSection = {
  id: SettingsRoute;
  group: SettingsGroupId;
  /** The rail entry. Short — it sits in a 236px column. */
  label: string;
  title: string;
  blurb: string;
  /**
   * Extra words the rail search matches, beyond the label, title and group: what an
   * operator might type looking for this page ("obs", "discord", "sound"). Lower case.
   */
  keywords: ReadonlyArray<string>;
  /**
   * A list/editor page (Workbench.tsx): the list runs the full height beside its
   * editor, and the page owns the canvas rather than scrolling inside it
   * (`.settings-canvas--workbench`).
   */
  workbench?: boolean;
};

export const SETTINGS_GROUPS: ReadonlyArray<{ id: SettingsGroupId; label: string }> = [
  { id: 'stream', label: 'stream' },
  { id: 'automation', label: 'automation' },
  { id: 'playback', label: 'playback' },
  { id: 'channel', label: 'channel' },
  { id: 'advanced', label: 'advanced' },
];

export const SETTINGS_SECTIONS: ReadonlyArray<SettingsSection> = [
  {
    id: 'golive',
    group: 'stream',
    label: 'Go live',
    title: 'Go live',
    blurb: 'What happens the moment Twitch confirms you are live: the Discord announcement, the scene OBS starts from, and whether an ad runs.',
    keywords: ['discord', 'announcement', 'obs', 'start', 'online', 'ad', 'commercial'],
  },
  {
    id: 'scenes',
    group: 'stream',
    label: 'Scenes',
    title: 'Scene text',
    blurb: 'The words on the Starting soon, Be right back and Ending scenes. Leave a field blank to use the default shown in it. Saving updates the scenes on stream right away, no OBS refresh needed.',
    keywords: ['starting soon', 'brb', 'be right back', 'ending', 'holding', 'overlay', 'text'],
  },
  {
    id: 'winddown',
    group: 'stream',
    label: 'Wind-down',
    title: 'Wind-down',
    blurb: 'Signals that the stream is wrapping up, a set number of minutes before your planned end — a title suffix and a countdown overlay. Twitch has no API to block an incoming raid, so this never stops one; a raid during wind-down still gets its full on-screen celebration.',
    keywords: ['ending', 'countdown', 'title', 'suffix', 'raid'],
  },
  {
    id: 'checklists',
    group: 'stream',
    label: 'Checklists',
    title: 'Checklists',
    blurb: 'Lists of things to do in a game, to tick off on stream. Link a list to its Twitch categories and it becomes the active one when you switch to that game; any other game leaves no list active. Pick one by hand from the dashboard and it holds until the category changes.',
    keywords: ['goals', 'todo', 'game', 'overlay'],
  },
  {
    id: 'categories',
    group: 'stream',
    label: 'Categories',
    title: 'Stream categories',
    blurb: 'Tags you set on a category replace your stream tags automatically when you switch to it in Stream Info.',
    keywords: ['game', 'tags', 'stream info'],
  },
  {
    id: 'automation',
    group: 'automation',
    label: 'Triggers',
    title: 'Triggers',
    blurb: 'A trigger is a source that fires one action. A trigger with no module is global — always armed. A module-scoped one only fires while its module is the active one.',
    keywords: ['command', 'chat command', 'slash', 'reward', 'alert', 'event', 'cooldown', 'redeem'],
    workbench: true,
  },
  {
    id: 'actions',
    group: 'automation',
    label: 'Actions',
    title: 'Actions',
    blurb: 'An action is a named, reusable list of steps. Triggers run one; you can also run one by hand to test it. Each step’s delay is measured from the start of the run, not from the previous step — so text, media, and speech can land together.',
    keywords: ['steps', 'alert', 'shoutout', 'quick actions'],
    workbench: true,
  },
  {
    id: 'counters',
    group: 'automation',
    label: 'Counters',
    title: 'Counters',
    blurb: 'Durable tallies — deaths, wipes, bits of running-joke bookkeeping. An action step moves one; put {counter:key} in any template or in your stream status to show it.',
    keywords: ['deaths', 'tally', 'count'],
  },
  {
    id: 'quotes',
    group: 'automation',
    label: 'Quotes',
    title: 'Quotes',
    blurb: 'The quote book. Each quote has a number, an optional keyword, and a count of how often it has been pulled up. Wire the commands that save and announce them in Actions.',
    keywords: ['quote book', '!quote'],
  },
  {
    id: 'ai',
    group: 'automation',
    label: 'AI',
    title: 'AI',
    blurb: 'The model behind LLM steps. The API key is stored on the backend and never sent back to this page.',
    keywords: ['llm', 'model', 'api key', 'prompt'],
  },
  {
    id: 'content',
    group: 'playback',
    label: 'Media',
    title: 'Media',
    blurb: 'The clips and sounds Narya is allowed to play. Tablet pads and every play-media step play them from here.',
    keywords: ['sound', 'clip', 'video', 'audio', 'assets', 'pads', 'soundboard', 'library'],
    workbench: true,
  },
  {
    id: 'queues',
    group: 'playback',
    label: 'Queues',
    title: 'Playback queues',
    blurb: 'Everything that takes the screen or the speakers waits its turn in a queue: one item at a time per queue, queues side by side, and one video on screen at a time across all of them. Pick an Action’s queue in its editor. A queue Actions still use cannot be deleted.',
    keywords: ['queue', 'alerts', 'pause', 'skip', 'order', 'waiting'],
  },
  {
    id: 'speech',
    group: 'playback',
    label: 'Speech',
    title: 'Speech',
    blurb: 'Which speech engine speaks, where it lives, and the voice behind !tts and every speak step. Test it here before a viewer does.',
    keywords: ['tts', 'speech engine', 'tengwar', 'kokoro', 'voice', 'text to speech'],
  },
  {
    id: 'settings',
    group: 'channel',
    label: 'Connections',
    title: 'Connections',
    blurb: 'Sign in to Twitch, then point Narya at OBS and Discord. Saving reconnects only the service you changed — no restart.',
    keywords: ['twitch', 'obs', 'discord', 'sign in', 'oauth', 'credentials', 'channel'],
  },
  {
    id: 'rewards',
    group: 'channel',
    label: 'Viewer rewards',
    title: 'Viewer rewards',
    blurb: 'Create and organize Twitch Channel Points rewards, and set what each one does when it is redeemed. Switch a reward group to turn its manageable rewards on or off together.',
    keywords: ['channel points', 'redeem', 'reward groups', 'on redeem'],
  },
  {
    id: 'apps',
    group: 'advanced',
    label: 'Apps',
    title: 'Apps',
    blurb: 'External apps that trade events with Narya over Redis: the Redis connection, then the apps allowed on it. \'narya\' and \'manual\' are reserved source names; register anything else here, then tag it on a reward in Viewer rewards.',
    keywords: ['redis', 'external', 'token', 'events', 'event bus'],
  },
  {
    id: 'modules',
    group: 'advanced',
    label: 'Modules',
    title: 'Category modules',
    blurb: 'A module owns Twitch categories and channel-point reward groups. Switching game deactivates one module and activates another, turning its reward groups on and the outgoing module’s off.',
    keywords: ['category', 'game', 'reward groups'],
    workbench: true,
  },
];

const BY_ID = new Map(SETTINGS_SECTIONS.map(section => [section.id, section]));

export function settingsSection(id: SettingsRoute): SettingsSection {
  const section = BY_ID.get(id);
  if (!section) throw new Error(`Unknown settings section: ${id}`);
  return section;
}

export type SettingsLinkTarget = {
  section: SettingsRoute;
  /** The section's URL, the same one the rail navigates to. */
  href: string;
  /** "Settings → Media": the rail's own label for the section. */
  label: string;
};

/**
 * A pointer to a settings section, built from this registry. Copy that sends the
 * operator somewhere ("add sound buttons in Settings → Media") uses this, through
 * `<SettingsLink>` (ui/settingsLink.tsx), never a typed-out path: hand-written ones went
 * stale when Content became Media and Automation became Triggers.
 * `settingsLink.test.ts` fails on any "Settings →" written into source.
 */
export function settingsLink(id: SettingsRoute): SettingsLinkTarget {
  const section = settingsSection(id);
  return { section: id, href: pathForDashboardRoute(id), label: `Settings → ${section.label}` };
}

export function sectionsInGroup(group: SettingsGroupId): SettingsSection[] {
  return SETTINGS_SECTIONS.filter(section => section.group === group);
}

/** The eyebrow a section's header shows: its rail group's label ("media & voice"). */
export function settingsGroupLabel(group: SettingsGroupId): string {
  return SETTINGS_GROUPS.find(entry => entry.id === group)?.label ?? group;
}

/**
 * Whether a section answers the rail search. Every word typed has to appear somewhere
 * in the label, the title, the group's label or the keywords, so "obs scene" narrows
 * rather than widens. Case and surrounding space do not matter; an empty query matches
 * everything.
 */
export function sectionMatches(section: SettingsSection, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const haystack = [section.label, section.title, settingsGroupLabel(section.group), ...section.keywords]
    .join(' ')
    .toLowerCase();
  return words.every(word => haystack.includes(word));
}

export type RailGroup = { id: SettingsGroupId; label: string; sections: SettingsSection[] };

export type RailVisibility = {
  /** "Show advanced sections" is on. */
  showAdvanced?: boolean;
  /**
   * Advanced sections shown whatever the switch says: one that holds something (an app,
   * a module, a Redis URL), and the one the operator is standing on.
   */
  alwaysShow?: ReadonlySet<SettingsRoute>;
};

/**
 * The rail as drawn for a search: each group with the sections that match, in rail
 * order. A group left with nothing is dropped, so a search does not leave a column of
 * empty headings. With no search, an Advanced section is drawn only when the switch is on
 * or it is in `alwaysShow`; a search finds them either way, so "redis" still leads to Apps.
 */
export function railGroups(query: string, visibility: RailVisibility = {}): RailGroup[] {
  const searching = query.trim() !== '';
  const shown = (section: SettingsSection) => searching
    || section.group !== 'advanced'
    || visibility.showAdvanced === true
    || (visibility.alwaysShow?.has(section.id) ?? false);
  return SETTINGS_GROUPS
    .map(group => ({
      ...group,
      sections: sectionsInGroup(group.id).filter(section => shown(section) && sectionMatches(section, query)),
    }))
    .filter(group => group.sections.length > 0);
}

/** The advanced sections the switch hides. */
export const ADVANCED_SECTIONS: ReadonlyArray<SettingsRoute> = SETTINGS_SECTIONS
  .filter(section => section.group === 'advanced')
  .map(section => section.id);

/** localStorage key for "Show advanced sections" (per browser, like the dashboard's tab). */
export const ADVANCED_SECTIONS_KEY = 'settingsShowAdvanced';

/** Off unless the operator turned it on in this browser. */
export function loadShowAdvanced(): boolean {
  return loadStoredJson(ADVANCED_SECTIONS_KEY, raw => raw === true, () => false);
}

export function saveShowAdvanced(show: boolean): void {
  saveStoredJson(ADVANCED_SECTIONS_KEY, show);
}

/**
 * Whether a key press should jump to the rail search: a bare `/` typed anywhere that is
 * not already taking text, so a `/` in a template field or a slash command still types.
 */
export function isRailSearchShortcut(event: {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  /** The focused element's tag name, upper case as the DOM reports it. */
  targetTag?: string;
  targetEditable?: boolean;
}): boolean {
  if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey) return false;
  if (event.targetEditable) return false;
  const tag = (event.targetTag ?? '').toUpperCase();
  return tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT';
}
