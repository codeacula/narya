import React from 'react';
import type { StreamStatus } from '../shared/api';
import { errorMessage } from './errors';
import { useLiveValue } from './liveValue';
import { useSocket, useSocketReconnect } from './realtime';
import { getStreamStatus, getStreamStatusRaw, updateStreamStatus } from './services/dashboard';

// REST seed + live `status:updated` updates. Used by the overlay widget.
export function useStreamStatus() {
  const [status] = useLiveValue<StreamStatus | null>(getStreamStatus, 'status:updated', null);

  return status;
}

/** The server's cap on the raw status text (MAX_STATUS_LENGTH in server/streamStatus.ts). */
export const STREAM_STATUS_MAX_LENGTH = 280;

/**
 * Whether the editor's draft differs from the saved text. Compared trimmed, because
 * the server trims on save: a trailing space is not an unsaved change.
 */
export function streamStatusDirty(draft: string, saved: string | null): boolean {
  return saved !== null && draft.trim() !== saved;
}

/**
 * An inline editor for the status line (the "now" slot on the bottom bar), for the
 * tablet. The Stream Info modal is the dashboard's editor; both write the same row.
 *
 * Edits the RAW text, never the rendered one: seeding from the rendered text and
 * saving it back would freeze `{counter:deaths}` to whatever it read at the time.
 * `saved` is null until the raw text has been read, and nothing is offered until then.
 *
 * Another surface (or a counter) changing the status re-reads it. An untouched draft
 * follows along; a draft being typed is left alone, so a counter tick cannot wipe it.
 */
export function useStreamStatusEditor(onError: (message: string) => void) {
  const [saved, setSaved] = React.useState<string | null>(null);
  const [draft, setDraft] = React.useState('');
  const [failed, setFailed] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const dirtyRef = React.useRef(false);
  dirtyRef.current = streamStatusDirty(draft, saved);

  const load = React.useCallback(() => {
    getStreamStatusRaw()
      .then((raw) => {
        setFailed(false);
        setSaved(raw.rawText);
        if (!dirtyRef.current) setDraft(raw.rawText);
      })
      .catch(() => setFailed(true));
  }, []);

  React.useEffect(load, [load]);
  useSocketReconnect(load);
  useSocket<StreamStatus>('status:updated', React.useCallback(() => load(), [load]));

  const save = React.useCallback((text: string) => {
    const next = text.trim().slice(0, STREAM_STATUS_MAX_LENGTH);
    setBusy(true);
    return updateStreamStatus(next)
      .then(() => {
        dirtyRef.current = false;
        setSaved(next);
        setDraft(next);
        return true;
      })
      .catch((caught: unknown) => { onError(errorMessage(caught, 'Could not update the stream status')); return false; })
      .finally(() => setBusy(false));
  }, [onError]);

  return {
    saved,
    draft,
    setDraft,
    dirty: streamStatusDirty(draft, saved),
    failed,
    busy,
    retry: load,
    save: () => save(draft),
    clear: () => save(''),
  };
}
