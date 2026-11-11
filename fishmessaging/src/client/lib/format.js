const DAY_MS = 24 * 60 * 60 * 1000;

const time = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const weekday = new Intl.DateTimeFormat(undefined, { weekday: 'short' });
const weekdayTime = new Intl.DateTimeFormat(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' });
const monthDay = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const monthDayYear = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
const longDay = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
const longDayYear = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
const full = new Intl.DateTimeFormat(undefined, { dateStyle: 'full', timeStyle: 'short' });

function startOfDay(value) {
  const date = new Date(value);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

function daysAgo(timestamp) {
  return Math.round((startOfDay(Date.now()) - startOfDay(timestamp)) / DAY_MS);
}

export const formatTime = (timestamp) => time.format(timestamp);

export const formatFull = (timestamp) => full.format(timestamp);

/** Chat list: "3:42 PM", "Yesterday", "Tue", "Oct 12" or "Oct 12, 2025". */
export function formatListTime(timestamp) {
  const days = daysAgo(timestamp);
  if (days <= 0) return time.format(timestamp);
  if (days === 1) return 'Yesterday';
  if (days < 7) return weekday.format(timestamp);
  if (new Date(timestamp).getFullYear() === new Date().getFullYear()) return monthDay.format(timestamp);
  return monthDayYear.format(timestamp);
}

/** Read receipts: "3:42 PM", "Tue 3:42 PM" or "Oct 12". */
export function formatReceiptTime(timestamp) {
  const days = daysAgo(timestamp);
  if (days <= 0) return time.format(timestamp);
  if (days < 7) return weekdayTime.format(timestamp);
  return monthDay.format(timestamp);
}

/** Day dividers inside a chat: "Today", "Yesterday", "Monday, November 2". */
export function formatDayLabel(timestamp) {
  const days = daysAgo(timestamp);
  if (days === 0) return 'Today';
  if (days === 1) return 'Yesterday';
  if (new Date(timestamp).getFullYear() === new Date().getFullYear()) return longDay.format(timestamp);
  return longDayYear.format(timestamp);
}

export function dayKey(timestamp) {
  const date = new Date(timestamp);
  return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
}

export const formatCount = (count) => (count > 99 ? '99+' : String(count));

const segmenter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;
const EMOJI_ONLY = /^(?:\p{Extended_Pictographic}|\p{Emoji_Component}|‍|️|\s)+$/u;

/** Messages made of one to three emoji are shown larger, like most chat apps do. */
export function isJumboEmoji(text) {
  if (!text || text.length > 40 || !EMOJI_ONLY.test(text) || /^[\d#*\s]+$/.test(text)) return false;
  const graphemes = segmenter ? [...segmenter.segment(text.replace(/\s/g, ''))].length : Array.from(text.replace(/\s/g, '')).length;
  return graphemes > 0 && graphemes <= 3;
}
