import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { LuArrowDown, LuBan, LuPencil, LuTrash2 } from 'react-icons/lu';
import { dayKey, formatDayLabel, formatFull, formatReceiptTime, formatTime, isJumboEmoji } from '../lib/format.js';
import { discardMessage, loadOlder, markRead, retryMessage } from '../store.js';
import { Avatar, Linkified, Spinner } from './ui.jsx';

const GROUP_GAP_MS = 5 * 60 * 1000;
const NEAR_BOTTOM_PX = 96;
const NO_ITEMS = [];

/**
 * Turns messages (plus messages still being sent) into rows with day dividers. Consecutive
 * messages from the same person within a few minutes form a group: one avatar, one timestamp.
 */
function buildItems(messages, pending, meId, baselineId) {
  const items = [];
  let previous = null;
  let lastRow = null;
  const add = (row, senderId, createdAt) => {
    const day = dayKey(createdAt);
    if (!previous || previous.day !== day) items.push({ kind: 'day', key: `day-${day}`, label: formatDayLabel(createdAt) });
    const startsGroup = !previous || previous.day !== day || previous.senderId !== senderId || createdAt - previous.createdAt > GROUP_GAP_MS;
    if (startsGroup && lastRow) lastRow.groupEnd = true;
    row.groupStart = startsGroup;
    row.groupEnd = false;
    items.push(row);
    lastRow = row;
    previous = { day, senderId, createdAt };
  };
  for (const message of messages) {
    add(
      {
        kind: 'message',
        // Keyed by the sender's client id when there is one, so a message keeps its element
        // (and doesn't re-animate) when it goes from "sending" to "sent".
        key: message.clientId ? `c-${message.senderId}-${message.clientId}` : `m-${message.id}`,
        message,
        mine: message.senderId === meId,
        status: 'sent',
        arrived: baselineId !== null && message.id > baselineId,
      },
      message.senderId,
      message.createdAt,
    );
  }
  for (const item of pending) {
    add(
      {
        kind: 'message',
        key: `c-${meId}-${item.clientId}`,
        message: { id: null, senderId: meId, body: item.body, clientId: item.clientId, createdAt: item.createdAt, editedAt: null, deletedAt: null },
        mine: true,
        status: item.status,
        arrived: true,
      },
      meId,
      item.createdAt,
    );
  }
  if (lastRow) lastRow.groupEnd = true;
  return items;
}

/** "Read" or "Sent" under your most recent message. */
function readReceipt(messages, pending, meId, conversation) {
  if (pending.length > 0) return null;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (message.senderId === meId && !message.deletedAt) {
      const read = conversation.otherLastReadMessageId >= message.id;
      return { messageId: message.id, read, at: read ? conversation.otherLastReadAt : null };
    }
  }
  return null;
}

export function MessageList({ conversation, chat, meId, editingId, onEdit, onDelete }) {
  const scrollRef = useRef(null);
  const topRef = useRef(null);
  const atBottomRef = useRef(true);
  const snapshot = useRef({ firstId: null, lastKey: null, height: 0 });
  const baseline = useRef(null);
  const [atBottom, setAtBottom] = useState(true);
  const [newBelow, setNewBelow] = useState(false);

  const messages = chat?.messages ?? NO_ITEMS;
  const pending = chat?.pending ?? NO_ITEMS;
  const loaded = Boolean(chat?.loaded);
  const other = conversation.otherUser;

  if (loaded && baseline.current === null) baseline.current = messages.at(-1)?.id ?? 0;

  const items = useMemo(() => buildItems(messages, pending, meId, baseline.current), [messages, pending, meId, loaded]);
  const receipt = useMemo(
    () => readReceipt(messages, pending, meId, conversation),
    [messages, pending, meId, conversation.otherLastReadMessageId, conversation.otherLastReadAt],
  );
  const lastKey = items.length > 0 ? items[items.length - 1].key : null;

  // Keep the view anchored: follow new messages at the bottom, hold still when history loads above.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const previous = snapshot.current;
    const firstId = messages[0]?.id ?? null;
    if (previous.lastKey === null && lastKey !== null) {
      el.scrollTop = el.scrollHeight;
    } else if (firstId !== null && previous.firstId !== null && firstId < previous.firstId) {
      el.scrollTop += el.scrollHeight - previous.height;
    } else if (lastKey !== previous.lastKey) {
      const newestIsMine = pending.length > 0 || messages.at(-1)?.senderId === meId;
      if (atBottomRef.current || newestIsMine) el.scrollTop = el.scrollHeight;
      else setNewBelow(true);
    } else if (atBottomRef.current) {
      el.scrollTop = el.scrollHeight; // something grew in place (an edit, a receipt)
    }
    snapshot.current = { firstId, lastKey, height: el.scrollHeight };
  });

  const onScroll = () => {
    const el = scrollRef.current;
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM_PX;
    atBottomRef.current = near;
    if (near !== atBottom) setAtBottom(near);
    if (near && newBelow) setNewBelow(false);
  };

  const jumpToLatest = () => {
    const el = scrollRef.current;
    el.scrollTo({ top: el.scrollHeight, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    setNewBelow(false);
  };

  // Load older messages when the top of the history scrolls into view.
  useEffect(() => {
    const root = scrollRef.current;
    const target = topRef.current;
    if (!root || !target || !loaded || !chat?.hasMore) return undefined;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) void loadOlder(conversation.id);
      },
      { root, rootMargin: '320px 0px 0px 0px' },
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, [conversation.id, loaded, chat?.hasMore, messages.length]);

  // Mark messages read while the newest one is actually on screen.
  const latestId = messages.at(-1)?.id ?? 0;
  useEffect(() => {
    if (!latestId || !atBottom || latestId <= conversation.myLastReadMessageId) return undefined;
    const attempt = () => {
      if (document.visibilityState === 'visible') void markRead(conversation.id, latestId);
    };
    attempt();
    document.addEventListener('visibilitychange', attempt);
    window.addEventListener('focus', attempt);
    return () => {
      document.removeEventListener('visibilitychange', attempt);
      window.removeEventListener('focus', attempt);
    };
  }, [conversation.id, latestId, atBottom, conversation.myLastReadMessageId]);

  return (
    <div className="message-scroller" ref={scrollRef} onScroll={onScroll}>
      <div className="message-list" role="log" aria-label={`Messages with ${other.displayName}`}>
        <div ref={topRef} className="history-top">
          {chat?.loadingOlder && <Spinner label="Loading earlier messages" />}
          {loaded && !chat.hasMore && (
            <div className="history-start">
              <Avatar user={other} size={64} />
              <p className="history-start-name">{other.displayName}</p>
              <p className="history-start-text">This is the beginning of your chat with {other.displayName}.</p>
            </div>
          )}
        </div>
        {!loaded && (
          <div className="panel-center">
            <Spinner label="Loading messages" />
          </div>
        )}
        {items.map((item) =>
          item.kind === 'day' ? (
            <div key={item.key} className="day-divider" role="separator">
              <span>{item.label}</span>
            </div>
          ) : (
            <MessageRow
              key={item.key}
              item={item}
              other={other}
              conversationId={conversation.id}
              isEditing={item.message.id !== null && item.message.id === editingId}
              receipt={receipt && receipt.messageId === item.message.id ? receipt : null}
              onEdit={onEdit}
              onDelete={onDelete}
            />
          ),
        )}
      </div>
      {newBelow && (
        <button type="button" className="jump-button" onClick={jumpToLatest}>
          <LuArrowDown aria-hidden="true" /> New messages
        </button>
      )}
    </div>
  );
}

function MessageRow({ item, other, conversationId, isEditing, receipt, onEdit, onDelete }) {
  const { message, mine, status, groupStart, groupEnd, arrived } = item;
  const [revealed, setRevealed] = useState(false);
  const deleted = Boolean(message.deletedAt);
  const canChange = mine && status === 'sent' && !deleted;
  const jumbo = !deleted && isJumboEmoji(message.body);

  const classes = [
    'msg-row',
    mine ? 'mine' : 'theirs',
    groupStart && 'group-start',
    groupEnd && 'group-end',
    arrived && 'arrived',
    isEditing && 'is-editing',
    revealed && 'revealed',
    status !== 'sent' && `is-${status}`,
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div className={classes}>
      {!mine && <div className="msg-avatar">{groupEnd && <Avatar user={other} size={28} />}</div>}
      <div className="msg-body">
        <div className="msg-line">
          {canChange && (
            <div className="msg-actions">
              <button type="button" className="icon-button icon-button-small" onClick={() => onEdit(message)} aria-label="Edit message" title="Edit">
                <LuPencil />
              </button>
              <button type="button" className="icon-button icon-button-small" onClick={() => onDelete(message)} aria-label="Delete message" title="Delete">
                <LuTrash2 />
              </button>
            </div>
          )}
          <div
            className={`bubble${deleted ? ' bubble-deleted' : ''}${jumbo ? ' bubble-jumbo' : ''}`}
            title={formatFull(message.createdAt)}
            onClick={canChange ? () => setRevealed((value) => !value) : undefined}
          >
            {deleted ? (
              <>
                <LuBan aria-hidden="true" className="deleted-icon" /> Message deleted
              </>
            ) : (
              <Linkified text={message.body} />
            )}
            {message.editedAt && !deleted && <span className="edited-tag">Edited</span>}
          </div>
        </div>

        {status === 'sending' && <div className="msg-meta">Sending…</div>}
        {status === 'failed' && (
          <div className="msg-meta msg-failed" role="alert">
            Not sent.{' '}
            <button type="button" className="link-button" onClick={() => retryMessage(conversationId, message.clientId)}>
              Try again
            </button>
            <button type="button" className="link-button" onClick={() => discardMessage(conversationId, message.clientId)}>
              Remove
            </button>
          </div>
        )}
        {status === 'sent' && groupEnd && !receipt && (
          <div className="msg-meta">
            <time dateTime={new Date(message.createdAt).toISOString()}>{formatTime(message.createdAt)}</time>
          </div>
        )}
        {receipt && (
          <div className={`receipt${receipt.read ? ' is-read' : ''}`}>
            {groupEnd && <time dateTime={new Date(message.createdAt).toISOString()}>{formatTime(message.createdAt)}</time>}
            {receipt.read ? (
              <span className="receipt-state">
                <Avatar user={other} size={16} className="receipt-avatar" />
                Read{receipt.at ? ` ${formatReceiptTime(receipt.at)}` : ''}
              </span>
            ) : (
              <span className="receipt-state">Sent</span>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
