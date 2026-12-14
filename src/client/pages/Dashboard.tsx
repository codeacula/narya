import React, { useState, useEffect } from 'react';
import { NavBar, StatBar, Panel, PopWindow } from '../ui/shell';
import { AttentionDismissAll, AttentionPanel, AttentionSettingsButton, ChatInput, ControlsPanel, ChattersPanel, QueuesPanel, ShoutoutsPanel, MODULES, PanelCtx } from '../ui/panels';
import { useChecklistControls } from '../checklists';
import { TweaksPanel, TweakSection } from '../ui/tweaks';
import { OverlayBoundsToggle } from '../overlayPlaceholders';
import { findFirstHoldRow, useAttention, useAttentionSettings } from '../attention';
import type { AttentionActionDeps } from '../attentionRows';
import { useChatFeed, type ChatFeedHelpers } from '../chatFeed';
import { openViewerPopout } from '../viewerPopout';
import { isMentionOf } from '../chatText';
import { playMentionAlert, playTone } from '../sounds';
import {
  getViewers,
  getChatEntries,
  getStreamEvents,
  getDashboardStatus,
  getObsStatus,
  getStreamInfo,
  updateStreamInfo,
  getStreamStatusRaw,
  updateStreamStatus,
  getPlannedStreamEnd,
  setPlannedStreamEnd,
  runPrerollAds,
  updateViewerProfile,
  runGoLive,
  runEndStream,
  switchObsScene,
  reconnectEventSub,
  getCategoryModules,
  pinChatMessage,
  sendChatMessage,
  sendViewerShoutout,
} from '../services/dashboard';
import { useSessionShoutouts } from '../shoutouts';
import { useSocket, useSocketState } from '../realtime';
import { DASHBOARD_FULL_REFRESH_MS } from '../../shared/constants';
import { SettingsShell } from './settings/SettingsShell';
import { connectionsFreshness } from './settings/connectionCopy';
import { useLeaveGuard } from '../ui/dirtyGuard';
import {
  canonicalDashboardPath,
  dashboardRouteFromName,
  dashboardRouteFromPath,
  isSettingsRoute,
  pathForDashboardRoute,
  pathForViewer,
  redirectLegacyDashboardPath,
  viewerLoginFromPath,
  type DashboardRoute,
  type SettingsRoute,
} from '../routing';
import { useSettingsLinkNavigation } from '../ui/settingsLink';
import { ViewersPage } from './ViewersPage';
import { StreamInfoModal, type StreamInfoForm } from './StreamInfoModal';
import { useAutomodQueue, AutomodDetails, AutomodNotices } from '../automod';
import { totalWaiting, usePlaybackQueues } from '../playbackQueues';
import type { CategoryModulesResponse, ChatEntry, StreamEvent, StreamEventUpdate, DashboardStatus, ChatMessage as LiveChatMessage, WhisperMessage, ObsStatus } from '../../shared/api';
import { NO_ACTIVE_SESSION_FOR_PLANNED_END } from '../../shared/api';
import { errorMessage } from '../errors';
import { useToast } from '../ui/notifications';
import { categoryReading, liveDataRows, sceneReading, statusIsStale, adStartedMessage } from '../ui/statBarText';
import { createLatestOnly } from '../latestOnly';
import { isRightTab, usePersistentRightTab, type RightTab } from '../rightTab';
import { pickDashboardLayout, useClassicLayout, useViewportWidth } from '../dashboardLayout';
import { DashboardStage, ClassicLayoutToggle } from '../ui/dashboardStage';
import { StatusBar } from '../ui/statusBar';
import { useLiveValueState } from '../liveValue';
import { EMPTY_DASHBOARD_STATUS as EMPTY_STATUS, EMPTY_OBS_STATUS } from '../dashboardStatus';

/* ---------------- constants ---------------- */

const POP_DEFAULTS: Record<string, { w: number; h: number }> = {
  chat:      { w: 380, h: 540 },
  attention: { w: 380, h: 360 },
  chatters:  { w: 360, h: 500 },
};

// The tab strip names the panel on screen; this titles the popped-out window.
const RIGHT_TAB_TITLE: Record<RightTab, string> = {
  chatters: 'viewers',
  activity: 'activity feed',
  shoutouts: 'shoutouts',
  queues: 'queues',
};

type PoppedState = { x: number; y: number; w: number; h: number };

/* ---------------- Dashboard page ---------------- */

export function DashboardPage({ initialPage = 'dashboard' }: { initialPage?: DashboardRoute }) {
  const [page, setPage] = useState(initialPage);
  const [viewerLogin, setViewerLogin] = useState<string | null>(() => viewerLoginFromPath(window.location.pathname));
  const [tweaksOpen, setTweaksOpen] = useState(false);
  const [popped, setPopped] = useState<Record<string, PoppedState>>({});
  // Bumped by the nav's "N held" alert; the effect below answers each bump once.
  const [holdRevealRequest, setHoldRevealRequest] = useState(0);
  const [events, setEvents] = useState<StreamEvent[]>([]);
  const [status, setStatus] = useState<DashboardStatus>(EMPTY_STATUS);
  // False while `status` is still EMPTY_STATUS: its "no channel" and "OBS offline" are
  // placeholders, not facts, and the Live Data list must not report them as such.
  const [statusKnown, setStatusKnown] = useState(false);
  // The last full refresh failed and no status has arrived since (statusIsStale).
  const [statusRefreshFailed, setStatusRefreshFailed] = useState(false);
  const socketState = useSocketState();
  const statusStale = statusIsStale({ socket: socketState, refreshFailed: statusRefreshFailed });
  const { pushToast } = useToast();
  const [streamInfoOpen, setStreamInfoOpen] = useState(false);
  const [streamInfoForm, setStreamInfoForm] = useState<StreamInfoForm>({ title: '', category: '', tags: [], status: '', plannedEndAt: '' });
  const [streamInfoLoading, setStreamInfoLoading] = useState(false);
  const [streamInfoSaving, setStreamInfoSaving] = useState(false);
  const [streamInfoMessage, setStreamInfoMessage] = useState<string | null>(null);
  const [streamInfoError, setStreamInfoError] = useState<string | null>(null);
  // Whether the open modal's fields came from the server. Save PUTs every one of them —
  // title, tags, status line, planned end — so blanks (or the last open's values) left by
  // a failed load must never be savable (`formFace`).
  const [streamInfoLoaded, setStreamInfoLoaded] = useState(false);
  const [streamInfoLoadFailed, setStreamInfoLoadFailed] = useState(false);
  // Only the latest load may fill the form: a slow one from a closed modal, or from
  // before a Retry, must not land over a newer one.
  const streamInfoLoadSeq = React.useRef(0);
  const [streamInfoVersion, setStreamInfoVersion] = useState(0);
  const [prerollBusy, setPrerollBusy] = useState(false);
  const [goLiveBusy, setGoLiveBusy] = useState(false);
  const [endStreamBusy, setEndStreamBusy] = useState(false);
  const [actionMessage, setActionMessage] = useState<string | null>(null);
  const [obsStatus, setObsStatus] = useState<ObsStatus>(EMPTY_OBS_STATUS);
  const [sceneSwitching, setSceneSwitching] = useState(false);
  // The last scene switch failed. Shown on the scene buttons, cleared by the next press.
  const [sceneError, setSceneError] = useState<string | null>(null);
  const automodQueue = useAutomodQueue();
  const playbackQueues = usePlaybackQueues();
  const [rightTab, setRightTab] = usePersistentRightTab();
  const [classicLayout, setClassicLayout] = useClassicLayout();
  const layout = pickDashboardLayout({ viewportWidth: useViewportWidth(), classic: classicLayout });
  // TEMPORARY: classic layout, remove after 2027-01
  const classic = layout === 'classic';
  // The live Twitch category for the status bar, as the category-module coordinator
  // last established it.
  const categoryModules = useLiveValueState<CategoryModulesResponse | null>(getCategoryModules, 'category-modules:updated', null);
  const activeModuleName = categoryModules.value?.modules.find(module => module.id === categoryModules.value?.activeModuleId)?.name ?? null;
  const checklistControls = useChecklistControls(React.useCallback(
    (message: string) => pushToast({ kind: 'error', title: 'Checklist', message }),
    [pushToast],
  ));
  // False until the first REST refresh lands, so the attention feed can tell the
  // backlog apart from activity that arrived while you were watching.
  const [seeded, setSeeded] = useState(false);
  const { settings: attentionSettings, update: updateAttentionSettings } = useAttentionSettings();
  const { shoutouts, health: shoutoutsHealth, retry: retryShoutouts } = useSessionShoutouts(status.streamSessionId);
  const lastChatAt = React.useRef<number>(0);
  // Mirror the channel into a ref so the stable chat:message handler can read
  // the current login without hardcoding it or re-subscribing.
  const channelRef = React.useRef('');
  // Same reason as channelRef: the chat:message handler is deliberately stable, so
  // the toggle has to reach it through a ref rather than the dependency array.
  const mentionSoundRef = React.useRef(true);
  // A trailing refresh timer so the chat handler picks up message counts without a
  // getViewers() request per message.
  const viewersDebounceRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  // Status arrives via the dashboard:status WS heartbeat, so no per-message status
  // refetch. useChatFeed already refetches viewers immediately for a login it does
  // not know about; coalesce the rest into a trailing 15s refresh.
  const feed = useChatFeed({
    onChatMessage: React.useCallback((message: LiveChatMessage, { refreshViewers }: ChatFeedHelpers) => {
      const now = Date.now();
      if (lastChatAt.current > 0 && now - lastChatAt.current > 5 * 60 * 1000) {
        playTone(880, 180, 0.15);
      }
      lastChatAt.current = now;

      // Your own messages contain your own login constantly (replies, /me, shoutouts);
      // pinging yourself for them made the cue meaningless.
      const channel = channelRef.current;
      const fromSelf = message.username.toLowerCase() === channel;
      if (!fromSelf && mentionSoundRef.current && isMentionOf(message.message, channel)) {
        playMentionAlert();
      }

      if (viewersDebounceRef.current) clearTimeout(viewersDebounceRef.current);
      viewersDebounceRef.current = setTimeout(refreshViewers, 15_000);
    }, []),
  });
  const { chat, setChat, viewers, setViewers } = feed;

  // Every way off the current page asks the unsaved-edit guard first (ui/dirtyGuard.tsx):
  // a settings editor holding a draft gets a "Discard unsaved changes?" confirm, and
  // nothing moves unless the operator agrees. Clean pages navigate synchronously.
  const { isDirty, confirmLeave } = useLeaveGuard();
  // The path of the page actually on screen. Back/Forward has already changed the URL
  // by the time popstate fires, so a refused leave needs this to put it back.
  const shownPathRef = React.useRef(window.location.pathname);

  const leaveThen = React.useCallback((path: string, go: () => void): Promise<boolean> => {
    const move = () => {
      if (window.location.pathname !== path) window.history.pushState({}, '', path);
      shownPathRef.current = path;
      go();
      return true;
    };
    // Re-selecting the page you are on throws nothing away, so it never asks.
    if (window.location.pathname === path || !isDirty()) return Promise.resolve(move());
    return confirmLeave().then(ok => (ok ? move() : false));
  }, [isDirty, confirmLeave]);

  /** Resolves true once the page has changed, false when the operator stayed put. */
  const changePage = React.useCallback((nextPage: string): Promise<boolean> => {
    const route = dashboardRouteFromName(nextPage);
    return leaveThen(pathForDashboardRoute(route), () => setPage(route));
  }, [leaveThen]);
  // "Settings → X" links in copy and toasts (ui/settingsLink.tsx) change page this way.
  useSettingsLinkNavigation(React.useCallback((route: SettingsRoute) => { void changePage(route); }, [changePage]));

  // Navigate to a single viewer's page (/viewers/<login>). Kept separate from
  // changePage because the destination carries a per-viewer path segment.
  const navigateToViewer = React.useCallback((login: string) => {
    void leaveThen(pathForViewer(login), () => {
      setViewerLogin(login.toLowerCase());
      setPage('viewer');
    });
  }, [leaveThen]);

  useEffect(() => {
    const showPath = (path: string) => {
      shownPathRef.current = path;
      const nextRoute = dashboardRouteFromPath(path);
      setPage(nextRoute);
      setViewerLogin(nextRoute === 'viewer' ? viewerLoginFromPath(path) : null);
    };
    const handlePopState = () => {
      // Back/Forward onto an old section URL (history from before the rename) shows the
      // page under its current URL.
      const target = canonicalDashboardPath(window.location.pathname) ?? window.location.pathname;
      if (!isDirty()) {
        redirectLegacyDashboardPath();
        showPath(target);
        return;
      }
      // The browser has already moved the URL. Put back the page still on screen, then
      // ask; only an agreed leave re-applies the destination. (This re-pushes rather than
      // stepping history, so the entry being left becomes the newest one.)
      window.history.pushState({}, '', shownPathRef.current);
      void confirmLeave().then(ok => {
        if (!ok) return;
        window.history.pushState({}, '', target);
        showPath(target);
      });
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, [isDirty, confirmLeave]);

  useEffect(() => {
    channelRef.current = status.channel.toLowerCase();
  }, [status.channel]);

  useEffect(() => {
    mentionSoundRef.current = attentionSettings.mentionSoundEnabled;
  }, [attentionSettings.mentionSoundEnabled]);

  useEffect(() => () => {
    if (viewersDebounceRef.current) clearTimeout(viewersDebounceRef.current);
  }, []);

  const mountedRef = React.useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  const { feedSucceeded, feedFailed } = feed;

  // The full refresh re-seeds chat, events and viewers every DASHBOARD_FULL_REFRESH_MS.
  // The WebSocket only appends to those lists, and it is down whenever the backend is,
  // so a refresh that fails means the lists really are getting old: its outcome feeds
  // `feed.feedHealth`, which the chat and activity panels use to mark themselves stale,
  // and to say "unavailable" rather than "no chat yet" when the first load never landed.
  //
  // The interval and the panels' Retry can overlap, so only the newest refresh may land:
  // a slow failure settling after a successful retry would otherwise re-mark fresh lists
  // stale, and an older snapshot settling last would overwrite newer chat and events.
  const [refreshGate] = React.useState(createLatestOnly);
  const refreshAll = React.useCallback(async () => {
    const isCurrent = refreshGate.begin();
    try {
      const [nextViewers, nextChat, nextEvents, nextStatus, nextObsStatus] = await Promise.all([
        getViewers(),
        getChatEntries(),
        getStreamEvents(),
        getDashboardStatus(),
        getObsStatus().catch(() => null),
      ]);
      if (!mountedRef.current || !isCurrent()) return;
      setViewers(nextViewers);
      setChat(nextChat);
      setEvents(nextEvents);
      setStatus(nextStatus);
      setStatusKnown(true);
      setStatusRefreshFailed(false);
      if (nextObsStatus) setObsStatus(nextObsStatus);
      feedSucceeded();
    } catch (error) {
      console.error('Failed to refresh dashboard data:', error);
      if (!mountedRef.current || !isCurrent()) return;
      setStatus(current => ({ ...current, chatConnection: 'UNKNOWN' }));
      setStatusRefreshFailed(true);
      feedFailed();
    } finally {
      // Even a failed seed ends the quiet period; otherwise one bad fetch would
      // mute the attention chime for the rest of the session.
      if (mountedRef.current) setSeeded(true);
    }
  }, [refreshGate, setChat, setViewers, feedSucceeded, feedFailed]);
  const retryRefresh = React.useCallback(() => { void refreshAll(); }, [refreshAll]);

  useEffect(() => {
    void refreshAll();
    // No 5s status poll — the dashboard:status WS heartbeat keeps status fresh.
    const fullRefresh = setInterval(refreshAll, DASHBOARD_FULL_REFRESH_MS);
    return () => clearInterval(fullRefresh);
  }, [refreshAll]);

  // Real Twitch EventSub events from the backend
  useSocket<StreamEvent>('stream:event', React.useCallback((evt) => {
    setEvents(evs => evs.some(existing => existing.id === evt.id) ? evs : [evt, ...evs.slice(0, 49)]);
  }, []));

  // A resub's second EventSub notification rewrites the row already on screen
  // rather than adding a duplicate. See emitStreamEvent/updateStreamEvent.
  useSocket<StreamEventUpdate>('stream:event:update', React.useCallback((update) => {
    setEvents(evs => evs.some(e => e.id === update.id)
      ? evs.map(e => e.id === update.id ? { ...e, detail: update.detail, tone: update.tone } : e)
      : evs);
  }, []));

  useSocket<WhisperMessage>('whisper:message', React.useCallback((msg) => {
    playTone(520, 80, 0.2);
    setTimeout(() => playTone(660, 100, 0.15), 90);
    const entry: ChatEntry = {
      id: msg.id,
      user: msg.fromLogin,
      text: msg.text,
      time: new Date(msg.receivedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }),
      kind: 'whisper',
    };
    setChat(current => current.some(e => e.id === entry.id) ? current : [...current, entry]);
  }, []));

  useSocket<DashboardStatus>('dashboard:status', React.useCallback((nextStatus) => {
    setStatus(nextStatus);
    setStatusKnown(true);
    setStatusRefreshFailed(false);
  }, []));

  useSocket<ObsStatus>('obs:status', React.useCallback((nextStatus) => {
    setObsStatus(nextStatus);
  }, []));

  // Settings > Connections reports a disconnect itself; this only re-reads the status so
  // its rows and the stat bar follow. A failed re-read changes nothing: the socket's next
  // `dashboard:status` carries the same news.
  const handleTwitchDisconnected = React.useCallback(() => {
    void getDashboardStatus()
      .then(setStatus)
      .catch((error: unknown) => console.error('Failed to refresh status after a Twitch disconnect:', error));
  }, []);

  // The stat bar's retry is the only place this is asked for, and a refusal used to go
  // to the console alone: the button just did nothing.
  const handleReconnectEventSub = React.useCallback(() => {
    void reconnectEventSub()
      .then(() => getDashboardStatus())
      .then(setStatus)
      .catch((error: unknown) => {
        console.error('Failed to reconnect EventSub:', error);
        pushToast({
          kind: 'error',
          title: 'Could not reconnect Twitch EventSub',
          message: errorMessage(error, 'The server did not respond.'),
        });
      });
  }, [pushToast]);

  const refreshDashboardStatus = React.useCallback(() => {
    void getDashboardStatus().then(setStatus).catch((error: unknown) => {
      console.error('Failed to refresh dashboard status:', error);
    });
  }, []);

  useEffect(() => {
    const timeUntil = (value: string | null) => {
      if (!value) return null;
      const timestamp = new Date(value).getTime();
      if (!Number.isFinite(timestamp)) return null;
      const remaining = timestamp - Date.now();
      return remaining > 0 ? remaining : 250;
    };

    const timers: Array<ReturnType<typeof setTimeout>> = [];
    const adBreakMs = timeUntil(status.adBreakEndsAt);
    if (adBreakMs !== null) {
      timers.push(setTimeout(refreshDashboardStatus, Math.min(adBreakMs + 500, 2_147_483_647)));
    }
    if (status.prerollFreeTimeSeconds !== null && status.prerollFreeTimeSeconds > 0) {
      timers.push(setTimeout(refreshDashboardStatus, Math.min(status.prerollFreeTimeSeconds * 1000 + 500, 2_147_483_647)));
    }
    const nextAdMs = timeUntil(status.nextAdAt);
    if (nextAdMs !== null) {
      timers.push(setTimeout(refreshDashboardStatus, Math.min(nextAdMs + 500, 2_147_483_647)));
    }

    return () => {
      for (const timer of timers) clearTimeout(timer);
    };
  }, [refreshDashboardStatus, status.adBreakEndsAt, status.nextAdAt, status.prerollFreeTimeSeconds]);

  const handleRunPreroll = React.useCallback(() => {
    setPrerollBusy(true);
    setActionMessage(null);
    void runPrerollAds()
      .then(result => {
        const minutes = Math.round(result.durationSeconds / 60);
        setActionMessage(adStartedMessage(minutes));
        refreshDashboardStatus();
      })
      .catch(error => {
        setActionMessage(errorMessage(error, 'Could not run the ad'));
      })
      .finally(() => setPrerollBusy(false));
  }, [refreshDashboardStatus]);

  const handleGoLive = React.useCallback(() => {
    setGoLiveBusy(true);
    setActionMessage(null);
    void runGoLive()
      .then(() => {
        setActionMessage('OBS stream started · Discord will announce when Twitch confirms you are live');
        refreshDashboardStatus();
      })
      .catch(error => {
        setActionMessage(errorMessage(error, 'Go Live failed'));
      })
      .finally(() => setGoLiveBusy(false));
  }, [refreshDashboardStatus]);

  const handleEndStream = React.useCallback(() => {
    setEndStreamBusy(true);
    setActionMessage(null);
    void runEndStream()
      .then(() => {
        setActionMessage('OBS stream stopped');
        refreshDashboardStatus();
      })
      .catch(error => {
        setActionMessage(errorMessage(error, 'End stream failed'));
      })
      .finally(() => setEndStreamBusy(false));
  }, [refreshDashboardStatus]);

  // A refusal used to reach only the console: the button simply did nothing. It is
  // reported beside the buttons, as the tablet reports it beside its own.
  const handleSwitchScene = React.useCallback((sceneName: string) => {
    setSceneSwitching(true);
    setSceneError(null);
    void switchObsScene(sceneName)
      .then(result => {
        if (result.obsStatus) setObsStatus(result.obsStatus);
      })
      .catch(error => {
        console.error('Failed to switch OBS scene:', error);
        setSceneError(errorMessage(error, 'Could not switch the OBS scene.'));
      })
      .finally(() => setSceneSwitching(false));
  }, []);

  // <input type="datetime-local"> speaks local wall-clock with no zone; the API
  // speaks RFC3339 UTC. These two are the only place that conversion happens.
  const toLocalInputValue = (iso: string | null): string => {
    if (!iso) return '';
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '';
    const pad = (value: number) => String(value).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
  };

  const fromLocalInputValue = (value: string): string | null => {
    if (!value) return null;
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
  };

  const loadStreamInfo = React.useCallback(() => {
    const seq = ++streamInfoLoadSeq.current;
    setStreamInfoLoading(true);
    setStreamInfoMessage(null);
    setStreamInfoError(null);
    // The RAW status, not the rendered one. This form PUTs its status field back on
    // save, so seeding it with rendered text would rewrite "{counter:deaths}" as a
    // frozen snapshot of the count — silently, and on any save, even one that never
    // touched the status field.
    void Promise.all([getStreamInfo(), getStreamStatusRaw(), getPlannedStreamEnd()])
      .then(([info, status, planned]) => {
        if (seq !== streamInfoLoadSeq.current) return;
        setStreamInfoLoaded(true);
        setStreamInfoLoadFailed(false);
        setStreamInfoForm({
          title: info.title,
          category: info.category,
          categoryId: info.categoryId || undefined,
          tags: info.tags,
          status: status.rawText,
          plannedEndAt: toLocalInputValue(planned.plannedEndAt),
        });
      })
      .catch(error => {
        if (seq !== streamInfoLoadSeq.current) return;
        setStreamInfoLoadFailed(true);
        setStreamInfoError(errorMessage(error, 'Could not load stream info'));
      })
      .finally(() => { if (seq === streamInfoLoadSeq.current) setStreamInfoLoading(false); });
  }, []);

  const handleOpenStreamInfo = React.useCallback(() => {
    setStreamInfoOpen(true);
    // Every open reads afresh; what the last open loaded is not what is live now.
    setStreamInfoLoaded(false);
    setStreamInfoLoadFailed(false);
    loadStreamInfo();
  }, [loadStreamInfo]);

  const handleStreamInfoSubmit = React.useCallback((event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    // The modal offers no Save until the fields have loaded; this is the backstop.
    if (!streamInfoLoaded) return;
    setStreamInfoSaving(true);
    setStreamInfoMessage(null);
    setStreamInfoError(null);
    void Promise.all([
      updateStreamInfo({
        title: streamInfoForm.title,
        category: streamInfoForm.category,
        categoryId: streamInfoForm.categoryId,
        tags: streamInfoForm.tags,
      }),
      updateStreamStatus(streamInfoForm.status),
      // Off-stream there is no session to hang a plan on, so the route 409s with
      // NO_ACTIVE_SESSION_FOR_PLANNED_END — that specific, expected failure must not
      // fail the whole stream-info save. Anything else (a malformed date, a network
      // error, a 500) is a real problem and should surface like the other two saves
      // do, not vanish silently alongside the title/status.
      setPlannedStreamEnd(fromLocalInputValue(streamInfoForm.plannedEndAt)).catch(error => {
        if (error instanceof Error && error.message === NO_ACTIVE_SESSION_FOR_PLANNED_END) return undefined;
        throw error;
      }),
    ])
      .then(() => {
        // A save that worked is done with the modal. The confirmation lands in the
        // StatBar behind it, so closing loses nothing — leaving it open just made the
        // operator hunt for a Cancel button to dismiss a form they had finished with.
        setStreamInfoOpen(false);
        setStreamInfoMessage(null);
        setActionMessage('Stream info saved');
        // The pre-show "Title & category" check re-reads what was just saved.
        setStreamInfoVersion(version => version + 1);
        refreshDashboardStatus();
      })
      .catch(error => {
        setStreamInfoError(errorMessage(error, 'Could not save stream info'));
      })
      .finally(() => setStreamInfoSaving(false));
  }, [refreshDashboardStatus, streamInfoForm, streamInfoLoaded]);

  const attention = useAttention({
    events,
    chat,
    viewers,
    tag: attentionSettings.tag,
    soundEnabled: attentionSettings.soundEnabled,
    currentSessionId: status.streamSessionId,
    channel: status.channel,
    automodHolds: automodQueue.pending,
    seeded,
  });

  // What the Needs-you rows' buttons call: the same service calls Spotlight, the chat
  // box, the chat-row pin and the tablet make. Chat lines go out as the
  // operator's own account, the chat box's default sender.
  const { allow: allowHold, deny: denyHold } = automodQueue;
  const attentionDeps = React.useMemo<AttentionActionDeps>(() => ({
    shoutout: async login => (await sendViewerShoutout(login)).message,
    sendChat: text => sendChatMessage(text, 'user'),
    pin: messageId => pinChatMessage(messageId),
    allow: allowHold,
    deny: denyHold,
  }), [allowHold, denyHold]);

  const ctx: PanelCtx = {
    viewers,
    chat,
    events,
    channel: status.channel,
    currentSessionId: status.streamSessionId,
    openViewerPopout,
    updateViewerProfile: async (login, profile) => {
      const updated = await updateViewerProfile(login, profile);
      setViewers(current => {
        const key = login.toLowerCase();
        const viewer = current[key];
        if (!viewer) return current;
        return {
          ...current,
          [key]: {
            ...viewer,
            ...updated,
          },
        };
      });
      return updated;
    },
    loadOlderChat: feed.loadOlderChat,
    feedHealth: feed.feedHealth,
    onRetryFeed: retryRefresh,
  };

  const handlePop = (id: string, on: boolean) => {
    setPopped(p => {
      const next = { ...p };
      if (on) {
        const n = Object.keys(p).length;
        const d = POP_DEFAULTS[id] ?? { w: 360, h: 440 };
        next[id] = { x: 160 + n * 34, y: 150 + n * 34, ...d };
      } else {
        delete next[id];
      }
      return next;
    });
  };

  // Answer the "N held" alert: once the dashboard shows, scroll the first hold row into
  // view in whichever Needs you is showing (the popped-out window or the docked panel).
  const poppedAttention = !!popped['attention'];
  useEffect(() => {
    if (holdRevealRequest === 0 || page !== 'dashboard') return;
    const frame = requestAnimationFrame(() => {
      findFirstHoldRow(document, poppedAttention)?.scrollIntoView({ block: 'nearest' });
    });
    return () => cancelAnimationFrame(frame);
    // Only a new request scrolls; a later page or popout change must not.
  }, [holdRevealRequest]);

  function slot(id: string, className = '') {
    const m = MODULES[id];
    if (!m) return null;
    const footer = m.footer ? <ChatInput channel={status.channel} /> : undefined;
    return (
      <Panel
        id={id}
        title={m.title}
        dot={m.dot}
        count={m.count ? m.count(ctx) : undefined}
        popped={!!popped[id]}
        onPop={handlePop}
        className={className}
        footer={footer}
        bodyClass={id === 'chat' ? 'no-pad' : ''}
      >
        {m.render(ctx)}
      </Panel>
    );
  }

  function renderRightTab(tab: RightTab) {
    if (tab === 'chatters') {
      return <ChattersPanel chatters={feed.liveChatters} viewers={viewers} error={feed.chattersError} loaded={feed.chattersLoaded} onOpenViewer={ctx.openViewerPopout} />;
    }
    if (tab === 'activity') return MODULES.events?.render(ctx);
    if (tab === 'shoutouts') {
      return (
        <ShoutoutsPanel
          shoutouts={shoutouts}
          health={shoutoutsHealth}
          onRetry={retryShoutouts}
          streamActive={status.streamSessionId !== null}
          onOpenViewer={ctx.openViewerPopout}
        />
      );
    }
    return <QueuesPanel controller={playbackQueues} />;
  }

  // Rendered in both the docked panel and its popped-out window, so the two can't
  // drift apart as props are added. AutoMod lives here (there is no AutoMod tab): holds
  // are rows with Allow and Deny, the scope and load problems sit above them, and hold
  // detail with the recently resolved list is a closed disclosure underneath.
  const attentionBody = (
    <AttentionPanel
      items={attention.items}
      acked={attention.acked}
      settings={attentionSettings}
      onAck={attention.ack}
      deps={attentionDeps}
      health={feed.feedHealth}
      onRetry={retryRefresh}
      before={(
        <AutomodNotices
          scopeMissing={status.twitchMissingScopes.includes('moderator:manage:automod')}
          error={automodQueue.error}
          retrying={automodQueue.refreshing}
          onRetry={automodQueue.retry}
        />
      )}
      after={<AutomodDetails pending={automodQueue.pending} recentlyResolved={automodQueue.recentlyResolved} />}
    />
  );
  // The panel head's controls. The popped-out window has no panel head, so it shows
  // them in a row of its own above the queue.
  const attentionHeadActions = (
    <>
      <AttentionSettingsButton settings={attentionSettings} onSettingsChange={updateAttentionSettings} />
      <AttentionDismissAll disabled={attention.dismissableCount === 0} onDismiss={attention.dismissAll} />
    </>
  );

  // Poppable panels that aren't MODULES entries render their own body here.
  function popoutContent(id: string): { title: string; body: React.ReactNode; footer?: React.ReactNode } | null {
    if (id === 'attention') {
      return {
        title: 'needs you',
        body: (
          <>
            <div className="att-toolbar att-toolbar--popout">{attentionHeadActions}</div>
            {attentionBody}
          </>
        ),
      };
    }
    // The popped-out window follows whichever tab is active.
    if (id === 'chatters') {
      return { title: RIGHT_TAB_TITLE[rightTab], body: renderRightTab(rightTab) };
    }
    const m = MODULES[id];
    if (!m) return null;
    return {
      title: m.title,
      body: m.render(ctx),
      footer: m.footer ? <ChatInput channel={status.channel} /> : undefined,
    };
  }

  const attentionPanel = (
    <Panel
      id="attention"
      title="needs you"
      dot={true}
      count={attention.unackedCount || undefined}
      popped={!!popped['attention']}
      onPop={handlePop}
      bodyClass="no-pad"
      headerActions={attentionHeadActions}
    >
      {attentionBody}
    </Panel>
  );

  // Every layout shows these same panels; DashboardStage only decides where they sit.
  // In three columns the controls get the right-hand column to themselves, named for
  // what they are during a stream.
  const controlsPanel = (
    <Panel
      id="controls"
      title={layout === 'three-column' ? 'live controls' : 'stream controls'}
      dot={false}
      popped={false}
      onPop={() => undefined}
    >
      <ControlsPanel
        status={status}
        statusKnown={statusKnown}
        scenes={obsStatus.scenes}
        scenePrefix={obsStatus.scenePrefix}
        currentScene={obsStatus.currentProgramScene}
        studioMode={obsStatus.studioMode}
        onSwitchScene={handleSwitchScene}
        sceneSwitching={sceneSwitching}
        sceneError={sceneError}
        activeModuleName={activeModuleName}
        checklistControls={checklistControls}
        gameId={categoryModules.value?.activeGameId ?? null}
        gameName={categoryModules.value?.activeGameName ?? null}
        streamInfoVersion={streamInfoVersion}
        onNavigate={route => { void changePage(route); }}
        onOpenStreamInfo={handleOpenStreamInfo}
        playbackQueues={playbackQueues}
      />
    </Panel>
  );

  const tabsPanel = (
    <Panel
      id="chatters"
      title={RIGHT_TAB_TITLE[rightTab]}
      titleHidden
      dot={true}
      popped={!!popped['chatters']}
      onPop={handlePop}
      tabs={[
        { id: 'chatters', label: 'Viewers', badge: feed.chatters.length },
        { id: 'activity', label: 'Activity', badge: events.length },
        { id: 'shoutouts', label: 'Shoutouts', badge: shoutouts.length },
        { id: 'queues', label: 'Queues', badge: totalWaiting(playbackQueues.state) },
      ]}
      activeTab={rightTab}
      onTabChange={id => { if (isRightTab(id)) setRightTab(id); }}
    >
      {renderRightTab(rightTab)}
    </Panel>
  );

  const dashboardLayout = (
    <DashboardStage
      layout={layout}
      chat={slot('chat')}
      controls={controlsPanel}
      attention={attentionPanel}
      tabs={tabsPanel}
    />
  );

  const automodAlert = automodQueue.pending.length > 0 ? (
    <button
      className="nav-automod-alert"
      title="Held messages awaiting review, in Needs you"
      onClick={() => {
        void changePage('dashboard').then(moved => {
          // Holds are rows in Needs you. The effect below brings the first one into view
          // once the dashboard has rendered.
          if (moved) setHoldRevealRequest(n => n + 1);
        });
      }}
    >
      <span className="nav-automod-dot" aria-hidden="true" />
      {automodQueue.pending.length} held
    </button>
  ) : undefined;

  // What both top bars read: the classic stat bar and the status bar take the same
  // stream status and the same handlers, so neither can fall behind the other.
  const statProps = {
    clock24: false,
    onGoLive: handleGoLive,
    onEndStream: handleEndStream,
    onRunPreroll: handleRunPreroll,
    onOpenStreamInfo: handleOpenStreamInfo,
    goLiveBusy,
    endStreamBusy,
    prerollBusy,
    actionMessage,
    twitchMissingScopes: status.twitchMissingScopes,
    streamActive: status.streamActive,
    uptimeSeconds: status.uptimeSeconds,
    uptimeSource: status.uptimeSource,
    viewerCount: status.viewerCount,
    bitrateKbps: status.bitrateKbps,
    congestion: status.congestion,
    totalFrames: status.totalFrames,
    droppedFrames: status.droppedFrames,
    laggedFrames: status.laggedFrames,
    adBreakEndsAt: status.adBreakEndsAt,
    adScheduleStatus: status.adScheduleStatus,
    adScheduleError: status.adScheduleError,
    nextAdAt: status.nextAdAt,
    adBreakDurationSeconds: status.adBreakDurationSeconds,
    prerollFreeTimeSeconds: status.prerollFreeTimeSeconds,
    snoozeCount: status.snoozeCount,
    chatConnection: status.chatConnection,
    obsConnected: status.obsConnected,
    eventSubConnected: status.eventSubConnected,
    eventSubError: status.eventSubError,
    onReconnectEventSub: handleReconnectEventSub,
    stale: statusStale,
  };
  const toggleTweaks = () => setTweaksOpen(o => !o);

  return (
    <div className={'cockpit' + (classic ? '' : ' cockpit--statusbar')}>
      {classic ? (
        <>
          <NavBar
            page={page}
            setPage={changePage}
            tweaksOpen={tweaksOpen}
            onTweaksToggle={toggleTweaks}
            channel={status.channel}
            alert={automodAlert}
          />
          <StatBar starfield={true} {...statProps} />
        </>
      ) : (
        <StatusBar
          {...statProps}
          page={page}
          setPage={changePage}
          tweaksOpen={tweaksOpen}
          onTweaksToggle={toggleTweaks}
          channel={status.channel}
          alert={automodAlert}
          scene={sceneReading(obsStatus)}
          category={categoryReading(categoryModules.value, categoryModules.status)}
        />
      )}
      {page === 'viewers' || page === 'viewer' ? (
        // One page, two panes. /viewers is the list with nothing selected; /viewers/<login>
        // is the same list with that viewer open on the right, so the URL stays linkable
        // and Back walks the selections.
        <ViewersPage
          ctx={ctx}
          selectedLogin={page === 'viewer' ? viewerLogin : null}
          onSelectViewer={navigateToViewer}
        />
      ) : isSettingsRoute(page) ? (
        <SettingsShell
          route={page}
          status={status}
          freshness={connectionsFreshness({ known: statusKnown, stale: statusStale })}
          onNavigate={changePage}
          onTwitchDisconnected={handleTwitchDisconnected}
        />
      ) : (
        dashboardLayout
      )}

      <div className="popout-layer">
        {Object.keys(popped).map(id => {
          const pop = popoutContent(id);
          const state = popped[id];
          if (!pop || !state) return null;
          return (
            <PopWindow
              key={id}
              id={id}
              title={pop.title}
              initial={state}
              onClose={x => handlePop(x, false)}
              footer={pop.footer}
            >
              {pop.body}
            </PopWindow>
          );
        })}
      </div>

      {streamInfoOpen && (
        <StreamInfoModal
          form={streamInfoForm}
          loading={streamInfoLoading}
          loaded={streamInfoLoaded}
          loadFailed={streamInfoLoadFailed}
          onRetry={loadStreamInfo}
          saving={streamInfoSaving}
          message={streamInfoMessage}
          error={streamInfoError}
          setForm={setStreamInfoForm}
          onSubmit={handleStreamInfoSubmit}
          onClose={() => setStreamInfoOpen(false)}
        />
      )}

      <TweaksPanel title="Display" open={tweaksOpen} onClose={() => setTweaksOpen(false)}>
        <TweakSection label="Live Data" />
        <div className="live-data-list">
          {liveDataRows(status, statusKnown && !statusStale).map(row => (
            <div key={row.label}><span>{row.label}</span><b>{row.value}</b></div>
          ))}
        </div>
        {/* Lives here rather than in Stream Controls so it is reachable from every
            page — see OverlayBoundsToggle. */}
        <TweakSection label="Overlays" />
        <OverlayBoundsToggle />
        <TweakSection label="Layout" />
        <ClassicLayoutToggle checked={classicLayout} onChange={setClassicLayout} />
      </TweaksPanel>
    </div>
  );
}
