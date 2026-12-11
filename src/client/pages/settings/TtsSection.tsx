import React, { useEffect, useState } from 'react';
import { Icon } from '../../ui/icons';
import type { TtsSettings, TtsVoice } from '../../../shared/api';
import type { TtsStatus } from '../../services/dashboard';
import {
  getAppConfig,
  getTtsSettings,
  getTtsStatus,
  getTtsVoices,
  testTtsSpeak,
  updateAppConfig,
  updateTtsSettings,
} from '../../services/dashboard';
import { errorMessage } from '../../errors';
import { FormUnavailable, SettingsAnnouncer, SettingsStatus, SettingsToggleLabel, useSettingsForm } from './shared';
import { formFace } from './listState';
import { useDirtyGuard, useDraft } from '../../ui/dirtyGuard';
import { useConfirm } from '../../ui/confirm';
import { serviceStateTitle } from '../../connectionWords';
import { emptyVoicesCopy } from './ttsVoiceCopy';

const DEFAULT_TENGWAR_URL = 'http://127.0.0.1:8008';

/**
 * Where Tengwar lives, and whether we can reach it. This is `app_config`, not TTS
 * settings — it saves through PUT /api/config like the rest of Connections did — but it
 * belongs next to the voice it serves: the URL, the reachability check, and the voice
 * list it supplies are one thing to the operator, and splitting them across two settings
 * pages meant a broken voice list gave no hint that the address was wrong.
 */
function TengwarService({
  status,
  enabled,
  onSaved,
}: {
  status: TtsStatus | null;
  /**
   * Whether the TTS module is on. Off means nothing here has been probed; null means
   * the speech settings did not load, so this cannot say either way.
   */
  enabled: boolean | null;
  /** Re-runs the reachability check and reloads the voice list from the new address. */
  onSaved: () => void;
}) {
  const { draft: baseUrl, setDraft: setBaseUrl, resetDraft: resetBaseUrl, dirty: baseUrlDirty } = useDraft(DEFAULT_TENGWAR_URL);
  // Never populated from the server: the key is a secret, so the API reports only
  // whether one is set. Blank means "keep what's stored", matching every other
  // secret field in Settings.
  const [apiKey, setApiKey] = useState('');
  const [apiKeyConfigured, setApiKeyConfigured] = useState(false);
  const confirm = useConfirm();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The URL starts as the code default, so a failed load must not leave it on screen
  // with a live Save (`formFace`).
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
        resetBaseUrl(config.tengwarBaseUrl);
        setApiKeyConfigured(config.tengwarApiKeyConfigured);
        setLoaded(true);
        setLoadFailed(false);
      })
      .catch(caught => {
        if (cancelled) return;
        setLoadFailed(true);
        setError(errorMessage(caught, 'Could not load the Tengwar URL'));
      })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [loadAttempt]);

  // A typed key is unsaved work too: the field is never filled from the server.
  useDirtyGuard(baseUrlDirty || apiKey !== '', 'the Tengwar service');

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (face !== 'form') return;
    setSaving(true);
    setMessage(null);
    setError(null);
    // Only the Tengwar keys are sent: every other key is left undefined, and the server
    // keeps its stored value for those. Sending the whole config from here would let a
    // stale form overwrite settings this page doesn't show.
    void updateAppConfig({ tengwarBaseUrl: baseUrl, ...(apiKey ? { tengwarApiKey: apiKey } : {}) })
      .then(config => {
        resetBaseUrl(config.tengwarBaseUrl);
        setApiKeyConfigured(config.tengwarApiKeyConfigured);
        setApiKey('');
        setMessage(enabled ? 'Saved — rechecking the service.' : 'Saved.');
        onSaved();
      })
      .catch(caught => setError(errorMessage(caught, 'Could not save the Tengwar URL')))
      .finally(() => setSaving(false));
  };

  // The key is write-only: once cleared there is no showing it again, so it has to be
  // found and pasted back. Every other secret clears via a checkbox and Save, which
  // gives a moment to reconsider; this is one press, so it asks.
  const handleClearApiKey = async () => {
    const ok = await confirm({
      title: 'Clear the Tengwar API key?',
      body: 'Narya stops sending it at once. If Tengwar was started with a key, speech fails until the key is pasted back in.',
      confirmLabel: 'Clear API key',
      tone: 'danger',
    });
    if (!ok) return;
    setSaving(true);
    setMessage(null);
    setError(null);
    void updateAppConfig({ clearTengwarApiKey: true })
      .then(config => {
        setApiKeyConfigured(config.tengwarApiKeyConfigured);
        setApiKey('');
        setMessage('API key cleared.');
      })
      .catch(caught => setError(errorMessage(caught, 'Could not clear the Tengwar API key')))
      .finally(() => setSaving(false));
  };

  return (
    <div className="set-group">
      <div className="set-group-label">Tengwar service</div>

      {/* The form and its unavailable face swap, so neither holds the live regions. */}
      <SettingsAnnouncer message={message} error={error} />

      {face === 'unavailable' ? (
        <>
          <SettingsStatus error={error} announce={false} />
          <FormUnavailable title="Tengwar service unavailable" onRetry={() => setLoadAttempt(n => n + 1)} retrying={loading} />
        </>
      ) : (
      <form className="command-settings-form" onSubmit={handleSubmit}>
        {/* With TTS off there is no status to show, because nothing was probed —
            rendering "unavailable" would read as a fault rather than a choice. And
            with the speech settings unread (null) there is nothing to say at all. */}
        {enabled === null ? null : !enabled ? (
          <div className="settings-alert settings-alert--info">
            <Icon name="info" className="settings-alert-icon" aria-hidden="true" />
            <span>Text-to-Speech is off — Tengwar is not being contacted. Enable it below to check the connection and load voices.</span>
          </div>
        ) : status && (
          <div className={'settings-alert ' + (status.ok ? 'settings-alert--info' : 'settings-alert--warn')}>
            <Icon name={status.ok ? 'info' : 'alert'} className="settings-alert-icon" aria-hidden="true" />
            <span>
              {serviceStateTitle('Tengwar', status.ok)}
              {status.baseUrl ? ` at ${status.baseUrl}` : ''}
              {!status.ok && status.error ? `: ${status.error}` : ''}
            </span>
          </div>
        )}

        <label className="field">
          <span>Tengwar URL</span>
          <input
            value={baseUrl}
            disabled={loading || saving}
            placeholder={DEFAULT_TENGWAR_URL}
            onChange={event => setBaseUrl(event.target.value)}
          />
          <small>Full address of the Tengwar speech service, port included — {DEFAULT_TENGWAR_URL}, or a Tailscale address. It supplies the voices below.</small>
        </label>

        <label className="field">
          <span>API key {apiKeyConfigured ? '(set)' : '(optional)'}</span>
          <input
            type="password"
            value={apiKey}
            disabled={loading || saving}
            placeholder={apiKeyConfigured ? 'Stored — leave blank to keep' : 'Leave blank if Tengwar has no key'}
            onChange={event => setApiKey(event.target.value)}
          />
          <small>Sent as X-Api-Key. Only needed if Tengwar was started with a key configured.</small>
        </label>

        <SettingsStatus message={message} error={error} announce={false} />

        <div className="command-settings-actions">
          <button className="modbtn gold" type="submit" disabled={loading || saving}>
            {saving ? 'Saving...' : 'Save service'}
          </button>
          {apiKeyConfigured && (
            <button className="modbtn" type="button" disabled={loading || saving} onClick={() => void handleClearApiKey()}>
              Clear API key
            </button>
          )}
        </div>
      </form>
      )}
    </div>
  );
}

export function TtsSection() {
  const [ttsVoices, setTtsVoices] = useState<TtsVoice[]>([]);
  const [ttsStatus, setTtsStatus] = useState<TtsStatus | null>(null);
  const [ttsTesting, setTtsTesting] = useState(false);
  const [ttsTestText, setTtsTestText] = useState('Hello, I am your stream assistant.');

  /**
   * Probes Tengwar and reloads its voice list. Both endpoints are gated server-side
   * too; the guards at each call site are what keep a disabled module from even
   * issuing the request.
   */
  const loadService = React.useCallback(async () => {
    const [voices, status] = await Promise.all([
      getTtsVoices().catch(() => [] as TtsVoice[]),
      getTtsStatus().catch(error => ({ ok: false, baseUrl: '', error: errorMessage(error, 'Could not reach Tengwar') } as TtsStatus)),
    ]);
    return { voices, status };
  }, []);

  const ttsForm = useSettingsForm<TtsSettings>({
    initial: {
      enabled: false,
      engine: 'tengwar',
      voiceProfileId: 'usFemale',
      kokoroVoice: 'af_heart',
      speed: 1,
      volume: 0.8,
      updatedAt: null,
    },
    // Sequential, not Promise.all: the settings have to resolve first, because whether
    // we are allowed to touch Tengwar at all is one of the things they say. The old
    // parallel load fired the probe before `enabled` was known.
    load: async cancelled => {
      const settings = await getTtsSettings();
      if (cancelled()) return settings;
      if (!settings.enabled) {
        setTtsVoices([]);
        setTtsStatus(null);
        return settings;
      }
      const { voices, status } = await loadService();
      if (!cancelled()) {
        setTtsVoices(voices);
        setTtsStatus(status);
      }
      return settings;
    },
    loadError: 'Could not load TTS settings',
    save: settings => updateTtsSettings({
      enabled: settings.enabled,
      voiceProfileId: settings.voiceProfileId,
      volume: settings.volume,
    }),
    saveError: 'Could not save TTS settings',
    unsavedLabel: 'the speech settings',
  });
  const ttsSettings = ttsForm.value;
  const setTtsSettings = ttsForm.setValue;
  const { loading: ttsLoading, saving: ttsSaving, message: ttsMessage, error: ttsError } = ttsForm;
  const ttsEnabled = ttsSettings.enabled;
  const ttsFace = ttsForm.face;
  const emptyVoices = emptyVoicesCopy(ttsStatus ? ttsStatus.ok : null);

  // Called after the service address changes. A no-op while TTS is off: saving the
  // URL must not become a back door to connecting.
  const refreshService = React.useCallback(() => {
    if (!ttsEnabled) {
      setTtsVoices([]);
      setTtsStatus(null);
      return;
    }
    void loadService().then(({ voices, status }) => {
      setTtsVoices(voices);
      setTtsStatus(status);
    });
  }, [ttsEnabled, loadService]);

  const handleTtsSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    ttsForm.submit(ttsSettings, 'TTS settings saved.');
  };

  // The toggle saves from the confirmed value, which replaces the form — so unsaved
  // edits would vanish with it. Ask first, as leaving the section would.
  const handleTtsEnabledToggle = (enabled: boolean) => ttsForm.discardThen(() => {
    const next = { ...ttsForm.confirmed, enabled };
    setTtsSettings(next);
    const saved = ttsForm.submit(next, enabled ? 'Text-to-Speech enabled.' : 'Text-to-Speech disabled.');
    // Enabling is the moment the operator authorizes a connection, so this is where
    // the first probe belongs. It has to wait for the PUT: both service endpoints are
    // gated on the persisted `enabled` flag, so probing in the same tick reads the
    // old value and comes back empty until a manual reload. Disabling drops what we
    // knew, rather than leaving a stale "connected" badge beside a switched-off module.
    if (enabled) {
      void saved.then(loadService).then(({ voices, status }) => {
        setTtsVoices(voices);
        setTtsStatus(status);
      });
    } else {
      setTtsVoices([]);
      setTtsStatus(null);
    }
  });

  const handleTtsTest = () => {
    setTtsTesting(true);
    ttsForm.setMessage(null);
    ttsForm.setError(null);
    void testTtsSpeak(ttsTestText)
      .then(() => {
        ttsForm.setMessage('Sent — check the /overlay/sounds browser source for audio.');
      })
      .catch(error => {
        ttsForm.setError(errorMessage(error, 'TTS test failed'));
      })
      .finally(() => setTtsTesting(false));
  };

  return (
    <>
    <TengwarService status={ttsStatus} enabled={ttsFace === 'form' ? ttsEnabled : null} onSaved={refreshService} />

    <div className="set-group">
      {/* An unchecked switch before the settings load would say "off" — a claim
          nobody made — and pressing it would save defaults. */}
      {ttsFace === 'form' ? (
        <SettingsToggleLabel
          label="Text-to-Speech"
          toggleLabel="Enable Text-to-Speech"
          checked={ttsEnabled}
          disabled={ttsLoading || ttsSaving}
          onChange={handleTtsEnabledToggle}
        />
      ) : (
        <div className="set-group-label">Text-to-Speech</div>
      )}

      {/* The switch swaps the form below in and out, so neither branch can hold the
          live regions: "disabled." would arrive with the region that announces it.
          One announcer sits outside both, and each branch only draws its line. */}
      <SettingsAnnouncer message={ttsMessage} error={ttsError} />

      {ttsFace === 'unavailable' ? (
        <>
          <SettingsStatus error={ttsError} announce={false} />
          <FormUnavailable title="Speech settings unavailable" onRetry={ttsForm.retry} retrying={ttsLoading} />
        </>
      ) : null}

      {ttsFace === 'form' && !ttsEnabled && (ttsMessage || ttsError) && (
        <div className="set-group-note">
          <SettingsStatus message={ttsMessage} error={ttsError} announce={false} />
        </div>
      )}

      {ttsFace === 'form' && ttsEnabled && (
      <form className="command-settings-form" onSubmit={handleTtsSubmit}>
        <label className="field">
          <span>Voice</span>
          {/* The list comes from Tengwar, so an empty one is about the service, not
              the operator's choices. It says so in the alert's own words. */}
          {ttsVoices.length === 0 ? (
            <>
              <select value="" disabled>
                <option value="">{emptyVoices.option}</option>
              </select>
              <small>{emptyVoices.hint}</small>
            </>
          ) : (
            <select
              value={ttsSettings.voiceProfileId}
              disabled={ttsLoading || ttsSaving}
              onChange={event => setTtsSettings(current => ({ ...current, voiceProfileId: event.target.value }))}
            >
              {ttsVoices.map(voice => (
                <option key={voice.id} value={voice.id}>{voice.name}</option>
              ))}
            </select>
          )}
        </label>

        <div className="llm-settings-grid">
          <label className="field">
            <span>Volume</span>
            <input
              type="number"
              min="0"
              max="1"
              step="0.05"
              value={ttsSettings.volume}
              disabled={ttsLoading || ttsSaving}
              onChange={event => setTtsSettings(current => ({ ...current, volume: Number(event.target.value) }))}
            />
          </label>
        </div>

        <div className="command-example">
          Triggered via <code>!tts &lt;text&gt;</code> (broadcaster/mod/VIP) or per channel point reward. Audio plays through the <code>/overlay/sounds</code> browser source using the Tengwar service.
        </div>

        <div className="llm-test-panel">
          <label className="field">
            <span>Test phrase</span>
            <input
              value={ttsTestText}
              disabled={ttsLoading || ttsSaving || ttsTesting}
              maxLength={500}
              onChange={event => setTtsTestText(event.target.value)}
            />
          </label>
          <div className="command-settings-actions">
            <button
              className="modbtn"
              type="button"
              disabled={ttsLoading || ttsSaving || ttsTesting}
              onClick={handleTtsTest}
            >
              {ttsTesting ? 'Sending...' : 'Test TTS'}
            </button>
          </div>
        </div>

        <SettingsStatus message={ttsMessage} error={ttsError} announce={false} />

        <div className="command-settings-actions">
          <button className="modbtn gold" type="submit" disabled={ttsLoading || ttsSaving}>
            {ttsSaving ? 'Saving...' : 'Save'}
          </button>
        </div>
      </form>
      )}
    </div>
    </>
  );
}
