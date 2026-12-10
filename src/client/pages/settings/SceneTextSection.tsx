import React from 'react';
import {
  EMPTY_HOLDING_SCENES_TEXT,
  HOLDING_SCENE_IDS,
  HOLDING_SCENE_TEXT_DEFAULTS,
  HOLDING_SCENE_TEXT_LIMITS,
  type HoldingSceneId,
  type HoldingSceneText,
  type HoldingScenesText,
} from '../../../shared/api';
import { getHoldingScenes, saveHoldingScenesText } from '../../services/dashboard';
import { FormUnavailable, SettingsAnnouncer, SettingsStatus, useSettingsForm } from './shared';

const SCENE_LABELS: Record<HoldingSceneId, string> = {
  starting: 'Starting soon',
  brb: 'Be right back',
  ending: 'Ending',
};

const FIELDS: ReadonlyArray<{ field: keyof HoldingSceneText; label: string; hint: string }> = [
  { field: 'eyebrow', label: 'Small caps line', hint: 'above the headline' },
  { field: 'headline', label: 'Headline', hint: 'the big line' },
  { field: 'line', label: 'Tagline', hint: 'under the headline' },
];

/**
 * The holding scenes' wording. Each field shows its default as the placeholder, so an
 * empty field reads as "the default is in use" and clearing one is how a scene goes back
 * to stock copy. Everything saves together; the scenes update live over the socket.
 */
export function SceneTextSection() {
  const form = useSettingsForm<HoldingScenesText>({
    initial: EMPTY_HOLDING_SCENES_TEXT,
    load: () => getHoldingScenes().then(state => state.text),
    loadError: 'Could not load the scene text',
    save: text => saveHoldingScenesText(text).then(state => state.text),
    saveError: 'Could not save the scene text',
    unsavedLabel: 'the scene text',
  });
  const { value, setValue, loading, saving, message, error } = form;
  const disabled = loading || saving;

  const setField = (scene: HoldingSceneId, field: keyof HoldingSceneText, next: string) => {
    setValue(current => ({ ...current, [scene]: { ...current[scene], [field]: next } }));
  };

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void form.submit(value, 'Scene text saved');
  };

  return (
    <>
      <SettingsAnnouncer message={message} error={error} />
      {form.face === 'unavailable' ? (
        <div className="set-group">
          <SettingsStatus error={error} announce={false} />
          <FormUnavailable title="Scene text unavailable" onRetry={form.retry} retrying={loading} />
        </div>
      ) : (
        <form onSubmit={handleSubmit}>
          {HOLDING_SCENE_IDS.map(scene => (
            // A div group, not a fieldset: the house .set-group card, without the
            // browser's fieldset border and legend notch.
            <div className="set-group" role="group" aria-labelledby={`scene-text-${scene}`} key={scene}>
              <div className="set-group-label" id={`scene-text-${scene}`}>{SCENE_LABELS[scene]}</div>
              <div className="command-settings-form">
                {FIELDS.map(({ field, label, hint }) => {
                  const limit = HOLDING_SCENE_TEXT_LIMITS[field];
                  const current = value[scene][field];
                  return (
                    <label className="field" key={field}>
                      <span>{label}</span>
                      <input
                        value={current}
                        disabled={disabled}
                        maxLength={limit}
                        placeholder={HOLDING_SCENE_TEXT_DEFAULTS[scene][field]}
                        onChange={event => setField(scene, field, event.target.value)}
                      />
                      <small>
                        {current.length}/{limit} · {hint}{current ? '' : ' · blank uses the default'}
                      </small>
                    </label>
                  );
                })}
              </div>
            </div>
          ))}

          <div className="command-settings-form">
            <SettingsStatus message={message} error={error} announce={false} />
            <div className="command-settings-actions">
              <button className="modbtn gold" type="submit" disabled={disabled}>
                {saving ? 'Saving...' : 'Save'}
              </button>
            </div>
          </div>
        </form>
      )}
    </>
  );
}
