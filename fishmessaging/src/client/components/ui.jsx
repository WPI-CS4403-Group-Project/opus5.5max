import { useEffect, useId, useRef, useState } from 'react';
import { LuX } from 'react-icons/lu';
import { dismissToast, notifyError, useStore } from '../store.js';

const FISH_FIN = 'M6 18 L23.5 32 L6 46 Q10.8 32 6 18 Z';
const FISH_BODY =
  'M20 32 C20 21.5 29.5 16 40.5 16 C51.5 16 59 22.5 59 32 C59 41.5 51.5 48 40.5 48 C36.7 48 33.2 47.3 30.2 45.9 L24.6 50.6 L25.8 43.4 C22 40.4 20 36.4 20 32 Z';

/** The FishMessaging mark: a fish whose body is a speech bubble. */
export function Logo({ size = 32, className = '' }) {
  return (
    <svg className={`logo ${className}`} width={size} height={size} viewBox="0 0 64 64" aria-hidden="true" focusable="false">
      <path className="logo-fin" d={FISH_FIN} />
      <path className="logo-body" d={FISH_BODY} />
      <circle className="logo-eye" cx="48" cy="28" r="4.4" />
      <circle className="logo-pupil" cx="49" cy="28" r="2.3" />
    </svg>
  );
}

export function Brand({ size = 30 }) {
  return (
    <span className="brand">
      <Logo size={size} />
      <span className="wordmark">FishMessaging</span>
    </span>
  );
}

const TINTS = ['#0B7A75', '#2F6FB2', '#B4532A', '#7A4FB5', '#B83A6E', '#3E7D3A', '#9A6A12', '#3B5BA9'];

export function initialsOf(name) {
  const words = (name ?? '').trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return '?';
  const picked = words.length > 1 ? [words[0], words[words.length - 1]] : [words[0]];
  return picked.map((word) => Array.from(word)[0] ?? '').join('').toUpperCase();
}

/** Profile picture, or initials on a colour picked from the user's id. */
export function Avatar({ user, size = 40, className = '' }) {
  const [broken, setBroken] = useState(false);
  useEffect(() => setBroken(false), [user.avatarUrl]);
  const showImage = Boolean(user.avatarUrl) && !broken;
  return (
    <span className={`avatar ${className}`} style={{ '--size': `${size}px`, '--tint': TINTS[user.id % TINTS.length] }} aria-hidden="true">
      {showImage ? (
        <img src={user.avatarUrl} alt="" width={size} height={size} decoding="async" onError={() => setBroken(true)} />
      ) : (
        <span className="avatar-initials">{initialsOf(user.displayName || user.username)}</span>
      )}
    </span>
  );
}

export function Spinner({ label = 'Loading' }) {
  return (
    <span className="spinner" role="status">
      <span className="visually-hidden">{label}</span>
    </span>
  );
}

/** Modal built on the native <dialog> element (focus trapping and Esc handling for free). */
export function Dialog({ title, onClose, children, className = '' }) {
  const ref = useRef(null);
  const titleId = useId();
  const pressedOnBackdrop = useRef(false);

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
    return () => {
      if (dialog?.open) dialog.close();
    };
  }, []);

  return (
    <dialog
      ref={ref}
      className={`dialog ${className}`}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onPointerDown={(event) => {
        pressedOnBackdrop.current = event.target === event.currentTarget;
      }}
      onClick={(event) => {
        if (pressedOnBackdrop.current && event.target === event.currentTarget) onClose();
      }}
    >
      <div className="dialog-inner">
        <header className="dialog-header">
          <h2 id={titleId}>{title}</h2>
          <button type="button" className="icon-button" onClick={onClose} aria-label="Close">
            <LuX />
          </button>
        </header>
        {children}
      </div>
    </dialog>
  );
}

export function ConfirmDialog({ title, message, confirmLabel, onConfirm, onClose }) {
  const [busy, setBusy] = useState(false);
  const confirm = async () => {
    setBusy(true);
    try {
      await onConfirm();
      onClose();
    } catch (error) {
      notifyError(error);
      setBusy(false);
    }
  };
  return (
    <Dialog title={title} onClose={onClose} className="dialog-small">
      <p className="dialog-text">{message}</p>
      <div className="dialog-actions">
        <button type="button" className="button button-quiet" onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="button button-danger" onClick={confirm} disabled={busy}>
          {confirmLabel}
        </button>
      </div>
    </Dialog>
  );
}

export function Toasts() {
  const toasts = useStore((s) => s.toasts);
  return (
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map((item) => (
        <div key={item.id} className={`toast toast-${item.kind}`}>
          <span className="toast-text">{item.text}</span>
          {item.action && (
            <button
              type="button"
              className="toast-action"
              onClick={() => {
                item.action.run();
                dismissToast(item.id);
              }}
            >
              {item.action.label}
            </button>
          )}
          <button type="button" className="icon-button toast-close" aria-label="Dismiss" onClick={() => dismissToast(item.id)}>
            <LuX />
          </button>
        </div>
      ))}
    </div>
  );
}

/** Renders text with http(s) links made clickable. React escapes everything else. */
export function Linkified({ text }) {
  const parts = [];
  let cursor = 0;
  for (const match of text.matchAll(/\bhttps?:\/\/[^\s<>"']*[^\s<>"'.,:;!?)\]}]/gi)) {
    if (match.index > cursor) parts.push(text.slice(cursor, match.index));
    parts.push(
      <a key={match.index} href={match[0]} target="_blank" rel="noopener noreferrer nofollow ugc">
        {match[0]}
      </a>,
    );
    cursor = match.index + match[0].length;
  }
  if (cursor < text.length) parts.push(text.slice(cursor));
  return parts;
}

export function Field({ label, hint, error, children, htmlFor }) {
  return (
    <div className={`field${error ? ' has-error' : ''}`}>
      <label className="field-label" htmlFor={htmlFor}>
        {label}
      </label>
      {children}
      {error ? (
        <p className="field-error" id={`${htmlFor}-error`}>
          {error}
        </p>
      ) : hint ? (
        <p className="field-hint">{hint}</p>
      ) : null}
    </div>
  );
}
