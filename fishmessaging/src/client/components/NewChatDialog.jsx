import { useMemo, useState } from 'react';
import { LuSearch } from 'react-icons/lu';
import { notifyError, showFriendsTab, startChatWith, useStore } from '../store.js';
import { Avatar, Dialog } from './ui.jsx';

export function NewChatDialog({ onClose }) {
  const friends = useStore((s) => s.friends);
  const [filter, setFilter] = useState('');
  const [busyId, setBusyId] = useState(null);

  const matches = useMemo(() => {
    const needle = filter.trim().toLowerCase().replace(/^@/, '');
    return Object.values(friends)
      .filter((f) => !needle || f.displayName.toLowerCase().includes(needle) || f.username.toLowerCase().includes(needle))
      .sort((a, b) => a.displayName.localeCompare(b.displayName, undefined, { sensitivity: 'base' }));
  }, [friends, filter]);

  const open = async (friendId) => {
    setBusyId(friendId);
    try {
      await startChatWith(friendId);
      onClose();
    } catch (error) {
      notifyError(error);
      setBusyId(null);
    }
  };

  const total = Object.keys(friends).length;

  return (
    <Dialog title="New message" onClose={onClose} className="dialog-picker">
      {total === 0 ? (
        <div className="empty">
          <p className="empty-text">You can message people once they’ve accepted your friend request.</p>
          <button
            type="button"
            className="button button-primary"
            onClick={() => {
              onClose();
              showFriendsTab();
            }}
          >
            Find friends
          </button>
        </div>
      ) : (
        <>
          <div className="search-box">
            <LuSearch aria-hidden="true" className="search-icon" />
            <label htmlFor="new-chat-filter" className="visually-hidden">
              Filter friends
            </label>
            <input
              id="new-chat-filter"
              className="input search-input"
              placeholder="Search your friends"
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
              autoFocus
              autoComplete="off"
            />
          </div>
          {matches.length === 0 ? (
            <p className="empty-text empty-inline">None of your friends match “{filter.trim()}”.</p>
          ) : (
            <ul className="picker-list">
              {matches.map((friend) => (
                <li key={friend.id}>
                  <button type="button" className="picker-row" onClick={() => open(friend.id)} disabled={busyId !== null}>
                    <Avatar user={friend} size={40} />
                    <span className="person-text">
                      <span className="person-name">{friend.displayName}</span>
                      <span className="person-meta">@{friend.username}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </Dialog>
  );
}
