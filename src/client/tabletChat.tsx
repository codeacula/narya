// The tablet's live data and its chat surface. One load feeds the whole right column:
// the "Needs you" queue (events, chat, viewers, AutoMod holds, the session) and the
// chat/chatters panel, so the two cannot disagree about what was said. Both reuse the
// dashboard's own pieces (useChatFeed, Chat, ChattersPanel, the attention projection).
//
// The operator cannot *send* chat from here (no ChatInput footer) but can moderate: the
// tablet holds the same operator token as the dashboard, and it is the surface most
// likely to be within reach mid-stream. The row actions render differently here —
// always visible and finger-sized rather than hover-revealed — see the .tablet-shell
// overrides in panel.css.
import React from 'react';
import { Chat, ChattersPanel, type PanelCtx } from './ui/panels';
import { useChatFeed, type ChatFeed } from './chatFeed';
import { openViewerPopout } from './viewerPopout';
import { useSocket, useSocketReconnect } from './realtime';
import { EMPTY_DASHBOARD_STATUS } from './dashboardStatus';
import {
  getChatEntries,
  getDashboardStatus,
  getStreamEvents,
  getViewers,
} from './services/dashboard';
import type {
  DashboardStatus,
  StreamEvent,
  StreamEventUpdate,
  ViewerProfileUpdate,
} from '../shared/api';

export type TabletLive = {
  feed: ChatFeed;
  /** EMPTY_DASHBOARD_STATUS until the first status lands; see `statusKnown`. */
  status: DashboardStatus;
  statusKnown: boolean;
  events: StreamEvent[];
  /** False until the first load settles, so the backlog never reads as new. */
  seeded: boolean;
  reload: () => void;
  chatCtx: PanelCtx;
};

/**
 * Chat, viewers, the dashboard status and the stream events: one load, then the socket
 * keeps them current, and a reconnect reloads them (events during a disconnect are not
 * replayed). The load's outcome feeds the chat's feedHealth, so a failed load reads
 * "unavailable" with a Retry, never "No chat yet".
 */
export function useTabletLive(): TabletLive {
  const feed = useChatFeed();
  const { setChat, setViewers, refreshChatters, feedSucceeded, feedFailed } = feed;
  const [status, setStatus] = React.useState<DashboardStatus>(EMPTY_DASHBOARD_STATUS);
  const [statusKnown, setStatusKnown] = React.useState(false);
  const [events, setEvents] = React.useState<StreamEvent[]>([]);
  const [seeded, setSeeded] = React.useState(false);
  const mountedRef = React.useRef(true);
  React.useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const reload = React.useCallback(() => {
    void Promise.all([getChatEntries(), getViewers(), getDashboardStatus(), getStreamEvents()])
      .then(([nextChat, nextViewers, nextStatus, nextEvents]) => {
        if (!mountedRef.current) return;
        setChat(nextChat);
        setViewers(nextViewers);
        setStatus(nextStatus);
        setStatusKnown(true);
        setEvents(nextEvents);
        feedSucceeded();
      })
      .catch((error: unknown) => {
        console.error('Failed to load tablet chat and events:', error);
        if (mountedRef.current) feedFailed();
      })
      .finally(() => {
        if (mountedRef.current) setSeeded(true);
      });
  }, [setChat, setViewers, feedSucceeded, feedFailed]);

  React.useEffect(() => { reload(); }, [reload]);

  // Presence and the backlog can go stale while the socket is down, so re-sync on reconnect.
  const onReconnect = React.useCallback(() => {
    refreshChatters();
    reload();
  }, [refreshChatters, reload]);
  useSocketReconnect(onReconnect);

  useSocket<DashboardStatus>('dashboard:status', React.useCallback((next) => {
    setStatus(next);
    setStatusKnown(true);
  }, []));

  useSocket<StreamEvent>('stream:event', React.useCallback((event) => {
    setEvents(current => current.some(existing => existing.id === event.id) ? current : [event, ...current.slice(0, 49)]);
  }, []));

  // A resub's second notification rewrites the row already on screen (see the dashboard).
  useSocket<StreamEventUpdate>('stream:event:update', React.useCallback((update) => {
    setEvents(current => current.some(e => e.id === update.id)
      ? current.map(e => e.id === update.id ? { ...e, detail: update.detail, tone: update.tone } : e)
      : current);
  }, []));

  const chatCtx: PanelCtx = {
    viewers: feed.viewers,
    chat: feed.chat,
    events: [],
    channel: status.channel.toLowerCase(),
    currentSessionId: status.streamSessionId,
    openViewerPopout,
    // Chat never edits profiles; satisfy the contract by echoing the input back.
    updateViewerProfile: async (_login: string, profile: ViewerProfileUpdate) => profile,
    loadOlderChat: feed.loadOlderChat,
    feedHealth: feed.feedHealth,
    onRetryFeed: reload,
  };

  return { feed, status, statusKnown, events, seeded, reload, chatCtx };
}

type ChatView = 'chat' | 'chatters';

/**
 * The right column's chat, toggling between the chat feed and the live chatters list.
 * No ChatInput footer: the tablet reads and moderates, it does not compose.
 */
export function TabletChatPanel({ live }: { live: TabletLive }) {
  const [view, setView] = React.useState<ChatView>('chat');
  const { feed, chatCtx } = live;

  return (
    <section className="tb-chat" aria-label="Chat">
      <div className="tb-rhead">
        <h2 className="tb-rhead-title">{view === 'chat' ? 'Chat' : 'Chatters'}</h2>
        <div className="tb-seg" role="group" aria-label="Chat panel view">
          <button
            type="button"
            className={view === 'chat' ? 'active' : undefined}
            aria-pressed={view === 'chat'}
            onClick={() => setView('chat')}
          >
            chat
          </button>
          <button
            type="button"
            className={view === 'chatters' ? 'active' : undefined}
            aria-pressed={view === 'chatters'}
            onClick={() => setView('chatters')}
          >
            chatters
          </button>
        </div>
      </div>
      <div className="tb-chat-body tablet-chat-body">
        {view === 'chat' ? (
          <Chat ctx={chatCtx} canModerate revealOnTap />
        ) : (
          <ChattersPanel
            chatters={feed.liveChatters}
            viewers={feed.viewers}
            error={feed.chattersError}
            loaded={feed.chattersLoaded}
            onOpenViewer={chatCtx.openViewerPopout}
          />
        )}
      </div>
    </section>
  );
}
