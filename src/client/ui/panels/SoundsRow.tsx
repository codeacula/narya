import React from 'react';
import { useSoundButtons } from '../../sounds';
import { playSoundButton } from '../../services/dashboard';
import { errorMessage } from '../../errors';
import { listFace } from '../../pages/settings/listState';
import { ListUnavailable } from '../../pages/settings/shared';
import { SettingsLink } from '../settingsLink';

/** How many sound buttons the row shows before "more…". */
export const SOUNDS_COLLAPSED_COUNT = 8;

/**
 * The buttons the sounds row draws: every sound when expanded or when they all fit,
 * otherwise the first `SOUNDS_COLLAPSED_COUNT - 1` so "more…" takes the last slot and
 * the row keeps its two lines.
 */
export function visibleSounds<T>(sounds: readonly T[], expanded: boolean): { shown: readonly T[]; hidden: number } {
  if (expanded || sounds.length <= SOUNDS_COLLAPSED_COUNT) return { shown: sounds, hidden: 0 };
  const shown = sounds.slice(0, SOUNDS_COLLAPSED_COUNT - 1);
  return { shown, hidden: sounds.length - shown.length };
}

/**
 * Live controls' sounds: the sound buttons (Settings → Media), compact, with "more…"
 * opening the rest. The same buttons and play call as the tablet's soundboard.
 */
export function SoundsRow({ onError }: { onError: (message: string) => void }) {
  const sounds = useSoundButtons();
  const [expanded, setExpanded] = React.useState(false);
  const face = listFace({ loading: sounds.loading, loadFailed: sounds.error !== null, count: sounds.items.length });

  if (face === 'unavailable') return <ListUnavailable size="note" title="Sounds unavailable" onRetry={sounds.retry} retrying={sounds.loading} />;
  if (face === 'loading') return <p className="lc-note">Loading sounds…</p>;
  if (face === 'empty') return <p className="lc-note">No sounds yet. Add sound buttons in <SettingsLink section="content" />.</p>;

  const { shown, hidden } = visibleSounds(sounds.items, expanded);
  return (
    <div className="lc-sound-grid" role="group" aria-label="Sounds">
      {shown.map(sound => (
        <button
          key={sound.id}
          type="button"
          className="lc-sound"
          title={sound.label}
          onClick={() => {
            void playSoundButton(sound.id).catch((caught: unknown) => {
              onError(errorMessage(caught, `Could not play ${sound.label}`));
            });
          }}
        >
          {sound.label}
        </button>
      ))}
      {hidden > 0 ? (
        <button type="button" className="lc-sound lc-sound--more" aria-expanded={false} onClick={() => setExpanded(true)}>
          more… <span className="lc-sound-count">+{hidden}</span>
        </button>
      ) : expanded && sounds.items.length > SOUNDS_COLLAPSED_COUNT ? (
        <button type="button" className="lc-sound lc-sound--more" aria-expanded={true} onClick={() => setExpanded(false)}>
          fewer
        </button>
      ) : null}
    </div>
  );
}
