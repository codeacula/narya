import React, { useEffect, useState } from 'react';
import type { AppConfigUpdate } from '../../../shared/api';
import { Icon } from '../../ui/icons';
import { getAppConfig, updateAppConfig } from '../../services/dashboard';
import { errorMessage } from '../../errors';
import { FormUnavailable, SettingsAnnouncer, SettingsStatus } from './shared';
import { formFace } from './listState';
import { useDirtyGuard, useDraft } from '../../ui/dirtyGuard';

/**
 * The Redis connection, on the Apps page: Redis carries events to and from registered
 * apps and nothing else uses it, so it sits with them rather than with the credentials
 * every install needs (it used to be on Connections). Saving sends only these two fields
 * (`redisConfigUpdate`), so it can never touch a Twitch, OBS or Discord setting.
 */
export type RedisForm = {
  /** Write-only: the server never returns the URL itself, only whether one is stored. */
  redisUrl: string;
  redisConfigured: boolean;
  clearRedisUrl: boolean;
};

const EMPTY_REDIS_FORM: RedisForm = { redisUrl: '', redisConfigured: false, clearRedisUrl: false };

/** The PUT /api/config body: a blank URL keeps the stored one. */
export function redisConfigUpdate(form: RedisForm): Pick<AppConfigUpdate, 'redisUrl' | 'clearRedisUrl'> {
  const url = form.redisUrl.trim();
  return url ? { redisUrl: url, clearRedisUrl: false } : { clearRedisUrl: form.clearRedisUrl };
}

export function RedisSection({
  statusKnown,
  redisConnected,
}: {
  /** False until the dashboard has heard a status; until then "offline" is not a fact. */
  statusKnown: boolean;
  redisConnected: boolean;
}) {
  const { draft: form, setDraft: setForm, resetDraft: resetForm, dirty } = useDraft<RedisForm>(EMPTY_REDIS_FORM);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // A failed load must not leave a blank form with a live Save (`formFace`).
  const [loaded, setLoaded] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const face = formFace({ loaded, loadFailed });

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    void getAppConfig()
      .then(config => {
        if (cancelled) return;
        resetForm({ redisUrl: '', redisConfigured: config.redisConfigured, clearRedisUrl: false });
        setLoaded(true);
        setLoadFailed(false);
      })
      .catch(caught => {
        if (cancelled) return;
        setLoadFailed(true);
        setError(errorMessage(caught, 'Could not load the Redis setting'));
      })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [loadAttempt]);

  useDirtyGuard(dirty, 'the Redis connection');

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (face !== 'form') return;
    setSaving(true);
    setMessage(null);
    setError(null);
    void updateAppConfig(redisConfigUpdate(form))
      .then(config => {
        resetForm({ redisUrl: '', redisConfigured: config.redisConfigured, clearRedisUrl: false });
        setMessage('Saved — reconnecting Redis.');
      })
      .catch(caught => setError(errorMessage(caught, 'Could not save the Redis setting')))
      .finally(() => setSaving(false));
  };

  const busy = loading || saving;

  return (
    <div className="set-group">
      <div className="set-group-label">Redis event bus</div>
      {/* The form and its unavailable face swap, so neither holds the live regions. */}
      <SettingsAnnouncer message={message} error={error} />
      {face === 'unavailable' ? (
        <>
          <SettingsStatus error={error} announce={false} />
          <FormUnavailable title="Redis setting unavailable" onRetry={() => setLoadAttempt(n => n + 1)} retrying={loading} />
        </>
      ) : (
        <>
          {face === 'form' && !form.redisConfigured ? (
            <div className="settings-alert settings-alert--info">
              <Icon name="info" className="settings-alert-icon" aria-hidden="true" />
              <span>
                Redis is optional. Set a URL to publish redeems and other events onto a stream for the
                apps below to consume, and to take their events in. Narya works exactly the same without it.
              </span>
            </div>
          ) : null}
          {face === 'form' && statusKnown && form.redisConfigured && !redisConnected ? (
            <div className="settings-alert settings-alert--warn">
              <Icon name="alert" className="settings-alert-icon" aria-hidden="true" />
              <span>
                Redis is configured but offline — check the URL and credentials. Events are not
                being published until the connection recovers.
              </span>
            </div>
          ) : null}
          <form className="settings-mini-form" onSubmit={handleSubmit}>
            <div className="settings-wide-field">
              <label className="field">
                <span>Redis URL</span>
                <input
                  type="password"
                  value={form.redisUrl}
                  disabled={busy || form.clearRedisUrl}
                  placeholder={form.redisConfigured ? 'Configured — leave blank to keep' : 'redis://127.0.0.1:6379'}
                  onChange={event => setForm(current => ({ ...current, redisUrl: event.target.value, clearRedisUrl: false }))}
                />
              </label>
              {form.redisConfigured ? (
                <label className="command-enabled secret-clear">
                  <input
                    type="checkbox"
                    checked={form.clearRedisUrl}
                    disabled={busy}
                    onChange={event => setForm(current => ({ ...current, clearRedisUrl: event.target.checked, redisUrl: '' }))}
                  />
                  <span>Clear stored Redis URL</span>
                </label>
              ) : null}
            </div>
            <SettingsStatus message={message} error={error} announce={false} />
            <div className="command-settings-actions">
              <button className="modbtn gold" type="submit" disabled={busy}>
                {saving ? 'Saving...' : 'Save Redis'}
              </button>
            </div>
          </form>
        </>
      )}
    </div>
  );
}
