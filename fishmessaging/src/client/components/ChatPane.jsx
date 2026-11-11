import { useEffect, useState } from 'react';
import { LuArrowLeft } from 'react-icons/lu';
import { ApiError } from '../api.js';
import { closeConversation, deleteMessage, ensureConversation, getState, loadChat, notifyError, useStore } from '../store.js';
import { Composer } from './Composer.jsx';
import { MessageList } from './MessageList.jsx';
import { Avatar, ConfirmDialog, Spinner } from './ui.jsx';

export function ChatPane({ conversationId }) {
  const conversation = useStore((s) => s.conversations[conversationId]);
  const chat = useStore((s) => s.chats[conversationId]);
  const meId = useStore((s) => s.me.id);
  const [editing, setEditing] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const [missing, setMissing] = useState(false);

  useEffect(() => {
    let cancelled = false;
    ensureConversation(conversationId)
      .then(() => loadChat(conversationId))
      .catch((error) => {
        if (cancelled) return;
        if (error instanceof ApiError && (error.status === 404 || error.status === 400)) setMissing(true);
        else notifyError(error);
      });
    return () => {
      cancelled = true;
    };
  }, [conversationId]);

  /** ArrowUp in an empty composer edits your latest message, like most chat apps. */
  const editLatest = () => {
    const messages = getState().chats[conversationId]?.messages ?? [];
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const message = messages[i];
      if (message.senderId === meId && !message.deletedAt) {
        setEditing(message);
        return true;
      }
    }
    return false;
  };

  if (missing) {
    return (
      <div className="chat-pane chat-missing">
        <h2 className="welcome-title">This chat isn’t available</h2>
        <p className="welcome-text">It may have been removed, or the link is wrong.</p>
        <button type="button" className="button button-primary" onClick={closeConversation}>
          Back to chats
        </button>
      </div>
    );
  }

  if (!conversation) {
    return (
      <div className="chat-pane panel-center">
        <Spinner label="Opening chat" />
      </div>
    );
  }

  const other = conversation.otherUser;
  return (
    <section className="chat-pane" aria-label={`Chat with ${other.displayName}`}>
      <header className="chat-header">
        <button type="button" className="icon-button back-button" onClick={closeConversation} aria-label="Back to chats">
          <LuArrowLeft />
        </button>
        <Avatar user={other} size={40} />
        <div className="chat-title">
          <h2>{other.displayName}</h2>
          <p>@{other.username}</p>
        </div>
      </header>

      <MessageList conversation={conversation} chat={chat} meId={meId} editingId={editing?.id ?? null} onEdit={setEditing} onDelete={setDeleting} />

      <Composer conversation={conversation} editing={editing} onStopEditing={() => setEditing(null)} onEditLatest={editLatest} />

      {deleting && (
        <ConfirmDialog
          title="Delete this message?"
          message={`It will be removed for you and for ${other.displayName}. This can’t be undone.`}
          confirmLabel="Delete"
          onConfirm={async () => {
            await deleteMessage(deleting);
            if (editing?.id === deleting.id) setEditing(null);
          }}
          onClose={() => setDeleting(null)}
        />
      )}
    </section>
  );
}
