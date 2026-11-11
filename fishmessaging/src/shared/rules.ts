// Validation rules shared by the server (source of truth) and the client (instant feedback).

export const USERNAME_MIN = 3;
export const USERNAME_MAX = 20;
export const DISPLAY_NAME_MAX = 40;
export const PASSWORD_MIN = 8;
export const PASSWORD_MAX = 128;
export const MESSAGE_MAX = 4000;
export const SEARCH_MAX = 32;
export const AVATAR_MAX_BYTES = 5 * 1024 * 1024;
export const AVATAR_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif'];

const USERNAME_PATTERN = /^[A-Za-z0-9_](?:[A-Za-z0-9_.]*[A-Za-z0-9_])?$/;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
// Invisible and direction-overriding characters that can be used to impersonate people.
const SPOOFING_CHARS = /[­؜ᅟᅠ᠎​-‏‪-‮⁠-⁯ㅤ﻿]/;

const COMMON_PASSWORDS = new Set([
  'password', 'password1', 'password12', 'password123', 'password!', 'passw0rd', 'p@ssw0rd', 'p@ssword',
  '12345678', '123456789', '1234567890', '0123456789', '87654321', '987654321', '11111111', '00000000',
  '12121212', '11223344', '12341234', '123123123', '88888888', '99999999', '66666666', 'aaaaaaaa',
  'qwertyui', 'qwerty123', 'qwertyuiop', '1q2w3e4r', '1qaz2wsx', 'q1w2e3r4', '1234qwer', 'zaq12wsx',
  'qazwsxedc', 'asdfghjk', 'asdfasdf', 'abc12345', 'abcd1234', 'iloveyou', 'iloveyou1', 'sunshine',
  'princess', 'football', 'baseball', 'superman', 'starwars', 'whatever', 'welcome1', 'welcome123',
  'letmein1', 'trustno1', 'monkey123', 'dragon123', 'master123', 'computer', 'internet', 'changeme',
  'michael1', 'jennifer', 'jordan23', 'liverpool', 'chocolate', 'butterfly', 'mercedes', 'qwerty12',
  'fishmessaging', 'fishmessage', 'fishfish', 'goldfish', 'nemo1234',
]);

export function usernameError(username: string): string | null {
  if (username.length < USERNAME_MIN) return `Usernames need at least ${USERNAME_MIN} characters.`;
  if (username.length > USERNAME_MAX) return `Usernames can be at most ${USERNAME_MAX} characters.`;
  if (!USERNAME_PATTERN.test(username)) {
    return 'Use letters, numbers, underscores and dots (dots can’t be first or last).';
  }
  if (username.includes('..')) return 'Usernames can’t contain two dots in a row.';
  return null;
}

export function displayNameError(displayName: string): string | null {
  const value = displayName.trim();
  if (!value) return 'Display name can’t be empty.';
  if (Array.from(value).length > DISPLAY_NAME_MAX) return `Display names can be at most ${DISPLAY_NAME_MAX} characters.`;
  if (CONTROL_CHARS.test(value) || SPOOFING_CHARS.test(value)) return 'Display name contains characters that aren’t allowed.';
  return null;
}

export function passwordError(password: string, username?: string): string | null {
  if (password.length < PASSWORD_MIN) return `Passwords need at least ${PASSWORD_MIN} characters.`;
  if (password.length > PASSWORD_MAX) return `Passwords can be at most ${PASSWORD_MAX} characters.`;
  if (username && password.toLowerCase() === username.toLowerCase()) return 'Your password can’t be the same as your username.';
  if (COMMON_PASSWORDS.has(password.toLowerCase())) return 'That password is too easy to guess. Try something less common.';
  if (new Set(password).size < 3) return 'That password is too easy to guess. Try something less repetitive.';
  return null;
}

/** Normalises line endings, strips control characters (except newline and tab) and trims. */
export function normalizeMessageBody(body: string): string {
  return body
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .trim();
}

export function messageBodyError(normalized: string): string | null {
  if (!normalized) return 'Messages can’t be empty.';
  if (normalized.length > MESSAGE_MAX) return `Messages can be at most ${MESSAGE_MAX.toLocaleString('en-US')} characters.`;
  return null;
}
