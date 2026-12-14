import React, { useEffect, useState } from 'react';
import type {
  DiscordChannel,
  DiscordGuild,
  DiscordStatus,
  GoLiveSettings,
} from '../../../shared/api';
import { Icon } from '../../ui/icons';
import { SettingsLink } from '../../ui/settingsLink';
import { settingsSection } from './sections';
import { Modal, ModalTitle } from '../../ui/modal';
import { withToken } from '../../auth';
import { FormUnavailable, SettingsRow, SettingsStatus } from './shared';
import { formFace } from './listState';
import { useDirtyGuard, useDraft } from '../../ui/dirtyGuard';
import {
  clearDiscordGoLiveSettings,
  getDiscordChannels,
  getDiscordGuilds,
  getDiscordStatus,
  getGoLiveSettings,
  getObsStatus,
  refreshDiscordStatus,
  updateGoLiveSettings,
} from '../../services/dashboard';
import { errorMessage } from '../../errors';

type GoLiveSettingsForm = GoLiveSettings;

const EMPTY_DISCORD_STATUS: DiscordStatus = {
  clientIdConfigured: false,
  botTokenConfigured: false,
  ready: false,
  botUser: null,
  installUrl: null,
  error: null,
};

const EMPTY_GO_LIVE_SETTINGS: GoLiveSettingsForm = {
  obsSceneName: '',
  discordGuildId: '',
  discordGuildName: '',
  discordChannelId: '',
  discordChannelName: '',
  discordMessage: '',
  streamStartAd: true,
  updatedAt: null,
};

export function GoLiveSection() {
  const [discordStatus, setDiscordStatus] = useState<DiscordStatus>(EMPTY_DISCORD_STATUS);
  const [discordGuilds, setDiscordGuilds] = useState<DiscordGuild[]>([]);
  const [discordChannels, setDiscordChannels] = useState<DiscordChannel[]>([]);
  const {
    draft: goLiveSettings,
    setDraft: setGoLiveSettings,
    resetDraft: resetGoLiveSettings,
    dirty: goLiveDirty,
  } = useDraft<GoLiveSettingsForm>(EMPTY_GO_LIVE_SETTINGS);
  const [goLiveLoading, setGoLiveLoading] = useState(true);
  const [goLiveSaving, setGoLiveSaving] = useState(false);
  const [goLiveMessage, setGoLiveMessage] = useState<string | null>(null);
  const [goLiveError, setGoLiveError] = useState<string | null>(null);
  const [discordChannelsLoading, setDiscordChannelsLoading] = useState(false);
  const [discordHelpOpen, setDiscordHelpOpen] = useState(false);
  const [discordDisconnecting, setDiscordDisconnecting] = useState(false);
  const [discordRefreshing, setDiscordRefreshing] = useState(false);
  const [obsScenes, setObsScenes] = useState<string[]>([]);
  // The form starts blank and Save PUTs every field, so a failed load must not leave
  // the blanks on screen with a live Save — nor the placeholder Discord status, which
  // reads "Not configured" (`formFace`).
  const [goLiveLoaded, setGoLiveLoaded] = useState(false);
  const [goLiveLoadFailed, setGoLiveLoadFailed] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const face = formFace({ loaded: goLiveLoaded, loadFailed: goLiveLoadFailed });

  // Until the first load lands, `discordStatus` is a placeholder of all-false.
  const discordConnectionSub = face !== 'form'
    ? 'Checking the Discord bot…'
    : !discordStatus.clientIdConfigured
    ? `Set the Discord client ID under ${settingsSection('settings').label} to enable bot install`
    : !discordStatus.botTokenConfigured
      ? `Set the Discord bot token under ${settingsSection('settings').label} after creating the bot`
      : discordStatus.ready
        ? `Connected as ${discordStatus.botUser ?? 'Discord bot'}`
        : discordStatus.error ?? 'Discord bot unavailable';
  const goLiveSceneOptions = goLiveSettings.obsSceneName && !obsScenes.includes(goLiveSettings.obsSceneName)
    ? [goLiveSettings.obsSceneName, ...obsScenes]
    : obsScenes;

  useEffect(() => {
    let cancelled = false;
    void getObsStatus()
      .then(status => { if (!cancelled) setObsScenes(status.scenes); })
      .catch(() => { if (!cancelled) setObsScenes([]); });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    let cancelled = false;
    setGoLiveLoading(true);
    // Cleared so a retry that fails the same way is announced again.
    setGoLiveError(null);
    void Promise.all([getDiscordStatus(), getGoLiveSettings()])
      .then(async ([nextDiscordStatus, nextGoLiveSettings]) => {
        let nextGuilds: DiscordGuild[] = [];
        let nextChannels: DiscordChannel[] = [];
        let discordListError: string | null = null;
        if (nextDiscordStatus.ready) {
          try {
            nextGuilds = await getDiscordGuilds();
            if (nextGoLiveSettings.discordGuildId) {
              nextChannels = await getDiscordChannels(nextGoLiveSettings.discordGuildId);
            }
          } catch (error) {
            discordListError = errorMessage(error, 'Could not load Discord servers');
          }
        }
        if (!cancelled) {
          setDiscordStatus(nextDiscordStatus);
          resetGoLiveSettings(nextGoLiveSettings);
          setDiscordGuilds(nextGuilds);
          setDiscordChannels(nextChannels);
          setGoLiveLoaded(true);
          setGoLiveLoadFailed(false);
          setGoLiveError(discordListError);
        }
      })
      .catch(error => {
        if (cancelled) return;
        setGoLiveLoadFailed(true);
        setGoLiveError(errorMessage(error, 'Could not load Discord settings'));
      })
      .finally(() => {
        if (!cancelled) setGoLiveLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [loadAttempt]);

  const handleDiscordGuildChange = (guildId: string) => {
    const guild = discordGuilds.find(item => item.id === guildId);
    setGoLiveSettings(current => ({
      ...current,
      discordGuildId: guild?.id ?? '',
      discordGuildName: guild?.name ?? '',
      discordChannelId: '',
      discordChannelName: '',
    }));
    setDiscordChannels([]);
    setGoLiveMessage(null);
    setGoLiveError(null);

    if (!guildId) return;
    setDiscordChannelsLoading(true);
    void getDiscordChannels(guildId)
      .then(setDiscordChannels)
      .catch(error => setGoLiveError(errorMessage(error, 'Could not load Discord channels')))
      .finally(() => setDiscordChannelsLoading(false));
  };

  const handleDiscordChannelChange = (channelId: string) => {
    const channel = discordChannels.find(item => item.id === channelId);
    setGoLiveSettings(current => ({
      ...current,
      discordChannelId: channel?.id ?? '',
      discordChannelName: channel?.name ?? '',
    }));
    setGoLiveMessage(null);
    setGoLiveError(null);
  };

  const handleDiscordRefresh = () => {
    setDiscordRefreshing(true);
    setGoLiveError(null);
    void refreshDiscordStatus()
      .then(async nextStatus => {
        let nextGuilds: DiscordGuild[] = [];
        let nextChannels: DiscordChannel[] = [];
        let discordListError: string | null = null;
        if (nextStatus.ready) {
          try {
            nextGuilds = await getDiscordGuilds();
            if (goLiveSettings.discordGuildId) {
              nextChannels = await getDiscordChannels(goLiveSettings.discordGuildId);
            }
          } catch (error) {
            discordListError = errorMessage(error, 'Could not load Discord servers');
          }
        }
        setDiscordStatus(nextStatus);
        setDiscordGuilds(nextGuilds);
        setDiscordChannels(nextChannels);
        setGoLiveError(discordListError);
      })
      .catch(error => setGoLiveError(errorMessage(error, 'Could not refresh Discord status')))
      .finally(() => setDiscordRefreshing(false));
  };

  const { discardThen } = useDirtyGuard(goLiveDirty, 'the go-live announcement');

  // Disconnecting replaces the form with what the server now holds, so it would take
  // any unsaved scene or message edit with it — ask first.
  const handleDiscordDisconnect = () => discardThen(() => {
    setDiscordDisconnecting(true);
    setGoLiveMessage(null);
    setGoLiveError(null);
    void clearDiscordGoLiveSettings()
      .then(saved => {
        resetGoLiveSettings(saved);
        setDiscordChannels([]);
        setGoLiveMessage('Discord channel disconnected');
      })
      .catch(error => setGoLiveError(errorMessage(error, 'Could not disconnect Discord')))
      .finally(() => setDiscordDisconnecting(false));
  });

  const handleGoLiveSettingsSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (face !== 'form') return;
    setGoLiveSaving(true);
    setGoLiveMessage(null);
    setGoLiveError(null);
    void updateGoLiveSettings({
      obsSceneName: goLiveSettings.obsSceneName,
      discordGuildId: goLiveSettings.discordGuildId,
      discordGuildName: goLiveSettings.discordGuildName,
      discordChannelId: goLiveSettings.discordChannelId,
      discordChannelName: goLiveSettings.discordChannelName,
      discordMessage: goLiveSettings.discordMessage,
      streamStartAd: goLiveSettings.streamStartAd,
    })
      .then(saved => {
        resetGoLiveSettings(saved);
        setGoLiveMessage('Go Live settings saved');
      })
      .catch(error => setGoLiveError(errorMessage(error, 'Could not save Go Live settings')))
      .finally(() => setGoLiveSaving(false));
  };

  return (
    <div className="set-group">
      <div className="set-group-label">Twitch live announcement</div>
      <SettingsStatus message={goLiveMessage} error={goLiveError} />

      {face === 'unavailable' ? (
        <FormUnavailable title="Live announcement unavailable" onRetry={() => setLoadAttempt(n => n + 1)} retrying={goLiveLoading} />
      ) : (
      <>
      <SettingsRow
        label={
          <span className="set-label-help">
            Discord bot
            <button
              className="icon-btn"
              type="button"
              title="Discord bot setup instructions"
              aria-label="Discord bot setup instructions"
              onClick={() => setDiscordHelpOpen(true)}
            >
              <Icon name="info" size={13} />
            </button>
          </span>
        }
        sub={discordConnectionSub}
      >
        <div className="set-control-row">
          {face !== 'form' ? null : discordStatus.ready ? (
            <>
              <span className="set-badge set-badge--ok">Connected</span>
              {discordStatus.installUrl && (
                <a className="btn-primary btn-primary--small" href={withToken("/api/auth/discord")}>
                  Reinstall
                </a>
              )}
            </>
          ) : discordStatus.installUrl ? (
            <a className="btn-primary" href={withToken("/api/auth/discord")}>
              Install Bot
            </a>
          ) : (
            <span className="set-badge">Not configured</span>
          )}
          {face === 'form' && (discordStatus.clientIdConfigured || discordStatus.botTokenConfigured) && (
            <button
              className="icon-btn"
              type="button"
              title="Re-check Discord connection"
              aria-label="Re-check Discord connection"
              disabled={discordRefreshing}
              onClick={handleDiscordRefresh}
            >
              <Icon name="refresh" size={13} />
            </button>
          )}
        </div>
      </SettingsRow>

      {discordHelpOpen && (
        <Modal className="discord-help-modal" onClose={() => setDiscordHelpOpen(false)}>
          <div className="modal-head">
            <ModalTitle>Discord bot setup</ModalTitle>
            <button className="icon-btn" type="button" title="Close" aria-label="Close" onClick={() => setDiscordHelpOpen(false)}>
              <Icon name="x" />
            </button>
          </div>
          <ol className="discord-help-steps">
            <li>
              Go to{' '}
              <a href="https://discord.com/developers/applications" target="_blank" rel="noopener noreferrer">
                discord.com/developers/applications
              </a>{' '}
              and create a new application.
            </li>
            <li>
              Under <b>Bot</b>, click <b>Add Bot</b>, then copy the token.
              Paste it into <b>Discord bot token</b> in <SettingsLink section="settings" />.
            </li>
            <li>
              Copy the <b>Application ID</b> from the General Information page.
              Paste it into <b>Discord client ID</b> in <SettingsLink section="settings" />.
            </li>
            <li>
              Under <b>OAuth2 → Redirects</b>, add the redirect URI that matches your setup:
              <ul className="discord-help-uris">
                <li><b>Local dev (Vite):</b> <code>http://localhost:5173/api/auth/discord/callback</code></li>
                <li><b>Production (served by backend):</b> <code>http://localhost:4317/api/auth/discord/callback</code></li>
              </ul>
              Set <code>DISCORD_REDIRECT_URI</code> in your <code>.env</code> to match (deploy-specific).
            </li>
            <li>Click <b>Install Bot</b> here to add it to your server.</li>
          </ol>
          <div className="modal-actions">
            <button className="modbtn gold" type="button" onClick={() => setDiscordHelpOpen(false)}>Got it</button>
          </div>
        </Modal>
      )}

      <div className="settings-editor-section">
      <form className="settings-mini-form" onSubmit={handleGoLiveSettingsSubmit}>
        <label className="field">
          <span>Starting scene</span>
          {goLiveSceneOptions.length > 0 ? (
            <select
              value={goLiveSettings.obsSceneName}
              disabled={goLiveLoading || goLiveSaving}
              onChange={event => setGoLiveSettings(current => ({ ...current, obsSceneName: event.target.value }))}
            >
              <option value="">Select a scene</option>
              {goLiveSceneOptions.map(scene => (
                <option value={scene} key={scene}>{scene}</option>
              ))}
            </select>
          ) : (
            <input
              value={goLiveSettings.obsSceneName}
              disabled={goLiveLoading || goLiveSaving}
              maxLength={160}
              placeholder="Starting Soon"
              onChange={event => setGoLiveSettings(current => ({ ...current, obsSceneName: event.target.value }))}
            />
          )}
        </label>

        <label className="field">
          <span>Server</span>
          <select
            value={goLiveSettings.discordGuildId}
            disabled={goLiveLoading || goLiveSaving || discordGuilds.length === 0}
            onChange={event => handleDiscordGuildChange(event.target.value)}
          >
            <option value="">Select a server</option>
            {discordGuilds.map(guild => (
              <option value={guild.id} key={guild.id}>{guild.name}</option>
            ))}
          </select>
        </label>

        <label className="field">
          <span>Channel</span>
          <select
            value={goLiveSettings.discordChannelId}
            disabled={goLiveLoading || goLiveSaving || discordChannelsLoading || discordChannels.length === 0}
            onChange={event => handleDiscordChannelChange(event.target.value)}
          >
            <option value="">{discordChannelsLoading ? 'Loading channels...' : 'Select a channel'}</option>
            {discordChannels.map(channel => (
              <option value={channel.id} key={channel.id}>
                #{channel.name}{channel.type === 'announcement' ? ' (announcement)' : ''}
              </option>
            ))}
          </select>
        </label>

        <label className="field settings-wide-field">
          <span>Announcement</span>
          <textarea
            value={goLiveSettings.discordMessage}
            disabled={goLiveLoading || goLiveSaving}
            maxLength={2000}
            rows={4}
            placeholder="I'm live now playing {category}: {title} https://twitch.tv/{channel}"
            onChange={event => setGoLiveSettings(current => ({ ...current, discordMessage: event.target.value }))}
          />
          <small>
            {goLiveSettings.discordMessage.length}/2000 · variables: <code>{'{title}'}</code> <code>{'{category}'}</code> <code>{'{channel}'}</code> <code>{'{url}'}</code>
          </small>
        </label>

        <div className="field settings-wide-field">
          <label className="command-enabled">
            <input
              type="checkbox"
              data-testid="stream-start-ad"
              checked={goLiveSettings.streamStartAd}
              disabled={goLiveLoading || goLiveSaving}
              onChange={event => setGoLiveSettings(current => ({ ...current, streamStartAd: event.target.checked }))}
            />
            <span>Run an ad when the stream starts</span>
          </label>
          <small>
            As soon as Twitch says you are live, Narya runs one ad break. Off: no ad at the
            start. Scheduled ads still run either way.
          </small>
        </div>

        <div className="command-settings-actions">
          <button className="modbtn gold" type="submit" disabled={goLiveLoading || goLiveSaving}>
            {goLiveSaving ? 'Saving...' : 'Save live settings'}
          </button>
          {goLiveSettings.discordChannelId && (
            <button
              className="modbtn danger"
              type="button"
              disabled={goLiveLoading || goLiveSaving || discordDisconnecting}
              onClick={handleDiscordDisconnect}
            >
              {discordDisconnecting ? 'Disconnecting...' : 'Disconnect Discord'}
            </button>
          )}
        </div>
      </form>
      </div>
      </>
      )}
    </div>
  );
}
