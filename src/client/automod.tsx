import React from 'react';
import type { AutomodHold } from '../shared/api';
import { parseLinkToken } from './chatText';
import { useSocket, useSocketReconnect } from './realtime';
import { playAutomodAlert } from './sounds';
import { allowAutomodHold, denyAutomodHold, getAutomodQueue } from './services/dashboard';
import { errorMessage } from './errors';
import { formatAgo } from '../shared/time';
import { SettingsLink } from './ui/settingsLink';

// Mirrors the server-side pending cap so the two agree on how many holds a
// spam wave can accumulate before the oldest overflow is dropped.
const PENDING_LIMIT = 200;
const RESOLVED_LIMIT = 20;

/**
 * Append a newly-held message, evicting the OLDEST entry once `limit` is exceeded.
 * `current` is oldest-first (mirrors the server's `listPendingAutomodHolds` order),
 * so the oldest entry is at the front — evicting from the front via a trailing
 * `slice(-limit)` keeps the array oldest-first while always preserving the newest
 * arrival, the one a moderator needs most during a spam wave.
 */
export function appendPendingHold(current: AutomodHold[], hold: AutomodHold, limit: number): AutomodHold[] {
  if (current.some(h => h.id === hold.id)) return current;
  return [...current, hold].slice(-limit);
}

/**
 * Render a held message's URLs as link-*styled* text, deliberately not as anchors.
 *
 * A held message is one AutoMod already found suspect, and phishing is a large share
 * of what lands here — so the operator needs to SEE that a token is a URL (and where
 * it points) while deciding, without being one mis-click away from opening it. Held
 * text is also the one chat surface that is untrusted by construction.
 */
function markLinks(text: string): React.ReactNode[] {
  return text.split(/(\s+)/).map((part, i) => {
    const link = parseLinkToken(part);
    if (!link) return part;
    return (
      <React.Fragment key={`hold-url-${i}`}>
        {link.leading}
        <span className="automod-link" title={link.href}>{link.label}</span>
        {link.trailing}
      </React.Fragment>
    );
  });
}
// A spam wave can deliver many holds in a burst; the alert fires at most once per
// window so it reads as "something needs review" rather than machine-gunning.
const ALERT_THROTTLE_MS = 1500;

export type AutomodQueueController = {
  pending: AutomodHold[];
  recentlyResolved: AutomodHold[];
  /** The queue has been fetched at least once. Before that, no pending holds is not "nothing held". */
  loaded: boolean;
  /** A fetch is in flight. */
  refreshing: boolean;
  /** The last fetch failed. Cleared by the next one that succeeds. */
  error: string | null;
  /** Fetch the queue again (otherwise only a socket reconnect does). */
  retry: () => void;
  allow: (id: string) => Promise<void>;
  deny: (id: string) => Promise<void>;
};

export function useAutomodQueue(): AutomodQueueController {
  const [pending, setPending] = React.useState<AutomodHold[]>([]);
  const [recentlyResolved, setRecentlyResolved] = React.useState<AutomodHold[]>([]);
  const [error, setError] = React.useState<string | null>(null);
  const [loaded, setLoaded] = React.useState(false);
  const [refreshing, setRefreshing] = React.useState(true);
  // Ids we've already seen resolved — used so a slow initial snapshot can't
  // re-add a hold that a socket event (or our own action) already cleared.
  const resolvedIds = React.useRef<Set<string>>(new Set());
  const lastAlertAt = React.useRef(0);

  const applyResolved = React.useCallback((hold: AutomodHold) => {
    resolvedIds.current.add(hold.id);
    setPending(current => current.filter(h => h.id !== hold.id));
    setRecentlyResolved(current => [hold, ...current.filter(h => h.id !== hold.id)].slice(0, RESOLVED_LIMIT));
  }, []);

  // Fetch the authoritative queue on mount and on every socket reconnect (live
  // events during a disconnect aren't replayed). Pending is server truth minus
  // ids we've locally resolved, so a hold resolved elsewhere while we were
  // offline drops out instead of lingering as a ghost. History is merged so a
  // just-resolved entry isn't briefly dropped.
  const refresh = React.useCallback(() => {
    setRefreshing(true);
    getAutomodQueue()
      .then(queue => {
        setError(null);
        setLoaded(true);
        setPending(queue.pending.filter(h => !resolvedIds.current.has(h.id)).slice(0, PENDING_LIMIT));
        setRecentlyResolved(current => {
          const byId = new Map<string, AutomodHold>();
          for (const h of current) byId.set(h.id, h);
          for (const h of queue.recentlyResolved) if (!byId.has(h.id)) byId.set(h.id, h);
          return [...byId.values()].slice(0, RESOLVED_LIMIT);
        });
      })
      .catch((caught: unknown) => {
        setError(errorMessage(caught, 'Could not load the AutoMod queue'));
      })
      .finally(() => setRefreshing(false));
  }, []);

  React.useEffect(() => { refresh(); }, [refresh]);
  useSocketReconnect(refresh);

  useSocket<AutomodHold>(
    'automod:held',
    React.useCallback((hold) => {
      if (resolvedIds.current.has(hold.id)) return;
      setPending(current => appendPendingHold(current, hold, PENDING_LIMIT));
      // Audible cue so a held message isn't missed while the operator is looking
      // elsewhere. Fires only on live holds (the initial REST snapshot doesn't
      // route through here), and is throttled so a burst doesn't overlap.
      const now = Date.now();
      if (now - lastAlertAt.current >= ALERT_THROTTLE_MS) {
        lastAlertAt.current = now;
        playAutomodAlert();
      }
    }, []),
  );

  useSocket<AutomodHold>(
    'automod:resolved',
    React.useCallback((hold) => applyResolved(hold), [applyResolved]),
  );

  // The POST returns the resolved hold, so apply it directly instead of waiting
  // for the socket broadcast — the item still clears if the socket is down.
  const allow = React.useCallback(async (id: string) => { applyResolved(await allowAutomodHold(id)); }, [applyResolved]);
  const deny = React.useCallback(async (id: string) => { applyResolved(await denyAutomodHold(id)); }, [applyResolved]);

  return { pending, recentlyResolved, loaded, refreshing, error, retry: refresh, allow, deny };
}

/** What the closed AutoMod disclosure in Needs you says: "AutoMod: 2 held · 3 recently resolved". */
export function automodSummary(pending: number, resolved: number): string {
  const parts = [
    ...(pending > 0 ? [`${pending} held`] : []),
    ...(resolved > 0 ? [`${resolved} recently resolved`] : []),
  ];
  return `AutoMod: ${parts.join(' · ')}`;
}

/** "spam · L3", or the category alone, or nothing. */
function holdTag(hold: AutomodHold): string | null {
  if (!hold.category) return null;
  return hold.level != null ? `${hold.category} · L${hold.level}` : hold.category;
}

/**
 * The AutoMod problems Needs you states above its rows (the dashboard; the tablet draws
 * its own at touch size): the Twitch scope AutoMod holds need, and a queue that failed to
 * load (rows may be missing, so say so and offer Retry rather than look empty).
 */
export function AutomodNotices({
  scopeMissing,
  error,
  retrying,
  onRetry,
}: {
  scopeMissing: boolean;
  error: string | null;
  retrying: boolean;
  onRetry: () => void;
}) {
  if (!scopeMissing && !error) return null;
  return (
    <div className="att-notices">
      {scopeMissing ? (
        <p className="automod-notice">
          AutoMod holds are off: reconnect Twitch in <SettingsLink section="settings" /> to grant
          <code> moderator:manage:automod</code> and start receiving held messages.
        </p>
      ) : null}
      {error ? (
        <p className="automod-notice automod-notice--retry">
          <span>AutoMod queue unavailable: held messages may be missing here.</span>
          <button type="button" className="modbtn" onClick={onRetry} disabled={retrying}>Retry</button>
        </p>
      ) : null}
    </div>
  );
}

/**
 * Hold detail and the recently resolved list, as a disclosure under the Needs-you rows
 * (closed by default; the rows stay the thing to act on). Read-only on purpose: Allow and
 * Deny live on the hold's row and nowhere else, so a hold has one place to decide it.
 * Message text goes through `markLinks`, so a suspect URL is never one click from open.
 */
export function AutomodDetails({
  pending,
  recentlyResolved,
}: {
  pending: AutomodHold[];
  recentlyResolved: AutomodHold[];
}) {
  if (pending.length === 0 && recentlyResolved.length === 0) return null;
  return (
    <details className="att-automod">
      <summary className="att-automod-summary">{automodSummary(pending.length, recentlyResolved.length)}</summary>
      <div className="att-automod-body">
        {pending.length > 0 ? (
          <div className="automod-held">
            <p className="automod-history-label">Held for review</p>
            {pending.map(hold => {
              const tag = holdTag(hold);
              return (
                <article className="automod-item" key={hold.id}>
                  <div className="automod-item-head">
                    <strong>{hold.displayName || hold.username}</strong>
                    {tag ? <span className="automod-tag">{tag}</span> : null}
                    <span className="automod-when">{formatAgo(hold.heldAt)}</span>
                  </div>
                  <p className="automod-message">{markLinks(hold.message)}</p>
                </article>
              );
            })}
          </div>
        ) : null}
        {recentlyResolved.length > 0 ? (
          <div className="automod-history">
            <p className="automod-history-label">Recently resolved</p>
            {recentlyResolved.map(hold => (
              <div className="automod-history-item" key={hold.id}>
                <span>{hold.displayName || hold.username}</span>
                <span className="automod-history-message">{markLinks(hold.message)}</span>
                <em>{hold.resolution ?? 'resolved'}{hold.resolvedBy ? ` · ${hold.resolvedBy}` : ''}</em>
              </div>
            ))}
          </div>
        ) : null}
      </div>
    </details>
  );
}
