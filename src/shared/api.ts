import type { ViewerRole } from './roles';

/**
 * Error code the auth middleware attaches when it rejects the dashboard token
 * itself. Routes 401 for their own reasons too ("Twitch login is required."), so
 * the status alone cannot tell the client which credential is at fault — only a
 * response carrying this code means "the token you sent is missing or stale".
 */
export const INVALID_DASHBOARD_TOKEN = 'invalid_dashboard_token';

export type ChatMessage = {
  id: string;
  channel: string;
  username: string;
  displayName: string;
  color: string | null;
  message: string;
  receivedAt: string;
  deletedAt: string | null;
  deletedReason: string | null;
  badges: Record<string, string> | null;
  emotes: Record<string, string[]> | null;
  isFirstTimer: boolean;
  isFirstThisSession: boolean;
  isFirstEver: boolean;
  isExiting?: boolean;
  /** Stream session the message was sent during. Null when sent off-stream. */
  sessionId?: string | null;
};

export type ChatModerationEvent = {
  type: 'message.deleted' | 'user.timeout' | 'user.ban' | 'chat.clear';
  channel: string;
  messageId?: string;
  username?: string;
  deletedAt: string;
  deletedReason: string;
};

export type AutomodHold = {
  id: string;
  channel: string;
  username: string;
  displayName: string;
  message: string;
  category: string | null;
  level: number | null;
  heldAt: string;
  resolvedAt: string | null;
  resolution: 'allowed' | 'denied' | 'expired' | null;
  resolvedBy: string | null;
};

export type AutomodQueue = {
  pending: AutomodHold[];
  recentlyResolved: AutomodHold[];
};

export type MusicInfo = {
  status: 'playing' | 'paused' | 'stopped' | 'unavailable';
  playerName: string | null;
  artist: string | null;
  title: string | null;
  album: string | null;
  source: 'playerctl' | 'manual' | 'none';
  updatedAt: string;
};

export type SoundPlayback = {
  id: string;
  src: string;
  volume?: number;
  /** Stop playback this many ms in. Absent = play to the end. */
  maxDurationMs?: number;
};

/**
 * `media:stop` (POST /api/media/stop, operator-only): stop every sound, clip and TTS line
 * playing on stream, and any clip waiting for the screen. Overlays obey it; nothing else
 * is on the payload.
 */
export type MediaStop = {
  /** RFC3339 (server clock). */
  stoppedAt: string;
};

/**
 * POST /api/media/stop's answer (operator-only; the overlays get only `MediaStop`). Stop
 * all is a hold: what each queue was playing went back to the front of it, and every
 * queue that was not already paused is paused. `held` names the queues Stop all paused,
 * the ones Resume all (POST /api/queues/resume-all) will resume.
 */
export type StopAllResult = MediaStop & {
  held: string[];
  queues: PlaybackQueuesState;
};

/**
 * `playback:stop` (an overlay event): a playback queue cut this item short (Skip, Stop
 * all, its queue deleted). Each overlay stops only what it is playing for that item,
 * matched against the `queueItemId` it was handed (the item id or one of its part ids,
 * `belongsToQueueItem` in shared/queueIds.ts), and leaves everything else playing. The
 * random item id is the whole payload: no label, viewer or trigger.
 */
export type PlaybackStop = { itemId: string };

/**
 * Playback queues (server/playbackQueue.ts, server/queues.ts). Everything that takes the
 * screen or the speakers waits its turn in one: each queue plays one item at a time, in
 * order; queues play side by side; and only one video is on screen at a time across all
 * of them. A paused queue holds what arrives and plays it in order on resume.
 */
export type PlaybackQueueItemKind = 'alert' | 'clip' | 'sound' | 'text' | 'tts' | 'action';

/**
 * One thing a queue item will put on the overlays, as of when it was queued: a media
 * asset (its label and file), a banner's text, or a spoken line. Display only.
 */
export type PlaybackQueuePlayPart =
  | { kind: 'media'; label: string; src: string; video: boolean }
  | { kind: 'text'; text: string }
  | { kind: 'tts'; text: string };

export type PlaybackQueueItemView = {
  id: string;
  /** Operator-facing, e.g. "Play: dinosaur · sorlus". */
  label: string;
  kind: PlaybackQueueItemKind;
  /** Where it came from (trigger name/kind, viewer), or null when unknown. */
  source: string | null;
  /** Video items take the one on-screen video slot. */
  video: boolean;
  /** RFC3339 (server clock). */
  enqueuedAt: string;
  /** RFC3339 when it started playing; null while it waits. */
  startedAt: string | null;
  /**
   * What it will show or say (banners and spoken lines), rendered when it was QUEUED.
   * Display only: the overlay gets the play-time render, which can differ (a counter
   * that moved while the item waited). Null when it has no text.
   */
  preview: string | null;
  /** Everything it will play, as of when it was queued. Empty when unknown. */
  plays: PlaybackQueuePlayPart[];
  /** The Action this item runs, when it is one. */
  action: { id: string; name: string } | null;
  /** The trigger that fired it ("Manual run", a reward, the `!tts` viewer command), when known. */
  trigger: { name: string; kind: string } | null;
  /** The viewer it is for, when known. */
  viewer: { login: string | null; displayName: string | null } | null;
  /** How long it should play, in ms; null when a part's length is unknown. */
  expectedMs: number | null;
  /** How long the engine waits for the overlay to report it done, from its start. */
  timeoutMs: number;
  /**
   * The automation run (`automation_runs.id`) this item is the queued half of, when a
   * trigger fired it. The run row lists the item's id back (`queue_item_ids`).
   */
  runId: string | null;
  /** The channel-point redemption behind it, and what Narya did about its status. */
  redemption: PlaybackQueueRedemption | null;
};

/**
 * What Narya did with a queued redeem's Twitch status (redemptionStatus.ts):
 * - `pending`: Narya's reward; it is marked when the item ends
 * - `fulfilled`: it played, and Twitch has it FULFILLED
 * - `refunded`: it was skipped, removed, cleared or failed, and Twitch CANCELED it (the
 *   viewer got the points back)
 * - `unconfirmed`: it timed out (no overlay reported it), so it was left UNFULFILLED in
 *   Twitch's request queue for the operator to judge
 * - `untouched`: not a reward Narya created (Twitch lets only the creating app change
 *   it), or Twitch had already fulfilled it (the reward skips the request queue)
 * - `error`: Narya asked Twitch and it refused or failed (`detail` says why); playback
 *   was not affected
 */
export type PlaybackQueueRedemptionStatus = 'pending' | 'fulfilled' | 'refunded' | 'unconfirmed' | 'untouched' | 'error';

export type PlaybackQueueRedemption = {
  /** Twitch's redemption id (EventSub `event.id`). */
  id: string;
  status: PlaybackQueueRedemptionStatus;
  detail: string | null;
};

/**
 * How a finished item left its queue:
 * - `played`: the overlays reported it done
 * - `timed_out`: nothing reported it done before its timeout (is the overlay loaded?)
 * - `skipped`: the operator skipped it while it played
 * - `removed`: the operator removed it while it waited
 * - `cleared`: the operator cleared the queue while it waited
 * - `stopped`: Stop all cut it while it played. It went back to the front of its queue
 *   (under a new id) and plays again when the queue is resumed, so this is not where it
 *   ended. A deleted queue's items also end `stopped`, for good.
 * - `failed`: it could not start, or a part failed to play and nothing reached the
 *   viewer (`error` says why)
 * - `partial`: a part failed (`error` says which) but another reached the viewer (an
 *   overlay acked it). It counts as delivered: its redeem is fulfilled, not refunded.
 * - `dropped`: it arrived while its queue already held its `maxWaiting` (`error` says
 *   so) and never waited at all. A redeem is refunded.
 */
export type PlaybackQueueOutcome = 'played' | 'timed_out' | 'skipped' | 'removed' | 'cleared' | 'stopped' | 'failed' | 'partial' | 'dropped';

export type PlaybackQueueHistoryItem = PlaybackQueueItemView & {
  /** RFC3339 when it left the queue. */
  finishedAt: string;
  outcome: PlaybackQueueOutcome;
  /** What went wrong, for `failed` and `partial`; why, for `dropped` (and any part error on another outcome). */
  error: string | null;
};

/** How many finished items each queue remembers (in memory; a restart forgets them). */
export const PLAYBACK_QUEUE_HISTORY_LIMIT = 50;

export type PlaybackQueueView = {
  id: string;
  name: string;
  position: number;
  paused: boolean;
  /**
   * Paused by Stop all (not by the operator): Resume all resumes it. Resuming it on its
   * own clears this. A queue the operator had paused before Stop all is never this.
   */
  heldByStopAll: boolean;
  /**
   * The most items it holds waiting (the one playing does not count). An item arriving
   * when that many already wait is dropped (`dropped` in its history; a redeem is
   * refunded). Items already waiting are never dropped, so a Stop all hold that puts the
   * cut item back can leave one over. Null = no limit.
   */
  maxWaiting: number | null;
  /** What is playing now, or null. */
  current: PlaybackQueueItemView | null;
  /** Oldest first: the next to play is waiting[0]. */
  waiting: PlaybackQueueItemView[];
  /** The next item is a video, held because another queue's video is on screen. */
  waitingForVideo: boolean;
  /** Finished items, newest first, at most PLAYBACK_QUEUE_HISTORY_LIMIT. */
  history: PlaybackQueueHistoryItem[];
  createdAt: string;
  updatedAt: string;
};

/**
 * GET /api/queues and the `queues:updated` event (operator-only; never on the overlay
 * allowlist — labels carry viewer logins and trigger names). Ordered by position.
 */
export type PlaybackQueuesState = {
  queues: PlaybackQueueView[];
};

/**
 * The seeded Media queue's fixed id (the server's SEEDED_QUEUE_IDS.media). The "Pause
 * Media queue" control on the dashboard and tablet acts on this queue, whatever it has
 * been renamed to. It replaced the master media mute: pausing holds a redeem in the
 * queue until resume, where the mute dropped it.
 */
export const MEDIA_QUEUE_ID = 'media';

export type PlaybackQueueCreate = { name: string };
export type PlaybackQueueRename = { name: string };
/**
 * PATCH /api/queues/:id: rename it, set its max waiting, or both. `maxWaiting` null (or
 * absent from a body that only renames) is no limit; otherwise a whole number from 1 to
 * PLAYBACK_QUEUE_MAX_WAITING_LIMIT.
 */
export type PlaybackQueueUpdate = { name?: string; maxWaiting?: number | null };
/** The highest max waiting a queue may have. */
export const PLAYBACK_QUEUE_MAX_WAITING_LIMIT = 500;
/** PUT /api/queues/order: every queue id, in the new order. */
export type PlaybackQueueOrder = { ids: string[] };

/**
 * POST /api/overlay/queue-finished — the one write the overlay token may make: report
 * that the item it was told to play has finished. Finishing an id that is not playing
 * (already finished, skipped, timed out, or never issued) changes nothing.
 */
export type PlaybackQueueFinished = { itemId: string };

export type SoundButton = {
  id: string;
  label: string;
  filename: string;
};

export type SoundButtonUpdate = {
  label: string;
  filename: string;
};

export type ClipButton = {
  id: string;
  label: string;
  filename: string;
};

export type ClipButtonUpdate = {
  label: string;
  filename: string;
};

/**
 * `scenes` is whatever OBS currently reports, so it is empty while OBS is
 * disconnected — there is no operator-maintained scene list to fall back on.
 * `scenePrefix` is the configured convention (default "Scene - ") that marks a
 * scene as one the operator switches between; the dashboard and tablet filter
 * their scene buttons by it and strip it from the label.
 */
export type ObsStatus = {
  connected: boolean;
  scenes: string[];
  scenePrefix: string;
  currentProgramScene: string | null;
  currentPreviewScene: string | null;
  studioMode: boolean;
  lastError: string | null;
  updatedAt: string;
};

export type ControlResponse = {
  ok: boolean;
  obsStatus?: ObsStatus;
};

export type Viewer = {
  login: string;
  display: string;
  color: string;
  realName: string;
  tags: string[];
  roles: string[];
  followed: string;
  subbed: string;
  seen: string;
  msgs: number;
  accountAge: string;
  note: string;
  recent: Array<{ t: string; ago: string; kind?: string; emotes?: Record<string, string[]> | null }>;
};

export type ViewerProfileUpdate = {
  realName: string;
  tags: string[];
  note: string;
};

// Live Twitch-sourced viewer facts, fetched on demand for the viewer page.
// Each field is a display-ready string (or 'not available' when unknown).
export type ViewerDetails = {
  followed: string;
  subbed: string;
  accountAge: string;
};

export type ChatEntry = {
  id: string;
  user: string;
  text: string;
  time: string;
  /** ISO timestamp; `time` is a display-only clock string. */
  at?: string;
  /** Stream session the message was sent during. Null when sent off-stream. */
  sessionId?: string | null;
  highlight?: 'first-session' | 'first-ever' | 'broadcaster' | 'sub' | 'mod' | 'vip';
  kind?: 'whisper';
  /** Twitch emote positions (emoteId → ["start-end", …]) for inline emote rendering. */
  emotes?: Record<string, string[]> | null;
  /** Set once the message was deleted on Twitch or its author timed out/banned. The
   *  dashboard keeps showing it, marked, with the reason; the overlay hides it. */
  deletedAt?: string | null;
  deletedReason?: string | null;
};

export type WhisperMessage = {
  id: string;
  fromLogin: string;
  fromDisplayName: string;
  text: string;
  receivedAt: string;
};

export type StreamEvent = {
  id: string;
  kind: 'raid' | 'gift' | 'sub' | 'cheer' | 'follow' | 'redeem' | 'ad_break';
  /** Twitch display name. */
  actor: string;
  detail: string;
  ago: string;
  tone: string;
  receivedAt?: string;
  /** Stream session the event belongs to. Null for events recorded off-stream or before sessions were tracked. */
  sessionId?: string | null;
  /** The actor's Twitch login (lowercase). Null for anonymous events and rows recorded before logins were stored. */
  login?: string | null;
  /** Raid viewers, gifted subs, or cheered bits. Null for kinds without a count and for older rows. */
  amount?: number | null;
};

/** One person to thank at the end of the stream, with everything they did this session. */
export type SessionShoutout = {
  /** Twitch display name. */
  actor: string;
  /** Twitch login, or null for rows recorded before logins were stored. */
  login: string | null;
  kinds: string[];
  detail: string;
  firstAt: string;
  lastAt: string;
};

export type StreamEventUpdate = {
  id: string;
  detail: string;
  tone: string;
};

export type DashboardStatus = {
  channel: string;
  chatConnection: 'CONNECTING' | 'OPEN' | 'CLOSING' | 'CLOSED' | 'UNKNOWN';
  obsConnected: boolean;
  eventSubConnected: boolean;
  eventSubError: string | null;
  redisConnected: boolean;
  lastPublishError: string | null;
  // Required EventSub subscriptions Twitch refused. Connected + non-empty = degraded:
  // the socket is up, but the events behind these types never arrive.
  eventSubFailedSubscriptions: string[];
  twitchAuthenticated: boolean;
  twitchAuthSource: 'oauth' | null;
  twitchTokenExpiresAt: string | null;
  twitchMissingScopes: string[];
  twitchBotAuthenticated: boolean;
  twitchBotAuthSource: 'oauth' | null;
  twitchBotTokenExpiresAt: string | null;
  twitchBotMissingScopes: string[];
  streamActive: boolean | null;
  uptimeSeconds: number | null;
  streamStartedAt: string | null;
  uptimeSource: 'twitch' | 'obs' | null;
  viewerCount: number | null;
  activeChatters: number;
  sessionChatters: number;
  knownChatters: number;
  streamSessionId: string | null;
  streamSessionStartedAt: string | null;
  bitrateKbps: number | null;
  congestion: number | null;
  totalFrames: number | null;
  droppedFrames: number | null;
  laggedFrames: number | null;
  adBreakEndsAt: string | null;
  adScheduleStatus: 'available' | 'not_configured' | 'missing_scope' | 'unauthorized' | 'unavailable';
  adScheduleError: string | null;
  nextAdAt: string | null;
  lastAdAt: string | null;
  adBreakDurationSeconds: number | null;
  prerollFreeTimeSeconds: number | null;
  snoozeCount: number | null;
  snoozeRefreshAt: string | null;
};

export type DiscordStatus = {
  clientIdConfigured: boolean;
  botTokenConfigured: boolean;
  ready: boolean;
  botUser: string | null;
  installUrl: string | null;
  error: string | null;
};

export type DiscordGuild = {
  id: string;
  name: string;
  icon: string | null;
};

export type DiscordChannel = {
  id: string;
  guildId: string;
  name: string;
  type: 'text' | 'announcement';
  position: number;
  parentId: string | null;
};

export type GoLiveSettings = {
  obsSceneName: string;
  discordGuildId: string;
  discordGuildName: string;
  discordChannelId: string;
  discordChannelName: string;
  discordMessage: string;
  updatedAt: string | null;
};

export type GoLiveSettingsUpdate = {
  obsSceneName: string;
  discordGuildId: string;
  discordGuildName: string;
  discordChannelId: string;
  discordChannelName: string;
  discordMessage: string;
};

export type GoLiveResult = {
  ok: boolean;
  obsStatus: ObsStatus;
};

export type StreamInfo = {
  broadcasterName: string;
  categoryId: string;
  category: string;
  title: string;
  tags: string[];
};

export type TwitchCategorySuggestion = {
  id: string;
  name: string;
  boxArtUrl: string | null;
};

// A category the user has saved to reuse; box art carries {width}x{height} placeholders.
export type SavedStreamCategoryInput = {
  id: string;
  name: string;
  boxArtUrl: string | null;
};

export type StreamCategoryRewardGroup = { id: string; name: string };

export type SavedStreamCategory = TwitchCategorySuggestion & {
  hidden: boolean;
  tags: string[];
  rewardGroups: StreamCategoryRewardGroup[];
};

export type StreamInfoUpdate = {
  title: string;
  category: string;
  categoryId?: string;
  tags: string[];
};

export type PrerollResult = {
  ok: boolean;
  durationSeconds: number;
  message: string | null;
  retryAfterSeconds: number | null;
  adBreakEndsAt: string;
};

export type ChatSendResult = {
  ok: boolean;
  messageId: string | null;
};

export type ChatSender = 'user' | 'bot';

export type TwitchUserActionResult = {
  ok: boolean;
  message: string;
};

export type RewardStreamCategory = {
  id: string;
  name: string;
};

export type ViewerRewardCategory = {
  id: string;
  name: string;
  enabled: boolean;
  rewardCount: number;
  defaultBackgroundColor: string | null;
  games: RewardStreamCategory[];
};

export type MediaKind = 'video' | 'audio';

/** A playable file discovered under public/clips or public/sounds. */
export type MediaFile = {
  src: string;
  label: string;
  kind: MediaKind;
  sizeBytes: number;
};

/** Kind, source, and volume of one asset to play. Despite the name, this is the payload for any play_media step now, not just reward redemptions. */
export type RewardMedia = {
  kind: MediaKind;
  src: string;
  volume: number;
  /** Stop playback this many ms in. Absent = play to the end. */
  maxDurationMs?: number;
};

export type MediaPlayback = RewardMedia & {
  id: string;
  actor?: string;
  /**
   * The ack id of one part of a playback-queue item (a banner, a sound, a spoken line).
   * The overlay reports it to POST /api/overlay/queue-finished when that part ends,
   * errors, or is refused, so the queue can move on. One item can have several parts
   * (an alert's banner and its sound); it finishes when all of them are reported.
   * Absent for tablet pads and anything else that is not from a queue.
   */
  queueItemId?: string;
};

/** Twitch events a `twitch_event` trigger can fire on. `sub` covers new subs and resubs. */
export type AlertEventKind = 'sub' | 'gift' | 'cheer' | 'raid' | 'follow';

export type ViewerReward = {
  id: string;
  title: string;
  prompt: string;
  cost: number;
  isEnabled: boolean;
  isPaused: boolean;
  isInStock: boolean;
  canManage: boolean;
  imageUrl: string | null;
  backgroundColor: string;
  categoryId: string | null;
  isUserInputRequired: boolean;
  skipQueue: boolean;
  globalCooldown: { enabled: boolean; seconds: number };
  maxPerStream: { enabled: boolean; max: number };
  maxPerUserPerStream: { enabled: boolean; max: number };
  source: string | null;
};

export type ViewerRewardsResponse = {
  categories: ViewerRewardCategory[];
  rewards: ViewerReward[];
};

export type ViewerRewardUpsert = {
  title: string;
  prompt: string;
  cost: number;
  isEnabled: boolean;
  isPaused: boolean;
  categoryId: string | null;
  isUserInputRequired: boolean;
  skipQueue: boolean;
  backgroundColor: string;
  globalCooldown: { enabled: boolean; seconds: number };
  maxPerStream: { enabled: boolean; max: number };
  maxPerUserPerStream: { enabled: boolean; max: number };
  source?: string;
};

export type ViewerRewardCategoryToggleResult = ViewerRewardsResponse & {
  updatedCount: number;
  skippedReadOnlyCount: number;
};

export type ChatbotCommandActionType = 'chat_reply' | 'llm_response' | 'sound_play' | 'obs_scene' | 'obs_transition';

export type ChatbotCommandActionPayload = {
  template?: string;
  soundId?: string;
  sceneName?: string;
};

export type ChatbotCommandAction = {
  id: string;
  type: ChatbotCommandActionType;
  enabled: boolean;
  position: number;
  payload: ChatbotCommandActionPayload;
};

export type ChatbotCommandActionInput = {
  type: ChatbotCommandActionType;
  enabled: boolean;
  payload: ChatbotCommandActionPayload;
};

export type ChatbotCommand = {
  id: string;
  enabled: boolean;
  command: string;
  actions: ChatbotCommandAction[];
  updatedAt: string;
};

export type ChatbotCommandUpsert = {
  enabled: boolean;
  command: string;
  actions: ChatbotCommandActionInput[];
};

export type LlmProviderId = 'opencode-go' | 'openai' | 'local' | 'custom';
export type LlmApiFormat = 'responses' | 'chat_completions';

/** One provider's saved profile. The key itself never leaves the server. */
export type LlmProviderProfile = {
  id: LlmProviderId;
  label: string;
  baseUrl: string;
  model: string;
  apiFormat: LlmApiFormat;
  apiKeyConfigured: boolean;
  requiresApiKey: boolean;
};

export type LlmSettings = {
  enabled: boolean;
  activeProvider: LlmProviderId;
  providers: LlmProviderProfile[];
  personalityPrompt: string;
  temperature: number;
  maxOutputTokens: number;
  timeoutMs: number;
  updatedAt: string | null;
};

/** `provider` is the edited profile for `activeProvider`; saving makes it active. */
export type LlmSettingsUpdate = {
  enabled: boolean;
  activeProvider: LlmProviderId;
  provider: {
    baseUrl: string;
    model: string;
    apiFormat: LlmApiFormat;
    apiKey?: string;
    clearApiKey?: boolean;
  };
  personalityPrompt: string;
  temperature: number;
  maxOutputTokens: number;
  timeoutMs: number;
};

/** GET /api/llm/providers/:id/models — an unreachable provider is ok:false, not a 5xx. */
export type LlmModelList = { ok: true; models: string[] } | { ok: false; error: string };

/** POST /api/llm/test. With `settings`, the unsaved form is tested and nothing is stored. */
export type LlmTestRequest = {
  question: string;
  settings?: LlmSettingsUpdate;
};

export type LlmTestResult = {
  ok: boolean;
  reply: string;
};

export type Chatter = {
  userId: string;
  userLogin: string;
  userName: string;
};

export type ChattersResponse = {
  chatters: Chatter[];
  total: number;
};

// Every viewer in the roster, chatters and lurkers alike — drawn from the persistent
// `chatters` table left-joined to each person's most recent message (display name,
// color, badges) and profile note.
export type ViewerRosterEntry = {
  login: string;
  display: string;
  color: string;
  roles: string[];
  messageCount: number;
  firstSeenAt: string;
  lastSeenAt: string;
  note: string;
  /**
   * Seen in the channel but has never typed. Such a viewer has no chat_messages row,
   * so display name, colour, and roles come from the Helix profile backfill rather
   * than from a message's badges.
   */
  isLurker: boolean;
  /** Rename-proof identity. Null until the Helix profile backfill has run. */
  twitchUserId: string | null;
  profileImageUrl: string | null;
  accountCreatedAt: string | null;
  /** Twitch no longer returns this account — renamed, deleted, or banned. */
  missing: boolean;
};

export type ViewerRefreshResult = {
  login: string;
  found: boolean;
  /** Set when Twitch returned the account under a login different from the stored one. */
  renamedTo: string | null;
  entry: ViewerRosterEntry | null;
};

export type ViewerFlushResult = {
  login: string;
  messagesRemoved: number;
  /**
   * Quotes whose attribution was anonymized. The quotes themselves survive — see
   * flushViewer — so this is not a deletion count, and the operator is told about it
   * because a flush silently editing the quote book would be a surprise.
   */
  quotesAnonymized: number;
  /**
   * Recorded LLM exchanges deleted. Unlike quotes these are removed outright: there is
   * no public identifier in circulation to protect, and leaving them would let a
   * flushed viewer keep shaping the bot's replies.
   */
  interactionsRemoved: number;
  /**
   * Per-viewer trigger overrides deleted. An override without its viewer is
   * meaningless, and unlike quote numbers nothing public circulates — so these are
   * removed, not anonymized, and unflushViewer cannot restore them.
   */
  overridesRemoved: number;
};

export type IgnoredLogin = {
  login: string;
  reason: string;
  createdAt: string;
};

export type TtsVoice = {
  id: string;
  name: string;
  /**
   * How Settings groups the picker. Kokoro voices carry their language and gender
   * ("US · female", from the id prefix); Tengwar's carry 'tengwar'.
   */
  category: string;
  languageId: string;
  createdAt: string | null;
  /** Kokoro's model-card grade (A, B-, …) when the voice has one. */
  grade?: string;
};

/** Which speech engine synthesizes. Tengwar is the default, so old installs keep it. */
export type TtsEngine = 'tengwar' | 'kokoro';

export const TTS_ENGINES: readonly TtsEngine[] = ['tengwar', 'kokoro'];

/** The engines' names as option labels. Everywhere else the UI says "speech engine". */
export const TTS_ENGINE_LABELS: Record<TtsEngine, string> = {
  tengwar: 'Tengwar',
  kokoro: 'Kokoro',
};

/** Kokoro's speed bounds as narya offers them (the API itself takes 0.25–4). */
export const TTS_SPEED_MIN = 0.5;
export const TTS_SPEED_MAX = 2;

// Tengwar exposes a fixed set of speakers and no per-request tuning knobs, so its
// only voice decision is which speaker id to send. The Chatterbox-era tuning fields
// (tonePreset/exaggeration/cfgWeight/temperature/languageId) are gone rather than
// ignored: a setting the engine cannot honour is worse than no setting at all.
// `volume` stays because narya, not the engine, applies it at playback time.
//
// Each engine keeps its own voice, so switching engines and back loses nothing.
export type TtsSettings = {
  enabled: boolean;
  engine: TtsEngine;
  /** Tengwar's speaker, sent as `speakerId`. */
  voiceProfileId: string;
  /** Kokoro's voice id (af_heart, bm_george, …), sent as `voice`. */
  kokoroVoice: string;
  /** Kokoro only: playback speed, TTS_SPEED_MIN–TTS_SPEED_MAX. */
  speed: number;
  volume: number;
  updatedAt: string | null;
};

// The engine fields are optional so a client that predates them (an open tab across
// a deploy) keeps the stored engine, Kokoro voice and speed instead of resetting them.
export type TtsSettingsUpdate = {
  enabled: boolean;
  voiceProfileId: string;
  volume: number;
  engine?: TtsEngine;
  kokoroVoice?: string;
  speed?: number;
};

export type TtsPlayback = {
  /** One per broadcast, so a replayed socket event cannot speak the line twice. */
  id: string;
  audioBase64: string;
  mimeType: string;
  volume: number;
  /** See MediaPlayback.queueItemId. Absent for a tts_speak with no queue and the Settings test. */
  queueItemId?: string;
};

/** GET /api/tts/status: the chosen engine's reachability. */
export type TtsStatus = {
  ok: boolean;
  /** The engine this status is about: the one the settings have chosen. */
  engine: TtsEngine;
  baseUrl: string;
  /** The module is off and the speech engine was deliberately not contacted. */
  disabled?: boolean;
  error?: string;
  /**
   * The saved Kokoro voice is not on the engine's voice list (renamed, or a different
   * container), so speech uses `using` until the operator picks another one.
   */
  voiceFallback?: { stored: string; using: string };
};

// Runtime configuration persisted in the database and edited from the Settings UI.
// Secrets are never returned to the client; instead a `*Configured` boolean reports
// whether a value is set (mirrors the LlmSettings.apiKeyConfigured pattern).
export type AppConfig = {
  // The operator's stored override. Empty is the normal case: the channel is then
  // the login they signed in with (twitchChannelFromLogin), so Settings renders
  // this field empty with that login as the placeholder.
  twitchChannel: string;
  // Login of the authenticated Twitch account, or '' when nobody is signed in.
  // Read-only — it comes from the OAuth token, not from anything the client sends.
  twitchChannelFromLogin: string;
  twitchClientId: string;
  twitchClientSecretConfigured: boolean;
  obsUrl: string;
  obsPasswordConfigured: boolean;
  // The scene-name convention the dashboard and tablet filter their switch buttons
  // by. OBS itself is the source of truth for which scenes exist.
  obsScenePrefix: string;
  discordClientId: string;
  discordBotTokenConfigured: boolean;
  // Full base URL of the Tengwar speech service, port included (e.g.
  // http://127.0.0.1:8008 or a Tailscale address). Endpoints are appended to it.
  tengwarBaseUrl: string;
  tengwarApiKeyConfigured: boolean;
  // Full base URL of the Kokoro-FastAPI container, port included (default
  // http://127.0.0.1:8880). Kokoro takes no API key.
  kokoroBaseUrl: string;
  musicPollIntervalMs: number;
  musicPlayerctlPlayer: string;
  // Default playback volume for tablet sound buttons.
  soundVolume: number;
  redisConfigured: boolean;
  updatedAt: string | null;
};

// PUT /api/config accepts partial bodies: absent non-secret fields keep their
// current value server-side, so every non-secret field is optional here.
export type AppConfigUpdate = {
  twitchChannel?: string;
  twitchClientId?: string;
  twitchClientSecret?: string;
  clearTwitchClientSecret?: boolean;
  obsUrl?: string;
  obsPassword?: string;
  clearObsPassword?: boolean;
  obsScenePrefix?: string;
  discordClientId?: string;
  discordBotToken?: string;
  clearDiscordBotToken?: boolean;
  tengwarBaseUrl?: string;
  tengwarApiKey?: string;
  clearTengwarApiKey?: boolean;
  kokoroBaseUrl?: string;
  musicPollIntervalMs?: number;
  musicPlayerctlPlayer?: string;
  soundVolume?: number;
  redisUrl?: string;
  clearRedisUrl?: boolean;
};

export type SettingsUpdatedPayload = {
  updatedAt: string;
};

export type DiscordAnnounceFailedPayload = {
  reason: string;
  channelName: string;
};

/**
 * Positioning aid: while enabled, every overlay browser source draws a labelled
 * outline of its own bounds, so the operator can see and place a source that is
 * otherwise invisible until an event fires. Real overlay content still renders on
 * top — this only adds the outline.
 *
 * Doubles as the GET /api/overlay/placeholders response and the
 * `overlay:placeholders` WebSocket payload.
 *
 * Deliberately NOT persisted: it lives in memory and a restart clears it. Left on
 * by accident, it would draw boxes over a live stream, so the failure mode is
 * "turns itself off", not "stays on across a reboot you didn't connect it to".
 */
export type OverlayPlaceholders = {
  enabled: boolean;
};

/** One entry of the overlay top bar: who, and the number the event carried if any. */
export type LatestEvent = {
  name: string;
  /** Bits, raid viewers; null for follows/subs and for rows recorded before amounts were stored. */
  amount: number | null;
};

/** GET /api/overlay/latest-events — the latest event of each kind, ever, not just this session. */
export type LatestEvents = {
  follow: LatestEvent | null;
  /** The most recent sub or gift. */
  sub: LatestEvent | null;
  cheer: LatestEvent | null;
  raid: LatestEvent | null;
};

/**
 * GET /api/overlay/chat-cleared and the `overlay:chat-cleared` event payload: when the
 * operator last cleared the chat ON SCREEN (the `clear_overlay_chat` step, `/clear`).
 * Overlay chat shows only messages received after it. Nothing is deleted or moderated;
 * the dashboard keeps every message and draws a divider here. Null when never cleared.
 */
export type ScreenChatCleared = {
  /** RFC3339 (server clock), or null. */
  clearedAt: string | null;
};

/** GET /api/overlay/stream-session and the `overlay:stream-session` event payload. */
export type OverlayStreamSession = {
  /** RFC3339 start of the active stream session, or null when off-stream. */
  startedAt: string | null;
};

/** The two holding scenes that carry a countdown; Ending has none. */
export type HoldingScene = 'starting' | 'brb';

/**
 * GET /api/overlay/holding-scenes and the `overlay:holding-scenes` event payload.
 * Absolute end times (RFC3339, server clock) so every source ticks to the same moment;
 * a past time is deliberate — the countdown runs into negatives rather than stopping.
 */
export type HoldingScenesState = {
  startingEndsAt: string | null;
  brbEndsAt: string | null;
  /** The Ending scene's "next stream" line; empty when unset. */
  nextStream: string;
  /** The operator's wording for each scene; see HoldingScenesText. */
  text: HoldingScenesText;
};

/** Every full-screen holding scene, Ending included (HoldingScene is only the two with a countdown). */
export type HoldingSceneId = 'starting' | 'brb' | 'ending';

export const HOLDING_SCENE_IDS: ReadonlyArray<HoldingSceneId> = ['starting', 'brb', 'ending'];

/** The three lines a holding scene draws under its orb: small caps, headline, tagline. */
export type HoldingSceneText = { eyebrow: string; headline: string; line: string };

/**
 * Operator overrides, per scene and per field. An empty field means "use the default"
 * (HOLDING_SCENE_TEXT_DEFAULTS), so clearing a field is how a scene goes back to stock
 * wording, and a scene nobody has edited keeps the design's copy.
 * PUT /api/holding-scenes/text takes the whole object and replaces it.
 */
export type HoldingScenesText = Record<HoldingSceneId, HoldingSceneText>;

/** The design mockups' copy: what a scene shows for any field left empty. */
export const HOLDING_SCENE_TEXT_DEFAULTS: HoldingScenesText = {
  starting: {
    eyebrow: 'stream starting',
    headline: 'Starting soon',
    line: 'The greatest orbs to ponder are the stars above.',
  },
  brb: {
    eyebrow: 'intermission',
    headline: 'Be right back',
    line: 'Stepped away from the keyboard. The stars will keep.',
  },
  ending: {
    eyebrow: 'end of stream',
    headline: 'Until next time',
    line: 'Teach, build, and share.',
  },
};

/** Per-field caps (characters), enforced by the server and shown as counters in Settings. */
export const HOLDING_SCENE_TEXT_LIMITS: Readonly<Record<keyof HoldingSceneText, number>> = {
  eyebrow: 40,
  headline: 60,
  line: 160,
};

export const EMPTY_HOLDING_SCENES_TEXT: HoldingScenesText = {
  starting: { eyebrow: '', headline: '', line: '' },
  brb: { eyebrow: '', headline: '', line: '' },
  ending: { eyebrow: '', headline: '', line: '' },
};

/** What a scene actually draws: each override, or the default where it is empty. */
export function resolveHoldingSceneText(scene: HoldingSceneId, text: HoldingScenesText | undefined): HoldingSceneText {
  const defaults = HOLDING_SCENE_TEXT_DEFAULTS[scene];
  const override = text?.[scene];
  return {
    eyebrow: override?.eyebrow || defaults.eyebrow,
    headline: override?.headline || defaults.headline,
    line: override?.line || defaults.line,
  };
}

/**
 * GET /api/overlay/pinned-card (as `{ card }`) and the `overlay:pinned-card` event
 * payload (null when the card is cleared). Only what is displayed: the source message
 * id and author login that moderation matches on are deliberately not here.
 */
export type PinnedCard =
  | { kind: 'question'; name: string; text: string }
  | { kind: 'topic'; text: string };

/** Checklist caps, enforced by the server and mirrored as `maxLength` in the editors. */
export const CHECKLIST_TITLE_MAX = 60;
export const CHECKLIST_ITEM_TEXT_MAX = 120;
export const CHECKLIST_MAX_ITEMS = 50;
export const CHECKLIST_MAX_LISTS = 50;
export const CHECKLIST_MAX_GAMES = 20;

export type ChecklistItem = {
  id: string;
  text: string;
  done: boolean;
};

/** A named checklist, its linked Twitch categories, and its items in display order. */
export type Checklist = {
  id: string;
  title: string;
  /** Categories that make this list the active one when the stream switches to them. */
  games: RewardStreamCategory[];
  items: ChecklistItem[];
  createdAt: string;
  updatedAt: string;
};

/** POST /api/checklists and PUT /api/checklists/:id: the title and linked games. Items have their own routes. */
export type ChecklistInput = {
  title: string;
  games: RewardStreamCategory[];
};

/**
 * GET /api/checklists, every write's response, and the operator-only
 * `checklists:updated` event. Never sent to an overlay — see ChecklistOverlayState.
 */
export type ChecklistsState = {
  lists: Checklist[];
  /** Exactly one list or none. */
  activeChecklistId: string | null;
  showOnStream: boolean;
};

/** POST /api/checklists: the new list plus the state it landed in. */
export type ChecklistCreated = {
  checklist: Checklist;
  state: ChecklistsState;
};

/**
 * GET /api/overlay/checklist and the `overlay:checklist` event payload: the active
 * list's title and items, and whether to show it. Nothing else — no ids, no linked
 * games, no other lists. `title` is null when no list is active.
 */
export type ChecklistOverlayState = {
  show: boolean;
  title: string | null;
  items: Array<{ text: string; done: boolean }>;
};

/** GET /api/overlay/ad-break and the `overlay:ad-break` event payload. */
export type OverlayAdBreak = {
  /** RFC3339 end of the running ad break, or null when none (or it already ended). Nothing else about ads. */
  endsAt: string | null;
};

/**
 * Freeform stream status line. Doubles as the GET /api/stream-status response and
 * the `status:updated` WebSocket payload.
 *
 * `text` is RENDERED: any {counter:key} tokens the operator stored have already
 * been interpolated. Both of this type's surfaces are reachable by an overlay
 * browser source — /api/stream-status is on OVERLAY_PATHS and `status:updated` is
 * on OVERLAY_EVENTS — and broadcasts are filtered by event name only, with no
 * per-field redaction anywhere. So nothing may be added to this type that an
 * overlay must not see. The operator's raw text lives on StreamStatusRaw, behind
 * its own route.
 */
export type StreamStatus = {
  text: string;
  updatedAt: string;
};

/**
 * GET /api/stream-status/raw — operator-only, deliberately NOT on OVERLAY_PATHS.
 * The editor needs the unrendered text so that saving the Stream Info modal
 * round-trips `{counter:deaths}` instead of freezing it to a snapshot of its value.
 */
export type StreamStatusRaw = {
  text: string;
  rawText: string;
  updatedAt: string;
};

export type StreamStatusUpdate = {
  text: string;
};

// --- Counters ----------------------------------------------------------------

/**
 * A durable named tally. Flat namespace: per-game separation is a naming
 * convention (`zambie-deaths`), not a schema feature.
 *
 * `value` is signed. A counter is not necessarily a tally, and clamping at zero
 * would silently discard an operator's deliberate negative.
 */
export type Counter = {
  id: string;
  /** The template token body: `{counter:<key>}`. Normalized to [a-z0-9-] on write. */
  key: string;
  label: string;
  value: number;
  createdAt: string;
  updatedAt: string;
};

export type CounterInput = {
  key: string;
  label: string;
  value: number;
};

/** PUT accepts partial bodies; absent fields keep their current value. */
export type CounterUpdate = Partial<CounterInput>;

/**
 * GET /api/counters and the `counters:updated` WebSocket payload. The full list
 * rather than a delta: it is small, and a full-list payload cannot drift out of
 * sync the way an incremental one can.
 *
 * Deliberately NOT on OVERLAY_EVENTS — it carries operator configuration (keys and
 * labels). An overlay sees counter values only through already-rendered text.
 */
export type CountersResponse = {
  counters: Counter[];
};

// =============================================================================
// Automation platform
//
// Three layers, deliberately separable:
//   media_assets      what can be played  (the configured catalog)
//   actions           what happens        (ordered, reusable steps)
//   automation_triggers  when it happens  (typed sources → one Action)
//
// Category modules scope triggers and own reward groups. A trigger with no
// module is global and always armed.
// =============================================================================

/** Where a configured asset's bytes come from. Local srcs must resolve to a file
 * under public/clips or public/sounds; remote is an explicitly configured http(s)
 * URL. Arbitrary local paths are never accepted. */
export type MediaSourceType = 'local' | 'remote';

/**
 * An operator-configured playable asset. This is the ONLY thing rewards, alerts,
 * Actions, commands, and tablet controls may reference — raw filesystem entries
 * (MediaFile) appear solely in the Content settings picker when adding an asset.
 *
 * `available` is derived at runtime, not stored: a local asset whose file has
 * gone missing stays in the catalog (so it can be repaired) but reports
 * available: false and never emits a playback event.
 */
export type MediaAsset = {
  id: string;
  label: string;
  kind: MediaKind;
  sourceType: MediaSourceType;
  src: string;
  volume: number;
  /**
   * Play only the first this-many ms, then stop. Null = play to the end. The limit
   * belongs to the file: tablet clip and sound buttons for the same src honor it too.
   */
  maxDurationMs: number | null;
  enabled: boolean;
  /** False when a local asset's file is no longer on disk. Derived, never stored. */
  available: boolean;
  createdAt: string;
  updatedAt: string;
};

export type MediaAssetInput = {
  label: string;
  kind: MediaKind;
  sourceType: MediaSourceType;
  src: string;
  volume: number;
  /** Absent on create = no limit; absent on update = keep the current value; null clears it. */
  maxDurationMs?: number | null;
  enabled: boolean;
};

/** PUT accepts partial bodies; absent fields keep their current value. */
export type MediaAssetUpdate = Partial<MediaAssetInput>;

/** GET /api/media-assets */
export type MediaAssetsResponse = {
  assets: MediaAsset[];
};

/** GET /api/media/discovered — operator-only; the raw scan of public/. */
export type DiscoveredMediaResponse = {
  files: MediaFile[];
  /** srcs already claimed by a configured asset, so the picker can mark them. */
  configuredSrcs: string[];
};

// --- Actions -----------------------------------------------------------------

export type ActionStepType =
  | 'show_text'
  | 'play_media'
  | 'tts_speak'
  | 'send_chat'
  | 'llm_response'
  | 'obs_scene'
  | 'obs_transition'
  | 'twitch_shoutout'
  | 'twitch_whisper'
  | 'twitch_timeout'
  | 'twitch_ban'
  | 'set_wind_down'
  | 'set_pinned_topic'
  | 'clear_pinned_card'
  | 'clear_overlay_chat'
  | 'twitch_clear_chat'
  | 'adjust_counter'
  | 'quote_add'
  | 'quote_show';

/** How a multi-asset play_media step picks which asset to play. */
export type MediaSelection = 'first' | 'random';

/** Presentation of an overlay text banner. */
export type TextStyle = 'banner' | 'toast' | 'centered';

/**
 * `tone` is an optional accent (mirrors StreamEvent.tone: warning/info/note/silver),
 * so a migrated sub alert keeps reading gold and a cheer blue. Absent = the default
 * accent.
 */
export type ShowTextPayload = { template: string; durationMs: number; style: TextStyle; tone?: string };
export type PlayMediaPayload = { assetIds: string[]; selection: MediaSelection; volume?: number };
export type TtsSpeakPayload = { template: string };
export type SendChatPayload = { template: string; sender: ChatSender };
/** How a step's own system prompt combines with the global personality prompt. */
export type LlmSystemPromptMode = 'enhance' | 'override';

/** An operator-written few-shot pair, used to lock in voice and format. */
export type LlmExample = { input: string; output: string };

/**
 * `mention` exists because retiring the `!ponder` framing also retires
 * formatPonderReply, which prefixed `@displayName` unconditionally. Stored rows
 * predate every field below `template`, so they are defaulted at the read boundary
 * (withLlmPayloadDefaults) — and `mention` defaults to TRUE to preserve that
 * behaviour.
 *
 * `chatHistoryLines` and `interactionHistory` are counts, not a token budget: there
 * is no tokenizer for whatever model sits behind the configured base URL, so a byte
 * budget would be a guess presented as a guarantee. Their caps exist to stop a typo
 * from hanging a live stream, not to manage a context window.
 */
export type LlmResponsePayload = {
  template: string;
  systemPrompt: string;
  systemPromptMode: LlmSystemPromptMode;
  chatHistoryLines: number;
  interactionHistory: number;
  examples: LlmExample[];
  allowTags: string[];
  denyTags: string[];
  allowDecline: boolean;
  mention: boolean;
};

/** Caps for an llm_response payload. Mirrored in settings/automation.ts. */
export const MAX_LLM_CHAT_HISTORY_LINES = 50;
export const MAX_LLM_INTERACTION_HISTORY = 20;
export const MAX_LLM_EXAMPLES = 10;
export const MAX_LLM_EXAMPLE_LENGTH = 500;
export const MAX_LLM_SYSTEM_PROMPT_LENGTH = 2000;
export const MAX_LLM_GATE_TAGS = 20;
export type ObsScenePayload = { sceneName: string };
export type ObsTransitionPayload = Record<string, never>;
export type TwitchShoutoutPayload = { loginTemplate: string };
export type TwitchWhisperPayload = { loginTemplate: string; template: string };
/**
 * `secondsTemplate` is a template, not a number, so `/timeout bob 300 spam` can
 * bind the duration from the invocation ("{arg2}") instead of being locked to
 * whatever the Action stored. A template that renders empty or non-numeric falls
 * back to `DEFAULT_TIMEOUT_SECONDS` rather than failing the step — a moderation
 * command must still land when the operator omits the duration.
 */
export type TwitchTimeoutPayload = { loginTemplate: string; secondsTemplate: string; reasonTemplate: string };

export const DEFAULT_TIMEOUT_SECONDS = 600;
/** Twitch's ceiling: 14 days. */
export const MAX_TIMEOUT_SECONDS = 1_209_600;
export type TwitchBanPayload = { loginTemplate: string; reasonTemplate: string };

/** Turns wind-down on or off. `active: false` is how an Action calls the stream back off. */
export type SetWindDownPayload = { active: boolean };

/**
 * Pins the operator's own topic on stream, replacing whatever card is up. The template
 * renders like any other text step; an empty render skips rather than clearing.
 */
export type SetPinnedTopicPayload = { template: string };

/** Clears the pinned card, whichever kind it is. Nothing to configure. */
export type ClearPinnedCardPayload = Record<string, never>;

/**
 * Clears the chat ON SCREEN only (see ScreenChatCleared): overlays stop showing what
 * was said before now. Nothing is deleted or moderated, and Twitch chat is untouched.
 * Nothing to configure.
 */
export type ClearOverlayChatPayload = Record<string, never>;

/**
 * Clears Twitch chat FOR EVERYONE (Helix DELETE /moderation/chat), the same as typing
 * /clear in Twitch chat. Needs the moderator:manage:chat_messages scope; a token without
 * it fails the step with a "re-authorize" message. Nothing to configure.
 */
export type TwitchClearChatPayload = Record<string, never>;

/**
 * `add` moves the counter by `amountTemplate`; `set` assigns it. There is no
 * separate `reset` mode because resetting is `set` with `0` — one mode fewer to
 * validate, render, and explain.
 */
export type CounterAdjustMode = 'add' | 'set';

/**
 * `amountTemplate` is a template rather than a number for the same reason
 * TwitchTimeoutPayload.secondsTemplate is: `!death 3` can bind `{arg1}` instead of
 * being locked to whatever the Action stored.
 *
 * Unlike a timeout, an amount that renders empty or out of range SKIPS the step
 * rather than falling back to a default. There is no safe default for "how much"
 * to write into a durable counter — a guessed number is worse than no write.
 */
export type AdjustCounterPayload = {
  counterId: string;
  mode: CounterAdjustMode;
  amountTemplate: string;
};

/**
 * `slugTemplate` and `replyTemplate` are both optional: an empty slug stores no slug
 * (many quotes can be slug-less), and an empty reply adds the quote silently.
 */
export type QuoteAddPayload = {
  textTemplate: string;
  slugTemplate: string;
  replyTemplate: string;
};

/**
 * `queryTemplate` renders to a quote number, a slug, or a keyword; rendering *empty*
 * is meaningful — it means "any quote", so a bare `!quote` picks a random one.
 * `messageTemplate` renders against the invocation context extended with the quote
 * tokens ({quoteNumber}, {quoteText}, …), which is why the lookup and the message
 * have to live in the same step: steps run concurrently and cannot pass values to
 * one another, so the step resolves the quote AND sends the message itself.
 */
export type QuoteShowPayload = {
  queryTemplate: string;
  messageTemplate: string;
};

/**
 * A single step. `delayMs` is relative to the start of the invocation, not to the
 * previous step: due steps start in stored order WITHOUT waiting for media
 * playback to finish, so text, video, and TTS can land together. A step that
 * fails does not abort the ones after it.
 */
export type ActionStep =
  | { id: string; position: number; enabled: boolean; delayMs: number; type: 'show_text'; payload: ShowTextPayload }
  | { id: string; position: number; enabled: boolean; delayMs: number; type: 'play_media'; payload: PlayMediaPayload }
  | { id: string; position: number; enabled: boolean; delayMs: number; type: 'tts_speak'; payload: TtsSpeakPayload }
  | { id: string; position: number; enabled: boolean; delayMs: number; type: 'send_chat'; payload: SendChatPayload }
  | { id: string; position: number; enabled: boolean; delayMs: number; type: 'llm_response'; payload: LlmResponsePayload }
  | { id: string; position: number; enabled: boolean; delayMs: number; type: 'obs_scene'; payload: ObsScenePayload }
  | { id: string; position: number; enabled: boolean; delayMs: number; type: 'obs_transition'; payload: ObsTransitionPayload }
  | { id: string; position: number; enabled: boolean; delayMs: number; type: 'twitch_shoutout'; payload: TwitchShoutoutPayload }
  | { id: string; position: number; enabled: boolean; delayMs: number; type: 'twitch_whisper'; payload: TwitchWhisperPayload }
  | { id: string; position: number; enabled: boolean; delayMs: number; type: 'twitch_timeout'; payload: TwitchTimeoutPayload }
  | { id: string; position: number; enabled: boolean; delayMs: number; type: 'twitch_ban'; payload: TwitchBanPayload }
  | { id: string; position: number; enabled: boolean; delayMs: number; type: 'set_wind_down'; payload: SetWindDownPayload }
  | { id: string; position: number; enabled: boolean; delayMs: number; type: 'set_pinned_topic'; payload: SetPinnedTopicPayload }
  | { id: string; position: number; enabled: boolean; delayMs: number; type: 'clear_pinned_card'; payload: ClearPinnedCardPayload }
  | { id: string; position: number; enabled: boolean; delayMs: number; type: 'clear_overlay_chat'; payload: ClearOverlayChatPayload }
  | { id: string; position: number; enabled: boolean; delayMs: number; type: 'twitch_clear_chat'; payload: TwitchClearChatPayload }
  | { id: string; position: number; enabled: boolean; delayMs: number; type: 'adjust_counter'; payload: AdjustCounterPayload }
  | { id: string; position: number; enabled: boolean; delayMs: number; type: 'quote_add'; payload: QuoteAddPayload }
  | { id: string; position: number; enabled: boolean; delayMs: number; type: 'quote_show'; payload: QuoteShowPayload };

/** Omit that preserves a discriminated union instead of collapsing it to one object. */
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** A step as submitted: no id/position (position comes from array order). */
export type ActionStepInput = DistributiveOmit<ActionStep, 'id' | 'position'>;

export type Action = {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  /**
   * The playback queue the whole run waits in, as one item (see playbackQueue.ts).
   * Null = no queue: the run starts at once, as it always did. A paused queue holds
   * the run until it is resumed (the Media queue's pause replaced the media mute).
   */
  queueId: string | null;
  steps: ActionStep[];
  createdAt: string;
  updatedAt: string;
};

export type ActionUpsert = {
  name: string;
  description: string;
  enabled: boolean;
  /**
   * Absent on create = the default for its steps (show_text → Alerts, else play_media
   * → Media, else tts_speak → TTS, else none). Absent on update = keep the current
   * queue. Null = no queue. An unknown id is a 400.
   */
  queueId?: string | null;
  steps: ActionStepInput[];
};

/**
 * `partial` = at least one step ran and at least one failed. `skipped` = nothing
 * ran (Action disabled, every step disabled, or every referenced asset
 * unavailable) — a skipped invocation broadcasts nothing.
 */
export type ActionRunStatus = 'succeeded' | 'partial' | 'failed' | 'skipped';

/**
 * `automation_runs.status`: how a trigger's run ended. A run whose Actions ran at once is
 * an ActionRunStatus. A run that put an item in a playback queue is `queued` until the
 * item leaves its queue, then how it left (`played`, `skipped`, `removed`, `cleared`,
 * `timed_out`, `failed`, or `stopped` for a deleted queue), so `succeeded` never means
 * only "accepted". Mixed endings across a run's Actions read `partial`, with each in the
 * detail. The row's `queue_item_ids` names the item(s), and each item carries the run id.
 * `lost`: it was still `queued` when Narya restarted (queues live in memory), so it never
 * played; set once on boot (lostRuns.ts), which also refunds a redeem it served.
 */
export type AutomationRunStatus = ActionRunStatus | 'queued' | 'lost' | PlaybackQueueOutcome;

export type ActionStepResult = {
  stepId: string;
  type: ActionStepType;
  status: 'succeeded' | 'failed' | 'skipped';
  /** Why it failed or was skipped. Empty on success. */
  detail: string;
};

export type ActionRunResult = {
  actionId: string;
  status: ActionRunStatus;
  steps: ActionStepResult[];
  ranAt: string;
  /**
   * Present only on a Settings test run (`{ test: true }`): the placeholder context
   * the run used. Steps outside the test-safe set were dry runs whose detail starts
   * with "Skipped in test: " (see src/shared/testRun.ts).
   */
  testContext?: TemplateContext;
  /**
   * Present when the run went into a playback queue instead of starting at once. Its
   * steps then report what was ready when it was queued: `succeeded` means "queued",
   * and those steps play when the queue reaches the item. A step that could not play
   * (empty template, no available asset) is already `skipped`, and a run where nothing
   * could play is `skipped` and never queued. `dropped` is set (why) when the queue was
   * full: the item went straight to its history as `dropped` and will not play.
   */
  queued?: { queueId: string; queueName: string; itemId: string; dropped?: string };
};

/**
 * Everything a template may interpolate. Absent fields render as an empty string
 * rather than the literal token, so a follow alert using {months} degrades
 * quietly instead of printing "{months}".
 */
export type TemplateContext = {
  /** Display name of whoever caused the invocation. */
  actor?: string;
  login?: string;
  message?: string;
  /** Reward user-input, or everything after a command trigger. */
  input?: string;
  args?: string[];
  // Templates may also use {arg1}, {arg2}… to index `args`, and {rest} for
  // everything after the first argument — both are derived from `args`, not stored.
  // {commands} is derived too: the viewer `!commands` this context's viewer (`roles`,
  // `tags`, `login`, `actor`) can fire, listed by commandList.ts at render time.
  rewardTitle?: string;
  amount?: number;
  tier?: string;
  months?: number;
  /** Active Twitch category and module at invocation time. */
  category?: string;
  module?: string;
  /**
   * The actor's highest Twitch role and the operator's own profile tags at invocation
   * time. Set by the chat dispatcher; absent elsewhere, so they render empty the same
   * way {months} does outside a resub.
   */
  role?: string;
  tags?: string[];
  /**
   * The actor's full set of Twitch roles, for the `role_is` trigger condition.
   * Set by the chat dispatcher; absent elsewhere (a trigger condition on `role_is`
   * therefore never passes outside chat, the same fail-closed behavior as a
   * missing field).
   */
  roles?: ViewerRole[];
  // Set only by a quote step, on a context it derives for its own message template.
  // A trigger never supplies these, so they render empty everywhere else — the same
  // way {months} does outside a resub.
  quoteNumber?: number;
  quoteText?: string;
  quoteSlug?: string;
  quoteSubmitter?: string;
  quoteShownCount?: number;
  quoteDate?: string;
  /**
   * The chat message that fired a chat_phrase / viewer_command trigger. Not a template
   * token: it exists so a step that puts viewer-derived text on stream can be taken
   * down when that one message is deleted by moderation.
   */
  messageId?: string;
  /** External inbound payload for {data.*} — set on a redis_event invocation. */
  data?: Record<string, unknown>;
};

// --- Quotes ------------------------------------------------------------------

/**
 * `number` is the human-facing handle (`!quote 3`) and is allocated from a counter
 * that never rewinds, so deleting the newest quote cannot make the next one reuse
 * its number. `slug` is an optional keyword handle (`!quote farts`), unique when set.
 */
export type Quote = {
  id: string;
  number: number;
  slug: string | null;
  text: string;
  submittedBy: string;
  submittedByLogin: string;
  createdAt: string;
  shownCount: number;
  lastShownAt: string | null;
};

export type QuoteInput = {
  text: string;
  slug?: string | null;
  submittedBy?: string;
  submittedByLogin?: string;
};

/** A PATCH body: only the fields present are changed. */
export type QuoteUpdate = {
  text?: string;
  slug?: string | null;
  submittedBy?: string;
};

export const MAX_QUOTE_LENGTH = 500;
export const MAX_QUOTE_SLUG_LENGTH = 60;

/** Broadcast payload (`overlay:text`) consumed by the /overlay/text browser source. */
export type OverlayTextPlayback = {
  id: string;
  text: string;
  durationMs: number;
  style: TextStyle;
  /** Accent colour hint; mirrors StreamEvent.tone. Absent = default. */
  tone?: string;
  /** See MediaPlayback.queueItemId. Absent when the Action has no queue. */
  queueItemId?: string;
};

// --- Triggers ----------------------------------------------------------------

export type AutomationTriggerKind =
  | 'reward'
  | 'twitch_event'
  | 'chat_phrase'
  | 'viewer_command'
  | 'dashboard_slash'
  | 'manual'
  | 'module_activate'
  | 'module_deactivate'
  | 'redis_event';

export type ChatPhraseMatch = 'exact' | 'contains' | 'starts_with';

/** Twitch roles that may fire a trigger. Empty array = everyone. */
export type TriggerRole = 'broadcaster' | 'mod' | 'vip' | 'sub' | 'viewer';

export type RewardTriggerConfig = { rewardId: string };
export type TwitchEventTriggerConfig = { eventKind: AlertEventKind };
export type ChatPhraseTriggerConfig = {
  phrase: string;
  match: ChatPhraseMatch;
  /** Empty = all viewers. */
  roles: TriggerRole[];
};
/** Public `!command` typed by viewers in chat. */
export type ViewerCommandTriggerConfig = { command: string; aliases: string[]; roles: TriggerRole[] };
/** Private `/command` typed by the operator in the dashboard. Never sent to Twitch. */
export type DashboardSlashTriggerConfig = { command: string; aliases: string[] };
/**
 * A button on the dashboard and tablet grid. `position` is its place in that grid
 * (lowest first); a button without one comes after every placed button, by label.
 */
export type ManualTriggerConfig = { label: string; position?: number };
export type ModuleLifecycleTriggerConfig = Record<string, never>;
/** Bound to an app's declared event — see appExistsById/isDeclaredEvent (src/server/apps.ts). */
export type RedisEventTriggerConfig = { appId: string; eventName: string };

/**
 * An optional AND-only filter on a trigger, evaluated against the invocation's
 * `TemplateContext` by the pure `evaluateConditions` (src/server/triggerConditions.ts).
 * A missing field fails EVERY op, including `neq` — you cannot assert inequality about
 * a field that isn't there. `role_is` reads `context.roles`; `tag_has` reads
 * `context.tags` through `normalizeProfileTag`, both empty off the chat path.
 */
export type ConditionOp = 'eq' | 'neq' | 'contains' | 'starts_with' | 'gte' | 'lte' | 'in' | 'role_is' | 'tag_has';
export type TriggerCondition = { field: string; op: ConditionOp; value: string | number | string[] };

/**
 * One ordered, individually-toggleable Action a trigger fires. `position` is display/run
 * order; `enabled` lets an operator temporarily bench one action without removing it —
 * the dispatcher skips a disabled entry rather than running and discarding it.
 */
export type TriggerAction = { actionId: string; position: number; enabled: boolean };

/**
 * The rolled-up outcome of firing every enabled action on a trigger. `status` follows the
 * same 4-way roll-up as `ActionRunStatus` (see `ActionRunResult`), computed across `actions`.
 */
export type TriggerRunResult = {
  status: ActionRunStatus;
  actions: ActionRunResult[];
  /** Present only on a Settings test run; see ActionRunResult.testContext. */
  testContext?: TemplateContext;
};

/**
 * GET/PUT /api/automation/test-values — the placeholders a Settings test run fills
 * in. `overrides` holds only what the operator changed (blank = built-in);
 * `builtIns` is every default, so the form can show them as placeholders.
 */
export type TestValuesResponse = {
  overrides: Partial<Record<string, string>>;
  builtIns: Record<string, string>;
};

/**
 * The trigger's actions live entirely in `actions[]` (ordered, individually-toggleable).
 * There is no single-Action `actionId` on the contract — the underlying `action_id` DB
 * column still exists (NOT NULL + FK) and is written from `actions[0].actionId`, but that
 * is a storage detail, not something a reader should observe here.
 */
export type AutomationTrigger =
  | { id: string; kind: 'reward'; name: string; actions: TriggerAction[]; conditions: TriggerCondition[]; moduleId: string | null; enabled: boolean; globalCooldownMs: number; userCooldownMs: number; config: RewardTriggerConfig; createdAt: string; updatedAt: string }
  | { id: string; kind: 'twitch_event'; name: string; actions: TriggerAction[]; conditions: TriggerCondition[]; moduleId: string | null; enabled: boolean; globalCooldownMs: number; userCooldownMs: number; config: TwitchEventTriggerConfig; createdAt: string; updatedAt: string }
  | { id: string; kind: 'chat_phrase'; name: string; actions: TriggerAction[]; conditions: TriggerCondition[]; moduleId: string | null; enabled: boolean; globalCooldownMs: number; userCooldownMs: number; config: ChatPhraseTriggerConfig; createdAt: string; updatedAt: string }
  | { id: string; kind: 'viewer_command'; name: string; actions: TriggerAction[]; conditions: TriggerCondition[]; moduleId: string | null; enabled: boolean; globalCooldownMs: number; userCooldownMs: number; config: ViewerCommandTriggerConfig; /** "Show in !commands": whether {commands} lists it. Default true; false hides a joke or secret command. */ showInCommands: boolean; createdAt: string; updatedAt: string }
  | { id: string; kind: 'dashboard_slash'; name: string; actions: TriggerAction[]; conditions: TriggerCondition[]; moduleId: string | null; enabled: boolean; globalCooldownMs: number; userCooldownMs: number; config: DashboardSlashTriggerConfig; createdAt: string; updatedAt: string }
  | { id: string; kind: 'manual'; name: string; actions: TriggerAction[]; conditions: TriggerCondition[]; moduleId: string | null; enabled: boolean; globalCooldownMs: number; userCooldownMs: number; config: ManualTriggerConfig; createdAt: string; updatedAt: string }
  | { id: string; kind: 'module_activate'; name: string; actions: TriggerAction[]; conditions: TriggerCondition[]; moduleId: string | null; enabled: boolean; globalCooldownMs: number; userCooldownMs: number; config: ModuleLifecycleTriggerConfig; createdAt: string; updatedAt: string }
  | { id: string; kind: 'module_deactivate'; name: string; actions: TriggerAction[]; conditions: TriggerCondition[]; moduleId: string | null; enabled: boolean; globalCooldownMs: number; userCooldownMs: number; config: ModuleLifecycleTriggerConfig; createdAt: string; updatedAt: string }
  | { id: string; kind: 'redis_event'; name: string; actions: TriggerAction[]; conditions: TriggerCondition[]; moduleId: string | null; enabled: boolean; globalCooldownMs: number; userCooldownMs: number; config: RedisEventTriggerConfig; createdAt: string; updatedAt: string };

export type AutomationTriggerInput = DistributiveOmit<AutomationTrigger, 'id' | 'createdAt' | 'updatedAt'>;

/**
 * Per-viewer Action substitution on one trigger: when `triggerId` fires for `login`,
 * run `actionId` instead of the trigger's own Action. The base trigger still matches,
 * claims its one dedupe key, and owns the cooldowns — the override only decides which
 * Action that single invocation runs, so a double alert is structurally impossible.
 */
export type TriggerOverride = {
  id: string;
  triggerId: string;
  login: string;
  actionId: string;
  enabled: boolean;
  note: string;
  createdAt: string;
  updatedAt: string;
};

// triggerId comes from the route path, so the body cannot disagree with it.
export type TriggerOverrideInput = Omit<TriggerOverride, 'id' | 'triggerId' | 'createdAt' | 'updatedAt'>;

/**
 * Default cooldowns for a new trigger of any kind: off. The operator adds one where a
 * repeat should be dropped. Zero disables either limit. Which kinds have the fields at
 * all is `cooldownFields` (shared/triggerCooldowns.ts).
 */
export const DEFAULT_GLOBAL_COOLDOWN_MS = 0;
export const DEFAULT_USER_COOLDOWN_MS = 0;

/**
 * Why a trigger that matched did not run. Nothing is written to automation_runs for
 * one of these (that table is the cooldown source), so a gated attempt never extends a
 * cooldown; the dispatcher keeps the last few per trigger in memory instead.
 */
export type TriggerGateReason =
  | 'module_inactive'
  | 'role'
  | 'condition'
  | 'no_enabled_action'
  | 'global_cooldown'
  | 'user_cooldown'
  | 'duplicate';

export type TriggerGate = {
  at: string;
  reason: TriggerGateReason;
  /** Reads after "didn't run: ", e.g. "global cooldown, 12 s left". */
  detail: string;
  /** The viewer it was for, when the source had one. */
  login: string | null;
  /** Time left on the cooldown that stopped it; null for every other reason. */
  remainingMs: number | null;
};

/** GET /api/automation/triggers/:id/gates — newest first, since Narya started. */
export type TriggerGatesResponse = { gates: TriggerGate[] };

/** POST /api/automation/slash — the operator's private dashboard command bar. */
export type SlashCommandRequest = {
  /** Raw input including the leading slash. */
  input: string;
};

/**
 * An unknown slash command is rejected here, never forwarded to Twitch chat.
 * `ok: false` with a message is the normal outcome for a typo.
 */
export type SlashCommandResponse = {
  ok: boolean;
  message: string;
  run: TriggerRunResult | null;
};

// --- Category modules --------------------------------------------------------

/**
 * `degraded` means the last reconciliation could not be completed (Twitch refused
 * a reward update, or the authoritative category lookup failed). The module keeps
 * its last known state and exposes a Retry — it never guesses.
 */
export type CategoryModuleStatus = 'idle' | 'active' | 'degraded';

export type CategoryModule = {
  id: string;
  name: string;
  enabled: boolean;
  status: CategoryModuleStatus;
  /** Human-readable reason when degraded. Empty otherwise. */
  statusDetail: string;
  /** Twitch categories that activate this module. A game maps to at most one module. */
  games: RewardStreamCategory[];
  /** Reward groups this module owns. Owned groups cannot be toggled by hand. */
  rewardGroups: StreamCategoryRewardGroup[];
  createdAt: string;
  updatedAt: string;
};

export type CategoryModuleInput = {
  name: string;
  enabled: boolean;
  games: RewardStreamCategory[];
  rewardGroupIds: string[];
};

/** What signalled the category change. Drives logging and the degraded message. */
export type CategorySignalSource =
  | 'stream_info_update'
  | 'channel_update'
  | 'eventsub_connect'
  | 'stream_online'
  | 'manual_reconcile';

/** GET /api/category-modules and the `category-modules:updated` WebSocket payload. */
export type CategoryModulesResponse = {
  modules: CategoryModule[];
  /** The module matching the live Twitch category, or null when none matches. */
  activeModuleId: string | null;
  /** Live Twitch category, or null when it could not be established. */
  activeGameId: string | null;
  activeGameName: string | null;
  lastSignalSource: CategorySignalSource | null;
  lastReconciledAt: string | null;
  /**
   * Why the last authoritative category lookup failed, or null when it succeeded.
   * Distinct from a module's own `degraded` status: when the lookup fails and NO
   * module is active there is nowhere per-module to hang the error, and silently
   * reporting "nothing active" would be indistinguishable from a healthy
   * off-category stream. The operator must be able to tell those apart.
   */
  lookupError: string | null;
};

// --- Wind-down ---------------------------------------------------------------
// Signalling that the stream is wrapping up. Twitch exposes no way to block an
// incoming raid, so this tells a prospective raider rather than stopping them.

/** How a wind-down activation was triggered. */
export type WindDownSource = 'manual' | 'scheduled' | 'action';

/** GET/PUT /api/wind-down/settings. */
export type WindDownSettings = {
  /** Minutes before the planned end at which wind-down activates. 0 disables scheduling. */
  leadMinutes: number;
  /** Appended to the Twitch title while active. */
  titleSuffix: string;
  titleEnabled: boolean;
  overlayEnabled: boolean;
  updatedAt: string | null;
};

/**
 * The `winddown:updated` WebSocket payload and GET/PUT /api/wind-down body.
 *
 * Deliberately NOT the stored row: `baseTitle` and `dismissedSessionId` are operator
 * state and never go on the wire, because this event reaches overlay browser sources.
 */
export type WindDownPublicState = {
  active: boolean;
  source: WindDownSource | null;
  activatedAt: string | null;
  /** RFC3339, or null when no end time is planned. Drives the overlay countdown. */
  plannedEndAt: string | null;
  /** Whether the overlay should render at all — mirrors WindDownSettings.overlayEnabled. */
  overlayEnabled: boolean;
};

/** GET/PUT /api/stream-session/planned-end body and response. */
export type PlannedStreamEnd = { plannedEndAt: string | null };

/**
 * The exact message body of the 409 `PUT /api/stream-session/planned-end` returns
 * when there is no active stream session to hang a plan on. The client matches this
 * string to swallow only this specific, expected, off-stream failure — any other
 * failure (a malformed date, a network error, a 500) is a real problem and must
 * still surface as a save error rather than being silently dropped alongside it.
 */
export const NO_ACTIVE_SESSION_FOR_PLANNED_END = 'There is no active stream session to plan an end for.';

// --- App registry --------------------------------------------------------------
// Names-only registry of external apps allowed to publish onto the Redis bus.
// 'narya' and 'manual' are reserved source sentinels, not rows here.

/** GET /api/apps row; also the POST/PATCH /api/apps/:id response body.
 *  `tokenConfigured` mirrors the `*Configured` pattern used for every other secret
 *  in this codebase (e.g. the LLM `apiKeyConfigured`) — the hash and plaintext of
 *  the app's API token never reach the wire, only whether one is set. `rewardCount`
 *  mirrors AppEvent's `boundTriggerCount` hint: how many Twitch rewards
 *  `reward_provenance` currently attributes to this app's NAME (its `source` value),
 *  from `rewardCountsBySource()` — drives the Apps page's per-app consumption
 *  display so an operator can see who is using the shared Twitch reward cap before
 *  it is hit. Advisory only, like `boundTriggerCount`. */
export type App = {
  id: string;
  name: string;
  createdAt: string;
  disabledAt: string | null;
  tokenConfigured: boolean;
  rewardCount: number;
};

/** POST /api/apps body. */
export type AppInput = { name: string };

/** POST /api/apps/:id/token response body. The plaintext is returned exactly once
 *  and is never recoverable afterward — only its hash is persisted (`apps.token_hash`). */
export type AppTokenMintResult = { token: string };

/** The coarse type recorded for one auto-learned data-catalog key. */
export type AppEventDataKeyType = 'string' | 'number' | 'boolean';

/** One entry of an event's data-key catalog, as sent to the client. */
export type AppEventDataKey = { name: string; type: AppEventDataKeyType };

/** GET /api/apps/:id/events row; also the POST /api/apps/:id/events response body.
 *  `dataKeys` is the auto-learned catalog — advisory, not authoritative;
 *  storage keeps the raw JSON column, but it never reaches the wire. `boundTriggerCount`
 *  is how many `redis_event` triggers currently reference this (appId, eventName) —
 *  it drives the AppsPage "N trigger(s) reference this" hint before a de-registration.
 *  Removing the event stays allowed regardless of the count; this is advisory only. */
export type AppEvent = { appId: string; eventName: string; dataKeys: AppEventDataKey[]; boundTriggerCount: number; createdAt: string };

/** POST /api/apps/:id/events body. */
export type AppEventInput = { eventName: string };

// --- Event bus -------------------------------------------------------------
// The versioned envelope published onto the Redis stream (outbound-only).
// `data` carries only the fields the publishing function allowlists for that type.

export type NaryaEventType = 'redeem' | 'twitch_event' | 'module_switch';
export type NaryaEventEnvelope = {
  version: 1;
  id: string;
  type: NaryaEventType;
  ts: string;
  channel: { id: string; login: string };
  source: 'narya';
  data: Record<string, unknown>;
};
