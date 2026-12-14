import type express from 'express';
import type { DiscordAnnounceFailedPayload, GoLiveResult, GoLiveSettings, GoLiveSettingsUpdate, ObsStatus } from '../shared/api';
import { db } from './db';
import { clearDiscordStatusCache, sendDiscordMessage } from './discord';
import { handle, HttpRouteError } from './http';
import { getObsStatus, startObsStream, stopObsStream, switchObsScene } from './obs';
import { broadcast } from './realtime';
import type { RuntimeState } from './runtime';
import {
  attachDiscordAnnouncementToSession,
  clearSessionAnnounceError,
  getOrStartStreamSession,
  recordSessionAnnounceError,
} from './streamSession';
import { fetchCurrentTwitchStream, getEventSubCredentials } from './twitch/api';
import { getTwitchChannel } from './twitchIdentity';

const SETTINGS_ID = 'default';

let goLiveRunning = false;

const getGoLiveSettingsRow = db.prepare(`
  select
    obs_scene_name as obsSceneName,
    discord_guild_id as discordGuildId,
    discord_guild_name as discordGuildName,
    discord_channel_id as discordChannelId,
    discord_channel_name as discordChannelName,
    discord_message as discordMessage,
    stream_start_ad as streamStartAd,
    updated_at as updatedAt
  from go_live_settings
  where id = ?
`);

const upsertGoLiveSettingsRow = db.prepare(`
  insert into go_live_settings (
    id,
    obs_scene_name,
    discord_guild_id,
    discord_guild_name,
    discord_channel_id,
    discord_channel_name,
    discord_message,
    stream_start_ad,
    updated_at
  )
  values (?, ?, ?, ?, ?, ?, ?, ?, ?)
  on conflict(id) do update set
    obs_scene_name = excluded.obs_scene_name,
    discord_guild_id = excluded.discord_guild_id,
    discord_guild_name = excluded.discord_guild_name,
    discord_channel_id = excluded.discord_channel_id,
    discord_channel_name = excluded.discord_channel_name,
    discord_message = excluded.discord_message,
    stream_start_ad = excluded.stream_start_ad,
    updated_at = excluded.updated_at
`);

/**
 * Only a suggestion for the Settings dropdown before the operator has picked one.
 * Guesses from the scenes OBS actually reports, so it can never propose a scene
 * that no longer exists; empty while OBS is disconnected, which the UI renders as
 * "no scene selected" rather than a name that would fail on go-live.
 */
function defaultGoLiveScene(): string {
  const scenes = getObsStatus().scenes;
  return scenes.find(scene => scene.toLowerCase().includes('start')) ?? scenes[0] ?? '';
}

function defaultDiscordMessage(): string {
  return `I'm live now: https://twitch.tv/${getTwitchChannel()}`;
}

export function getGoLiveSettings(): GoLiveSettings {
  const row = getGoLiveSettingsRow.get(SETTINGS_ID) as (Omit<GoLiveSettings, 'streamStartAd'> & { streamStartAd: number }) | null;
  if (row) return { ...row, streamStartAd: row.streamStartAd !== 0 };
  return {
    obsSceneName: defaultGoLiveScene(),
    discordGuildId: '',
    discordGuildName: '',
    discordChannelId: '',
    discordChannelName: '',
    discordMessage: defaultDiscordMessage(),
    streamStartAd: true,
    updatedAt: null,
  };
}

function normalizeText(value: unknown, maxLength: number): string {
  return typeof value === 'string' ? value.trim().slice(0, maxLength) : '';
}

function normalizeSnowflake(value: unknown, label: string): string {
  const text = normalizeText(value, 32);
  if (text && !/^\d{5,32}$/.test(text)) {
    throw new HttpRouteError(400, `${label} must be a Discord ID.`);
  }
  return text;
}

function normalizeGoLiveSettings(body: unknown): Required<GoLiveSettingsUpdate> {
  const value = body as Partial<GoLiveSettingsUpdate>;
  const obsSceneName = normalizeText(value.obsSceneName, 160);
  const discordGuildId = normalizeSnowflake(value.discordGuildId, 'Discord server');
  const discordChannelId = normalizeSnowflake(value.discordChannelId, 'Discord channel');
  const discordMessage = typeof value.discordMessage === 'string' ? value.discordMessage.trim() : '';

  if (!obsSceneName) throw new HttpRouteError(400, 'OBS starting scene is required.');
  if (!discordMessage) throw new HttpRouteError(400, 'Discord announcement message is required.');
  if (discordMessage.length > 2000) throw new HttpRouteError(400, 'Discord announcement message must be 2000 characters or fewer.');
  if (value.streamStartAd !== undefined && typeof value.streamStartAd !== 'boolean') {
    throw new HttpRouteError(400, 'The stream-start ad must be true or false.');
  }

  return {
    obsSceneName,
    discordGuildId,
    discordGuildName: normalizeText(value.discordGuildName, 160),
    discordChannelId,
    discordChannelName: normalizeText(value.discordChannelName, 160),
    discordMessage,
    // Absent keeps what is stored (on when nothing is), so an older dashboard tab that
    // never sends the field cannot switch the ad back on, or off.
    streamStartAd: value.streamStartAd ?? getGoLiveSettings().streamStartAd,
  };
}

export function saveGoLiveSettings(body: unknown): GoLiveSettings {
  const settings = normalizeGoLiveSettings(body);
  const updatedAt = new Date().toISOString();
  upsertGoLiveSettingsRow.run(
    SETTINGS_ID,
    settings.obsSceneName,
    settings.discordGuildId,
    settings.discordGuildName,
    settings.discordChannelId,
    settings.discordChannelName,
    settings.discordMessage,
    settings.streamStartAd ? 1 : 0,
    updatedAt,
  );
  return getGoLiveSettings();
}

function renderDiscordMessage(template: string, vars: { title: string; category: string }): string {
  const twitchUrl = `https://twitch.tv/${getTwitchChannel()}`;
  return template
    .replaceAll('{channel}', getTwitchChannel())
    .replaceAll('{url}', twitchUrl)
    .replaceAll('{twitchUrl}', twitchUrl)
    .replaceAll('{title}', vars.title)
    .replaceAll('{category}', vars.category);
}

const twitchAnnouncementTasks = new Map<string, Promise<void>>();

// Total attempts allowed per stream, across restarts and EventSub reconnects. High
// enough to ride out a rate limit or a Discord blip, low enough that a persistent
// failure can't turn into the retry storm that tripped the rate limit originally.
const MAX_ANNOUNCE_ATTEMPTS = 5;
// Backoff between the in-process retries of a single attempt run.
const ANNOUNCE_RETRY_DELAYS_MS = [5_000, 20_000, 60_000];

// Failures the operator has to fix: a bad bot token, a missing permission, a channel
// that doesn't exist, a message Discord won't accept. Retrying those forever just
// burns rate limit. Everything else — 429, Discord 5xx, a dropped connection (which
// arrives as a raw fetch TypeError, not an HttpRouteError) — is worth retrying.
export function isTerminalDiscordFailure(error: unknown): boolean {
  if (!(error instanceof HttpRouteError)) return false;
  return error.status === 400 || error.status === 401 || error.status === 403 || error.status === 404;
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

export async function announceTwitchStreamOnline(streamId: string, startedAt: string, state: RuntimeState): Promise<void> {
  const normalizedStreamId = streamId.trim();
  if (!normalizedStreamId) throw new Error('Twitch stream ID is required for a live announcement.');

  const activeTask = twitchAnnouncementTasks.get(normalizedStreamId);
  if (activeTask) return activeTask;

  const task = (async () => {
    const session = getOrStartStreamSession(`twitch:${normalizedStreamId}`, startedAt);
    if (session.discordMessageId) return;
    // A terminal failure needs the operator, not another request. A transient one
    // (rate limit, network) is retried — but only up to a cap, so a reconnect loop
    // can't turn into a request storm.
    if (session.discordAnnounceTerminal) return;
    if (session.discordAnnounceAttempts >= MAX_ANNOUNCE_ATTEMPTS) return;

    const settings = getGoLiveSettings();
    if (!settings.discordChannelId) {
      console.warn('Discord: Twitch went live, but no announcement channel is configured.');
      return;
    }

    let title = '';
    let category = '';
    const creds = await getEventSubCredentials(state);
    if (creds) {
      const stream = await fetchCurrentTwitchStream(creds.clientId, creds.userToken);
      if (stream) {
        title = stream.title;
        category = stream.category;
      }
    }

    const content = renderDiscordMessage(settings.discordMessage, { title, category });
    let attemptsUsed = session.discordAnnounceAttempts;

    for (let retry = 0; ; retry++) {
      try {
        const message = await sendDiscordMessage(settings.discordChannelId, content);
        attachDiscordAnnouncementToSession(session.id, message.channelId, message.id);
        clearSessionAnnounceError(session.id);
        console.log(`Discord: announced Twitch stream ${normalizedStreamId} in channel ${message.channelId}`);
        return;
      } catch (error) {
        const reason = error instanceof Error ? error.message : 'Discord announcement failed.';
        const terminal = isTerminalDiscordFailure(error);
        recordSessionAnnounceError(session.id, reason, terminal);
        attemptsUsed++;

        const exhausted = attemptsUsed >= MAX_ANNOUNCE_ATTEMPTS || retry >= ANNOUNCE_RETRY_DELAYS_MS.length;
        if (terminal || exhausted) {
          // Surface it to the operator instead of leaving it as a console-only error.
          broadcast('discord:announce-failed', {
            reason,
            channelName: settings.discordChannelName,
          } satisfies DiscordAnnounceFailedPayload);
          throw error;
        }

        const delay = ANNOUNCE_RETRY_DELAYS_MS[retry];
        // Unreachable: `exhausted` above already stops at the end of the schedule.
        if (delay === undefined) throw error;
        console.warn(`Discord: announcement attempt ${attemptsUsed} failed (${reason}); retrying in ${delay / 1000}s.`);
        await sleep(delay);
      }
    }
  })();

  twitchAnnouncementTasks.set(normalizedStreamId, task);
  try {
    await task;
  } finally {
    twitchAnnouncementTasks.delete(normalizedStreamId);
  }
}

async function runGoLiveStep<T>(label: string, action: () => Promise<T>): Promise<T> {
  try {
    return await action();
  } catch (error) {
    if (error instanceof HttpRouteError) {
      throw new HttpRouteError(error.status, `Go Live failed during ${label}: ${error.message}`);
    }
    const message = error instanceof Error ? error.message : 'Unknown error';
    throw new HttpRouteError(502, `Go Live failed during ${label}: ${message}`);
  }
}

export async function runGoLive(): Promise<GoLiveResult> {
  if (goLiveRunning) throw new HttpRouteError(409, 'Go Live is already running.');

  const settings = getGoLiveSettings();
  if (!settings.obsSceneName) throw new HttpRouteError(400, 'Configure an OBS starting scene before going live.');
  goLiveRunning = true;
  try {
    await runGoLiveStep('OBS scene switch', () => switchObsScene(settings.obsSceneName));
    const obsStatus = await runGoLiveStep<ObsStatus>('OBS stream start', () => startObsStream());

    return {
      ok: true,
      obsStatus,
    };
  } finally {
    goLiveRunning = false;
  }
}

/**
 * Ends the stream by stopping OBS output. It shares Go Live's guard so a start and a
 * stop can never race each other. The scene is left as it is: the Ending scene, if
 * one is used, is something the operator switches to before ending.
 */
export async function runEndStream(): Promise<GoLiveResult> {
  if (goLiveRunning) throw new HttpRouteError(409, 'Go Live is already running.');
  goLiveRunning = true;
  try {
    const obsStatus = await runGoLiveStep<ObsStatus>('OBS stream stop', () => stopObsStream());
    return { ok: true, obsStatus };
  } finally {
    goLiveRunning = false;
  }
}

const clearDiscordGoLiveSettingsRow = db.prepare(`
  update go_live_settings
  set discord_guild_id = '', discord_guild_name = '', discord_channel_id = '', discord_channel_name = '',
      updated_at = ?
  where id = ?
`);

export function clearDiscordGoLiveSettings(): GoLiveSettings {
  clearDiscordGoLiveSettingsRow.run(new Date().toISOString(), SETTINGS_ID);
  clearDiscordStatusCache();
  return getGoLiveSettings();
}

export function registerGoLiveRoutes(app: express.Express) {
  app.get('/api/go-live/settings', (_request, response) => {
    response.json(getGoLiveSettings());
  });

  app.put('/api/go-live/settings', handle((request, response) => {
    response.json(saveGoLiveSettings(request.body));
  }));

  app.delete('/api/go-live/settings/discord', (_request, response) => {
    response.json(clearDiscordGoLiveSettings());
  });

  app.post('/api/go-live', handle(async (_request, response) => {
    response.json(await runGoLive());
  }));

  app.post('/api/go-live/end', handle(async (_request, response) => {
    response.json(await runEndStream());
  }));
}
