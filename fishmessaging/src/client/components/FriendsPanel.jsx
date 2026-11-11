import { useEffect, useMemo, useState } from 'react';
import { LuMessageCircle, LuSearch, LuUserMinus, LuUserPlus, LuX } from 'react-icons/lu';
import { SEARCH_MAX } from '../../shared/rules.ts';
import { api } from '../api.js';
import { useDebouncedValue } from '../lib/hooks.js';
import {
  acceptRequest,
  cancelRequest,
  declineRequest,
  notifyError,
  removeFriend,
  sendFriendRequest,
  startChatWith,
  useStore,
} from '../store.js';
import { Avatar, ConfirmDialog, Spinner } from './ui.jsx';

/** Runs an action while disabling the buttons that trigger it, reporting failures as toasts. */
function useBusy() {
  const [busyKey, setBusyKey] = useState(null);
  const run = async (key, action) => {
    setBusyKey(key);
    try {
      await action();
    } catch (error) {
      notifyError(error);
    } finally {
      setBusyKey(null);
    }
  };
  return [busyKey, run];
}

export function FriendsPanel() {
  const friends = useStore((s) => s.friends);
  const incoming = useStore((s) => s.incoming);
  const outgoing = useStore((s) => s.outgoing);
  const friendsLoaded = useStore((s) => s.friendsLoaded);
  const [query, setQuery] = useState('');
  const [removing, setRemoving] = useState(null);
  const [busyKey, run] = useBusy();

  const friendList = useMemo(
    () => Object.values(friends).sort((a, b) => a.displayName.localeCompare(b.displayName, undefined, { sensitivity: 'base' })),
    [friends],
  );

  const searching = query.trim().length > 0;

  return (
    <div className="friends-panel">
      <div className="search-box">
        <LuSearch aria-hidden="true" className="search-icon" />
        <label htmlFor="people-search" className="visually-hidden">
          Search people by username
        </label>
        <input
          id="people-search"
          className="input search-input"
          type="search"
          placeholder="Search by username"
          value={query}
          maxLength={SEARCH_MAX}
          onChange={(event) => setQuery(event.target.value)}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          enterKeyHint="search"
        />
        {searching && (
          <button type="button" className="icon-button search-clear" onClick={() => setQuery('')} aria-label="Clear search">
            <LuX />
          </button>
        )}
      </div>

      {searching ? (
        <SearchResults query={query.trim()} friends={friends} incoming={incoming} outgoing={outgoing} busyKey={busyKey} run={run} />
      ) : (
        <div className="friends-sections">
          {incoming.length > 0 && (
            <section className="list-section" aria-labelledby="incoming-heading">
              <h3 id="incoming-heading" className="section-heading">
                Friend requests
              </h3>
              <ul className="people-list">
                {incoming.map((request) => (
                  <PersonRow key={request.id} user={request.user}>
                    <button type="button" className="button button-small button-primary" disabled={busyKey === `req-${request.id}`} onClick={() => run(`req-${request.id}`, () => acceptRequest(request))}>
                      Accept
                    </button>
                    <button type="button" className="button button-small button-quiet" disabled={busyKey === `req-${request.id}`} onClick={() => run(`req-${request.id}`, () => declineRequest(request))}>
                      Decline
                    </button>
                  </PersonRow>
                ))}
              </ul>
            </section>
          )}

          {outgoing.length > 0 && (
            <section className="list-section" aria-labelledby="outgoing-heading">
              <h3 id="outgoing-heading" className="section-heading">
                Sent requests
              </h3>
              <ul className="people-list">
                {outgoing.map((request) => (
                  <PersonRow key={request.id} user={request.user}>
                    <button type="button" className="button button-small button-quiet" disabled={busyKey === `req-${request.id}`} onClick={() => run(`req-${request.id}`, () => cancelRequest(request))}>
                      Cancel
                    </button>
                  </PersonRow>
                ))}
              </ul>
            </section>
          )}

          <section className="list-section" aria-labelledby="friends-heading">
            <h3 id="friends-heading" className="section-heading">
              Friends <span className="section-count">{friendList.length}</span>
            </h3>
            {!friendsLoaded ? (
              <div className="panel-center">
                <Spinner label="Loading friends" />
              </div>
            ) : friendList.length === 0 ? (
              <p className="empty-text empty-inline">Search for someone’s username above to send your first friend request.</p>
            ) : (
              <ul className="people-list">
                {friendList.map((friend) => (
                  <PersonRow key={friend.id} user={friend}>
                    <button type="button" className="button button-small button-secondary" disabled={busyKey === `chat-${friend.id}`} onClick={() => run(`chat-${friend.id}`, () => startChatWith(friend.id))}>
                      <LuMessageCircle aria-hidden="true" /> Message
                    </button>
                    <button type="button" className="icon-button" onClick={() => setRemoving(friend)} aria-label={`Remove ${friend.displayName} from friends`} title="Remove friend">
                      <LuUserMinus />
                    </button>
                  </PersonRow>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}

      {removing && (
        <ConfirmDialog
          title={`Remove ${removing.displayName}?`}
          message="You’ll stop being friends and won’t be able to message each other. Your chat history stays."
          confirmLabel="Remove friend"
          onConfirm={() => removeFriend(removing.id)}
          onClose={() => setRemoving(null)}
        />
      )}
    </div>
  );
}

function SearchResults({ query, friends, incoming, outgoing, busyKey, run }) {
  const debounced = useDebouncedValue(query, 250);
  const [results, setResults] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    setError('');
    api
      .searchUsers(debounced)
      .then((response) => {
        if (!cancelled) setResults(response.results);
      })
      .catch((failure) => {
        if (!cancelled) setError(failure.message);
      });
    return () => {
      cancelled = true;
    };
  }, [debounced]);

  if (error) return <p className="empty-text empty-inline">{error}</p>;
  if (results === null || debounced !== query) {
    return (
      <div className="panel-center">
        <Spinner label="Searching" />
      </div>
    );
  }
  if (results.length === 0) return <p className="empty-text empty-inline">No one with a username like “{query}”. Check the spelling and try again.</p>;

  return (
    <ul className="people-list search-results" aria-label="Search results">
      {results.map((person) => {
        // Live state from the store wins over the snapshot the search returned.
        const incomingRequest = incoming.find((r) => r.user.id === person.id);
        const outgoingRequest = outgoing.find((r) => r.user.id === person.id);
        const key = `person-${person.id}`;
        const busy = busyKey === key;
        let actions;
        if (friends[person.id]) {
          actions = (
            <button type="button" className="button button-small button-secondary" disabled={busy} onClick={() => run(key, () => startChatWith(person.id))}>
              <LuMessageCircle aria-hidden="true" /> Message
            </button>
          );
        } else if (incomingRequest) {
          actions = (
            <>
              <button type="button" className="button button-small button-primary" disabled={busy} onClick={() => run(key, () => acceptRequest(incomingRequest))}>
                Accept
              </button>
              <button type="button" className="button button-small button-quiet" disabled={busy} onClick={() => run(key, () => declineRequest(incomingRequest))}>
                Decline
              </button>
            </>
          );
        } else if (outgoingRequest) {
          actions = (
            <button type="button" className="button button-small button-quiet" disabled={busy} onClick={() => run(key, () => cancelRequest(outgoingRequest))}>
              Cancel request
            </button>
          );
        } else {
          actions = (
            <button type="button" className="button button-small button-primary" disabled={busy} onClick={() => run(key, () => sendFriendRequest(person.id))}>
              <LuUserPlus aria-hidden="true" /> Add friend
            </button>
          );
        }
        // Section headings explain requests elsewhere; in search results a short note does.
        const note = friends[person.id] ? 'Friend' : outgoingRequest ? 'Request sent' : undefined;
        return (
          <PersonRow key={person.id} user={person} note={note}>
            {actions}
          </PersonRow>
        );
      })}
    </ul>
  );
}

function PersonRow({ user, note, children }) {
  return (
    <li className="person-row">
      <Avatar user={user} size={42} />
      <span className="person-text">
        <span className="person-name">{user.displayName}</span>
        <span className="person-meta">
          @{user.username}
          {note ? <span className="person-note">{note}</span> : null}
        </span>
      </span>
      <span className="person-actions">{children}</span>
    </li>
  );
}
