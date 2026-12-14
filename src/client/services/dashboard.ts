import { settingsEcho } from '../settingsEcho';
import type {
  Action,
  ActionRunResult,
  ActionUpsert,
  App,
  AppEvent,
  AppTokenMintResult,
  AutomationTrigger,
  AutomationTriggerInput,
  CategoryModule,
  CategoryModuleInput,
  CategoryModulesResponse,
  TemplateContext,
  TestValuesResponse,
  Viewer,
  ViewerDetails,
  ChatEntry,
  ChatMessage,
  MediaAsset,
  MediaAssetInput,
  MediaAssetsResponse,
  MediaAssetUpdate,
  DiscoveredMediaResponse,
  MediaFile,
  MediaPlayback,
  PlaybackQueueFinished,
  PlaybackQueueCreate,
  PlaybackQueueOrder,
  PlaybackQueueRename,
  PlaybackQueueUpdate,
  PlaybackQueuesState,
  StopAllResult,
  MusicInfo,
  StreamEvent,
  SessionShoutout,
  DashboardStatus,
  StreamInfo,
  TwitchCategorySuggestion,
  StreamInfoUpdate,
  PrerollResult,
  ChatSendResult,
  SlashCommandResponse,
  ChatSender,
  ControlResponse,
  ObsStatus,
  Chatter,
  ChattersResponse,
  ViewerRosterEntry,
  IgnoredLogin,
  ViewerRefreshResult,
  ViewerFlushResult,
  SoundButton,
  SoundButtonUpdate,
  SoundPlayback,
  ClipButton,
  ClipButtonUpdate,
  AutomodHold,
  AutomodQueue,
  LlmModelList,
  LlmProviderId,
  LlmSettings,
  LlmSettingsUpdate,
  LlmTestRequest,
  LlmTestResult,
  ViewerProfileUpdate,
  TwitchUserActionResult,
  DiscordStatus,
  DiscordGuild,
  DiscordChannel,
  GoLiveSettings,
  Quote,
  QuoteInput,
  QuoteUpdate,
  GoLiveSettingsUpdate,
  GoLiveResult,
  ViewerRewardCategory,
  RewardStreamCategory,
  SavedStreamCategory,
  SavedStreamCategoryInput,
  ViewerRewardCategoryToggleResult,
  ViewerRewardsResponse,
  ViewerRewardUpsert,
  TtsSettings,
  TtsSettingsUpdate,
  TtsStatus,
  TtsVoice,
  AppConfig,
  AppConfigUpdate,
  LatestEvents,
  HoldingScene,
  HoldingScenesState,
  HoldingScenesText,
  PinnedCard,
  ChecklistCreated,
  ChecklistInput,
  ChecklistOverlayState,
  ChecklistsState,
  ScreenChatCleared,
  OverlayAdBreak,
  OverlayPlaceholders,
  OverlayStreamSession,
  StreamStatus,
  WindDownPublicState,
  WindDownSettings,
  PlannedStreamEnd,
  StreamStatusRaw,
  Counter,
  CounterInput,
  CounterUpdate,
  CountersResponse,
  TriggerGatesResponse,
  TriggerOverride,
  TriggerOverrideInput,
  TriggerRunResult,
} from '../../shared/api';
import { getDashboardToken, isDashboardTokenRejection, isSendableToken, reportDashboardTokenRejected } from '../auth';

const API_BASE = typeof window !== 'undefined' ? window.location.origin : 'http://localhost:4317';

function authHeaders(base?: Record<string, string>): Record<string, string> | undefined {
  const token = getDashboardToken();
  if (!token) return base;
  if (!isSendableToken(token)) {
    // A token the browser cannot place in a header can never authenticate; attaching it
    // throws a fatal error that breaks every request. Discard it and raise the recovery
    // screen — the same path a server-rejected token takes.
    reportDashboardTokenRejected();
    return base;
  }
  return { ...(base ?? {}), 'x-dashboard-token': token };
}

/**
 * A failed API call. `message` is the server's error text, unchanged; `status` is the
 * HTTP status, so a caller can tell Twitch's 429 rate limit (a shout-out on cooldown)
 * from a real failure without matching on wording.
 */
export class ApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

async function fetchJson<T>(path: string): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, { cache: 'no-store', headers: authHeaders() });
  if (!response.ok) throw new ApiError(await readApiError(response), response.status);
  return response.json() as Promise<T>;
}

// Every failing API response funnels through here, which is also the only place
// that can see a rejected dashboard token: the panels each fire their own fetch,
// so detecting it per-caller would mean detecting it in a dozen places.
async function readApiError(response: Response): Promise<string> {
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    // Not a JSON error body (a proxy or a crash) — fall through to the status line.
  }
  if (isDashboardTokenRejection(response.status, body)) {
    reportDashboardTokenRejected();
  }
  const error = (body as { error?: unknown } | null)?.error;
  return typeof error === 'string' ? error : `${response.status} ${response.statusText}`;
}

async function sendJson<T>(path: string, method: string, body?: unknown): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, {
    method,
    headers: authHeaders(body === undefined ? undefined : { 'Content-Type': 'application/json' }),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) throw new ApiError(await readApiError(response), response.status);
  return response.json() as Promise<T>;
}

async function sendVoid(path: string, method: string): Promise<void> {
  const response = await fetch(`${API_BASE}${path}`, { method, headers: authHeaders() });
  if (!response.ok) throw new ApiError(await readApiError(response), response.status);
}

export async function getAppConfig(): Promise<AppConfig> {
  return fetchJson<AppConfig>('/api/config');
}

export async function updateAppConfig(update: AppConfigUpdate): Promise<AppConfig> {
  // Tracked so this window's own settings:updated echo raises no toast (settingsEcho.ts).
  return settingsEcho.track(sendJson<AppConfig>('/api/config', 'PUT', update));
}

// --- App registry --------------------------------------------------------------
// Names-only registry of external apps allowed to publish onto the Redis bus.
// 'narya' and 'manual' are reserved source sentinels and are never rows here.

export async function getApps(): Promise<App[]> {
  return fetchJson<App[]>('/api/apps');
}

export async function createApp(name: string): Promise<App> {
  return sendJson<App>('/api/apps', 'POST', { name });
}

export async function setAppDisabled(id: string, disabled: boolean): Promise<App> {
  return sendJson<App>(`/api/apps/${encodeURIComponent(id)}`, 'PATCH', { disabled });
}

// Mint (or rotate) returns the plaintext token exactly once — the caller must show
// it immediately and never persist it. Operator-only; this is /api/apps/, not the
// token-authenticated /api/ext/ surface.
export async function mintAppToken(id: string): Promise<AppTokenMintResult> {
  return sendJson<AppTokenMintResult>(`/api/apps/${encodeURIComponent(id)}/token`, 'POST');
}

export async function revokeAppToken(id: string): Promise<void> {
  return sendVoid(`/api/apps/${encodeURIComponent(id)}/token`, 'DELETE');
}

export async function getAppEvents(appId: string): Promise<AppEvent[]> {
  return fetchJson<AppEvent[]>(`/api/apps/${encodeURIComponent(appId)}/events`);
}

export async function declareAppEvent(appId: string, eventName: string): Promise<AppEvent> {
  return sendJson<AppEvent>(`/api/apps/${encodeURIComponent(appId)}/events`, 'POST', { eventName });
}

export async function removeAppEvent(appId: string, eventName: string): Promise<void> {
  return sendVoid(`/api/apps/${encodeURIComponent(appId)}/events/${encodeURIComponent(eventName)}`, 'DELETE');
}

export async function getViewers(): Promise<Record<string, Viewer>> {
  return fetchJson<Record<string, Viewer>>('/api/dashboard/viewers');
}

export async function updateViewerProfile(login: string, profile: ViewerProfileUpdate): Promise<ViewerProfileUpdate> {
  return sendJson<ViewerProfileUpdate>(`/api/dashboard/viewers/${encodeURIComponent(login)}/profile`, 'PATCH', profile);
}

export async function getChatEntries(): Promise<ChatEntry[]> {
  return fetchJson<ChatEntry[]>('/api/dashboard/chat');
}

export async function getChatEntriesBefore(id: string): Promise<ChatEntry[]> {
  return fetchJson<ChatEntry[]>(`/api/dashboard/chat?before=${encodeURIComponent(id)}`);
}

export async function getViewerMessages(login: string, before?: string): Promise<ChatEntry[]> {
  const suffix = before ? `?before=${encodeURIComponent(before)}` : '';
  return fetchJson<ChatEntry[]>(`/api/viewers/${encodeURIComponent(login)}/messages${suffix}`);
}

export async function getViewerDetails(login: string): Promise<ViewerDetails> {
  return fetchJson<ViewerDetails>(`/api/viewers/${encodeURIComponent(login)}/details`);
}

export async function getStreamEvents(): Promise<StreamEvent[]> {
  return fetchJson<StreamEvent[]>('/api/dashboard/events');
}

export async function getSessionShoutouts(): Promise<SessionShoutout[]> {
  return fetchJson<SessionShoutout[]>('/api/dashboard/session-shoutouts');
}

export async function getDashboardStatus(): Promise<DashboardStatus> {
  return fetchJson<DashboardStatus>('/api/dashboard/status');
}

export async function getStreamInfo(): Promise<StreamInfo> {
  return fetchJson<StreamInfo>('/api/twitch/stream-info');
}

export async function getCategorySuggestions(query: string): Promise<TwitchCategorySuggestion[]> {
  return fetchJson<TwitchCategorySuggestion[]>(`/api/twitch/category-suggestions?query=${encodeURIComponent(query)}`);
}

export async function getSavedStreamCategories(): Promise<SavedStreamCategory[]> {
  return fetchJson<SavedStreamCategory[]>('/api/stream-categories');
}

export async function addSavedStreamCategory(game: SavedStreamCategoryInput): Promise<SavedStreamCategory[]> {
  return sendJson<SavedStreamCategory[]>('/api/stream-categories', 'POST', game);
}

export async function setSavedStreamCategoryHidden(id: string, hidden: boolean): Promise<SavedStreamCategory[]> {
  return sendJson<SavedStreamCategory[]>(`/api/stream-categories/${encodeURIComponent(id)}`, 'PATCH', { hidden });
}

export async function getTagSuggestions(query: string): Promise<string[]> {
  return fetchJson<string[]>(`/api/twitch/tag-suggestions?query=${encodeURIComponent(query)}`);
}

export async function setStreamCategoryTags(gameId: string, tags: string[]): Promise<SavedStreamCategory[]> {
  return sendJson<SavedStreamCategory[]>(`/api/stream-categories/${encodeURIComponent(gameId)}/tags`, 'PUT', { tags });
}

export async function deleteStreamCategory(gameId: string): Promise<SavedStreamCategory[]> {
  return sendJson<SavedStreamCategory[]>(`/api/stream-categories/${encodeURIComponent(gameId)}`, 'DELETE');
}

export async function getTagHistorySuggestions(query: string): Promise<string[]> {
  return fetchJson<string[]>(`/api/stream-tags?query=${encodeURIComponent(query)}`);
}

export async function updateStreamInfo(info: StreamInfoUpdate): Promise<StreamInfoUpdate & { ok: boolean; categoryId: string }> {
  return sendJson('/api/twitch/stream-info', 'PATCH', info);
}

export async function runPrerollAds(): Promise<PrerollResult> {
  return sendJson('/api/twitch/preroll', 'POST');
}

export async function sendChatMessage(message: string, sender: ChatSender): Promise<ChatSendResult> {
  return sendJson('/api/twitch/chat-message', 'POST', { message, sender });
}

/**
 * Run a private operator slash command. The server owns the whole vocabulary: it
 * either executes the command or rejects it, and an unknown one is never forwarded
 * to Twitch chat. The client must not parse these itself.
 */
export async function runSlashCommand(input: string): Promise<SlashCommandResponse> {
  return sendJson<SlashCommandResponse>('/api/automation/slash', 'POST', { input });
}

export async function sendViewerShoutout(login: string): Promise<TwitchUserActionResult> {
  return sendJson<TwitchUserActionResult>(`/api/twitch/users/${encodeURIComponent(login)}/shoutout`, 'POST');
}

export async function sendViewerWhisper(login: string, message: string): Promise<TwitchUserActionResult> {
  return sendJson<TwitchUserActionResult>(`/api/twitch/users/${encodeURIComponent(login)}/whisper`, 'POST', { message });
}

export async function timeoutViewer(
  login: string,
  durationSeconds: number,
  reason: string,
): Promise<TwitchUserActionResult> {
  return sendJson<TwitchUserActionResult>(`/api/twitch/users/${encodeURIComponent(login)}/timeout`, 'POST', {
    durationSeconds,
    reason,
  });
}

export async function banViewer(login: string, reason: string): Promise<TwitchUserActionResult> {
  return sendJson<TwitchUserActionResult>(`/api/twitch/users/${encodeURIComponent(login)}/ban`, 'POST', { reason });
}

export async function getViewerRewards(): Promise<ViewerRewardsResponse> {
  return fetchJson<ViewerRewardsResponse>('/api/twitch/rewards');
}

export async function createViewerReward(reward: ViewerRewardUpsert): Promise<ViewerRewardsResponse> {
  return sendJson<ViewerRewardsResponse>('/api/twitch/rewards', 'POST', reward);
}

export async function updateViewerReward(id: string, reward: Partial<ViewerRewardUpsert>): Promise<ViewerRewardsResponse> {
  return sendJson<ViewerRewardsResponse>(`/api/twitch/rewards/${encodeURIComponent(id)}`, 'PATCH', reward);
}

export async function deleteViewerReward(id: string): Promise<void> {
  return sendVoid(`/api/twitch/rewards/${encodeURIComponent(id)}`, 'DELETE');
}

export async function getMediaFiles(): Promise<MediaFile[]> {
  return fetchJson<MediaFile[]>('/api/media');
}


export async function createViewerRewardCategory(name: string): Promise<ViewerRewardCategory> {
  return sendJson<ViewerRewardCategory>('/api/twitch/reward-categories', 'POST', { name });
}

export async function updateViewerRewardCategory(
  id: string,
  update: { name?: string; enabled?: boolean; defaultBackgroundColor?: string | null; games?: RewardStreamCategory[] },
): Promise<ViewerRewardCategoryToggleResult> {
  return sendJson<ViewerRewardCategoryToggleResult>(`/api/twitch/reward-categories/${encodeURIComponent(id)}`, 'PATCH', update);
}

export async function applyViewerRewardCategoryColor(id: string): Promise<ViewerRewardsResponse> {
  return sendJson<ViewerRewardsResponse>(`/api/twitch/reward-categories/${encodeURIComponent(id)}/apply-color`, 'POST', {});
}

export async function deleteViewerRewardCategory(id: string): Promise<void> {
  return sendVoid(`/api/twitch/reward-categories/${encodeURIComponent(id)}`, 'DELETE');
}

export async function getDiscordStatus(): Promise<DiscordStatus> {
  return fetchJson<DiscordStatus>('/api/discord/status');
}

export async function refreshDiscordStatus(): Promise<DiscordStatus> {
  return sendJson<DiscordStatus>('/api/discord/status/refresh', 'POST');
}

export async function getDiscordGuilds(): Promise<DiscordGuild[]> {
  return fetchJson<DiscordGuild[]>('/api/discord/guilds');
}

export async function getDiscordChannels(guildId: string): Promise<DiscordChannel[]> {
  return fetchJson<DiscordChannel[]>(`/api/discord/guilds/${encodeURIComponent(guildId)}/channels`);
}

export async function getGoLiveSettings(): Promise<GoLiveSettings> {
  return fetchJson<GoLiveSettings>('/api/go-live/settings');
}

export async function updateGoLiveSettings(settings: GoLiveSettingsUpdate): Promise<GoLiveSettings> {
  return sendJson<GoLiveSettings>('/api/go-live/settings', 'PUT', settings);
}

export async function clearDiscordGoLiveSettings(): Promise<GoLiveSettings> {
  return sendJson<GoLiveSettings>('/api/go-live/settings/discord', 'DELETE');
}

export async function runGoLive(): Promise<GoLiveResult> {
  return sendJson<GoLiveResult>('/api/go-live', 'POST');
}

export async function runEndStream(): Promise<GoLiveResult> {
  return sendJson<GoLiveResult>('/api/go-live/end', 'POST');
}

export async function getLlmSettings(): Promise<LlmSettings> {
  return fetchJson<LlmSettings>('/api/llm/settings');
}

export async function updateLlmSettings(settings: LlmSettingsUpdate): Promise<LlmSettings> {
  return sendJson<LlmSettings>('/api/llm/settings', 'PUT', settings);
}

/** The provider's model list, proxied by the server so its key stays there. */
export async function getLlmProviderModels(id: LlmProviderId): Promise<LlmModelList> {
  return fetchJson<LlmModelList>(`/api/llm/providers/${encodeURIComponent(id)}/models`);
}

export async function testLlm(request: LlmTestRequest): Promise<LlmTestResult> {
  return sendJson<LlmTestResult>('/api/llm/test', 'POST', request);
}

export async function disconnectTwitch(account: 'user' | 'bot' = 'user'): Promise<void> {
  const path = account === 'bot' ? '/api/auth/twitch/bot' : '/api/auth/twitch';
  await sendVoid(path, 'DELETE');
}

export async function getObsStatus(): Promise<ObsStatus> {
  return fetchJson<ObsStatus>('/api/obs/status');
}

export async function switchObsScene(sceneName: string): Promise<ControlResponse> {
  return sendJson<ControlResponse>(`/api/obs/scenes/${encodeURIComponent(sceneName)}`, 'POST');
}

export async function triggerObsTransition(): Promise<ControlResponse> {
  return sendJson<ControlResponse>('/api/obs/transition', 'POST');
}

export async function getSoundButtons(): Promise<SoundButton[]> {
  return fetchJson<SoundButton[]>('/api/sounds');
}

export async function createSoundButton(sound: SoundButtonUpdate): Promise<SoundButton> {
  return sendJson<SoundButton>('/api/sounds', 'POST', sound);
}

export async function updateSoundButton(id: string, sound: SoundButtonUpdate): Promise<SoundButton> {
  return sendJson<SoundButton>(`/api/sounds/${encodeURIComponent(id)}`, 'PUT', sound);
}

export async function deleteSoundButton(id: string): Promise<void> {
  return sendVoid(`/api/sounds/${encodeURIComponent(id)}`, 'DELETE');
}

export async function playSoundButton(id: string): Promise<SoundPlayback> {
  return sendJson<SoundPlayback>(`/api/sounds/${encodeURIComponent(id)}/play`, 'POST');
}

export async function getClipButtons(): Promise<ClipButton[]> {
  return fetchJson<ClipButton[]>('/api/clips');
}

export async function createClipButton(clip: ClipButtonUpdate): Promise<ClipButton> {
  return sendJson<ClipButton>('/api/clips', 'POST', clip);
}

export async function updateClipButton(id: string, clip: ClipButtonUpdate): Promise<ClipButton> {
  return sendJson<ClipButton>(`/api/clips/${encodeURIComponent(id)}`, 'PUT', clip);
}

export async function deleteClipButton(id: string): Promise<void> {
  return sendVoid(`/api/clips/${encodeURIComponent(id)}`, 'DELETE');
}

export async function playClipButton(id: string): Promise<MediaPlayback> {
  return sendJson<MediaPlayback>(`/api/clips/${encodeURIComponent(id)}/play`, 'POST');
}

/**
 * Stop all, a hold: what each queue plays goes back to the front of it, every queue that
 * was playing pauses, and the overlays stop everything (`media:stop`), pads included.
 */
export async function stopAllMedia(): Promise<StopAllResult> {
  return sendJson<StopAllResult>('/api/media/stop', 'POST');
}

/** Resume all: only the queues Stop all paused. A queue you paused stays paused. */
export async function resumeAllPlaybackQueues(): Promise<PlaybackQueuesState> {
  return sendJson<PlaybackQueuesState>('/api/queues/resume-all', 'POST');
}

// --- Playback queues (operator-only; server/queues.ts) ---------------------------
// Every write answers with the whole state, the same shape as `queues:updated`.

const queuePath = (id: string) => `/api/queues/${encodeURIComponent(id)}`;

export async function getPlaybackQueues(): Promise<PlaybackQueuesState> {
  return fetchJson<PlaybackQueuesState>('/api/queues');
}

export async function pausePlaybackQueue(id: string): Promise<PlaybackQueuesState> {
  return sendJson<PlaybackQueuesState>(`${queuePath(id)}/pause`, 'POST');
}

export async function resumePlaybackQueue(id: string): Promise<PlaybackQueuesState> {
  return sendJson<PlaybackQueuesState>(`${queuePath(id)}/resume`, 'POST');
}

/** Ends what the queue is playing (the overlays take it down) and plays the next. */
export async function skipPlaybackQueue(id: string): Promise<PlaybackQueuesState> {
  return sendJson<PlaybackQueuesState>(`${queuePath(id)}/skip`, 'POST');
}

/** Drops everything waiting; what is playing keeps playing. */
export async function clearPlaybackQueue(id: string): Promise<PlaybackQueuesState> {
  return sendJson<PlaybackQueuesState>(`${queuePath(id)}/clear`, 'POST');
}

export async function removePlaybackQueueItem(id: string, itemId: string): Promise<PlaybackQueuesState> {
  return sendJson<PlaybackQueuesState>(`${queuePath(id)}/items/${encodeURIComponent(itemId)}`, 'DELETE');
}

export async function createPlaybackQueue(name: string): Promise<PlaybackQueuesState> {
  const body: PlaybackQueueCreate = { name };
  return sendJson<PlaybackQueuesState>('/api/queues', 'POST', body);
}

export async function renamePlaybackQueue(id: string, name: string): Promise<PlaybackQueuesState> {
  const body: PlaybackQueueRename = { name };
  return sendJson<PlaybackQueuesState>(queuePath(id), 'PATCH', body);
}

/** Null is no limit. The server refuses anything but a whole number from 1 to 500. */
export async function setPlaybackQueueMaxWaiting(id: string, maxWaiting: number | null): Promise<PlaybackQueuesState> {
  const body: PlaybackQueueUpdate = { maxWaiting };
  return sendJson<PlaybackQueuesState>(queuePath(id), 'PATCH', body);
}

export async function reorderPlaybackQueues(ids: string[]): Promise<PlaybackQueuesState> {
  const body: PlaybackQueueOrder = { ids };
  return sendJson<PlaybackQueuesState>('/api/queues/order', 'PUT', body);
}

/** Refused (409) while Actions use the queue; the error names them. */
export async function deletePlaybackQueue(id: string): Promise<PlaybackQueuesState> {
  return sendJson<PlaybackQueuesState>(queuePath(id), 'DELETE');
}

/**
 * An overlay reports that what it was handed under `queueItemId` has ended, so its
 * playback queue can move on. The overlay token's one write; answers 204.
 */
export async function reportQueueItemFinished(itemId: string): Promise<void> {
  const body: PlaybackQueueFinished = { itemId };
  const response = await fetch(`${API_BASE}/api/overlay/queue-finished`, {
    method: 'POST',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new ApiError(await readApiError(response), response.status);
}

export async function getAutomodQueue(): Promise<AutomodQueue> {
  return fetchJson<AutomodQueue>('/api/automod/queue');
}

export async function allowAutomodHold(id: string): Promise<AutomodHold> {
  return sendJson<AutomodHold>(`/api/automod/${encodeURIComponent(id)}/allow`, 'POST');
}

export async function denyAutomodHold(id: string): Promise<AutomodHold> {
  return sendJson<AutomodHold>(`/api/automod/${encodeURIComponent(id)}/deny`, 'POST');
}

export async function getChatters(): Promise<ChattersResponse> {
  return fetchJson<ChattersResponse>('/api/chatters');
}

/**
 * Logins the operator has flushed. The roster page needs these to keep a flushed
 * VIP or moderator from being synthesized back out of the live Twitch role lists.
 */
export async function getIgnoredLogins(): Promise<IgnoredLogin[]> {
  return fetchJson<IgnoredLogin[]>('/api/viewers/ignored');
}

export async function getViewerRoster(): Promise<ViewerRosterEntry[]> {
  return fetchJson<ViewerRosterEntry[]>('/api/viewers/roster');
}

/** Re-query Twitch for one viewer, persisting the result and detecting a dead account. */
export async function refreshViewer(login: string): Promise<ViewerRefreshResult> {
  return sendJson<ViewerRefreshResult>(`/api/viewers/${encodeURIComponent(login)}/refresh`, 'POST');
}

/** Remove a viewer and keep them out. See flushViewer on the server. */
export async function flushViewer(login: string, reason = ''): Promise<ViewerFlushResult> {
  return sendJson<ViewerFlushResult>(`/api/viewers/${encodeURIComponent(login)}/flush`, 'POST', { reason });
}

export async function getVips(): Promise<Chatter[]> {
  return fetchJson<Chatter[]>('/api/twitch/vips');
}

export async function getModerators(): Promise<Chatter[]> {
  return fetchJson<Chatter[]>('/api/twitch/moderators');
}

export async function grantVip(login: string): Promise<TwitchUserActionResult> {
  return sendJson<TwitchUserActionResult>(`/api/twitch/users/${encodeURIComponent(login)}/vip`, 'POST');
}

export async function removeVip(login: string): Promise<TwitchUserActionResult> {
  return sendJson<TwitchUserActionResult>(`/api/twitch/users/${encodeURIComponent(login)}/vip`, 'DELETE');
}

export async function grantModerator(login: string): Promise<TwitchUserActionResult> {
  return sendJson<TwitchUserActionResult>(`/api/twitch/users/${encodeURIComponent(login)}/moderator`, 'POST');
}

export async function removeModerator(login: string): Promise<TwitchUserActionResult> {
  return sendJson<TwitchUserActionResult>(`/api/twitch/users/${encodeURIComponent(login)}/moderator`, 'DELETE');
}

export async function reconnectEventSub(): Promise<{ ok: boolean }> {
  return sendJson<{ ok: boolean }>('/api/eventsub/reconnect', 'POST');
}

export async function getTtsSettings(): Promise<TtsSettings> {
  return fetchJson<TtsSettings>('/api/tts/settings');
}

export async function updateTtsSettings(settings: TtsSettingsUpdate): Promise<TtsSettings> {
  return sendJson<TtsSettings>('/api/tts/settings', 'PUT', settings);
}

export async function getTtsVoices(): Promise<TtsVoice[]> {
  return fetchJson<TtsVoice[]>('/api/tts/voices');
}

export type { TtsStatus } from '../../shared/api';

export async function getTtsStatus(): Promise<TtsStatus> {
  return fetchJson<TtsStatus>('/api/tts/status');
}

export async function testTtsSpeak(text: string): Promise<{ ok: boolean }> {
  return sendJson<{ ok: boolean }>('/api/tts/speak', 'POST', { text });
}






export type HealthResponse = {
  ok: boolean;
  twitchChannel: string;
  obsConnected: boolean;
  twitchRoomId: string | null;
  eventSubConnected: boolean;
};

export async function getHealth(): Promise<HealthResponse> {
  return fetchJson<HealthResponse>('/api/health');
}

export async function getRecentChat(): Promise<ChatMessage[]> {
  return fetchJson<ChatMessage[]>('/api/chat/recent');
}

export async function getEmotes(): Promise<Record<string, string>> {
  return fetchJson<Record<string, string>>('/api/emotes');
}

export async function getCurrentMusic(): Promise<MusicInfo | null> {
  return fetchJson<MusicInfo | null>('/api/music/current');
}

export async function getStreamStatus(): Promise<StreamStatus> {
  return fetchJson<StreamStatus>('/api/stream-status');
}

/**
 * The unrendered status text, for the editor. An editor seeded from the rendered
 * `text` would save the interpolated result back as the new stored text, replacing
 * "{counter:deaths}" with a frozen snapshot of its value.
 */
export async function getStreamStatusRaw(): Promise<StreamStatusRaw> {
  return fetchJson<StreamStatusRaw>('/api/stream-status/raw');
}

export async function updateStreamStatus(text: string): Promise<StreamStatus> {
  return sendJson<StreamStatus>('/api/stream-status', 'PUT', { text });
}

// Overlay bounds outlines. The GET is on the overlay token's read allowlist (a
// browser source seeds from it); the PUT is operator-only.
export async function getLatestEvents(): Promise<LatestEvents> {
  return fetchJson<LatestEvents>('/api/overlay/latest-events');
}

export async function getHoldingScenes(): Promise<HoldingScenesState> {
  return fetchJson<HoldingScenesState>('/api/overlay/holding-scenes');
}

/** Start a countdown of `minutes` from now on a holding scene, or clear it with null. */
export async function setHoldingCountdown(scene: HoldingScene, minutes: number | null): Promise<HoldingScenesState> {
  return sendJson<HoldingScenesState>('/api/holding-scenes/countdown', 'PUT', { scene, minutes });
}

export async function adjustHoldingCountdown(scene: HoldingScene, deltaMinutes: number): Promise<HoldingScenesState> {
  return sendJson<HoldingScenesState>('/api/holding-scenes/countdown/adjust', 'POST', { scene, deltaMinutes });
}

export async function saveNextStream(text: string): Promise<HoldingScenesState> {
  return sendJson<HoldingScenesState>('/api/holding-scenes/next-stream', 'PUT', { text });
}

/** Replace the holding scenes' wording; an empty field means the scene's default. */
export async function saveHoldingScenesText(text: HoldingScenesText): Promise<HoldingScenesState> {
  return sendJson<HoldingScenesState>('/api/holding-scenes/text', 'PUT', { text });
}

// Checklists. Every write answers with the whole operator state, which is also what the
// `checklists:updated` event carries, so a caller can apply it directly.
const checklistPath = (id: string) => `/api/checklists/${encodeURIComponent(id)}`;
const checklistItemPath = (id: string, itemId: string) => `${checklistPath(id)}/items/${encodeURIComponent(itemId)}`;

export async function getChecklists(): Promise<ChecklistsState> {
  return fetchJson<ChecklistsState>('/api/checklists');
}

export async function createChecklist(input: ChecklistInput): Promise<ChecklistCreated> {
  return sendJson<ChecklistCreated>('/api/checklists', 'POST', input);
}

/** Rename a list and replace its linked games. */
export async function updateChecklist(id: string, input: ChecklistInput): Promise<ChecklistsState> {
  return sendJson<ChecklistsState>(checklistPath(id), 'PUT', input);
}

export async function deleteChecklist(id: string): Promise<ChecklistsState> {
  return sendJson<ChecklistsState>(checklistPath(id), 'DELETE');
}

export async function addChecklistItem(id: string, text: string): Promise<ChecklistsState> {
  return sendJson<ChecklistsState>(`${checklistPath(id)}/items`, 'POST', { text });
}

export async function updateChecklistItem(
  id: string,
  itemId: string,
  change: { text?: string; done?: boolean },
): Promise<ChecklistsState> {
  return sendJson<ChecklistsState>(checklistItemPath(id, itemId), 'PATCH', change);
}

export async function deleteChecklistItem(id: string, itemId: string): Promise<ChecklistsState> {
  return sendJson<ChecklistsState>(checklistItemPath(id, itemId), 'DELETE');
}

/** The list's items in their new order; must be exactly its current item ids (409 otherwise). */
export async function reorderChecklistItems(id: string, itemIds: string[]): Promise<ChecklistsState> {
  return sendJson<ChecklistsState>(`${checklistPath(id)}/items/order`, 'PUT', { itemIds });
}

export async function uncheckAllChecklistItems(id: string): Promise<ChecklistsState> {
  return sendJson<ChecklistsState>(`${checklistPath(id)}/uncheck-all`, 'POST');
}

export async function removeCompletedChecklistItems(id: string): Promise<ChecklistsState> {
  return sendJson<ChecklistsState>(`${checklistPath(id)}/remove-completed`, 'POST');
}

/** Pick the active list by hand, or none. Holds until the stream category changes. */
export async function setActiveChecklist(checklistId: string | null): Promise<ChecklistsState> {
  return sendJson<ChecklistsState>('/api/checklists/active', 'PUT', { checklistId });
}

export async function setChecklistShowOnStream(show: boolean): Promise<ChecklistsState> {
  return sendJson<ChecklistsState>('/api/checklists/show', 'PUT', { show });
}

/** The active list as the overlay sees it: title, item text and done flags, show switch. Overlay-readable. */
export async function getChecklistOverlay(): Promise<ChecklistOverlayState> {
  return fetchJson<ChecklistOverlayState>('/api/overlay/checklist');
}

/** When the chat was last cleared on screen (/clear); null when never. Overlay-readable. */
export async function getScreenChatCleared(): Promise<string | null> {
  return (await fetchJson<ScreenChatCleared>('/api/overlay/chat-cleared')).clearedAt;
}

export async function getPinnedCard(): Promise<PinnedCard | null> {
  return (await fetchJson<{ card: PinnedCard | null }>('/api/overlay/pinned-card')).card;
}

/** Pin a chat message by id. The server reads the name and text itself. */
export async function pinChatMessage(messageId: string): Promise<PinnedCard | null> {
  return (await sendJson<{ card: PinnedCard | null }>('/api/pinned-card/message', 'POST', { messageId })).card;
}

export async function pinTopic(text: string): Promise<PinnedCard | null> {
  return (await sendJson<{ card: PinnedCard | null }>('/api/pinned-card/topic', 'PUT', { text })).card;
}

export async function clearPinnedCard(): Promise<PinnedCard | null> {
  return (await sendJson<{ card: PinnedCard | null }>('/api/pinned-card', 'DELETE')).card;
}

export async function getOverlayAdBreak(): Promise<OverlayAdBreak> {
  return fetchJson<OverlayAdBreak>('/api/overlay/ad-break');
}

export async function getOverlayStreamSession(): Promise<OverlayStreamSession> {
  return fetchJson<OverlayStreamSession>('/api/overlay/stream-session');
}

export async function getOverlayPlaceholders(): Promise<OverlayPlaceholders> {
  return fetchJson<OverlayPlaceholders>('/api/overlay/placeholders');
}

export async function updateOverlayPlaceholders(enabled: boolean): Promise<OverlayPlaceholders> {
  return sendJson<OverlayPlaceholders>('/api/overlay/placeholders', 'PUT', { enabled });
}

export async function getWindDown(): Promise<WindDownPublicState> {
  return fetchJson<WindDownPublicState>('/api/wind-down');
}

export async function setWindDown(active: boolean): Promise<WindDownPublicState> {
  return sendJson<WindDownPublicState>('/api/wind-down', 'PUT', { active });
}

export async function getWindDownSettings(): Promise<WindDownSettings> {
  return fetchJson<WindDownSettings>('/api/wind-down/settings');
}

export async function saveWindDownSettings(settings: Omit<WindDownSettings, 'updatedAt'>): Promise<WindDownSettings> {
  return sendJson<WindDownSettings>('/api/wind-down/settings', 'PUT', settings);
}

// The stream's planned end time. Off-stream there is no session to hang a plan on,
// so the PUT 409s — see NO_ACTIVE_SESSION_FOR_PLANNED_END for how callers should
// treat that specific failure differently from any other.
export async function getPlannedStreamEnd(): Promise<PlannedStreamEnd> {
  return fetchJson<PlannedStreamEnd>('/api/stream-session/planned-end');
}

export async function setPlannedStreamEnd(plannedEndAt: string | null): Promise<PlannedStreamEnd> {
  return sendJson<PlannedStreamEnd>('/api/stream-session/planned-end', 'PUT', { plannedEndAt });
}

// --- Configured media catalog ------------------------------------------------
// Everything that plays media references an asset by id. The raw scan
// (getDiscoveredMedia) is only for the Content settings picker.

export async function getMediaAssets(): Promise<MediaAsset[]> {
  const response = await fetchJson<MediaAssetsResponse>('/api/media-assets');
  return response.assets;
}

export async function createMediaAsset(input: MediaAssetInput): Promise<MediaAsset> {
  return sendJson<MediaAsset>('/api/media-assets', 'POST', input);
}

export async function updateMediaAsset(id: string, update: MediaAssetUpdate): Promise<MediaAsset> {
  return sendJson<MediaAsset>(`/api/media-assets/${encodeURIComponent(id)}`, 'PUT', update);
}

export async function deleteMediaAsset(id: string): Promise<void> {
  return sendVoid(`/api/media-assets/${encodeURIComponent(id)}`, 'DELETE');
}

export async function getDiscoveredMedia(): Promise<DiscoveredMediaResponse> {
  return fetchJson<DiscoveredMediaResponse>('/api/media/discovered');
}

// --- Actions -----------------------------------------------------------------
// An Action is a named, ordered list of steps. Triggers reference one by id, and
// the operator can run one by hand from Settings → Actions.

export async function getActions(): Promise<Action[]> {
  return fetchJson<Action[]>('/api/actions');
}

export async function createAction(action: ActionUpsert): Promise<Action> {
  return sendJson<Action>('/api/actions', 'POST', action);
}

export async function updateAction(id: string, action: ActionUpsert): Promise<Action> {
  return sendJson<Action>(`/api/actions/${encodeURIComponent(id)}`, 'PUT', action);
}

export async function deleteAction(id: string): Promise<void> {
  return sendVoid(`/api/actions/${encodeURIComponent(id)}`, 'DELETE');
}

/** Fires the Action immediately. `context` supplies the tokens its templates interpolate. */
export async function runAction(id: string, context: TemplateContext = {}): Promise<ActionRunResult> {
  return sendJson<ActionRunResult>(`/api/actions/${encodeURIComponent(id)}/run`, 'POST', { context });
}

// --- Automation triggers -----------------------------------------------------


export async function getAutomationTriggers(): Promise<AutomationTrigger[]> {
  return fetchJson<AutomationTrigger[]>('/api/automation/triggers');
}

export async function createAutomationTrigger(trigger: AutomationTriggerInput): Promise<AutomationTrigger> {
  return sendJson<AutomationTrigger>('/api/automation/triggers', 'POST', trigger);
}

export async function updateAutomationTrigger(id: string, trigger: AutomationTriggerInput): Promise<AutomationTrigger> {
  return sendJson<AutomationTrigger>(`/api/automation/triggers/${encodeURIComponent(id)}`, 'PUT', trigger);
}

export async function deleteAutomationTrigger(id: string): Promise<void> {
  return sendVoid(`/api/automation/triggers/${encodeURIComponent(id)}`, 'DELETE');
}

/** Fires a trigger's enabled actions, bypassing its cooldowns. Backs the manual Quick actions buttons. */
export async function runAutomationTrigger(id: string): Promise<TriggerRunResult> {
  return sendJson<TriggerRunResult>(`/api/automation/triggers/${encodeURIComponent(id)}/run`, 'POST', {});
}

/** Why the trigger recently matched but didn't run, newest first (in memory on the server). */
export async function getTriggerGates(id: string): Promise<TriggerGatesResponse> {
  return fetchJson<TriggerGatesResponse>(`/api/automation/triggers/${encodeURIComponent(id)}/gates`);
}

/**
 * The Settings Test button: the server fills the trigger kind's placeholder values,
 * runs only the overlay steps for real, and dry-runs the rest (src/shared/testRun.ts).
 */
export async function testAutomationTrigger(id: string): Promise<TriggerRunResult> {
  return sendJson<TriggerRunResult>(`/api/automation/triggers/${encodeURIComponent(id)}/run`, 'POST', { test: true });
}

/** A Settings test run of a bare Action, with the generic placeholder values. */
export async function testAction(id: string): Promise<ActionRunResult> {
  return sendJson<ActionRunResult>(`/api/actions/${encodeURIComponent(id)}/run`, 'POST', { test: true });
}

export async function getTestValues(): Promise<TestValuesResponse> {
  return fetchJson<TestValuesResponse>('/api/automation/test-values');
}

/** Replaces the overrides: a blank or missing key goes back to its built-in. */
export async function saveTestValues(overrides: Partial<Record<string, string>>): Promise<TestValuesResponse> {
  return sendJson<TestValuesResponse>('/api/automation/test-values', 'PUT', { overrides });
}

export async function getTriggerOverrides(): Promise<TriggerOverride[]> {
  return fetchJson<TriggerOverride[]>('/api/automation/overrides');
}

export async function saveTriggerOverride(triggerId: string, input: TriggerOverrideInput): Promise<TriggerOverride> {
  return sendJson<TriggerOverride>(`/api/automation/triggers/${encodeURIComponent(triggerId)}/overrides`, 'PUT', input);
}

export async function deleteTriggerOverride(id: string): Promise<void> {
  return sendVoid(`/api/automation/overrides/${encodeURIComponent(id)}`, 'DELETE');
}

// --- Category modules --------------------------------------------------------

export async function getCategoryModules(): Promise<CategoryModulesResponse> {
  return fetchJson<CategoryModulesResponse>('/api/category-modules');
}

export async function createCategoryModule(module: CategoryModuleInput): Promise<CategoryModule> {
  return sendJson<CategoryModule>('/api/category-modules', 'POST', module);
}

export async function updateCategoryModule(id: string, module: CategoryModuleInput): Promise<CategoryModule> {
  return sendJson<CategoryModule>(`/api/category-modules/${encodeURIComponent(id)}`, 'PUT', module);
}

export async function deleteCategoryModule(id: string): Promise<void> {
  return sendVoid(`/api/category-modules/${encodeURIComponent(id)}`, 'DELETE');
}

/** Re-reads the live Twitch category and re-applies module-owned reward groups. Clears `degraded` when it succeeds. */
export async function reconcileCategoryModules(): Promise<CategoryModulesResponse> {
  return sendJson<CategoryModulesResponse>('/api/category-modules/reconcile', 'POST', {});
}

// --- Counters ----------------------------------------------------------------

export async function getCounters(): Promise<CountersResponse> {
  return fetchJson<CountersResponse>('/api/counters');
}

export async function createCounter(counter: CounterInput): Promise<Counter> {
  return sendJson<Counter>('/api/counters', 'POST', counter);
}

export async function updateCounter(id: string, counter: CounterUpdate): Promise<Counter> {
  return sendJson<Counter>(`/api/counters/${encodeURIComponent(id)}`, 'PUT', counter);
}

/**
 * A RELATIVE adjustment, applied server-side against the stored row. Use this
 * rather than updateCounter for ±1: an absolute value computed from rendered
 * state discards whatever automation wrote between the render and the click.
 */
export async function adjustCounter(id: string, amount: number): Promise<Counter> {
  return sendJson<Counter>(`/api/counters/${encodeURIComponent(id)}/adjust`, 'POST', { mode: 'add', amount });
}

/** 409s when an Action step, an Action template, or the status line still references it. */
export async function deleteCounter(id: string): Promise<void> {
  return sendVoid(`/api/counters/${encodeURIComponent(id)}`, 'DELETE');
}

// --- Quotes ------------------------------------------------------------------

export async function getQuotes(): Promise<Quote[]> {
  return fetchJson<Quote[]>('/api/quotes');
}

export async function createQuote(quote: QuoteInput): Promise<Quote> {
  return sendJson<Quote>('/api/quotes', 'POST', quote);
}

/** Only the fields present are changed; an explicit null slug clears it. */
export async function updateQuote(id: string, update: QuoteUpdate): Promise<Quote> {
  return sendJson<Quote>(`/api/quotes/${encodeURIComponent(id)}`, 'PATCH', update);
}

export async function deleteQuote(id: string): Promise<void> {
  return sendVoid(`/api/quotes/${encodeURIComponent(id)}`, 'DELETE');
}
