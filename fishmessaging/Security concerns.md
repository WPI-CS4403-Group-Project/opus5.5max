# FishMessaging — Security Review

**Scope:** the FishMessaging application as shipped in `fishmessaging.zip`.
**Date:** 2026-11-19.
**Method:** static source review plus dynamic proof-of-concept testing against a throwaway copy of the app running in production mode (`NODE_ENV=production`). No files in the project were modified — all 78 files verify against their original SHA-256 checksums (`sha256sum -c`), so every behavior below is the shipped code's own behavior.
**Explicitly out of scope (per request):** anything that reduces to "lack of encryption" — HTTP-by-default in dev, plaintext message/at-rest storage, absence of end-to-end encryption, and the fact that `Secure`/`__Host-` cookies only bind over HTTPS. Those are known and intentional trade-offs and are not repeated below.

This is a defensive review for a web-security class: each finding says what it is, where it lives (`file:line`), how it was confirmed, why it matters, and how to fix it. Fixes are described in text only — no project files were edited.

---

## Severity scale

| Level | Meaning |
| --- | --- |
| **High** | Exploitable by a remote, usually unauthenticated or low-privilege user, with serious impact (availability loss for all users, auth/identity compromise, recoverable "deleted" data). |
| **Medium** | Real impact but needs a precondition (specific deployment setting, a friend relationship, local host access) or yields limited information. |
| **Low** | Hardening gap, defense-in-depth, or information leak with narrow impact. |

---

## Summary of findings

| # | Title | Severity | CWE |
| --- | --- | --- | --- |
| 1 | Catastrophic-backtracking regex in emoji detection freezes recipients' browsers (ReDoS) | **High** | CWE-1333 |
| 2 | Single-threaded server is trivially stalled for all users (asymmetric DoS) | **High** | CWE-400 / CWE-405 |
| 3 | Password policy validated before Unicode normalization (NFKC bypass) | **Medium** | CWE-180 / CWE-178 |
| 4 | Per-account login throttle and signup throttle are IP-keyed and bypassable | **Medium** | CWE-307 / CWE-348 |
| 5 | "Deleted" and edited message text remains recoverable in the database file | **Medium** | CWE-212 / CWE-226 |
| 6 | Read receipt survives a post-read edit (message integrity / repudiation) | **Medium** | CWE-345 |
| 7 | Profile photos are world-readable and cached "immutable" | **Medium** | CWE-200 |
| 8 | Impersonation via reserved-name bypass and look-alike usernames/display names | **Medium** | CWE-1007 |
| 9 | Several enumeration oracles (users, message IDs, friendship state) | **Low** | CWE-203 / CWE-200 |
| 10 | Session token never rotates; no absolute session lifetime | **Low** | CWE-613 |
| 11 | Avatar replacement race leaves orphaned files on disk | **Low** | CWE-459 / CWE-362 |
| 12 | Data directory, database and avatars are world-readable on disk | **Low** | CWE-276 |
| 13 | Request log omits client IP and the attempted username on failed logins | **Low** | CWE-778 |
| 14 | No dependency lockfile; floating version ranges; unpinned base image | **Low** | CWE-1104 |
| 15 | Message bodies accept invisible/bidirectional control characters | **Low** | CWE-1007 (CVE-2021-42574 class) |

**Headline:** the two availability findings (#1, #2) are the ones that matter most — a single authenticated user can take the whole service down for everyone with one ordinary-looking message or a handful of requests. The injection classes you'd usually worry about (SQLi, XSS, CSRF, IDOR, traversal) were tested and **held up** — see "What held up" at the end.

---

## 1. Catastrophic-backtracking regex freezes recipients' browsers (ReDoS) — High

**Where:** `src/client/lib/format.js:61` (the `EMOJI_ONLY` regular expression) and `:64` (`isJumboEmoji`), invoked for every rendered message in `src/client/components/MessageList.jsx:216`.

```js
// format.js:61
const EMOJI_ONLY = /^(?:\p{Extended_Pictographic}|\p{Emoji_Component}|‍|️|\s)+$/u;
```

**The problem.** This pattern decides whether a message is "all emoji" so it can be rendered large. The alternation inside the group matches overlapping things — a zero-width joiner (`‍`) matches both the `\p{Emoji_Component}` branch and the explicit `‍` branch — and the whole group is quantified with `+`. On input that is a long run of ambiguous characters followed by one character that fails the match (any non-emoji, e.g. `a`), the regex engine backtracks through exponentially many ways to partition the run. This is a classic "evil regex."

**Confirmed (timing, Node, same engine as the browser).** Input = `"‍".repeat(n) + "a"`:

| n (ZWJ chars) | match time |
| --- | --- |
| 18 | 6.6 ms |
| 20 | 26.9 ms |
| 22 | 111 ms |
| 24 | 431 ms |
| 26 | 1,753 ms |

Time roughly **quadruples for every 2 characters added**. Extrapolated, a ~40-character payload runs for *hours* on a single string.

**Why it reaches victims.** `isJumboEmoji` has a `text.length > 40` guard (`format.js:64`), so the attacker simply uses ≤40 characters — right in the catastrophic range. The server's message sanitizer (`normalizeMessageBody`, `src/shared/rules.ts:58`) strips only C0 control characters and DEL; ZWJ and other format characters pass through, so a 40-char ZWJ-heavy body is accepted and stored (the API returns `201`). Every friend who has that conversation open — and anyone who opens it later — runs `isJumboEmoji` on that body on the main thread while rendering the message list. Their tab locks up. A fresh page load of `/chat/:id` hangs during initial render.

**Impact.** One friend can send one message that permanently freezes the chat UI for the other party, on every device, every time they open the conversation — a persistent client-side denial of service that "sticks" because the message is saved. Severity is High because it is trivial, remote, and durable.

**Fix (text only).**
- Rewrite the test so it cannot backtrack: match the string by iterating code points / using a `\p{RGI_Emoji}`-style segmentation, or test with a possessive/atomic approach, or simply cap the number of code points examined (e.g. bail out of "jumbo" detection for anything over a small grapheme count).
- Remove the overlap: don't list `‍`/`️` as separate alternatives alongside `\p{Emoji_Component}`.
- Defense in depth: have the server reject or strip `‍`/format characters in message bodies, and run display-time formatting off the critical render path.

---

## 2. Single-threaded server is trivially stalled for all users (asymmetric DoS) — High

**Where:** architectural. Key contributors:
- `node:sqlite`'s `DatabaseSync` runs **synchronously on the event loop** (`src/server/db/database.ts`); every query blocks all other requests while it runs.
- Password hashing is deliberately expensive — scrypt `N=2^15, r=8, p=3` (`src/server/config.ts:69`) — and `scrypt` with these parameters ties up a libuv worker and significant memory per call.
- Image uploads are decoded by `sharp` with `MAX_INPUT_PIXELS = 50_000_000` (`src/server/services/avatars.ts:12`) and the readable-format list includes `tiff` and `heif` (`:10`), formats whose decoders can be made CPU/memory-heavy.
- The ReDoS in #1 is itself a main-thread stall if any server-side code ever evaluates that pattern.

**The problem.** The app is a single Node process with one event loop and no concurrency cap on expensive work. An attacker who can trigger a few simultaneous expensive operations starves every other user. Examples that need only a normal account (or none):
- Fire N concurrent `POST /api/auth/login` requests with a valid username and a long password — each forces a full scrypt derivation; a small N saturates the worker pool and latency for *everyone* climbs.
- Upload several near-50-megapixel images at once to `PUT /api/me/avatar` — each decode is slow and memory-hungry.

**Confirmed.** The per-operation costs above are measured from the shipped configuration (scrypt parameters, `sharp` limits, synchronous SQLite). I did **not** run a sustained resource-exhaustion flood against the host — that would prove nothing new beyond the documented per-request cost and risks the shared environment — but the asymmetry (cheap to request, expensive to serve, no concurrency ceiling, single event loop) is the vulnerability.

**Impact.** Service-wide availability loss from one low-resource client. High because it needs little skill and affects all users.

**Fix (text only).**
- Put a ceiling on concurrent expensive work: a small queue/semaphore around scrypt and around image decoding, so a burst degrades gracefully instead of stalling the loop.
- Move SQLite access off the main thread (worker threads) or accept that heavy queries must stay tiny; keep an eye on slow queries.
- Lower `sharp`'s `limitInputPixels` to something realistic for avatars (e.g. a few megapixels), cap input dimensions before decode, and drop `tiff`/`heif` from accepted inputs unless you need them.
- Apply a global and per-IP connection/concurrency limit at the reverse proxy.

---

## 3. Password policy validated before Unicode normalization (NFKC bypass) — Medium

**Where:** `src/shared/rules.ts:48` (`passwordError`, which inspects the **raw** string) versus `src/server/lib/passwords.ts:16` (`derive` normalizes `password.normalize('NFKC')` before hashing).

**The problem.** The weak-password blocklist and the "password ≠ username" check run on the string exactly as typed, but the value that actually gets hashed is its NFKC-normalized form. Any input that *normalizes to* a banned password but isn't byte-identical to it sails past the policy and then authenticates as the banned password.

**Confirmed.**
- `"password123"` → rejected (`400`, "too easy to guess").
- Full-width `"ｐａｓｓｗｏｒｄ１２３"` (U+FF50…) → accepted at signup (`201`). Logging in afterward with plain `"password123"` → `200`. The two forms hash identically.
- Combining-mark variants (e.g. `"áéíó"`) normalize to `"áéíó"` and collide the same way.

**Impact.** The common-password defense is bypassable, so accounts can be created/kept on exactly the passwords the policy means to forbid. Also a correctness/collision issue: visually distinct passwords become interchangeable. Medium.

**Fix (text only).** Normalize **once, first** (`password.normalize('NFKC')`), then run all policy checks and hashing on that same normalized value. Normalize the username the same way before the equality check.

---

## 4. Per-account and signup throttles are IP-keyed and bypassable — Medium

**Where:** `src/server/routes/auth.ts:20` (`signup:${rc.ip}`, 10/hour), `:51` (`login-ip:${rc.ip}`, 30/15 min), `:55` (`login-user:${rc.ip}:${username}`, 10/15 min); IP derivation in `src/server/http/request.ts:37-45`; limiter in `src/server/lib/rateLimit.ts`.

**The problem.** Every limiter key is built from `rc.ip`, and `rc.ip` comes from `X-Forwarded-For` whenever `TRUST_PROXY > 0`:

```ts
// request.ts:43-44
const hops = value.split(',').map((e) => e.trim()).filter(Boolean);
return hops[Math.max(0, hops.length - trustProxyHops)] ?? direct;
```

Two bad outcomes, depending on deployment:
- **`TRUST_PROXY` too high / app reachable directly** (or an attacker can reach it bypassing the proxy): the client supplies `X-Forwarded-For`, so it picks its own "IP" per request. Rotating the header defeats *all* IP-keyed limits — including signup (mass account creation) and the per-account login limit (`login-user` key includes the IP, so a rotating IP gives unlimited guesses against one username).
- **`TRUST_PROXY = 0` while actually behind a proxy** (the Docker compose default is `"0"`): every request shows the proxy's single IP, so *all users share one counter*. An attacker can exhaust the shared signup/login budget and lock out or throttle everyone else.

Also note `POST /api/conversations` (open-a-chat, `conversations.ts:55`) has **no** rate limit at all, and `login-user` keying on IP means per-account lockout is only as strong as the single-IP assumption.

**Confirmed (code-level).** The keys and the `clientIp` logic above are the shipped behavior; the header is attacker-controlled on any path where `TRUST_PROXY > 0`. (Confirmation is by reading the limiter keys and IP resolution, not by flooding the host.)

**Impact.** Brute-force protection and anti-automation are conditional on a correct `TRUST_PROXY` value and on the proxy stripping client-supplied `X-Forwarded-For`. Misconfigure either and the limits are either bypassable or become a self-inflicted lockout. Medium.

**Fix (text only).**
- Document and enforce one deployment model: terminate at a trusted proxy that **overwrites** (not appends) `X-Forwarded-For`, and set `TRUST_PROXY` to exactly the number of proxies.
- For per-account login throttling, key on the **username alone** (not `ip:username`) so rotating IPs can't defeat per-account lockout, and combine with an IP limit and a global limit.
- Consider a stricter signup control (proof-of-work/CAPTCHA/email verification) since IP is a weak identity.
- Add a modest limit to `POST /api/conversations`.

---

## 5. "Deleted" and edited message text remains recoverable in the database — Medium

**Where:** `src/server/services/conversations.ts:231-237` (delete sets `body=''`), `:220-228` (edit overwrites `body` in place); SQLite opened without `secure_delete` (`src/server/db/database.ts:21-26`).

**The problem.** "Delete for everyone" and "edit" both overwrite the row's `body` in place. SQLite's `secure_delete` is **off** by default (confirmed: `PRAGMA secure_delete` → `0`, and no `SECURE_DELETE` compile option), so the old bytes are not zeroed — they remain in freed pages of the database file and in the write-ahead log until (and in some cases after) a checkpoint.

**Confirmed.** A long message containing a unique canary was sent, then deleted; a second canary message was edited to short text. While the server ran, both canaries were found in `fishmessaging.db-wal` (7× and 32×). **After a clean shutdown and WAL checkpoint**, the deleted-message canary was still present **3×** and the edited canary **1×** in the main `fishmessaging.db` file (in freed pages). The API correctly returns the message as deleted/empty — but the plaintext is still in the file on disk.

**Impact.** Anyone with a copy of the database file or a backup/snapshot (the README recommends `.backup` snapshots and Litestream replication) can recover message text that users believe they deleted or rewrote. Combined with #12 (world-readable DB) this widens to other local users. Medium.

**Fix (text only).** Enable `PRAGMA secure_delete = ON` (or `FAST`) so overwritten/freed content is zeroed; periodically `VACUUM`; and be explicit with users that deletion is best-effort unless backups are also rotated. For true erasure, store message bodies encrypted with per-conversation keys you can destroy (out of scope here, but the real fix for "delete means gone").

---

## 6. Read receipt survives a post-read edit — Medium

**Where:** read-state model keyed only by message id (`src/server/services/conversations.ts` read tracking; client `src/client/components/MessageList.jsx:65-75`); edit path `conversations.ts:220-228` with no versioning and no edit history endpoint.

**The problem.** A read receipt records that the recipient read *message N*, not *what message N said*. Editing a message (allowed at any time, with no time limit) changes its body but not its read state, so the sender's "Read ✓" indicator continues to vouch for text the recipient may never have seen. There is no edit history and no "edited after read" marker; `GET /api/messages/:id` is not a route (`405`).

**Confirmed.** Sent "$500", recipient read it (receipt shows "Read"), sender edited it to "$50" — receipt still shows "Read", with no indication the content changed after reading.

**Impact.** Integrity/repudiation: the product's core trust signal ("your friend has seen your latest message") can be made to attest to content that was substituted after the fact. Meaningful for a messaging app where receipts are a feature. Medium.

**Fix (text only).** Invalidate or re-label the read state when a message is edited after it was read (e.g. show "edited after read"), keep a lightweight edit history or at least an `edited_at` the recipient's client surfaces, and consider a short edit window.

---

## 7. Profile photos are world-readable and cached "immutable" — Medium

**Where:** `src/server/app.ts:38-41` (`serveAvatar`, no auth) reached at `:87-88`; cache constant `IMMUTABLE = 'public, max-age=31536000, immutable'` (`:17`).

**The problem.** `GET /avatars/<key>` serves the image with no authentication check and a one-year `immutable` cache. The key is the only secret. Anyone who learns a key (it's returned in API responses and embedded in pages) can fetch that photo forever, with no session, and intermediary/CDN caches will hold it for a year.

**Confirmed.** Anonymous `GET /avatars/<key>` → `200` with `Cache-Control: public, max-age=31536000, immutable`. An ex-friend (no longer in any conversation) still resolves the current avatar.

**Impact.** Profile pictures are effectively public and long-lived once a URL leaks, with no way to revoke a cached copy. For a "friends-only" product this is a privacy gap. Medium (privacy, not auth bypass of messages).

**Fix (text only).** Serve avatars through an authenticated/authorized path (only to friends / the owner), or accept that they're public but then drop `immutable` and shorten `max-age` so rotation/removal takes effect. Use unguessable keys regardless.

---

## 8. Impersonation via reserved-name bypass and look-alikes — Medium

**Where:** username reservations `src/server/services/users.ts:39-49` (`RESERVED`/`isReservedUsername`); display-name filter `src/shared/rules.ts:40-46` (`SPOOFING_CHARS`, `:16`).

**The problem.** The reserved-name list blocks a fixed set of exact staff-like names, and the display-name filter blocks invisible/bidi characters — but both are easy to sidestep with substrings, added words, homoglyphs, and look-alike letter pairs.

**Confirmed (all accepted, `201`/`200`):**
- Usernames: `thefishmessaging`, `fishmessage_team`, `fish_msg_support`, `moderator_jane`, `security.team`, `support_team`, `admin_1`, and `fishrnessaging` (`rn` reads as `m`).
- Display names: `"FishMessaging Support"`, an exact duplicate of another user's display name, and Cyrillic/other homoglyph look-alikes.
- (The literal blocked form `the_fishmessaging_team` was rejected, which shows the list is exact-match and therefore easy to work around.)

**Impact.** A user can convincingly pose as staff or as another member in friend requests and chats — the setup for social-engineering/phishing within the app. Medium.

**Fix (text only).** Treat identity display defensively: fold usernames to a skeleton (confusable mapping, e.g. Unicode TR39) and block names that collapse to reserved terms or to an existing user; match reserved terms as substrings/stems, not exact strings; show a verified-staff badge rather than relying on names; and flag duplicate display names in friend-request UI.

---

## 9. Enumeration oracles — Low

**Where:** `src/server/services/conversations.ts:50` ("Conversation not found.") vs `:214` ("Message not found."); `:65` ("That user doesn't exist.") vs `:71` (`forbidden('not_friends', …)`); sequential integer IDs for users, messages and conversations.

**The problem.** Distinct error messages/status for "doesn't exist" vs "exists but you're not allowed" let an attacker learn which IDs and usernames are real. IDs are sequential, so ranges can be walked. `POST /api/conversations` (no rate limit, #4) returns a summary that distinguishes "not a user" from "not your friend."

**Confirmed.** "Conversation not found." vs "Message not found." are reliably different; probing message IDs revealed the existence/count of messages in conversations the prober isn't part of (without their content); user and message IDs increment predictably.

**Impact.** Account/relationship enumeration and rough activity inference. Low on its own (no content disclosed), useful as a building block. 

**Fix (text only).** Return a single generic "not found" for both the "absent" and "forbidden" cases on resources the caller can't see; keep responses uniform; consider opaque/random IDs; rate-limit the probe endpoints.

---

## 10. Session token never rotates; no absolute lifetime — Low

**Where:** `src/server/services/sessions.ts:64-66` (sliding refresh: `expires_at = now + sessionTtlMs` on use), `:78-81` (`endOtherSessions` keeps the current token, no reissue); login creates a new session without revoking old ones (`src/server/routes/auth.ts:65`).

**The problem.** The session token value is never rotated. On password change, other devices are signed out but the acting session keeps its existing token (no reissue). Expiry slides forward on every use with no absolute cap, so an actively-used session can live indefinitely. There's no "new token on privilege change" step.

**Confirmed.** Changing the password returned `204` with no `Set-Cookie`; the pre-change cookie continued to work. Sessions refresh their expiry on use with no absolute ceiling.

**Impact.** A token captured once (e.g. via #7-style URL leakage is unrelated, but any token capture) remains valid across the user's own password change if it's the acting session, and indefinitely with use. Low (needs prior token capture), but token rotation on sensitive events is standard.

**Fix (text only).** Reissue (rotate) the session token on login and on password change; set an absolute maximum session lifetime in addition to the idle window; and consider revoking all sessions (including the current one, then re-issuing) on password change.

---

## 11. Avatar replacement race leaves orphaned files — Low

**Where:** `src/server/routes/profile.ts:62-65` — `process` → `save(new key)` → `updateUser(new key)` → `remove(old key)`, with no locking.

**Confirmed.** 10 parallel `PUT /api/me/avatar` requests produced 9 orphaned avatar files (each call saved a new file; only the last-written DB value's predecessor was removed, leaving the rest unreferenced).

**Impact.** Unbounded-ish disk growth driven by one account (bounded only by the 20/hour avatar limit, and that limit is itself IP/ID-keyed per #4). Low. 

**Fix (text only).** Serialize avatar replacement per user (or write to a deterministic key and overwrite), and periodically sweep avatar files not referenced by any user row.

---

## 12. Data directory, database and avatars are world-readable — Low

**Where:** `src/server/db/database.ts:19` (`mkdirSync` with default permissions).

**Confirmed.** Data dir `755`, `fishmessaging.db`/`-wal` `644`, avatars dir `755` — all readable by any local user.

**Impact.** On a shared host, any local account can read the database (and, with #5, recover "deleted" messages) and all avatars. Low (needs local access).

**Fix (text only).** Create `DATA_DIR` and files with `0700`/`0600`; set `umask` at startup; document that the data directory must not be world-readable.

---

## 13. Request log omits client IP and attempted username on failed logins — Low

**Where:** `src/server/app.ts:69-79` — logged fields are `{method, path, status, ms, user}`; no client IP, and a failed login logs no username (the user is unauthenticated).

**Impact.** Brute-force attempts, credential-stuffing and abuse can't be attributed to a source or an account from the logs, so detection and incident response are hamstrung. Low (not exploitable itself; weakens everything else).

**Fix (text only).** Log the resolved client IP and, for auth endpoints, the attempted username and outcome (success/failure/throttled) — taking care with PII/retention. This pairs with #4 and #13's monitoring gap.

---

## 14. No dependency lockfile; floating versions; unpinned base image — Low

**Where:** no `package-lock.json`; caret ranges in `package.json`; `Dockerfile` runs `npm install --no-audit` on `node:24-bookworm-slim` (unpinned tag).

**Impact.** Builds aren't reproducible; a new or compromised release of a transitive dependency (or a moved base image) is pulled silently, which is the standard supply-chain risk. Low for a class project, but called out because it's cheap to fix and affects every other control. 

**Fix (text only).** Commit a lockfile and `npm ci` in the build; pin the base image by digest; run `npm audit`/SCA in CI; pin direct dependencies to exact versions.

---

## 15. Message bodies accept invisible/bidirectional control characters — Low

**Where:** `src/shared/rules.ts:58-63` (`normalizeMessageBody` strips only C0 controls except `\t`/`\n`, plus DEL) — unlike display names (`:44`), message bodies are **not** run through the `SPOOFING_CHARS` filter.

**Confirmed.** Messages containing RLO (U+202E) and zero-width characters are accepted (`201`).

**Impact.** Messages can carry Trojan-Source-style bidirectional overrides and hidden zero-width text (misleading rendering, hidden content, copy-paste tricks). Impact is limited because messages render as inert text (React escapes; the linkifier is http/https-only with `rel="noopener noreferrer nofollow ugc"`), so this is spoofing/readability, not code execution. It is also the delivery vehicle for #1's ZWJ payload. Low.

**Fix (text only).** Run message bodies through the same invisible/bidi filter used for display names (or neutralize bidi with explicit isolates at render time), and strip/limit `‍` runs.

---

## What held up (tested, no issue found)

These are worth stating because a security review is as much about what's solid as what isn't. Each was probed:

- **SQL injection** — every query uses parameter binding; username search escapes `LIKE` wildcards (`src/server/services/users.ts:80-109`). Injection probes had no effect.
- **Stored/reflected XSS** — React escapes content; the link renderer (`src/client/components/ui.jsx:162-176`) only linkifies `http`/`https` and sets `rel="noopener noreferrer nofollow ugc"`; a strict CSP (`default-src 'self'; script-src 'self'; frame-ancestors 'none'`, `src/server/http/security.ts`) blocks inline/injected script. XSS probes rendered as text.
- **CSRF** — state-changing calls require a custom header (`X-FM-CSRF: 1`), an `Origin` check, and JSON-only bodies, with a `SameSite=Strict` cookie.
- **Cross-site WebSocket hijacking** — the `/ws` upgrade enforces an `Origin` allowlist (`src/server/realtime/socket.ts:29`).
- **IDOR / broken object-level auth** — conversation and message operations check membership, ownership and friendship server-side; access to someone else's resource returns "not found."
- **Path traversal / dotfile access** — static serving resolves inside the web root (`resolveInside`); `/.env` and `../` attempts are refused.
- **Clickjacking** — `frame-ancestors 'none'` + `X-Frame-Options: DENY`.
- **XML attacks via SVG upload (XXE/SSRF/XInclude/billion-laughs)** — SVG is rejected (`415`) before any parser reaches the network; a billion-laughs payload is rejected in milliseconds; zero outbound requests observed.
- **EXIF/GPS leakage & polyglots** — uploaded images are re-decoded and re-encoded, stripping metadata.
- **Password storage & login timing** — scrypt with per-hash random salt, `timingSafeEqual` comparison, and a dummy-verify for unknown usernames so login time doesn't reveal account existence (`src/server/lib/passwords.ts`).
- **Token storage** — only the SHA-256 of the session token is stored; the cookie is `HttpOnly`.
- **Test suite** — the project's own 60 tests pass on the audited copy.

---

## Priority for a fix pass

1. **#1 ReDoS** and **#2 asymmetric DoS** — these are the real "take the service down" bugs and are cheap to mitigate.
2. **#3 NFKC bypass**, **#4 rate-limit keying**, **#5 data remanence**, **#6 read-receipt integrity**, **#7 avatar exposure**, **#8 impersonation** — correctness/trust issues users would notice.
3. The Low findings — hardening that's quick to land (secure_delete, file perms, lockfile, logging, invisible-char filtering, session rotation, orphan sweep, generic not-found).

*All findings were observed on a copy of the shipped code; the original project files were not modified (verified by checksum).*