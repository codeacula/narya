import React, { useEffect, useState } from 'react';
import { Icon } from '../../ui/icons';
import type { TtsEngine, TtsSettings, TtsVoice } from '../../../shared/api';
import { TTS_ENGINES, TTS_ENGINE_LABELS, TTS_SPEED_MAX, TTS_SPEED_MIN } from '../../../shared/api';
import { kokoroVoiceLabel } from '../../../shared/kokoroVoices';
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
import { SettingsLink } from '../../ui/settingsLink';
import { FormUnavailable, SettingsAnnouncer, SettingsStatus, SettingsToggleLabel, useSettingsForm } from './shared';
import { formFace } from './listState';
import { useDirtyGuard, useDraft } from '../../ui/dirtyGuard';
import { useConfirm } from '../../ui/confirm';
import { serviceStateTitle } from '../../connectionWords';
import { SPEECH_ENGINE, emptyVoicesCopy } from './ttsVoiceCopy';
import { groupVoices, voiceOptionLabel } from './ttsVoices';

/** Each engine's address when nothing is stored, as the server's DEFAULTS has it. */
const DEFAULT_ENGINE_URL: Record<TtsEngine, string> = {
  tengwar: 'http://127.0.0.1:8008',
  kokoro: 'http://127.0.0.1:8880',
};

/**
 * Which engine speaks, where it lives, and whether we can reach it. The URLs are
 * `app_config`, not TTS settings — they save through PUT /api/config like the rest of
 * Connections did — but they belong next to the voice they serve: the address, the
 * reachability check, and the voice list it supplies are one thing to the operator, and
 * splitting them across two settings pages meant a broken voice list gave no hint that
 * the address was wrong.
 *
 * Both engines' URLs are held as drafts, and only the chosen one is shown, so flipping
 * the engine back and forth never throws away a typed address.
 */
function SpeechEngineService({
  engine,
  engineDisabled,
  onEngineChange,
  status,
  enabled,
  onSaved,
}: {
  /** The saved engine; null while the speech settings have not loaded. */
  engine: TtsEngine | null;
  engineDisabled: boolean;
  onEngineChange: (engine: TtsEngine) => void;
  status: TtsStatus | null;
  /**
   * Whether the TTS module is on. Off means nothing here has been probed; null means
   * the speech settings did not load, so this cannot say either way.
   */
  enabled: boolean | null;
  /** Re-runs the reachability check and reloads the voice list from the new address. */
  onSaved: () => void;
}) {
  const tengwarUrl = useDraft(DEFAULT_ENGINE_URL.tengwar);
  const kokoroUrl = useDraft(DEFAULT_ENGINE_URL.kokoro);
  const urlDraft = engine === 'kokoro' ? kokoroUrl : tengwarUrl;
  // Never populated from the server: the key is a secret, so the API reports only
  // whether one is set. Blank means "keep what's stored", matching every other
  // secret field in Settings. Tengwar only: Kokoro takes no key.
  const [apiKey, setApiKey] = useState('');
  const [apiKeyConfigured, setApiKeyConfigured] = useState(false);
  const confirm = useConfirm();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The URLs start as the code defaults, so a failed load must not leave them on screen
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
        tengwarUrl.resetDraft(config.tengwarBaseUrl);
        kokoroUrl.resetDraft(config.kokoroBaseUrl);
        setApiKeyConfigured(config.tengwarApiKeyConfigured);
        setLoaded(true);
        setLoadFailed(false);
      })
      .catch(caught => {
        if (cancelled) return;
        setLoadFailed(true);
        setError(errorMessage(caught, 'Could not load the engine URL'));
      })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [loadAttempt]);

  // A typed key is unsaved work too: the field is never filled from the server.
  useDirtyGuard(tengwarUrl.dirty || kokoroUrl.dirty || apiKey !== '', 'the speech engine');

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (face !== 'form' || engine === null) return;
    setSaving(true);
    setMessage(null);
    setError(null);
    // Only the chosen engine's keys are sent: every other key is left undefined, and
    // the server keeps its stored value for those. Sending the whole config from here
    // would let a stale form overwrite settings this page doesn't show.
    const update = engine === 'kokoro'
      ? { kokoroBaseUrl: kokoroUrl.draft }
      : { tengwarBaseUrl: tengwarUrl.draft, ...(apiKey ? { tengwarApiKey: apiKey } : {}) };
    void updateAppConfig(update)
      .then(config => {
        if (engine === 'kokoro') kokoroUrl.resetDraft(config.kokoroBaseUrl);
        else tengwarUrl.resetDraft(config.tengwarBaseUrl);
        setApiKeyConfigured(config.tengwarApiKeyConfigured);
        setApiKey('');
        setMessage(enabled ? 'Saved — rechecking the speech engine.' : 'Saved.');
        onSaved();
      })
      .catch(caught => setError(errorMessage(caught, 'Could not save the engine URL')))
      .finally(() => setSaving(false));
  };

  // The key is write-only: once cleared there is no showing it again, so it has to be
  // found and pasted back. Every other secret clears via a checkbox and Save, which
  // gives a moment to reconsider; this is one press, so it asks.
  const handleClearApiKey = async () => {
    const ok = await confirm({
      title: 'Clear the speech engine\'s API key?',
      body: 'Narya stops sending it at once. If the engine was started with a key, speech fails until the key is pasted back in.',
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
      .catch(caught => setError(errorMessage(caught, 'Could not clear the API key')))
      .finally(() => setSaving(false));
  };

  const busy = loading || saving;

  return (
    <div className="set-group">
      <div className="set-group-label">{SPEECH_ENGINE}</div>

      {/* The form and its unavailable face swap, so neither holds the live regions. */}
      <SettingsAnnouncer message={message} error={error} />

      {face === 'unavailable' ? (
        <>
          <SettingsStatus error={error} announce={false} />
          <FormUnavailable title="Speech engine unavailable" onRetry={() => setLoadAttempt(n => n + 1)} retrying={loading} />
        </>
      ) : (
      <form className="command-settings-form" onSubmit={handleSubmit}>
        {/* Saves on change, like the Text-to-Speech switch: there is nothing to type,
            and a picked engine that waits for a Save reads as already applied. */}
        <label className="field">
          <span>Engine</span>
          <select
            value={engine ?? ''}
            disabled={engine === null || engineDisabled}
            onChange={event => onEngineChange(event.target.value as TtsEngine)}
          >
            {engine === null && <option value="">Loading…</option>}
            {TTS_ENGINES.map(option => (
              <option key={option} value={option}>{TTS_ENGINE_LABELS[option]}</option>
            ))}
          </select>
          <small>Switching saves at once. Each engine keeps its own voice, so switching back loses nothing.</small>
        </label>

        {/* With TTS off there is no status to show, because nothing was probed —
            rendering "unavailable" would read as a fault rather than a choice. And
            with the speech settings unread (null) there is nothing to say at all. */}
        {enabled === null ? null : !enabled ? (
          <div className="settings-alert settings-alert--info">
            <Icon name="info" className="settings-alert-icon" aria-hidden="true" />
            <span>Text-to-Speech is off — the speech engine is not being contacted. Enable it below to check the connection and load voices.</span>
          </div>
        ) : status && (
          <div className={'settings-alert ' + (status.ok ? 'settings-alert--info' : 'settings-alert--warn')}>
            <Icon name={status.ok ? 'info' : 'alert'} className="settings-alert-icon" aria-hidden="true" />
            <span>
              {serviceStateTitle(SPEECH_ENGINE, status.ok)}
              {status.baseUrl ? ` at ${status.baseUrl}` : ''}
              {!status.ok && status.error ? `: ${status.error}` : ''}
            </span>
          </div>
        )}

        {engine !== null && (
          <label className="field">
            <span>Engine URL</span>
            <input
              value={urlDraft.draft}
              disabled={busy}
              placeholder={DEFAULT_ENGINE_URL[engine]}
              onChange={event => urlDraft.setDraft(event.target.value)}
            />
            <small>Full address of the speech engine, port included — {DEFAULT_ENGINE_URL[engine]}, or a Tailscale address. It supplies the voices below.</small>
          </label>
        )}

        {engine === 'tengwar' && (
          <label className="field">
            <span>API key {apiKeyConfigured ? '(set)' : '(optional)'}</span>
            <input
              type="password"
              value={apiKey}
              disabled={busy}
              placeholder={apiKeyConfigured ? 'Stored — leave blank to keep' : 'Leave blank if the engine has no key'}
              onChange={event => setApiKey(event.target.value)}
            />
            <small>Sent as X-Api-Key. Only needed if the engine was started with a key configured.</small>
          </label>
        )}

        <SettingsStatus message={message} error={error} announce={false} />

        <div className="command-settings-actions">
          <button className="modbtn gold" type="submit" disabled={busy || engine === null}>
            {saving ? 'Saving...' : 'Save engine URL'}
          </button>
          {engine === 'tengwar' && apiKeyConfigured && (
            <button className="modbtn" type="button" disabled={busy} onClick={() => void handleClearApiKey()}>
              Clear API key
            </button>
          )}
        </div>
      </form>
      )}
    </div>
  );
}

/** The voice the chosen engine will speak with, as the picker stores it. */
function chosenVoice(settings: TtsSettings): string {
  return settings.engine === 'kokoro' ? settings.kokoroVoice : settings.voiceProfileId;
}

export function TtsSection() {
  const [ttsVoices, setTtsVoices] = useState<TtsVoice[]>([]);
  const [ttsStatus, setTtsStatus] = useState<TtsStatus | null>(null);
  const [ttsTesting, setTtsTesting] = useState(false);
  const [ttsTestText, setTtsTestText] = useState('Hello, I am your stream assistant.');

  /**
   * Probes the chosen engine and reloads its voice list. Both endpoints are gated
   * server-side too; the guards at each call site are what keep a disabled module from
   * even issuing the request.
   */
  const loadService = React.useCallback(async (engine: TtsEngine) => {
    const [voices, status] = await Promise.all([
      getTtsVoices().catch(() => [] as TtsVoice[]),
      getTtsStatus().catch(error => ({
        ok: false,
        engine,
        baseUrl: '',
        error: errorMessage(error, 'Could not reach the speech engine'),
      } as TtsStatus)),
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
    // we are allowed to touch the engine at all, and which one, is what they say. The
    // old parallel load fired the probe before `enabled` was known.
    load: async cancelled => {
      const settings = await getTtsSettings();
      if (cancelled()) return settings;
      if (!settings.enabled) {
        setTtsVoices([]);
        setTtsStatus(null);
        return settings;
      }
      const { voices, status } = await loadService(settings.engine);
      if (!cancelled()) {
        setTtsVoices(voices);
        setTtsStatus(status);
      }
      return settings;
    },
    loadError: 'Could not load TTS settings',
    save: settings => updateTtsSettings({
      enabled: settings.enabled,
      engine: settings.engine,
      voiceProfileId: settings.voiceProfileId,
      kokoroVoice: settings.kokoroVoice,
      speed: settings.speed,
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
  const engine = ttsSettings.engine;
  const emptyVoices = emptyVoicesCopy(ttsStatus ? ttsStatus.ok : null);
  const voiceGroups = groupVoices(ttsVoices, engine);
  const voice = chosenVoice(ttsSettings);
  // A stored voice the engine no longer lists still has to show as selected, or the
  // select would silently display (and on Save, store) whatever comes first.
  const voiceListed = ttsVoices.some(entry => entry.id === voice);
  const fallback = engine === 'kokoro' && ttsStatus?.voiceFallback?.stored === voice ? ttsStatus.voiceFallback : null;

  // Called after the service address changes. A no-op while TTS is off: saving the
  // URL must not become a back door to connecting.
  const refreshService = React.useCallback(() => {
    if (!ttsEnabled) {
      setTtsVoices([]);
      setTtsStatus(null);
      return;
    }
    void loadService(engine).then(({ voices, status }) => {
      setTtsVoices(voices);
      setTtsStatus(status);
    });
  }, [ttsEnabled, engine, loadService]);

  const handleTtsSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    ttsForm.submit(ttsSettings, 'TTS settings saved.');
  };

  /**
   * Both the switch and the engine picker save from the confirmed value, which replaces
   * the form — so unsaved edits would vanish with it. Ask first, as leaving the section
   * would. Probing waits for the PUT: both service endpoints read the persisted
   * settings, so probing in the same tick reads the old engine (or `enabled: false`)
   * and comes back wrong until a manual reload. The old engine's voices and status are
   * dropped at once, so the picker never offers one engine's voices for the other.
   */
  const saveAndReload = (next: TtsSettings, successMessage: string) => {
    setTtsSettings(next);
    setTtsVoices([]);
    setTtsStatus(null);
    const saved = ttsForm.submit(next, successMessage);
    if (!next.enabled) return;
    void saved.then(() => loadService(next.engine)).then(({ voices, status }) => {
      setTtsVoices(voices);
      setTtsStatus(status);
    });
  };

  const handleTtsEnabledToggle = (enabled: boolean) => ttsForm.discardThen(() => {
    saveAndReload({ ...ttsForm.confirmed, enabled }, enabled ? 'Text-to-Speech enabled.' : 'Text-to-Speech disabled.');
  });

  const handleEngineChange = (next: TtsEngine) => ttsForm.discardThen(() => {
    if (next === ttsForm.confirmed.engine) return;
    saveAndReload({ ...ttsForm.confirmed, engine: next }, `Speech engine set to ${TTS_ENGINE_LABELS[next]}.`);
  });

  const handleVoiceChange = (id: string) => setTtsSettings(current => (
    current.engine === 'kokoro' ? { ...current, kokoroVoice: id } : { ...current, voiceProfileId: id }
  ));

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
    <SpeechEngineService
      engine={ttsFace === 'form' ? ttsForm.confirmed.engine : null}
      engineDisabled={ttsLoading || ttsSaving}
      onEngineChange={handleEngineChange}
      status={ttsStatus}
      enabled={ttsFace === 'form' ? ttsEnabled : null}
      onSaved={refreshService}
    />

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
          {/* The list comes from the engine, so an empty one is about the engine, not
              the operator's choices. It says so in the alert's own words. */}
          {voiceGroups.length === 0 ? (
            <>
              <select value="" disabled>
                <option value="">{emptyVoices.option}</option>
              </select>
              <small>{emptyVoices.hint}</small>
            </>
          ) : (
            <select
              value={voice}
              disabled={ttsLoading || ttsSaving}
              onChange={event => handleVoiceChange(event.target.value)}
            >
              {!voiceListed && (
                <option value={voice}>
                  {engine === 'kokoro' ? kokoroVoiceLabel(voice) : voice} (not on this engine)
                </option>
              )}
              {voiceGroups.map(group => {
                const options = group.voices.map(entry => (
                  <option key={entry.id} value={entry.id}>{voiceOptionLabel(entry, engine)}</option>
                ));
                return group.label === null
                  ? <React.Fragment key="all">{options}</React.Fragment>
                  : <optgroup key={group.label} label={group.label}>{options}</optgroup>;
              })}
            </select>
          )}
          {engine === 'kokoro' && voiceGroups.length > 0 && (
            <small>Grouped by language and voice. The letter is the voice's quality grade; A is best.</small>
          )}
        </label>

        {fallback && (
          <div className="settings-alert settings-alert--warn">
            <Icon name="alert" className="settings-alert-icon" aria-hidden="true" />
            <span>
              The speech engine has no voice “{fallback.stored}”, so lines are spoken
              as {kokoroVoiceLabel(fallback.using)} ({fallback.using}) until you pick another and save.
            </span>
          </div>
        )}

        <div className="llm-settings-grid">
          {engine === 'kokoro' && (
            <label className="field">
              <span>Speed ({ttsSettings.speed.toFixed(2)}×)</span>
              <input
                type="range"
                min={TTS_SPEED_MIN}
                max={TTS_SPEED_MAX}
                step={0.05}
                value={ttsSettings.speed}
                disabled={ttsLoading || ttsSaving}
                onChange={event => setTtsSettings(current => ({ ...current, speed: Number(event.target.value) }))}
              />
              <small>1× is normal speed.</small>
            </label>
          )}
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
          <code>!tts &lt;text&gt;</code> (broadcaster/mod/VIP) is the &ldquo;TTS&rdquo; trigger in <SettingsLink section="automation" />: change who can use it, add a cooldown, or turn it off there. Rewards and any other Action with a speak step use this voice too. Audio plays through the <code>/overlay/sounds</code> browser source.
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
          {ttsForm.dirty && (
            <small className="field-note">Test speaks with the saved settings. Save first to hear this voice.</small>
          )}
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
