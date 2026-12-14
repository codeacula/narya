import { useState } from 'react';
import type { QuickMediaOption } from './quickMedia';
import type { RedeemBinding, RedeemChoice } from './rewardRedeem';

type ChoiceKind = RedeemChoice['kind'];

const kindWord = (option: QuickMediaOption) => (option.kind === 'audio' ? 'sound' : 'clip');

/**
 * Viewer rewards → "On redeem" (the reward editor's fieldset). Bound: the trigger the
 * redeem fires and the Action(s) it runs, each one click from its own editor. Unbound: a
 * pick of what it should do, and one Create that makes the Action and the trigger
 * (`createRedeemBinding`). The buttons are `type="button"`: this sits inside the reward's
 * form, and nothing here may submit it.
 */
export function OnRedeem({
  bindings,
  needsInput,
  mediaOptions,
  listsLoaded,
  listsFailed,
  onRetry,
  busy,
  onCreate,
  onOpenTrigger,
  onOpenAction,
}: {
  bindings: RedeemBinding[];
  /** The reward asks viewers for text, so "Speak their message" makes sense. */
  needsInput: boolean;
  /** Undefined while loading. */
  mediaOptions: QuickMediaOption[] | undefined;
  /** Triggers and Actions loaded: until then "nothing on redeem" is not known. */
  listsLoaded: boolean;
  /** Reading them failed: say so, with a Retry, rather than offer Create blind. */
  listsFailed: boolean;
  onRetry: () => void;
  busy: boolean;
  onCreate: (choice: RedeemChoice) => void;
  onOpenTrigger: (triggerId: string) => void;
  onOpenAction: (actionId: string) => void;
}) {
  const [kind, setKind] = useState<ChoiceKind>('media');
  const [mediaKey, setMediaKey] = useState('');

  if (!listsLoaded) {
    return listsFailed ? (
      <p className="set-sub on-redeem-loading">
        Could not read the triggers, so what this reward does is unknown.{' '}
        <button type="button" className="modbtn" onClick={onRetry}>Retry</button>
      </p>
    ) : <p className="set-sub on-redeem-loading">Reading what this reward does…</p>;
  }

  if (bindings.length > 0) {
    return (
      <div className="on-redeem" data-testid="on-redeem-bound">
        {bindings.map(binding => (
          <div className="on-redeem-binding" key={binding.trigger.id}>
            <span className="on-redeem-step">
              <span className="on-redeem-label">Fires</span>
              <button type="button" className="on-redeem-link" onClick={() => onOpenTrigger(binding.trigger.id)}>
                {binding.trigger.name}
              </button>
              {binding.trigger.enabled ? null : <span className="reward-state">Off</span>}
            </span>
            <span className="on-redeem-step">
              <span className="on-redeem-label">Runs</span>
              {binding.actions.map(action => (
                <button type="button" className="on-redeem-link" key={action.id} onClick={() => onOpenAction(action.id)}>
                  {action.name}
                </button>
              ))}
              {binding.missingActions > 0 ? (
                <span className="on-redeem-missing">
                  {binding.missingActions === 1 ? 'an action that was deleted' : `${binding.missingActions} deleted actions`}
                </span>
              ) : null}
            </span>
          </div>
        ))}
        <small className="action-hint">The trigger decides when; the action decides what plays, shows or speaks.</small>
      </div>
    );
  }

  const library = mediaOptions?.filter(option => option.source === 'library') ?? [];
  const files = mediaOptions?.filter(option => option.source === 'file') ?? [];
  const picked = mediaOptions?.find(option => option.key === mediaKey) ?? null;
  const ready = kind !== 'media' || picked !== null;
  const mediaPlaceholder = mediaOptions === undefined
    ? 'Loading clips and sounds…'
    : mediaOptions.length === 0
      ? 'No clips or sounds (add files to public/clips or public/sounds)'
      : 'Pick a clip or sound…';

  const create = () => {
    if (kind === 'media') {
      if (picked) onCreate({ kind: 'media', option: picked });
    } else {
      onCreate({ kind });
    }
  };

  return (
    <div className="on-redeem" data-testid="on-redeem-unbound">
      <p className="set-sub">Nothing happens on redeem yet. Pick what it does; Create makes the trigger and its action together.</p>
      <div className="on-redeem-create">
        <select aria-label="What a redeem does" value={kind} disabled={busy} onChange={event => setKind(event.target.value as ChoiceKind)}>
          <option value="media">Play a clip or sound</option>
          <option value="banner">Show a banner on stream</option>
          {needsInput ? <option value="speak">Speak their message (TTS)</option> : null}
        </select>
        {kind === 'media' ? (
          <select
            aria-label="Clip or sound"
            value={mediaKey}
            disabled={busy || !mediaOptions || mediaOptions.length === 0}
            onChange={event => setMediaKey(event.target.value)}
          >
            <option value="">{mediaPlaceholder}</option>
            {library.length > 0 ? (
              <optgroup label="Media library">
                {library.map(option => <option key={option.key} value={option.key}>{option.label} · {kindWord(option)}</option>)}
              </optgroup>
            ) : null}
            {files.length > 0 ? (
              <optgroup label="New files (added to the library when picked)">
                {files.map(option => <option key={option.key} value={option.key}>{option.label} · {kindWord(option)}</option>)}
              </optgroup>
            ) : null}
          </select>
        ) : null}
        <button type="button" className="modbtn gold" disabled={busy || !ready} onClick={create}>
          {busy ? 'Creating…' : 'Create'}
        </button>
      </div>
      <small className="action-hint">
        {kind === 'media'
          ? 'Makes a one-step "Play: …" action in the Media queue (or reuses one), and the trigger that runs it.'
          : kind === 'banner'
            ? 'Makes a banner "{actor} redeemed {rewardTitle}!" in the Alerts queue, and the trigger that runs it.'
            : 'Makes a speak step that reads what the viewer typed, in the TTS queue, and the trigger that runs it.'}
      </small>
    </div>
  );
}
