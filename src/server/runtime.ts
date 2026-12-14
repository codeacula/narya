import { EVENTSUB_DEFAULT_KEEPALIVE_MS } from '../shared/constants';
import { botChatLimitForRole, createChatPacer, type ChatPacer } from './chatPacer';

export type TwitchUserToken = {
  accessToken: string;
  refreshToken: string | null;
  scopes: string[];
  tokenType: string | null;
  expiresAtMs: number | null;
};

export type TwitchTokenResponse = {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string[];
  token_type?: string;
  error?: string;
  message?: string;
};

export type StreamStatusSource = 'twitch' | 'obs' | null;

export type StreamActivityStatus = {
  streamActive: boolean | null;
  uptimeSeconds: number | null;
  streamStartedAt: string | null;
  uptimeSource: StreamStatusSource;
  viewerCount: number | null;
};

export type AdScheduleStatus = 'available' | 'not_configured' | 'missing_scope' | 'unauthorized' | 'unavailable';

export type AdSchedule = {
  adScheduleStatus: AdScheduleStatus;
  adScheduleError: string | null;
  nextAdAt: string | null;
  lastAdAt: string | null;
  adBreakDurationSeconds: number | null;
  prerollFreeTimeSeconds: number | null;
  snoozeCount: number | null;
  snoozeRefreshAt: string | null;
};

export class RuntimeState {
  readonly serverStartedAt = Date.now();
  runtimeUserToken: TwitchUserToken | null = null;
  runtimeBotToken: TwitchUserToken | null = null;
  twitchAppToken: { accessToken: string; expiresAtMs: number } | null = null;
  eventSubWs: WebSocket | null = null;
  eventSubConnectPromise: Promise<void> | null = null;
  eventSubReconnectInProgress = false;
  eventSubReconnectTimer: ReturnType<typeof setTimeout> | null = null;
  eventSubConnectGeneration = 0;
  eventSubConnected = false;
  broadcasterId: string | null = null;
  twitchSenderId: string | null = null;
  twitchSenderLogin: string | null = null;
  twitchBotSenderId: string | null = null;
  twitchBotLogin: string | null = null;
  /**
   * The bot's role in the channel, as the badges on its own chat lines say (chat.ts reads
   * them as they echo back). Null until the bot's first line after a boot or a channel
   * change: the pacer then assumes an ordinary account.
   */
  twitchBotChatRole: string | null = null;
  /** Paces every line the bot sends (chatPacer.ts): 18 per 30 s, 90 as mod/VIP/broadcaster. */
  readonly botChatPacer: ChatPacer = createChatPacer({ limit: () => botChatLimitForRole(this.twitchBotChatRole) });
  eventSubKeepaliveMs = EVENTSUB_DEFAULT_KEEPALIVE_MS;
  eventSubKeepaliveTimer: ReturnType<typeof setTimeout> | null = null;
  eventSubError: string | null = null;
  // Required subscription types Twitch refused on this session. Non-empty means the
  // socket is up but the features behind those types (follows, subs, raids, AutoMod)
  // are silently dead — the dashboard reports that as degraded rather than connected.
  eventSubFailedSubscriptions: string[] = [];
  adBreakEndsAt: string | null = null;
  streamStartAdStreamId: string | null = null;
  twitchStreamStatusCache: { expiresAtMs: number; status: StreamActivityStatus } | null = null;
  twitchAdScheduleCache: { expiresAtMs: number; schedule: AdSchedule } | null = null;

  clearTwitchCaches() {
    this.twitchStreamStatusCache = null;
    this.twitchAdScheduleCache = null;
  }

  /** The bot's badges on a line it sent: its role decides its chat limit. */
  noteBotChatRole(role: string | null) {
    const before = botChatLimitForRole(this.twitchBotChatRole);
    this.twitchBotChatRole = role;
    if (botChatLimitForRole(role) > before) this.botChatPacer.refresh();
  }

  clearTwitchChannelState() {
    this.broadcasterId = null;
    // A role in the old channel says nothing about the new one.
    this.twitchBotChatRole = null;
    this.clearTwitchCaches();
  }

  clearAuthenticatedUserState() {
    this.runtimeUserToken = null;
    this.twitchSenderId = null;
    this.twitchSenderLogin = null;
    this.clearTwitchChannelState();
  }

  clearAuthenticatedBotState() {
    this.runtimeBotToken = null;
    this.twitchBotSenderId = null;
    this.twitchBotLogin = null;
    this.twitchBotChatRole = null;
  }

  clearEventSubSocket() {
    this.eventSubWs = null;
    this.eventSubConnected = false;
    this.eventSubFailedSubscriptions = [];
  }
}
