import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { LuCheck, LuPencil, LuSendHorizontal, LuX } from 'react-icons/lu';
import { MESSAGE_MAX, normalizeMessageBody } from '../../shared/rules.ts';
import { isTouchFirst } from '../lib/hooks.js';
import { acceptRequest, drafts, editMessage, notifyError, sendFriendRequest, sendMessage, useStore } from '../store.js';

const MAX_HEIGHT = 168;

function autosize(textarea) {
  if (!textarea) return;
  textarea.style.height = 'auto';
  textarea.style.height = `${Math.min(textarea.scrollHeight, MAX_HEIGHT)}px`;
  textarea.style.overflowY = textarea.scrollHeight > MAX_HEIGHT ? 'auto' : 'hidden';
}

export function Composer({ conversation, editing, onStopEditing, onEditLatest }) {
  const textareaRef = useRef(null);
  const draftBeforeEdit = useRef('');
  const [text, setText] = useState(() => drafts.get(conversation.id) ?? '');
  const [saving, setSaving] = useState(false);
  const touch = isTouchFirst();
  const other = conversation.otherUser;

  // Entering edit mode puts the message in the box (before paint, so there's no flash of the
  // old draft); leaving restores the draft.
  useLayoutEffect(() => {
    if (!editing) return;
    draftBeforeEdit.current = text;
    setText(editing.body);
    requestAnimationFrame(() => {
      const textarea = textareaRef.current;
      if (!textarea) return;
      textarea.focus();
      textarea.setSelectionRange(textarea.value.length, textarea.value.length);
    });
    // Only react to a different message being picked for editing.
  }, [editing?.id]);

  useEffect(() => {
    if (editing) return;
    if (text) drafts.set(conversation.id, text);
    else drafts.delete(conversation.id);
  }, [text, editing, conversation.id]);

  useLayoutEffect(() => autosize(textareaRef.current), [text]);

  useEffect(() => {
    if (!touch) textareaRef.current?.focus();
  }, [conversation.id, touch]);

  if (!conversation.isFriend) return <NotFriendsNotice conversation={conversation} />;

  const stopEditing = () => {
    onStopEditing();
    setText(draftBeforeEdit.current);
  };

  const body = normalizeMessageBody(text);
  const tooLong = body.length > MESSAGE_MAX;
  const canSubmit = body.length > 0 && !tooLong && !saving;

  const submit = async () => {
    if (!canSubmit) return;
    if (editing) {
      if (body === editing.body) {
        stopEditing();
        return;
      }
      setSaving(true);
      try {
        await editMessage(editing, body);
        stopEditing();
      } catch (error) {
        notifyError(error);
      } finally {
        setSaving(false);
      }
      return;
    }
    sendMessage(conversation.id, body);
    setText('');
  };

  const onKeyDown = (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !touch && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void submit();
    } else if (event.key === 'Escape' && editing) {
      event.preventDefault();
      stopEditing();
    } else if (event.key === 'ArrowUp' && !text && !editing) {
      if (onEditLatest()) event.preventDefault();
    }
  };

  return (
    <form
      className={`composer${editing ? ' is-editing' : ''}`}
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      {editing && (
        <div className="editing-banner">
          <LuPencil aria-hidden="true" />
          <span>Editing message</span>
          <button type="button" className="icon-button icon-button-small" onClick={stopEditing} aria-label="Cancel editing" title="Cancel (Esc)">
            <LuX />
          </button>
        </div>
      )}
      <div className="composer-row">
        <label htmlFor="composer-input" className="visually-hidden">
          {editing ? 'Edit your message' : `Message ${other.displayName}`}
        </label>
        <textarea
          id="composer-input"
          ref={textareaRef}
          className="composer-input"
          rows={1}
          value={text}
          placeholder={`Message ${other.displayName}`}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={onKeyDown}
          enterKeyHint={touch ? 'enter' : 'send'}
          aria-invalid={tooLong}
        />
        <button type="submit" className="send-button" disabled={!canSubmit} aria-label={editing ? 'Save changes' : 'Send message'} title={editing ? 'Save changes' : 'Send'}>
          {editing ? <LuCheck /> : <LuSendHorizontal />}
        </button>
      </div>
      {body.length > MESSAGE_MAX - 400 && (
        <p className={`char-count${tooLong ? ' is-over' : ''}`} aria-live="polite">
          {tooLong
            ? `${(body.length - MESSAGE_MAX).toLocaleString()} characters over the limit`
            : `${(MESSAGE_MAX - body.length).toLocaleString()} characters left`}
        </p>
      )}
    </form>
  );
}

function NotFriendsNotice({ conversation }) {
  const other = conversation.otherUser;
  const incoming = useStore((s) => s.incoming.find((r) => r.user.id === other.id));
  const outgoing = useStore((s) => s.outgoing.find((r) => r.user.id === other.id));
  const [busy, setBusy] = useState(false);

  const run = async (action) => {
    setBusy(true);
    try {
      await action();
    } catch (error) {
      notifyError(error);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="composer composer-notice">
      <p>You and {other.displayName} aren’t friends right now, so you can’t send new messages. Your chat history is still here.</p>
      {incoming ? (
        <button type="button" className="button button-small button-primary" disabled={busy} onClick={() => run(() => acceptRequest(incoming))}>
          Accept friend request
        </button>
      ) : outgoing ? (
        <span className="notice-status">Friend request sent</span>
      ) : (
        <button type="button" className="button button-small button-secondary" disabled={busy} onClick={() => run(() => sendFriendRequest(other.id))}>
          Send friend request
        </button>
      )}
    </div>
  );
}
