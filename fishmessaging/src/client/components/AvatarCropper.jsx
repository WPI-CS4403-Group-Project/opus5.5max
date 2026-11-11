import { useEffect, useRef, useState } from 'react';
import { LuZoomIn, LuZoomOut } from 'react-icons/lu';
import { notifyError } from '../store.js';
import { Dialog } from './ui.jsx';

const VIEW = 240; // on-screen crop window, in CSS pixels
const OUTPUT = 512; // uploaded image size; the server re-encodes it again
const MAX_ZOOM = 4;

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

/**
 * Lets people drag and zoom their photo inside a circle. The crop is drawn to a canvas and
 * uploaded as a 512×512 JPEG, which also converts formats the server can't read (like HEIC
 * on iPhones) and keeps uploads small.
 */
export function AvatarCropper({ file, onCancel, onSave }) {
  const [url] = useState(() => URL.createObjectURL(file));
  useEffect(() => () => URL.revokeObjectURL(url), [url]);

  const image = useRef(null);
  const drag = useRef(null);
  const [natural, setNatural] = useState(null);
  const [failed, setFailed] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [saving, setSaving] = useState(false);

  const scale = natural ? Math.max(VIEW / natural.width, VIEW / natural.height) * zoom : 1;
  const width = natural ? natural.width * scale : VIEW;
  const height = natural ? natural.height * scale : VIEW;
  const limit = (point) => ({
    x: clamp(point.x, -(width - VIEW) / 2, (width - VIEW) / 2),
    y: clamp(point.y, -(height - VIEW) / 2, (height - VIEW) / 2),
  });
  const position = limit(offset);
  const left = VIEW / 2 - width / 2 + position.x;
  const top = VIEW / 2 - height / 2 + position.y;

  const onPointerDown = (event) => {
    if (!natural) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { x: event.clientX, y: event.clientY, start: position };
  };
  const onPointerMove = (event) => {
    if (!drag.current) return;
    const { x, y, start } = drag.current;
    setOffset(limit({ x: start.x + event.clientX - x, y: start.y + event.clientY - y }));
  };
  const onPointerUp = () => {
    drag.current = null;
  };
  const onKeyDown = (event) => {
    const step = event.shiftKey ? 24 : 6;
    const moves = { ArrowLeft: [step, 0], ArrowRight: [-step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] };
    if (moves[event.key]) {
      event.preventDefault();
      const [dx, dy] = moves[event.key];
      setOffset(limit({ x: position.x + dx, y: position.y + dy }));
    } else if (event.key === '+' || event.key === '=') {
      setZoom((z) => clamp(z + 0.1, 1, MAX_ZOOM));
    } else if (event.key === '-') {
      setZoom((z) => clamp(z - 0.1, 1, MAX_ZOOM));
    }
  };

  const save = async () => {
    if (!natural || !image.current) return;
    const canvas = document.createElement('canvas');
    canvas.width = OUTPUT;
    canvas.height = OUTPUT;
    const context = canvas.getContext('2d');
    context.imageSmoothingQuality = 'high';
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, OUTPUT, OUTPUT);
    const size = VIEW / scale;
    context.drawImage(image.current, -left / scale, -top / scale, size, size, 0, 0, OUTPUT, OUTPUT);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.9));
    if (!blob) {
      notifyError(new Error('Could not prepare that photo.'));
      return;
    }
    setSaving(true);
    try {
      await onSave(blob);
    } catch (error) {
      notifyError(error);
      setSaving(false);
    }
  };

  return (
    <Dialog title="Position your photo" onClose={onCancel} className="dialog-cropper">
      <div
        className={`cropper${natural ? ' is-ready' : ''}`}
        style={{ width: VIEW, height: VIEW }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onKeyDown={onKeyDown}
        tabIndex={0}
        role="img"
        aria-label="Photo preview. Drag, or use the arrow keys, to reposition it."
      >
        {!failed && (
          <img
            ref={image}
            src={url}
            alt=""
            draggable={false}
            onLoad={(event) => setNatural({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })}
            onError={() => setFailed(true)}
            style={natural ? { width, height, transform: `translate(${left}px, ${top}px)` } : { opacity: 0 }}
          />
        )}
        {failed && <p className="cropper-error">This file can’t be opened as an image. Try a JPG or PNG photo.</p>}
        <span className="cropper-ring" aria-hidden="true" />
      </div>

      <label className="zoom-control">
        <LuZoomOut aria-hidden="true" />
        <input
          type="range"
          min="1"
          max={MAX_ZOOM}
          step="0.01"
          value={zoom}
          onChange={(event) => setZoom(Number(event.target.value))}
          aria-label="Zoom"
          disabled={!natural}
        />
        <LuZoomIn aria-hidden="true" />
      </label>

      <div className="dialog-actions">
        <button type="button" className="button button-quiet" onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className="button button-primary" onClick={save} disabled={!natural || saving}>
          {saving ? 'Saving…' : 'Save photo'}
        </button>
      </div>
    </Dialog>
  );
}
