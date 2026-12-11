import type { DashboardStatus, ObsStatus } from '../shared/api';

/**
 * The placeholder statuses a page holds until the first real one arrives. Their
 * "OBS offline" and "no channel" are not facts, so a page keeps a separate "known"
 * flag and must not draw them as if they were.
 */
export const EMPTY_DASHBOARD_STATUS: DashboardStatus = {
  channel: '',
  chatConnection: 'UNKNOWN',
  obsConnected: false,
  eventSubConnected: false,
  eventSubError: null,
  redisConnected: false,
  lastPublishError: null,
  eventSubFailedSubscriptions: [],
  twitchAuthenticated: false,
  twitchAuthSource: null,
  twitchTokenExpiresAt: null,
  twitchMissingScopes: [],
  twitchBotAuthenticated: false,
  twitchBotAuthSource: null,
  twitchBotTokenExpiresAt: null,
  twitchBotMissingScopes: [],
  streamActive: null,
  uptimeSeconds: null,
  streamStartedAt: null,
  uptimeSource: null,
  viewerCount: null,
  activeChatters: 0,
  sessionChatters: 0,
  knownChatters: 0,
  streamSessionId: null,
  streamSessionStartedAt: null,
  bitrateKbps: null,
  congestion: null,
  totalFrames: null,
  droppedFrames: null,
  laggedFrames: null,
  adBreakEndsAt: null,
  adScheduleStatus: 'not_configured',
  adScheduleError: null,
  nextAdAt: null,
  lastAdAt: null,
  adBreakDurationSeconds: null,
  prerollFreeTimeSeconds: null,
  snoozeCount: null,
  snoozeRefreshAt: null,
};

export const EMPTY_OBS_STATUS: ObsStatus = {
  connected: false,
  scenes: [],
  scenePrefix: '',
  currentProgramScene: null,
  currentPreviewScene: null,
  studioMode: false,
  lastError: null,
  updatedAt: new Date(0).toISOString(),
};
