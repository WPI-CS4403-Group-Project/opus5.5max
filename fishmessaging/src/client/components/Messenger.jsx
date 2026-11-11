import { useEffect, useState } from 'react';
import { LuWifiOff } from 'react-icons/lu';
import { closeDialog, openDialog, selectUnreadTotal, showFriendsTab, useStore } from '../store.js';
import { ChatPane } from './ChatPane.jsx';
import { NewChatDialog } from './NewChatDialog.jsx';
import { SettingsDialog } from './SettingsDialog.jsx';
import { Sidebar } from './Sidebar.jsx';
import { Logo } from './ui.jsx';

export function Messenger() {
  const activeId = useStore((s) => s.activeConversationId);
  const dialog = useStore((s) => s.dialog);
  const unread = useStore(selectUnreadTotal);

  useEffect(() => {
    document.title = unread > 0 ? `(${unread}) FishMessaging` : 'FishMessaging';
  }, [unread]);

  return (
    <div className={`messenger${activeId ? ' has-chat' : ''}`}>
      <Sidebar />
      <main className="stage">
        <ConnectionBanner />
        {activeId ? <ChatPane key={activeId} conversationId={activeId} /> : <Welcome />}
      </main>
      {dialog === 'settings' && <SettingsDialog onClose={closeDialog} />}
      {dialog === 'newChat' && <NewChatDialog onClose={closeDialog} />}
    </div>
  );
}

/** Appears only if the live connection stays down for a moment (avoids flicker on blips). */
function ConnectionBanner() {
  const connection = useStore((s) => s.connection);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (connection !== 'offline') {
      setVisible(false);
      return undefined;
    }
    const timer = setTimeout(() => setVisible(true), 1500);
    return () => clearTimeout(timer);
  }, [connection]);
  if (!visible) return null;
  return (
    <div className="connection-banner" role="status">
      <LuWifiOff aria-hidden="true" />
      Reconnecting… New messages will appear when you’re back online.
    </div>
  );
}

function Welcome() {
  const me = useStore((s) => s.me);
  const friendsLoaded = useStore((s) => s.friendsLoaded);
  const hasFriends = useStore((s) => Object.keys(s.friends).length > 0);
  if (!friendsLoaded) return <div className="welcome" />;
  return (
    <div className="welcome">
      <Logo size={88} className="welcome-logo" />
      <h2 className="welcome-title">{hasFriends ? 'Pick a chat' : `Welcome, ${me.displayName}`}</h2>
      <p className="welcome-text">
        {hasFriends
          ? 'Choose a conversation from the list, or start a new one with a friend.'
          : 'Find people by their username and send a friend request. Once they accept, you can start chatting.'}
      </p>
      {hasFriends ? (
        <button type="button" className="button button-primary" onClick={() => openDialog('newChat')}>
          New message
        </button>
      ) : (
        <button type="button" className="button button-primary" onClick={showFriendsTab}>
          Find friends
        </button>
      )}
    </div>
  );
}
