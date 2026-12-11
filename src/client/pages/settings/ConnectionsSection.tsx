import React, { useEffect, useState } from 'react';
import { Icon } from '../../ui/icons';
import { SettingsLink } from '../../ui/settingsLink';
import type { AppConfig } from '../../../shared/api';
import { getAppConfig, updateAppConfig } from '../../services/dashboard';
import { errorMessage } from '../../errors';
import { FormUnavailable, SettingsAnnouncer, SettingsStatus } from './shared';
import { formFace } from './listState';
import { useDirtyGuard, useDraft } from '../../ui/dirtyGuard';

type AppConfigForm = {
  twitchChannel: string;
  /** Read-only: the login the operator signed in with, used as the channel placeholder. */
  twitchChannelFromLogin: string;
  twitchClientId: string;
  twitchClientSecret: string;
  twitchClientSecretConfigured: boolean;
  clearTwitchClientSecret: boolean;
  obsUrl: string;
  obsPassword: string;
  obsPasswordConfigured: boolean;
  clearObsPassword: boolean;
  obsScenePrefix: string;
  discordClientId: string;
  discordBotToken: string;
  discordBotTokenConfigured: boolean;
  clearDiscordBotToken: boolean;
  musicPollIntervalMs: number;
  musicPlayerctlPlayer: string;
  soundVolume: number;
  // Write-only: the server never returns the URL itself, only whether one is stored.
  redisUrl: string;
  redisConfigured: boolean;
  clearRedisUrl: boolean;
};

function appConfigToForm(config: AppConfig): AppConfigForm {
  return {
    twitchChannel: config.twitchChannel,
    twitchChannelFromLogin: config.twitchChannelFromLogin,
    twitchClientId: config.twitchClientId,
    twitchClientSecret: '',
    twitchClientSecretConfigured: config.twitchClientSecretConfigured,
    clearTwitchClientSecret: false,
    obsUrl: config.obsUrl,
    obsPassword: '',
    obsPasswordConfigured: config.obsPasswordConfigured,
    clearObsPassword: false,
    obsScenePrefix: config.obsScenePrefix,
    discordClientId: config.discordClientId,
    discordBotToken: '',
    discordBotTokenConfigured: config.discordBotTokenConfigured,
    clearDiscordBotToken: false,
    musicPollIntervalMs: config.musicPollIntervalMs,
    musicPlayerctlPlayer: config.musicPlayerctlPlayer,
    soundVolume: config.soundVolume,
    redisUrl: '',
    redisConfigured: config.redisConfigured,
    clearRedisUrl: false,
  };
}

const EMPTY_APP_CONFIG_FORM: AppConfigForm = {
  twitchChannel: '',
  twitchChannelFromLogin: '',
  twitchClientId: '',
  twitchClientSecret: '',
  twitchClientSecretConfigured: false,
  clearTwitchClientSecret: false,
  obsUrl: '',
  obsPassword: '',
  obsPasswordConfigured: false,
  clearObsPassword: false,
  obsScenePrefix: 'Scene - ',
  discordClientId: '',
  discordBotToken: '',
  discordBotTokenConfigured: false,
  clearDiscordBotToken: false,
  musicPollIntervalMs: 2000,
  musicPlayerctlPlayer: '',
  soundVolume: 0.2,
  redisUrl: '',
  redisConfigured: false,
  clearRedisUrl: false,
};

export function ConnectionsSection({
  statusKnown,
  eventSubConnected,
  redisConnected,
}: {
  /**
   * False until the dashboard has heard a status. Before then `eventSubConnected` and
   * `redisConnected` are placeholders, and the "offline" alerts would state them as fact.
   */
  statusKnown: boolean;
  eventSubConnected: boolean;
  redisConnected: boolean;
}) {
  const {
    draft: appConfigForm,
    setDraft: setAppConfigForm,
    resetDraft: resetAppConfigForm,
    dirty: appConfigDirty,
  } = useDraft<AppConfigForm>(EMPTY_APP_CONFIG_FORM);
  const [appConfigLoading, setAppConfigLoading] = useState(true);
  const [appConfigSaving, setAppConfigSaving] = useState(false);
  const [appConfigMessage, setAppConfigMessage] = useState<string | null>(null);
  const [appConfigError, setAppConfigError] = useState<string | null>(null);
  // The form starts empty, and every field is PUT on save — so a failed load must not
  // leave blanks on screen with a live Save, or it clears the channel, client ID and
  // OBS URL (`formFace`).
  const [appConfigLoaded, setAppConfigLoaded] = useState(false);
  const [appConfigLoadFailed, setAppConfigLoadFailed] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const face = formFace({ loaded: appConfigLoaded, loadFailed: appConfigLoadFailed });

  useEffect(() => {
    let cancelled = false;
    setAppConfigLoading(true);
    // Cleared so a retry that fails the same way is announced again.
    setAppConfigError(null);
    void getAppConfig()
      .then(config => {
        if (!cancelled) {
          resetAppConfigForm(appConfigToForm(config));
          setAppConfigLoaded(true);
          setAppConfigLoadFailed(false);
          setAppConfigError(null);
        }
      })
      .catch(error => {
        if (cancelled) return;
        setAppConfigLoadFailed(true);
        setAppConfigError(errorMessage(error, 'Could not load configuration'));
      })
      .finally(() => {
        if (!cancelled) setAppConfigLoading(false);
      });
    return () => { cancelled = true; };
  }, [loadAttempt]);

  // Secrets are write-only fields that start blank, so typing one makes the form dirty
  // exactly like any other edit.
  useDirtyGuard(appConfigDirty, 'Connections & credentials');

  const handleAppConfigSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (face !== 'form') return;
    setAppConfigSaving(true);
    setAppConfigMessage(null);
    setAppConfigError(null);
    void updateAppConfig({
      twitchChannel: appConfigForm.twitchChannel,
      twitchClientId: appConfigForm.twitchClientId,
      twitchClientSecret: appConfigForm.twitchClientSecret || undefined,
      clearTwitchClientSecret: appConfigForm.clearTwitchClientSecret,
      obsUrl: appConfigForm.obsUrl,
      obsPassword: appConfigForm.obsPassword || undefined,
      clearObsPassword: appConfigForm.clearObsPassword,
      obsScenePrefix: appConfigForm.obsScenePrefix,
      discordClientId: appConfigForm.discordClientId,
      discordBotToken: appConfigForm.discordBotToken || undefined,
      clearDiscordBotToken: appConfigForm.clearDiscordBotToken,
      musicPollIntervalMs: appConfigForm.musicPollIntervalMs,
      musicPlayerctlPlayer: appConfigForm.musicPlayerctlPlayer,
      soundVolume: appConfigForm.soundVolume,
      redisUrl: appConfigForm.redisUrl || undefined,
      clearRedisUrl: appConfigForm.clearRedisUrl,
    })
      .then(config => {
        resetAppConfigForm(appConfigToForm(config));
        // Reported here only: the settings:updated broadcast this save causes raises
        // no toast in this window (settingsEcho.ts), so it is not said twice.
        setAppConfigMessage('Saved — reconnecting affected services.');
      })
      .catch(error => {
        // Reported once, beside the Save button (the settings feedback rule in
        // shared.tsx) — a toast as well said the same thing twice.
        setAppConfigError(errorMessage(error, 'Could not save configuration'));
      })
      .finally(() => setAppConfigSaving(false));
  };

  return (
    <div className="set-group">
      <div className="set-group-label">Connections &amp; credentials</div>

      {/* The form and its unavailable face swap, so neither holds the live regions. */}
      <SettingsAnnouncer message={appConfigMessage} error={appConfigError} />

      {face === 'unavailable' ? (
        <>
          <SettingsStatus error={appConfigError} announce={false} />
          <FormUnavailable title="Connections unavailable" onRetry={() => setLoadAttempt(n => n + 1)} retrying={appConfigLoading} />
        </>
      ) : (
      <>

      {face === 'form' && (!appConfigForm.twitchClientId || !appConfigForm.twitchClientSecretConfigured) && (
        <div className="settings-alert settings-alert--warn">
          <Icon name="alert" className="settings-alert-icon" aria-hidden="true" />
          <span>
            Twitch app credentials are required for EventSub, uptime, and the ad schedule.
            Create an application at{' '}
            <a href="https://dev.twitch.tv/console/apps" target="_blank" rel="noopener noreferrer">
              dev.twitch.tv/console/apps
            </a>{' '}
            and paste the Client ID and Client Secret below.
          </span>
        </div>
      )}
      {face === 'form' && statusKnown && appConfigForm.twitchClientId && appConfigForm.twitchClientSecretConfigured
        && !eventSubConnected && (
        <div className="settings-alert settings-alert--info">
          <Icon name="info" className="settings-alert-icon" aria-hidden="true" />
          <span>
            Twitch app credentials are set but Twitch EventSub is offline. Use “Login with Twitch”
            above to authorize, then events will start flowing.
          </span>
        </div>
      )}
      {face === 'form' && !appConfigForm.redisConfigured && (
        <div className="settings-alert settings-alert--info">
          <Icon name="info" className="settings-alert-icon" aria-hidden="true" />
          <span>
            Redis is optional. Set a Redis URL below to publish redeems and other events onto a
            stream for external apps (see <SettingsLink section="apps" />) to consume — Narya works exactly the
            same without it.
          </span>
        </div>
      )}
      {face === 'form' && statusKnown && appConfigForm.redisConfigured && !redisConnected && (
        <div className="settings-alert settings-alert--warn">
          <Icon name="alert" className="settings-alert-icon" aria-hidden="true" />
          <span>
            Redis is configured but offline — check the URL and credentials. Events are not
            being published until the connection recovers.
          </span>
        </div>
      )}

      <form className="command-settings-form" onSubmit={handleAppConfigSubmit}>
        <label className="field">
          <span>Twitch channel</span>
          <input
            value={appConfigForm.twitchChannel}
            disabled={appConfigLoading || appConfigSaving}
            placeholder={appConfigForm.twitchChannelFromLogin || 'Sign in above, or type a channel'}
            onChange={event => setAppConfigForm(current => ({ ...current, twitchChannel: event.target.value }))}
          />
          <small className="field-note">
            {appConfigForm.twitchChannelFromLogin
              ? appConfigForm.twitchChannel
                ? `Overriding your signed-in channel (${appConfigForm.twitchChannelFromLogin}). Clear this field to use it again.`
                : `Using ${appConfigForm.twitchChannelFromLogin} from your Twitch login. Only fill this in to operate a different channel.`
              : 'Taken from your Twitch login once you sign in above.'}
          </small>
        </label>

        <div className="connections-2col">
          <label className="field">
            <span>Twitch client ID</span>
            <input
              value={appConfigForm.twitchClientId}
              disabled={appConfigLoading || appConfigSaving}
              placeholder="From your Twitch developer application"
              onChange={event => setAppConfigForm(current => ({ ...current, twitchClientId: event.target.value }))}
            />
          </label>
          <div>
            <label className="field">
              <span>Twitch client secret</span>
              <input
                type="password"
                value={appConfigForm.twitchClientSecret}
                disabled={appConfigLoading || appConfigSaving || appConfigForm.clearTwitchClientSecret}
                placeholder={appConfigForm.twitchClientSecretConfigured ? 'Configured — leave blank to keep' : 'Client secret'}
                onChange={event => setAppConfigForm(current => ({ ...current, twitchClientSecret: event.target.value, clearTwitchClientSecret: false }))}
              />
            </label>
            {appConfigForm.twitchClientSecretConfigured && (
              <label className="command-enabled secret-clear">
                <input
                  type="checkbox"
                  checked={appConfigForm.clearTwitchClientSecret}
                  disabled={appConfigLoading || appConfigSaving}
                  onChange={event => setAppConfigForm(current => ({ ...current, clearTwitchClientSecret: event.target.checked, twitchClientSecret: '' }))}
                />
                <span>Clear stored client secret</span>
              </label>
            )}
          </div>
        </div>

        <div className="connections-2col">
          <label className="field">
            <span>OBS WebSocket URL</span>
            <input
              value={appConfigForm.obsUrl}
              disabled={appConfigLoading || appConfigSaving}
              placeholder="ws://127.0.0.1:4455"
              onChange={event => setAppConfigForm(current => ({ ...current, obsUrl: event.target.value }))}
            />
          </label>
          <div>
            <label className="field">
              <span>OBS WebSocket password</span>
              <input
                type="password"
                value={appConfigForm.obsPassword}
                disabled={appConfigLoading || appConfigSaving || appConfigForm.clearObsPassword}
                placeholder={appConfigForm.obsPasswordConfigured ? 'Configured — leave blank to keep' : 'Optional'}
                onChange={event => setAppConfigForm(current => ({ ...current, obsPassword: event.target.value, clearObsPassword: false }))}
              />
            </label>
            {appConfigForm.obsPasswordConfigured && (
              <label className="command-enabled secret-clear">
                <input
                  type="checkbox"
                  checked={appConfigForm.clearObsPassword}
                  disabled={appConfigLoading || appConfigSaving}
                  onChange={event => setAppConfigForm(current => ({ ...current, clearObsPassword: event.target.checked, obsPassword: '' }))}
                />
                <span>Clear stored OBS password</span>
              </label>
            )}
          </div>
        </div>

        <label className="field">
          <span>OBS scene prefix</span>
          <input
            value={appConfigForm.obsScenePrefix}
            disabled={appConfigLoading || appConfigSaving}
            placeholder="Scene - "
            onChange={event => setAppConfigForm(current => ({ ...current, obsScenePrefix: event.target.value }))}
          />
          <small>
            Only scenes starting with this get a switch button on the dashboard and tablet, and the
            prefix is stripped from the button label. Trailing spaces count. Leave empty to show every
            scene. OBS itself supplies the scene list.
          </small>
        </label>

        <div className="connections-2col">
          <label className="field">
            <span>Discord client ID</span>
            <input
              value={appConfigForm.discordClientId}
              disabled={appConfigLoading || appConfigSaving}
              placeholder="Discord application client ID"
              onChange={event => setAppConfigForm(current => ({ ...current, discordClientId: event.target.value }))}
            />
          </label>
          <div>
            <label className="field">
              <span>Discord bot token</span>
              <input
                type="password"
                value={appConfigForm.discordBotToken}
                disabled={appConfigLoading || appConfigSaving || appConfigForm.clearDiscordBotToken}
                placeholder={appConfigForm.discordBotTokenConfigured ? 'Configured — leave blank to keep' : 'Bot token'}
                onChange={event => setAppConfigForm(current => ({ ...current, discordBotToken: event.target.value, clearDiscordBotToken: false }))}
              />
            </label>
            {appConfigForm.discordBotTokenConfigured && (
              <label className="command-enabled secret-clear">
                <input
                  type="checkbox"
                  checked={appConfigForm.clearDiscordBotToken}
                  disabled={appConfigLoading || appConfigSaving}
                  onChange={event => setAppConfigForm(current => ({ ...current, clearDiscordBotToken: event.target.checked, discordBotToken: '' }))}
                />
                <span>Clear stored Discord bot token</span>
              </label>
            )}
          </div>
        </div>

        <div>
          <label className="field">
            <span>Redis URL</span>
            <input
              type="password"
              value={appConfigForm.redisUrl}
              disabled={appConfigLoading || appConfigSaving || appConfigForm.clearRedisUrl}
              placeholder={appConfigForm.redisConfigured ? 'Configured — leave blank to keep' : 'redis://127.0.0.1:6379'}
              onChange={event => setAppConfigForm(current => ({ ...current, redisUrl: event.target.value, clearRedisUrl: false }))}
            />
            <small className="field-note">
              Optional. Publishes reward redeems and other events onto a Redis stream for
              registered apps (<SettingsLink section="apps" />) to consume.
            </small>
          </label>
          {appConfigForm.redisConfigured && (
            <label className="command-enabled secret-clear">
              <input
                type="checkbox"
                checked={appConfigForm.clearRedisUrl}
                disabled={appConfigLoading || appConfigSaving}
                onChange={event => setAppConfigForm(current => ({ ...current, clearRedisUrl: event.target.checked, redisUrl: '' }))}
              />
              <span>Clear stored Redis URL</span>
            </label>
          )}
        </div>

        <div className="llm-settings-grid">
          <label className="field">
            <span>Music poll interval (ms)</span>
            <input
              type="number"
              min="0"
              max="60000"
              step="500"
              value={appConfigForm.musicPollIntervalMs}
              disabled={appConfigLoading || appConfigSaving}
              onChange={event => setAppConfigForm(current => ({ ...current, musicPollIntervalMs: Number(event.target.value) }))}
            />
          </label>
          <label className="field">
            <span>playerctl player</span>
            <input
              value={appConfigForm.musicPlayerctlPlayer}
              disabled={appConfigLoading || appConfigSaving}
              placeholder="strawberry"
              onChange={event => setAppConfigForm(current => ({ ...current, musicPlayerctlPlayer: event.target.value }))}
            />
          </label>
          <label className="field">
            <span>Sound volume (0–1)</span>
            <input
              type="number"
              min="0"
              max="1"
              step="0.05"
              value={appConfigForm.soundVolume}
              disabled={appConfigLoading || appConfigSaving}
              onChange={event => setAppConfigForm(current => ({ ...current, soundVolume: Number(event.target.value) }))}
            />
            <small>Default playback volume for tablet sound buttons.</small>
          </label>
        </div>

        <SettingsStatus message={appConfigMessage} error={appConfigError} announce={false} />

        <div className="command-settings-actions">
          <button className="modbtn gold" type="submit" disabled={appConfigLoading || appConfigSaving}>
            {appConfigSaving ? 'Saving...' : 'Save connections'}
          </button>
        </div>
      </form>
      </>
      )}
    </div>
  );
}
