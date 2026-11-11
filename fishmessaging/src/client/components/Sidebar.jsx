import { useMemo } from 'react';
import { LuBan, LuSquarePen } from 'react-icons/lu';
import { formatCount, formatListTime } from '../lib/format.js';
import { openDialog, selectUnreadTotal, setTab, showConversation, showFriendsTab, useStore } from '../store.js';
import { FriendsPanel } from './FriendsPanel.jsx';
import { Avatar, Brand, Spinner } from './ui.jsx';

export function Sidebar() {
  const me = useStore((s) => s.me);
  const tab = useStore((s) => s.tab);
  const unread = useStore(selectUnreadTotal);
  const requests = useStore((s) => s.incoming.length);

  return (
    <aside className="sidebar" aria-label="Chats and friends">
      <header className="sidebar-header">
        <Brand size={30} />
        <div className="sidebar-actions">
          <button type="button" className="icon-button" onClick={() => openDialog('newChat')} aria-label="New message" title="New message">
            <LuSquarePen />
          </button>
          <button type="button" className="avatar-button" onClick={() => openDialog('settings')} aria-label="Your profile and settings" title="Your profile and settings">
            <Avatar user={me} size={34} />
          </button>
        </div>
      </header>

      <div className="tabs" role="tablist" aria-label="Sidebar">
        <button type="button" role="tab" id="tab-chats" aria-controls="panel-chats" aria-selected={tab === 'chats'} className="tab" onClick={() => setTab('chats')}>
          Chats
          {unread > 0 && <span className="count">{formatCount(unread)}</span>}
        </button>
        <button type="button" role="tab" id="tab-friends" aria-controls="panel-friends" aria-selected={tab === 'friends'} className="tab" onClick={() => setTab('friends')}>
          Friends
          {requests > 0 && (
            <span className="count" aria-label={`${requests} friend ${requests === 1 ? 'request' : 'requests'}`}>
              {formatCount(requests)}
            </span>
          )}
        </button>
      </div>

      <div className="sidebar-body" role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`}>
        {tab === 'chats' ? <ConversationList /> : <FriendsPanel />}
      </div>
    </aside>
  );
}

function ConversationList() {
  const conversations = useStore((s) => s.conversations);
  const loaded = useStore((s) => s.conversationsLoaded);
  const activeId = useStore((s) => s.activeConversationId);
  const meId = useStore((s) => s.me.id);

  const sorted = useMemo(
    () => Object.values(conversations).filter((c) => c.lastMessage).sort((a, b) => b.lastActivityAt - a.lastActivityAt || b.id - a.id),
    [conversations],
  );

  if (!loaded) {
    return (
      <div className="panel-center">
        <Spinner label="Loading chats" />
      </div>
    );
  }
  if (sorted.length === 0) {
    return (
      <div className="empty">
        <h3 className="empty-title">No chats yet</h3>
        <p className="empty-text">Add a friend by their username, then start a chat from your friends list.</p>
        <button type="button" className="button button-secondary" onClick={showFriendsTab}>
          Find friends
        </button>
      </div>
    );
  }
  return (
    <ul className="conversation-list">
      {sorted.map((conversation) => (
        <li key={conversation.id}>
          <ConversationRow conversation={conversation} active={conversation.id === activeId} meId={meId} />
        </li>
      ))}
    </ul>
  );
}

function ConversationRow({ conversation, active, meId }) {
  const { otherUser, lastMessage, unreadCount } = conversation;
  const deleted = Boolean(lastMessage.deletedAt);
  const preview = deleted ? 'Message deleted' : `${lastMessage.senderId === meId ? 'You: ' : ''}${lastMessage.body.replace(/\s+/g, ' ')}`;
  return (
    <button
      type="button"
      className={`conversation-row${unreadCount > 0 ? ' is-unread' : ''}`}
      aria-current={active ? 'true' : undefined}
      onClick={() => showConversation(conversation.id)}
    >
      <Avatar user={otherUser} size={46} />
      <span className="row-main">
        <span className="row-top">
          <span className="row-name">{otherUser.displayName}</span>
          <time className="row-time" dateTime={new Date(conversation.lastActivityAt).toISOString()}>
            {formatListTime(conversation.lastActivityAt)}
          </time>
        </span>
        <span className="row-bottom">
          <span className={`row-preview${deleted ? ' is-deleted' : ''}`}>
            {deleted && <LuBan aria-hidden="true" />}
            {preview}
          </span>
          {unreadCount > 0 && (
            <span className="count" aria-label={`${unreadCount} unread`}>
              {formatCount(unreadCount)}
            </span>
          )}
        </span>
      </span>
    </button>
  );
}
