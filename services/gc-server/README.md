# gc-server

The GraphiCAD backend server. It covers:

- authentication, organizations, teams, two-step verification (TOTP) and outgoing webhooks
- projects and documents with access control
- Git-style version control: branches, history, versions, diff, merge, design reviews
- release management: revisioned parts with an approval workflow
- comments, notifications (in-app and optional email) and the audit log
- real-time collaboration over WebSockets
- BYOK AI chat proxy, saved encrypted provider keys and hosted MCP (`/api/mcp`)

It runs as one binary with an embedded SQLite database and needs no external services (SMTP is optional). Custom deployments can attach additional routes, migrations and policies through the [`CloudPlugin`](src/plugin.rs) trait (`gc_server::start_with_plugin`).

TypeScript types for every payload below are in [`packages/protocol/src/index.ts`](../../packages/protocol/src/index.ts) (`@graphicad/protocol`). In this document, names in `Code` refer to those types.

## Running

```sh
cargo run -p gc-server -- --help
cargo run -p gc-server -- --bind 127.0.0.1:8080 --db graphicad.db \
    --static-dir apps/web/dist --allowed-origins http://localhost:5173
```

| Flag | Env | Default | Meaning |
|---|---|---|---|
| `--bind` | `GC_BIND` | `127.0.0.1:8080` | listen address |
| `--db` | `GC_DB` | `graphicad.db` | SQLite file (created if missing) |
| `--static-dir` | `GC_STATIC_DIR` | none | serve the built web app, with SPA fallback to `index.html` |
| `--allowed-origins` | `GC_ALLOWED_ORIGINS` | none | comma-separated CORS origins (with credentials); also the allowed origins for cookie-authenticated WebSockets |
| `--secure-cookies` | `GC_SECURE_COOKIES` | off | add `Secure` to the session cookie |
| `--trust-proxy` | `GC_TRUST_PROXY` | off | take the client IP for rate limits and the audit log from `X-Forwarded-For`, set by a reverse proxy. Only believed on connections from `GC_TRUSTED_PROXIES`, and read from the right: entries a client wrote itself are ignored, and a client that reaches the server's port directly, around the proxy, is keyed by its own address |
| `--trusted-proxies` | `GC_TRUSTED_PROXIES` | loopback and private networks | the proxies whose `X-Forwarded-For` is believed: addresses or CIDR ranges, comma-separated. Narrow it to your proxy (`127.0.0.1` for Caddy on the same host); add a CDN's ranges if one sits in front. A bad entry stops the server at start |
| `--webhook-allow-private` | `GC_WEBHOOK_ALLOW_PRIVATE` | off | let outgoing webhooks reach loopback, private, link-local and other reserved addresses (development and tests only: it turns the SSRF guard off; logged as a warning at startup) |
| `--session-ttl-days` | `GC_SESSION_TTL_DAYS` | 30 | login session lifetime |
| `--snapshot-every` | `GC_SNAPSHOT_EVERY` | 200 | ops between persisted branch snapshots |
| `--session-idle-secs` | `GC_SESSION_IDLE_SECS` | 60 | how long an in-memory branch session lives with no clients |
| `--public-url` | `GC_PUBLIC_URL` | from the `Host` header | public base URL, e.g. `https://cad.example.com`; used for password-reset links and CORS origin checks. Set it behind a reverse proxy. |
| `--data-dir` | `GC_DATA_DIR` | the database's directory | where the generated secret key file lives |
| `--state-store` | `GC_STATE_STORE` | `sqlite` | where rate limits and shared state live: `sqlite` (in the database) or `memory` (this process only; one node). |
| `--peer-poll-ms` | `GC_PEER_POLL_MS` | `500` | how often an open branch session, and the document-notice relay, look for changes other nodes on the same database wrote. `0` turns it off (one node). |
| `--secret-key` | `GC_SECRET_KEY` | generated | key material for encrypting secrets at rest (TOTP secrets, webhook secrets, derived BYOK vault key). Any string; an AES-256 key is derived from it. If unset, a random key is generated once into `<data dir>/gc-secret.key` (mode 0600) with a warning. **Back it up**: without it, stored secrets (and saved AI keys, unless `GC_AI_MASTER_KEY` is set) cannot be decrypted. |
| `--ai-master-key` | `GC_AI_MASTER_KEY` | derived | master key for the AI provider keys users save (BYOK): 32 bytes, base64 (`openssl rand -base64 32`). Unset: HKDF-SHA256 from the secret key under its own label. Malformed: the server refuses to start. Lost: every saved key is unreadable and users must enter them again |
| `--ai-master-key-previous` | `GC_AI_MASTER_KEY_PREVIOUS` | unset | rotation: the old master key (base64), or `derived`. At startup every saved key sealed with it is re-sealed with the current key; remove it afterwards |
| `--smtp-url` | `GC_SMTP_URL` | none | SMTP server, e.g. `smtps://user:pass@smtp.example.com` or `smtp://localhost:25` (`?tls=required` for STARTTLS). With neither this nor `GC_RESEND_API_KEY`: no email; reset links are logged at INFO, and invitations are shared by their sign-up link. With either: password resets, @mentions and organisation invitations are emailed. The startup log says which (`outgoing email`). |
| `--resend-api-key` | `GC_RESEND_API_KEY` | none | Resend API key (`re_…`): email through Resend's HTTP API instead of SMTP. The sender's domain must be verified in Resend. Not together with `GC_SMTP_URL`. Delivery errors (an unverified domain, a revoked key) are logged as `mail delivery failed` with Resend's reason |
| `--mail-from` | `GC_MAIL_FROM` | none | sender, e.g. `Thrivima <noreply@example.com>` (required with `GC_SMTP_URL` or `GC_RESEND_API_KEY`) |
| `--smtp-from` | `GC_SMTP_FROM` | none | the older name of `GC_MAIL_FROM`, read when that is unset |
| `--login-max-attempts` | `GC_LOGIN_MAX_ATTEMPTS` | 10 | login attempts per client IP + email per window |
| `--login-window-secs` | `GC_LOGIN_WINDOW_SECS` | 900 | rate-limit window (tokens refill evenly over it) |
| `--trash-retention-days` | `GC_TRASH_RETENTION_DAYS` | none | purge documents trashed longer than this, hourly. Unset: never automatically. |
| `--max-upload-mb` | `GC_MAX_UPLOAD_MB` | 200 | largest file `POST /documents/{id}/blobs` accepts (413 `too_large` above it) |
| `--disable-mcp` | `GC_DISABLE_MCP` | off | turn off the hosted MCP endpoint `/api/mcp` (404; `/api/health` says `mcp: false`) |
| `--ai-allow-private-hosts` | `GC_AI_ALLOW_PRIVATE_HOSTS` | off | let the Assistant's chat proxy (`POST /api/ai/chat`, saved-key tests) reach localhost and private-network hosts, for a model on your LAN (Ollama, vLLM). Off, a host that is or resolves to a loopback, private, CGNAT or unique-local address, or an internal name (`localhost`, `*.internal`, `*.local`, a single label), is refused, and each connection is pinned to the addresses that were checked. Cloud metadata and link-local addresses are refused either way. Leave it off on any server that people outside your network can sign up to |
| `--mcp-node` | `GC_MCP_NODE` | `node` | Node.js 20.10+ that runs the MCP sidecar |
| `--mcp-script` | `GC_MCP_SCRIPT` | found | the sidecar script, `graphicad-mcp.mjs` from `@graphicad/mcp`. Default: `mcp/graphicad-mcp.mjs` beside the binary, else `packages/mcp/dist/graphicad-mcp.mjs` or `packages/mcp/bin/graphicad-mcp.mjs` under the working directory |
| `--mcp-upstream` | `GC_MCP_UPSTREAM` | none | proxy to an MCP sidecar that already runs (`graphicad-mcp --http`) instead of starting one |
| `--mcp-key` | `GC_MCP_KEY` | random | the shared secret for `--mcp-upstream` (its `GC_MCP_KEY`) |
| `--allow-stale-wasm` | `GC_ALLOW_STALE_WASM` | off | start even if the MCP sidecar's `packages/wasm/pkg` is older than the checkout or has no `build-info.json` (it warns). By default gc-server refuses to start, with the commit the WASM was built from, HEAD, and `node tools/build-wasm.mjs`; checked only when this server starts the sidecar |
| `--mcp-rate-per-min` | `GC_MCP_RATE_PER_MIN` | 600 | `/api/mcp` requests per user per minute (429 with `Retry-After` beyond) |
| `--regen-cache` | `GC_REGEN_CACHE` | `on` | incremental Component regeneration: the state after every feature and each body's output are kept per geometry worker, so an edit rebuilds only the features after it (see `regenerate`). `off` is the kill switch: every request rebuilds every feature (`timings.cache: "off"`). |
| `--regen-cache-mb` | `GC_REGEN_CACHE_MB` | 2048 | memory for kept regeneration states (½, split over the geometry workers: `GC_GEOMETRY_JOBS`, default the cores, 2 to 8) and body output (½, shared by all workers so one large model can use it; plus a quarter more for output summaries: body hashes and face frames, which outlive the meshes so unchanged parts of a model too big to keep whole are never re-meshed). An estimate; least recently used documents go first, and states unused for 15 minutes are dropped. |
| `--import-cache-dir` | `GC_IMPORT_CACHE_DIR` | `<data dir>/import-cache` | parsed STEP and IGES imports (each part's BRep, with display meshes once made), one file per blob, so the first open after a restart reads them back in seconds instead of parsing the file again (minutes for a large assembly). Safe to delete; put it on persistent storage. A directory that cannot be created turns the cache off with a warning. |
| `--import-cache-mb` | `GC_IMPORT_CACHE_MB` | 8192 | disk for the import cache; the least recently opened files are removed first. `0` turns it off. |
| `--regen-idle-min` | `GC_REGEN_IDLE_MIN` | 120 | minutes an unused Part Studio's kept regeneration states stay in memory (they make an edit rebuild only what changed). `0` keeps them until the memory budget needs the room. |
| `--regen-disk-cache-dir` | `GC_REGEN_DISK_CACHE_DIR` | `regen-cache` in the data directory | where finished Part Studio results are kept, so an unchanged Part Studio opens without regenerating after a restart or an idle expiry (`timings.cache` is then `disk`). Emptied by a new server build. |
| `--regen-disk-cache-mb` | `GC_REGEN_DISK_CACHE_MB` | 4096 | disk for those results; the least recently opened are removed first. `0` turns it off. |

Logging uses `RUST_LOG`, for example `RUST_LOG=gc_server=debug`.

Outbound TLS (SMTP, webhooks, AI proxy) uses rustls with the `ring` provider and the system's root certificates (webpki roots for SMTP).

For local development, run the Vite dev server on :5173 and proxy `/api` (including WebSockets) to :8080. Or pass `--allowed-origins http://localhost:5173`.

## Conventions

- **Format.** All bodies are JSON (`Content-Type: application/json`). Timestamps are **milliseconds since the Unix epoch**.
- **Errors** return `{"error": {"code", "message", "details"?}}` (`ApiErrorBody`) with these statuses:

  | Status | Code | Meaning |
  |---|---|---|
  | 400 | `bad_request` | invalid input |
  | 401 | `unauthorized` | not logged in |
  | 401 | `invalid_credentials` | bad email or password |
  | 403 | `forbidden` | authenticated but not allowed |
  | 404 | `not_found` | missing, or no access |
  | 409 | `conflict` | e.g. duplicate name, or merge conflicts (`details`) |
  | 429 | `rate_limited` | too many login or reset attempts; see the `Retry-After` header (seconds) |
  | 500 | `internal` | server error |
  | 502 | `upstream_error` | an upstream AI provider failed or answered unexpectedly |

  SCIM endpoints (`/scim/v2/*`) use SCIM error bodies instead; see [SCIM 2.0 provisioning](#scim-20-provisioning).

- **No probing.** A document or project you cannot access returns **404**, never 403, so ids cannot be probed.
- **Authentication**, in order of precedence:
  1. `Authorization: Bearer <token>`: a session token or a personal API token (`gcp_…`)
  2. the `gc_session` cookie (HttpOnly, `SameSite=Lax`), set by register and login
  3. on the WebSocket only: `?token=<token>`, or `?share=<share-link token>` for read-only anonymous access
- **Roles.**
  - Document and project roles are `owner > editor > commenter > viewer`.
  - Org roles are `owner > admin > member > guest`.
  - Your effective role on a document is the maximum of:
    - direct ACL entries for you
    - ACL entries for teams you belong to, including the ancestors of your teams
    - project-level entries
    - your org role: an org admin is editor on everything, an org owner is owner on everything
- **Branch paths.** A `{b}` in a path is a branch **name or id**. URL-encode `/` in branch names, for example `feature%2Fx`.

## REST endpoints

All endpoints are under `/api`. "Auth" is the minimum requirement for each endpoint.

### Health

| Method & path | Auth | Request | Response |
|---|---|---|---|
| `GET /health` | none | | `Health` |
| `PUT /documents/{id}/public` | owner or org admin | `{public: bool}` | publishes the document read-only to anyone (table `public_documents`) or withdraws it |
| `GET /public/documents/{id}` | none | | `{id, name, seq, doc}`: a published document's main-branch head; 404 when it is not published |
| `POST /public/documents/{id}/regenerate` | none | `{tab_id, configuration?}` | a tab's geometry, as `regenerate` gives it, for the stored document (its imports resolve) in the main branch's cache slot. 120 per client IP per minute, 3 at once |

### Account

| Method & path | Auth | Request | Response |
|---|---|---|---|
| `POST /auth/register` | none | `RegisterRequest` | 201 `AuthResponse` + cookie. The first user ever becomes owner of "Default organization". Pending invites for the email are applied. 429 after 20 from one address (an IPv6 /64 is one) in 15 minutes (`CloudPlugin::signups_per_ip`). |
| `POST /auth/login` | none | `LoginRequest` | `AuthResponse` + cookie, or `MfaRequiredResponse` (no cookie) when a second step follows: see [Two-step verification](#two-step-verification-totp). 404 `no_account` when no account uses the email (at most `GC_LOGIN_MAX_ATTEMPTS` such answers per client IP in the window, shared with password reset; then 429), 401 `wrong_password` for a wrong password. 429 `rate_limited` after `GC_LOGIN_MAX_ATTEMPTS` attempts per client IP + email in the window (a successful login clears the counter). |
| `POST /auth/password-reset` | none | `PasswordResetRequest` | 204 when a link was made: a single-use token valid 1 hour, `{public url}/reset-password?token=gcr_…` sent by email (without email settings, logged at INFO). 400 for a malformed address; 404 `no_account` when no account uses the email (counted per client IP with sign-in's, then 429). 429 when rate limited per IP + email. |
| `POST /auth/password-reset/confirm` | none | `PasswordResetConfirmRequest` | 204: sets the password, invalidates all reset tokens and **all sessions** of the user. 400 for an invalid, used or expired token, or a password under 8 characters. |
| `POST /auth/login/2fa` | none | `LoginTwoFactorRequest` (`pending_token`, `code`: 6 digits or a recovery code) | `AuthResponse` + cookie (`recovery_codes_left` when a recovery code was spent; the account is emailed). 401 `invalid_code` (the pending sign-in stays), 401 `sign_in_expired` after 5 wrong codes, 10 minutes, or once used; 400 when the sign-in must enroll first; 429 after 10 wrong codes per account in 15 minutes |
| `POST /auth/login/2fa/enroll` | none | `{pending_token}` | `TotpEnrollment` for a sign-in whose `step` is `enroll` (an org requires two-step verification) |
| `POST /auth/login/2fa/enroll/confirm` | none | `LoginTwoFactorRequest` | `AuthResponse` + cookie, with `recovery_codes` (shown once). 401 `invalid_code` / `sign_in_expired` as above |
| `GET /auth/2fa` | user | | `TwoFactorStatus` |
| `POST /auth/2fa/enroll` | session | `{password}` | `TotpEnrollment`: a new secret, pending until confirmed (with two-step verification on, this moves it to a new app; the old one works until then). 401 `wrong_password`; 403 for an API token or an SSO-only account |
| `POST /auth/2fa/confirm` | session | `{code}` | `{recovery_codes}`: turns it on (audited `2fa.enable`, or `2fa.replace`), emails the account. 401 `invalid_code`; 409 with nothing pending |
| `POST /auth/2fa/disable` | session | `{password, code}` | 204: removes the secret and recovery codes (`2fa.disable`, emailed). 403 while an org the user belongs to requires it; 409 when off |
| `POST /auth/2fa/recovery-codes` | session | `{password, code}` | `{recovery_codes}`: 10 new codes replace the old ones (`2fa.recovery_codes`, emailed) |
| `POST /auth/logout` | user | | 204, clears the cookie and deletes the session token |
| `GET /auth/me` | user | | `MeResponse` |
| `GET /auth/tokens` | user | | `TokenInfo[]` (personal API tokens) |
| `POST /auth/tokens` | user | `CreateTokenRequest` | 201 `CreateTokenResponse` (`secret` is shown once) |
| `DELETE /auth/tokens/{id}` | user | | 204 |
| `GET /users?q=&limit=` | user | | `User[]`: people sharing an org with you, for sharing and @mentions |
| `GET /me/lessons` | user | | `{[lesson id]: LessonProgress}`: your progress through Learn's lessons |
| `PUT /me/lessons/{id}` | user | `RecordLessonRequest` | `LessonProgress`. Records a run that ticked `done` of `total` steps (0–1000). The server keeps the best run and the first completion, the same rule as the browser's own record, so progress kept offline can be uploaded as is. Ids are 1–100 of `A-Z a-z 0-9 - _ .`; at most 500 lessons per account. |

### Organizations and teams

| Method & path | Auth | Request | Response |
|---|---|---|---|
| `GET /orgs` | user | | `Org[]` (with your `role`) |
| `POST /orgs` | user | `{name}` | 201 `Org` (you become its owner) |
| `GET /orgs/{org}` | member | | `Org` |
| `PATCH /orgs/{org}` | admin | `{name}` | `Org` |
| `GET /orgs/{org}/members` | member | | `Member[]`. Owners and admins also get `last_active_at`: the member's last authenticated request (any session or API token, refreshed at most once a minute), or null if not seen since the server began recording it. |
| `PATCH /orgs/{org}/members/{user}` | admin | `{role: OrgRole}` | 204. Only owners grant or revoke `owner`. The last owner cannot be demoted. |
| `DELETE /orgs/{org}/members/{user}` | admin, or yourself | | 204 |
| `POST /orgs/{org}/invites` | admin | `InviteRequest` | 201 `InviteResponse`. An existing user is added immediately; otherwise the invite stays pending until registration. With SMTP configured, a pending invitation is emailed (`emailed: true`, `invite.sent_at`). |
| `GET /orgs/{org}/invites` | admin | | `Invite[]` (pending), each with its `signup_url` |
| `POST /orgs/{org}/invites/{id}/resend` | admin | | `ResendInviteResponse`. With SMTP, emails the invitation again (`emailed: true`; 429 after 3 resends of one invitation in 10 minutes). Without SMTP nothing is sent (`emailed: false`): share `invite.signup_url`. 404 once accepted or revoked. Audited (`org.invite.resend`). |
| `DELETE /orgs/{org}/invites/{id}` | admin | | 204 |
| `GET /orgs/{org}/teams` | member | | `Team[]` |
| `POST /orgs/{org}/teams` | admin | `CreateTeamRequest` | 201 `Team` |
| `GET /teams/{team}` | member | | `Team` |
| `PATCH /teams/{team}` | admin | `UpdateTeamRequest` | `Team` (400 on a cycle) |
| `DELETE /teams/{team}` | admin | | 204 (also removes the team's ACL entries) |
| `GET /teams/{team}/members` | member | | `UserRef[]` |
| `POST /teams/{team}/members` | admin | `{user_id}` | 204. The user must be an org member. |
| `DELETE /teams/{team}/members/{user}` | admin | | 204 |
| `GET /orgs/{org}/audit?action=&actor_id=&target_id=&since=&until=&before=&limit=&format=json\|csv` | admin | | `AuditEntry[]`, newest first, or a CSV download. Includes org-less events (logins) by org members. `since` (inclusive) and `until` (exclusive) filter by time. To page, pass `before=<id of the last entry>`: ids are unique, while several entries can share a millisecond, so paging with `until` could skip some. |
| `GET /orgs/{org}/security` | admin | | `OrgSecurity`: `require_2fa`, and how many members have two-step verification |
| `PUT /orgs/{org}/security` | admin | `{require_2fa}` | `OrgSecurity`. Members without two-step verification set it up at their next password sign-in; existing sessions go on. Audited `org.require_2fa` |

### Two-step verification (TOTP)

Accounts that sign in with a password can add a second step: a 6-digit code from an authenticator app (RFC 6238: HMAC-SHA1, 30-second steps, one step of drift either way; a code is accepted once).

1. `POST /auth/2fa/enroll {password}` returns `secret` (base32) and `otpauth_uri`; the web app draws the URI as a QR code in the browser.
2. `POST /auth/2fa/confirm {code}` turns it on and returns 10 recovery codes (`xxxxx-xxxxx`, each signs in once; case, spaces and dashes are ignored).
3. From then on `POST /auth/login` answers `{"mfa_required": true, "step": "totp", "pending_token": "gcm_…", "expires_at": …}` instead of a session. Send the token and a code (or a recovery code) to `POST /auth/login/2fa` within 10 minutes.

If any org the user belongs to sets `require_2fa`, a password sign-in without two-step verification answers `step: "enroll"` with `required_by` (the org's name): `POST /auth/login/2fa/enroll` gives the secret and `/auth/login/2fa/enroll/confirm` turns it on and signs in, returning the recovery codes. While required, it cannot be turned off (moving it to a new phone with `/auth/2fa/enroll` still works).

- API tokens are unaffected; managing two-step verification needs a browser session, not an API token.
- Secrets are sealed with the server key (`GC_SECRET_KEY`, AES-256-GCM, bound to the user); recovery codes are stored as BLAKE3 hashes keyed by the server key. Changing `GC_SECRET_KEY` makes both unreadable: everyone with two-step verification would need a reset.
- Wrong codes: 5 per pending sign-in, then sign in again; 10 per account per 15 minutes across sign-ins (429). Password re-checks share `GC_LOGIN_MAX_ATTEMPTS`.
- Every change is audited and emailed to the account (enable, move to a new app, disable, new recovery codes, a recovery-code sign-in).

### Outgoing webhooks

Org admins register HTTPS endpoints that receive a `POST` with a JSON body when something happens in the org's documents.

| Method & path | Auth | Request | Response |
|---|---|---|---|
| `GET /webhooks/events` | none | | `{events: WebhookEvent[]}` |
| `GET /orgs/{org}/webhooks` | admin | | `Webhook[]` (never the secret), each with `last_delivery` |
| `POST /orgs/{org}/webhooks` | admin | `CreateWebhookRequest` (`url`, `events`, `description?`) | 201 `{webhook, secret}`: the secret (`whsec_…`) is shown once. 400 for an unknown event, a URL that is not `http(s)://`, has credentials, does not resolve, or resolves to a private address (see below); 409 past 20 webhooks |
| `GET /orgs/{org}/webhooks/{id}` | admin | | `Webhook` |
| `PATCH /orgs/{org}/webhooks/{id}` | admin | `UpdateWebhookRequest` (`url?`, `events?`, `description?`, `active?`) | `Webhook`. A turned-off webhook gets no new deliveries, and pending ones fail at their next attempt |
| `DELETE /orgs/{org}/webhooks/{id}` | admin | | 204 (with its delivery log) |
| `POST /orgs/{org}/webhooks/{id}/rotate-secret` | admin | | `{webhook, secret}`: the old secret keeps signing for 24 hours (`previous_secret_expires_at`) |
| `POST /orgs/{org}/webhooks/{id}/ping` | admin | | 202 `{delivery_id}`: queues a `ping` event |
| `GET /orgs/{org}/webhooks/{id}/deliveries?limit=` | admin | | `WebhookDelivery[]`, newest first (default 50, at most 200; kept 30 days) |
| `GET /orgs/{org}/webhooks/{id}/deliveries/{d}` | admin | | `WebhookDelivery` with its `payload` |
| `POST /orgs/{org}/webhooks/{id}/deliveries/{d}/redeliver` | admin | | 202 `{delivery_id}`: the same payload (same event `id`) as a new delivery |

Events (`data` always has `document: {id, name}` and `actor: {id, name}`):

| Event | When | `data` |
|---|---|---|
| `document.version_created` | a version is saved | `version` (`Version`) |
| `release.state_changed` | a release is created (`pending`), fully approved (`approved`, or `released` with auto-release), rejected, released or made obsolete | `release`, `previous_state` (null on creation), `state` |
| `comment.created` | a comment or reply is posted | `comment` |
| `review.state_changed` | a design review is opened, merged, closed or reopened | `review`, `previous_status` (null when opened), `status` |
| `ping` | `POST …/ping` | `webhook_id`, `message` (no `document` or `actor`) |

The body is `{"id": "<event id>", "type": "<event>", "created_at": <ms>, "org_id": "…", "data": {…}}`. Headers:

- `X-Thrivima-Event`: the event type; `X-Thrivima-Delivery`: this delivery's id (a redelivery has a new one, the body's `id` stays).
- `X-Thrivima-Signature: t=<unix seconds>,v1=<hex>`: HMAC-SHA256, keyed with the secret's UTF-8 bytes, of `"<t>.<raw body>"`. During a rotation there are two `v1=` values (new and old secret); accept the request if any matches. Check `t` is recent (for example within 5 minutes) to refuse replays.

```python
import hmac, hashlib, time
def verify(header: str, body: bytes, secret: str, tolerance=300) -> bool:
    parts = [p.split("=", 1) for p in header.split(",")]
    t = next((v for k, v in parts if k == "t"), None)
    if t is None or abs(time.time() - int(t)) > tolerance:
        return False
    want = hmac.new(secret.encode(), f"{t}.".encode() + body, hashlib.sha256).hexdigest()
    return any(hmac.compare_digest(want, v) for k, v in parts if k == "v1")
```

Delivery: any 2xx is success; anything else (including redirects, which are not followed, and timeouts after 15 s) is retried after 30 s, 2 min, 10 min, 30 min, 2 h, 6 h and 12 h, then marked `failed` (8 attempts, about a day). The queue lives in the database, so deliveries survive restarts and any node of a cluster may send them (each claim is leased for 60 s). The log keeps the status code, the first KiB of the answer, the error and the duration of the latest attempt.

SSRF guard: a URL must resolve only to public addresses. Loopback, private (RFC 1918, IPv6 ULA), link-local (including cloud metadata at 169.254.169.254), carrier-grade NAT, multicast, documentation, benchmarking and reserved ranges are refused, also as IPv4-mapped or NAT64 IPv6. The check runs when the webhook is saved and again before each attempt, and the connection goes to the address just checked (no second DNS lookup), without proxies. `GC_WEBHOOK_ALLOW_PRIVATE=1` lifts it for development.

**Invitations.** The sign-up link `{public url}/?signup=<email>` opens the web app's "Create your account" with the address filled in. It carries no secret: an invitation applies to whoever registers with the invited address, and is accepted at registration.

### Projects

| Method & path | Auth | Request | Response |
|---|---|---|---|
| `GET /projects?org_id=` | user | | `Project[]` that you can see |
| `POST /projects` | org member (not guest) | `CreateProjectRequest` | 201 `Project` (you get an owner ACL entry) |
| `GET /projects/{p}` | any access | | `Project` |
| `PATCH /projects/{p}` | project editor | `{name?, description?}` | `Project` |
| `DELETE /projects/{p}` | project owner or org admin | | 204. 409 if it still has documents. |
| `GET /projects/{p}/permissions` | any access | | `AclEntry[]` |
| `PUT /projects/{p}/permissions` | project owner or org admin | `PermissionRequest` | `AclEntry[]` (upsert; notifies the user with `share`) |
| `DELETE /projects/{p}/permissions/{user\|team}/{id}` | project owner or org admin | | 204 |

### Documents

| Method & path | Auth | Request | Response |
|---|---|---|---|
| `GET /documents?q=&project_id=&starred=&trashed=&limit=&offset=` | user | | `DocInfo[]`: accessible documents, newest `updated_at` first. `q` matches name and description. |
| `GET /documents/recent?limit=` | user | | `DocInfo[]` ordered by your last visit |
| `POST /documents` | project editor | `CreateDocumentRequest` | 201 `DocDetail`. Creates branch `main`. Templates: `part_studio` (the default: Component 1), `part_studio_scad` (Component 1 + main.scad), `scad`, `blank` (no tabs); `default` is the older name of `part_studio_scad`. `tab` (optional, a whole `Tab`) is one more tab the document starts with, as initial state and not as an op, so undo does not take it away; it is checked like `create_tab`, and the answer then has `tab`: its id. |
| `GET /documents/{id}` | viewer | | `DocDetail` (records a visit; works for trashed documents) |
| `PATCH /documents/{id}` | editor | `UpdateDocumentRequest` | `DocDetail` (rename, description, folder) |
| `DELETE /documents/{id}` | owner | | 204. Moves the document to the trash (soft delete). |
| `POST /documents/{id}/restore` | owner | | `DocDetail` |
| `GET /documents/{id}/used-by` | viewer | | `UsedByResponse` `{used_by: UsedByRow[], hidden}`: the documents that read this one ("where used"), through linked assembly instances (`kind: "instance"`), linked subassemblies (`"subassembly"`) or unsuppressed Derived features (`"derived"`), on any live branch. One row per document, consuming tab, source tab, kind and `version` (a version id, `branch:<name>`, or `""` for the main branch). Rows only for documents the caller can read; `hidden` counts the other consuming documents, never naming them. Documents in the trash never appear. Works for a trashed document. The index (`document_links`) is rewritten from the branch head when a branch is created (new, duplicated, copied or imported documents; branches from a version) and after an edit that changes a branch's links; branches that predate it are indexed once in the background after startup. |
| `POST /documents/{id}/move` | owner, plus editor on the target project | `MoveDocumentRequest` | `DocDetail` |
| `POST /documents/{id}/duplicate` | editor, or `can_export` | `DuplicateDocumentRequest` | 201 `DocDetail`. Copies the branch head, not its history. |
| `GET /documents/{id}/archive?branch=` | viewer with `can_export` | | A ZIP (`application/zip`, streamed): the whole parametric document, history included. `manifest.json` (`format: "thrivima-document-archive"`, `schema_version` 1, `created_at`, `producer.commit`, `files`: sha256 and bytes of every other file, `counts`, `blobs`: each file's sha256, server id, name, mime, size), `document.json` (name, description, folder, units, variables, project and org, branch, tab map, versions, and `initial`: the branch at seq 0), `ops.ndjson` (every record in seq order: `{seq, kind, undo_of?, payload, author: {id, name}, time_ms, summary}`), `blobs/<sha256>` (the uploads the ops or the initial state name). Default branch unless `branch` is given. Audited as `export` (`format: "archive"`), or `export.denied`. |
| `POST /documents/import-archive?project_id=&name=` | project editor | the ZIP as the raw body, or a `multipart/form-data` file part (limit 4 × `GC_MAX_UPLOAD_MB`) | 201 `ArchiveImport` `{document_id, name, branch: "main", head_seq, tabs, ops, blobs, versions, verified: true, source}`. A new document: every file's sha256 is checked against the manifest (and each blob's server id against its bytes), every op is replayed in order through `gc_core::apply` in one transaction with the document (a bad archive leaves nothing), versions are recreated at their seqs, and the archived document id is rewritten to the new one. Record kinds and `undo_of` are kept, so undo/redo work on the imported history; authors become the importer (the archive keeps the originals). 400 names the problem: another `schema_version` (naming both), a damaged file, a gap in seq, an op that does not apply. Audited as `document.import_archive`. |
| `PUT /documents/{id}/star` | viewer | | 204 |
| `DELETE /documents/{id}/star` | viewer | | 204 |
| `GET /documents/{id}/permissions` | viewer | | `DocumentPermissions` |
| `PUT /documents/{id}/permissions` | owner | `PermissionRequest` | `AclEntry[]` (upsert; notifies the user with `share`; audited) |
| `DELETE /documents/{id}/permissions/{user\|team}/{id}` | owner | | 204. The last owner entry cannot be removed. |
| `POST /documents/{id}/share-links` | owner | `{can_export?: bool}` | 201 `ShareLink` (with `token`) |
| `GET /documents/{id}/share-links` | owner | | `ShareLink[]`, each with its `token` so the owner can copy the link again (absent on links made before tokens were kept, which can only be revoked) |
| `DELETE /documents/{id}/share-links/{link}` | owner | | 204 (revokes the link) |
| `GET /share/{token}` | none | | `SharedDocument`: the default branch head, read-only. The web app shows it at `#/share/<token>` |
| `POST /share/{token}/regenerate` | none | `{tab_id, configuration?}` | as `POST /public/documents/{id}/regenerate`, through the link: rate limited per client IP |
| `POST /share/{token}/copy` | session | `{project_id, name?}` | 201 `DocDetail`: a copy of the default branch head (no history; imported files included) in one of the caller's projects (project editor role), named `Copy of <name>` by default. The caller owns it. Anyone signed in who has the link may copy, if the link was made with `can_export` (403 otherwise; `GET /share/{token}` says which, so ask before sending someone to sign up); audited as `document.duplicate` with `share_link` |
| `POST /documents/{id}/export-audit` | viewer | `ExportAuditRequest` | `ExportAuditResponse`, or 403 without `can_export`. Call this before every export. Both outcomes are audited (`export` / `export.denied`). |
| `POST /admin/purge-trash?days=30&org_id=` | org owner | | `PurgeTrashResponse`. Permanently deletes documents trashed more than `days` days ago (`0` = everything in the trash) in `org_id`, or in every org you own. Each deletion is audited (`document.purge`). `GC_TRASH_RETENTION_DAYS` runs the same purge hourly for all orgs. |

"Owner" in these tables also includes org admins and org owners (except `purge-trash`, which needs the org owner role).

### Uploaded files (CAD import)

Files a document imports (STEP, IGES) are stored in the database once per content hash (blake3 hex) and listed per document. They never change, so branches, versions and merges carry only the hash, inside the `blob` parameter of an `import` feature. A duplicated document lists the same files; purging a document drops its list and any bytes no other document lists. A document can only use the files it lists: an `import` feature naming another document's hash regenerates to the error "… is not stored on this server any more".

| Method & path | Auth | Request | Response |
|---|---|---|---|
| `POST /documents/{id}/blobs` | editor | the raw file as the body; `X-Filename: <name>` (percent-encoded UTF-8 allowed) | 201 `BlobUploaded` `{hash, size, name, mime}`; 200 with the existing entry when the document already has these bytes (idempotent, keeps the first name). 413 `too_large` above `--max-upload-mb`. The first upload is audited (`document.upload`). |
| `GET /documents/{id}/blobs` | viewer | | `BlobInfo[]` |
| `GET /documents/{id}/blobs/{hash}` | viewer | | the original bytes (`model/step`, `model/iges`, the image, PDF, CSV/XLSX or `text/plain` type by extension, else `application/octet-stream`; `Content-Disposition: attachment`, `X-Content-Type-Options: nosniff`) |
| `GET /documents/{id}/attachments/{hash}?id=a1` | viewer | | R7-G `AttachmentDigest`: "what the assistant sees" of a file in the store (PDF, PNG/JPEG/WebP/GIF, CSV/TSV/XLSX, text and Markdown, STEP/IGES, STL): `kind`, `tokens` `{native, text}` estimates, `warnings`, `model_text`, and per kind `image`/`original` sizes, `pdf` (pages, text_chars, figures), `sheets` (name, rows, cols, header, sample rows), `text`, `cad` (parts with sizes and volumes, tree), `mesh`. Read on the server under limits (32 MB, 100 text pages, 50 000 rows a sheet, 30 s; 60 s for CAD), cached by hash; links are never fetched. |
| `POST /documents/{id}/attachments/{hash}/read` | viewer | `{id?, sheet?, start_row?, row_count? (≤ 500), pages? ("3-7"), offset?}` | more of the file: rows as tab-separated text, a PDF's page text, or text from a character offset (the `read_attachment` tool) |
| `POST /documents/{id}/blobs/{hash}/render` | viewer | `{rect?: [x, y, w, h] source px, flip_h?, flip_v?, edge? (long edge, default 1568), format?: "png" \| "gray"}` | `{media_type, data (base64), width, height, rect, source}`: a crop of an image for `view_canvas` and `trace_canvas` |
| `POST /documents/{id}/blobs/{hash}/dxf` | viewer (editor with `tab`) | `{plane?: "top" \| "front" \| "right" \| plane ref (default top), layers?: "per_layer" \| "single" (default per_layer when ≥ 2 layers hold geometry), units?: "mm" \| "in" \| … (overrides `$INSUNITS`), tab?, branch? (default main), geometry?: false}` | `DxfImport`: an ASCII DXF (R12–R2018, crate gc-dxf) read as sketch geometry: `file_name`, `dxf_version`, `unit`, `unit_source` (`file` \| `assumed`: no `$INSUNITS`, mm assumed and said in `warnings` \| `override`), `scale_to_mm`, `bbox` `{min, max, size}` mm, `counts` and `skipped` by DXF type, `layers[]` `{name, dxf_entities, entities, open_ends, geometry}` (gc-sketch JSON; ends within `join_tolerance_mm` share a point), `approximated` `{splines, max_deviation_mm}`, `default_layers`, `mode`, `plane`, `warnings`. With `tab` (a Component) also `plan` `{tab, branch, base_seq, mode, plane, op, sketches: [{id, name, layers, entities}], folder: {id, name} \| null}`: one `batch` op adding a sketch per layer (named `<file stem> · <layer>`, filed in a feature folder named after the file) or one sketch, to post to `…/ops` as is. 400 with the reason for DWG (names the version), binary DXF, block references (INSERT: explode and export again), no importable geometry, a malformed file, a bad `plane` or `units`. |
| `POST /documents/{id}/blobs/{hash}/analyze` | viewer | `AnalyzeRequest` `{heal?: bool, volumes?: bool}` (heal defaults to true) | `ImportAnalysis`: `format`, `unit` (as the file says; geometry is always mm), `products` (id, name, display_name, kind `part`/`assembly`, solids, shells, faces, face_count, bbox, volume, color, instances), `instances` (path, parent, product, name, transform), `leaves` (placed parts: path, product, world transform, color), `summary` (parts, instances: what an assembly import places, one per solid of each placed part; placements: placed parts in the file; assemblies, solids, shells, faces, bbox), `warnings`, `analyze_ms`. 400 with a plain message when the file is not STEP/IGES or has no geometry. Parsing also warms the cache the import feature's first regeneration uses. With `volumes: true` it answers `ImportVolumes` instead: `volumes` (mm³ by product id, closed solids only), `placed_mm3` (every placement summed), `volume_ms`; the analysis itself leaves `volume` null because measuring is the slow part. |

Transforms are row-major 4×4 in millimetres, child to parent (`instances`) or part to world (`leaves`). Instance paths are instance indices from the root joined with `/`; an `import` feature's `product` parameter takes a product id (that product in its own coordinates; a sub-assembly relative to its first placement) or a path (that placement in world coordinates).

### Version control

| Method & path | Auth | Request | Response |
|---|---|---|---|
| `GET /documents/{id}/branches` | viewer | | `Branch[]` (the default branch first) |
| `POST /documents/{id}/branches` | editor | `CreateBranchRequest` | 201 `Branch`. `from` is a `DocRef` (default `branch:main`). The fork point is recorded as the merge base. |
| `GET /documents/{id}/branches/{b}` | viewer | | `BranchHead` (in-memory head: `seq`, `content_hash`, `doc`) |
| `PATCH /documents/{id}/branches/{b}` | editor (rename); owner (`protected`) | `UpdateBranchRequest` | `Branch` |
| `DELETE /documents/{id}/branches/{b}` | owner | | 204. 409 for the default branch or a branch with open design reviews. Connected WebSocket clients get `{"t": "error", "error": "branch deleted"}`. The name becomes free; versions, reviews and merges that reference the branch keep working (the branch is hidden, its history kept). |
| `POST /documents/{id}/branches/{b}/ops` | editor | `PostOpRequest` | `Applied`. The same path as a WebSocket op, broadcast to clients with `client: 0`, `cseq: null`. An optional `label` names the edit in history instead of the generated summary (see [Summaries](#version-control)). |
| `POST /documents/{id}/branches/{b}/undo` | editor | `StepRequest` `{count?}` or `{to_seq?}` (empty body: one step) | `StepResponse` `{undone, head_seq, ops: [{seq, kind, of, summary}]}`. Your own edits on this branch, newest first, each reverted by its stored inverse as a new `undo` record, exactly as Ctrl+Z over the WebSocket (the same per-user stack, depth 500). All or nothing: the inverses are tried on a copy first, and the steps run inside the branch session, so no other edit lands between them. `to_seq`: back to the state at that seq; 409 when it is ahead of the head, when another user wrote after it, or when a record after it reverts one before it. 400 when you have fewer edits to undo than `count`. Protected branches need the manage role, as for ops. |
| `POST /documents/{id}/branches/{b}/redo` | editor | `{count?}` | `StepResponse` with `redone`. Re-applies your most recent undos (a new edit clears them). |
| `GET /documents/{id}/branches/{b}/history?before=&limit=` | viewer | | `HistoryResponse`, newest first (limit default 50, max 500). An entry whose op edits collection entities (`set_entry`) also carries its `inverse`, so a client can word the change from the old and new values ("Moved Upper Arm"). |
| `GET /documents/{id}/branches/{b}/at/{seq}` | viewer | | `AtSeqResponse`: the micro-version after `seq` ops (404 beyond the head) |
| `POST /documents/{id}/branches/{b}/regenerate` | viewer | `{tab_id, rollback?, configuration?, at?, preview?, known_bodies?, mesh_quality?}` (`at`: a DocRef such as `version:<id>`, regenerating that point in history; used by visual diffs. `preview`: ops applied in order to a copy of that document before regenerating, for a feature dialog's live preview; they are never persisted or broadcast, and the first op that does not apply fails the request with 400 `preview op <i> is invalid: …`). Only Components rebuild: any other tab is 400 `` `<name>` is an Assembly tab: regenerate rebuilds Components only `` (or a Drawing, BOM, Manufacture or OpenSCAD tab). `known_bodies` (at most 4096 used): body hashes the client holds from its last result for this tab and configuration. `mesh_quality`: `draft` (coarse deflections, BRepMesh's triangles as they come), `standard` (default: the deflections the app has always used, then a quality pass that grades every curved face, i.e. not planes, cylinders or cones, to well-shaped triangles without moving the nodes on its edges), `fine` (about a third of standard's chord error, 0.08 rad, a stricter grading); anything else is 400. A `draft` request answers with a body's `standard` or `fine` output when the server already holds one: as `unchanged` when its hash is in `known_bodies`, else in full (its `mesh_stats.quality` says so); a draft is made only when no finer output is held, so it never costs more than standard | the geometry service's JSON: bodies (base64 meshes, named faces and edges), feature status, planes. The no-op backend returns `{"tab_id", "status": "not_configured", "bodies": []}`. Every body carries `hash` (16 lowercase hex): a content hash of the whole body object as sent (`id`, `name`, mesh, faces and their refs, edges, colour, mass, sheet, lod…); equal hashes mean byte-identical bodies. Every body except an unchanged import also carries `bbox` `{min, max}`: the B-rep's exact box (the mesh's vertices sit on chords, so a box taken from them reads short on round faces). Every body also carries `mesh_stats`: `{quality, linear_mm, angular_rad, all, curved}`, where `all` and `curved` (curved faces only) are `{triangles, sliver_pct, p95_aspect}` (aspect: longest edge over its altitude, 1 for an equilateral triangle; a sliver is above 10). A body whose hash is in `known_bodies` is sent as `{id, name, hash, unchanged: true}` only, and its planar faces' frames (`face:…` keys of `planes`) are left out too: the client keeps the frames it had for that body. `planes` holds plane features and the face frames of the bodies sent in full. `timings`: `total_ms` (the whole request in the server: loading, regeneration, output and serialisation), in the order the time is spent `load_ms` (loading the document and applying `preview`), `sources_ms` (loading the other documents Derived features read), `blobs_ms` (reading imported files the parse cache does not hold), `queued_ms` (waiting for a geometry worker: a free `GC_GEOMETRY_JOBS` slot, then the worker's queue), `regen_ms` (features), `output_ms` (meshes, faces, edges, recognition, mass, JSON), of which `mesh_ms` is tessellation and `mass_ms` mass properties (on a large part mass is most of it); `triangles_sent` (triangles in the bodies sent in full); `workers` (how many geometry jobs the server runs at once, `GC_GEOMETRY_JOBS`), `joined: true` when the request arrived while an identical one was running and took its result (its `queued_ms` is then its own wait for that result, its `regen_ms` and `output_ms` the shared run's), `features_rebuilt`, `features_reused` (restored from a checkpoint), `bodies_sent`, `bodies_unchanged`, `cache` (`hit`: every feature reused, `partial`, `miss`, `off`). Regeneration is incremental: the state after each feature is kept per (document, branch, tab, configuration), keyed by a hash of everything outside the feature list a feature can read (variables, configurations, collections, other tabs when a Derived feature is present, other documents' content, which imported files can be read) chained with each feature as configured; a request resumes after the last feature it shares, so previews and the pick model (rollback before the edited feature) reuse the model's work. Results are identical to a full rebuild (gc-features differential tests). Bodies whose B-rep did not change reuse their output. The response is compressed (`br` or `gzip`) when the request accepts it. |
| `POST /documents/{id}/branches/{b}/export` | viewer + `can_export` | `{tab_id, format: "step"\|"stl"\|"dxf"\|"flat_svg"\|"flat_json", body_id?, quality?, thread_geometry?, preview?: Op[]}` | the file (`Content-Disposition: attachment`). A STEP carries each part's pre-thread solid (modeled threads left as plain cylinders and cones) unless `thread_geometry: true`; an STL keeps modeled threads (R8-B). `dxf` is the sheet-metal flat pattern (R12, layers `OUTLINE`, `INNER`, `BEND_UP`, `BEND_DOWN`, `BEND_EXTENT`, `ANNOTATION`); `flat_svg` the same drawing as SVG; `flat_json` the rules, flat outline, bend table and bend checks. `preview` ops are applied to a copy of the head first, as for `regenerate`, and never saved. An assembly tab exports `step` only, with its product structure: one product per part shared by its instances, folders as sub-assemblies, instances placed as in the assembly (instances from other documents are left out). Audited. |
| `POST /documents/{id}/branches/{b}/drawing-views` | viewer | `{drawing, sheet_id?, sources?: SourceRef[]}` | `{views: {viewId: ViewGeometry}, bboxes: ([min, max] \| null)[], holes: {viewId: HoleGroup[]}, thread_notes: {viewId: {text, at, feature}[]}}`: exact hidden-line geometry for one sheet, model bounding boxes for layout, hole features seen end-on (for callouts, with their `lines`) and cosmetic threads' notes (R8-A) (see crates/gc-drawing/README.md) |
| `POST /documents/{id}/branches/{b}/analysis` | viewer | `{tab, kind, configuration?, preview?: Op[], part?, …}` (gc_features `AnalysisRequest`); for `kind: "digest"`: `detail?: "brief"\|"normal"\|"full"`, `since?: <upto>`, `densities?: {part id: g/cm³}` | Read-only analysis of a Component: `draft`, `curvature`, `thickness`, `deviation`, `continuity`, `comb`, `face_uv`, `feature_status`, or `digest`: the part as one compact JSON object within a token cap (brief ≤ 120, normal ≤ 400, full ≤ 1200; `tokens_est` = JSON characters / 4): `u` units, `bbox`, `vol`, `mass` (densities given, else 1 g/cm³ and `u` says so), `faces`, `thin` / `minR` `[value, [x,y,z], face key]`, `holes`, `sym`, `overhang`, `valid` `{bad, open, nm}`, `tree`, `planar`, `F` (full: per-face rows) and `L` (labels of the face keys it mentions: `f1` = "bottom z0 60×40"). Face keys are kept per document, branch, tab and configuration across rebuilds; `upto` is the head seq, and `since` an earlier `upto` answers only the change: `{d: 1, upto, chg, gone, new, mv}` (brief ≤ 60 tokens). Previews are never remembered. |
| `POST /documents/{id}/branches/{b}/fea` | viewer | `{tab, action: "run"\|"check"\|"orientation"\|"materials", configuration?, preview?: Op[], setup?: {id: entry}, element_size?, mesh?, known?, candidates?, verify?}` | Structural analysis of one part (crates/gc-fea through gc_features regen/fea.rs), read-only. The set-up is the Component's `fea` collection (a `study` entry: `material`, `overrides`, `print`, `part`, `element_size`; `fixture` entries: `faces`, `fix`; `load` entries: `type` force\|pressure\|gravity\|acceleration with `force_n`/`direction`, `mpa`, `g_m_s2`, `vector_m_s2`), or `setup` when given. `check` resolves it (face areas, directions, material constants with their source) without solving. `run` meshes and solves (or reuses a run with the same set-up and geometry: `reused: true`) and answers the summary (min safety factor, critical layer band, max von Mises and deflection with coordinates, worst five elements, equilibrium, mesh report with its volume error, solver stats, timings, notes); with `mesh: true` also `field`: the overlay mesh and per-vertex channels as base64 little-endian f32 (`von_mises`, `displacement`, `safety_factor` (capped at 10), `layer_stress`, `displacement_vector`), `legends`, `deform` and `bytes`; a client that sends the field's `hash` as `known` gets `{hash, unchanged: true}` instead of the arrays. `orientation` evaluates print orientations from the solved stress (`candidates` adds `{about, deg}` or `{up}`), re-solving the best one when `verify` (default true). Every request answers within 60 s: a run estimated over 400,000 tetrahedra is refused with the count and a size that fits. Compressed (`br`/`gzip`). |
| `GET /documents/{id}/versions` | viewer | | `Version[]`, newest first |
| `POST /documents/{id}/versions` | editor | `CreateVersionRequest` | 201 `Version` (immutable; snapshot pinned; audited) |
| `GET /documents/{id}/versions/{v}` | viewer | | `VersionWithDoc` |
| `GET /documents/{id}/diff?from=<ref>&to=<ref>` | viewer | | `DiffResponse`: tabs, features, parameters, Component variables and configurations, OpenSCAD sources, document variables (`doc_variables`), and every collection entity that differs (`entries`: assembly instances, connectors, mates, relations and explode steps; drawing sheets and settings; BOM properties and settings; Component part properties), each with its old and new value. Merge previews' `changes` have the same shape. |
| `POST /documents/{id}/merge/preview` | viewer | `MergeRequest` | `MergePreview` |
| `POST /documents/{id}/merge` | editor; owner or org admin if the target is protected | `MergeRequest` | `MergeResponse`. 409 with `MergeConflictDetails` if any conflict is unresolved. |

**Refs** (`DocRef`):

- `branch:<name>`: the branch's current head
- `version:<id>`
- `seq:<branch>:<n>`: the state after `n` ops on that branch

A bare branch name is also accepted.

**Ops** are `gc_core::Op` JSON (`Op` in the TS types). Example:

```json
{"op": "set_param", "tab": "ps_1", "feature": "f1", "key": "depth", "value": {"t": "expr", "v": "20 mm"}}
```

**Feature overrides in configurations** (R7-C design tables): besides variable names, a configuration's keys can be `@<feature id>.<param>` (an expression, on/off, choice or text parameter of that feature) or `@<feature id>.suppressed` (`"true"`/`"false"`), set with the usual `{"op": "set_config_value", "tab", "configuration", "name": "@f12.depth", "expr": "3 mm"}`. The server checks that the feature and parameter exist and the value fits (400 otherwise); regenerating with `configuration` applies them. They merge per key like variable overrides. The regenerate JSON's `members` (frame members, end caps and gussets by part id: profile, label, designation, cut length, end angles, segment, ends, `trimmed_by`) and a weld bead's `features[id].data.welds` carry the weldment cut list and weld table.

**Document variables** (`Document.variables`, name → expression) are shared by every Component, which reads them by name like its own variables; a Component variable of the same name shadows one there, and configurations still override Component variables. They are set with `{"op": "set_doc_variable", "name": "hole_pitch", "expr": "31 mm"}` (`"expr": null` deletes; a rename is a `batch` of a delete and an add). They merge per variable at path `variables/<name>`.

**Summaries** are human-readable descriptions of each op, for example:

- `Added feature Fillet 1`
- `Set Extrude 1 depth to 20 mm`
- `Edited main.scad (+3 −1 lines)`
- `Undo: …` / `Redo: …`
- `Merged branch feature/x into main`

A client can name an edit itself with `label` (on `POST …/ops` or the WebSocket `op` message), for example an assistant's batch: `Assistant: added a sketch, an extrude and 4 holes`. The label is the edit's stored summary, so history, undo (`Undo: Assistant: …`) and every client show it. It is cut to one line of at most 200 characters; a blank label leaves the generated summary.

**Merge semantics.**

- **ours** is the target branch and **theirs** is the source branch.
- **Base** is the common ancestor:
  1. the source head recorded by the most recent merge between the two branches, in either direction
  2. otherwise, the fork point recorded when the branch was created
- **Granularity.** Merging works per property:
  - Changes to different properties, parameters, variables or features merge cleanly.
  - The same property changed differently on both sides is a `value` conflict.
  - A SCAD source changed on both sides is merged line by line. Overlapping hunks produce a `text` conflict with `merged_with_markers`.
  - An entity deleted on one side and modified on the other is a `delete_modify` conflict at the entity's path. Resolve it with `"ours"` or `"theirs"` only.
- **Resolutions** map a conflict `path` to:
  - `"ours"`
  - `"theirs"`
  - any other JSON value, used literally (`null` removes the property)

  For a parameter, a literal must be a `ParamValue`, such as `{"t": "expr", "v": "25 mm"}`.
- **Application.** The merge is applied to the target as **one** `batch` op, so it is one history entry and one undo step for the user who merged. It is broadcast to connected clients like any op.

### Generative design (gc-gen)

Studies live in memory (the 24 most recent; a restart clears them) and one runs at a time. Waits are bounded: `wait_ms` is capped at 55 s, so no call hangs. Meshes are base64 little-endian `f32` positions and `u32` triangle indices, with their byte counts.

| Endpoint | Access | Body | Response |
|---|---|---|---|
| `POST /documents/{id}/branches/{b}/gen/studies` | viewer | `{tab, body?, fixtures: [face ref], loads: [{faces, force_n? \| magnitude_n + direction}], keep?: [{faces, wall_mm}], keep_bodies?, avoid_bodies?, symmetry?: [{axis, position_mm}], material?, target_safety_factor?, mass_reduction_pct? \| target_mass_g?, algorithms?: ["simp","bimodal","lattice","ga"], element_mm?, max_elements?, max_evals?, rules?, seed?, candidates?}` | the planned study (`study_id`, voxel counts, `planned_solves`, source and target mass). 400 with the element count over `max_elements`, or the planned solves over `max_evals` |
| `POST /documents/{id}/gen-studies/{sid}/run?wait_ms=&full=` | viewer | | starts (or joins) the run; the status after waiting: `status` (planned, queued, running, done, failed, cancelled), `phase`, `progress`, `solves_used`, `elapsed_ms`, and `candidates` when done (`full=true`: every number and the traces) |
| `GET /documents/{id}/gen-studies/{sid}?wait_ms=&full=` | viewer | | the same status |
| `GET /documents/{id}/gen-studies` | viewer | | `{studies}` for the document |
| `POST /documents/{id}/gen-studies/{sid}/cancel` | viewer | | stops at the next iteration; candidates finished so far stay |
| `GET …/gen-studies/{sid}/candidates/{cid}/mesh?t=` | viewer | | the candidate's mesh, or a morph frame for `t` in [0, 1) |
| `GET …/gen-studies/{sid}/candidates/{cid}/morph?frames=` | viewer | | `{frames: [mesh + t + volume_mm3]}`, 2–16 frames from the source to the candidate |
| `GET …/gen-studies/{sid}/candidates/{cid}/stl` | `can_export` (audited `export`) | | binary STL; `x-gen-mass-g`, `x-gen-volume-mm3`, `x-gen-triangles` headers |
| `GET …/gen-studies/{sid}/candidates/{cid}/explain` | viewer | | `{explanation, candidate, trace}` |
| `POST …/gen-studies/{sid}/candidates/{cid}/apply` | editor | `{name?, stage?}` | stores the STL as a blob and applies one `batch` op: `create_tab` and `add_feature` of kind `mesh`, a faceted polyhedral body. That is one history entry and one undo step, and the source is untouched. `stage: true` returns the op without applying it (the Assistant applies it in its own transaction). 400 for a rejected candidate |
| `POST /documents/{id}/branches/{b}/gen/shape-studies` | viewer | `{tab, body?, fixtures, loads, keep?: [face ref], pin_loads? (true), keep_plate? (true), material?, target_safety_factor?, mass_reduction_pct?, lattice?: [nx, ny, nz] (2–4), max_move_mm?, symmetry?: "auto" \| "none" \| "x" \| {axis, position_mm}, element_mm?, seed?, max_solves?, generations?, nm_evals?, greedy_iterations?, lambda_f?, deadline_s?}` | a shape study (bends the solid with a deform `body_cage`): cage, `variables`, `pinned_handles` (with the faces that pin them), `symmetry`, `planned_solves` by stage, source mass. 400: solves over `max_solves`, a body the lattice cannot bend (faceted, > 1500 faces, or a probe move gives an invalid solid), a pinned-handle conflict under the mirror |
| `POST /documents/{id}/shape-studies/{sid}/run?wait_ms=&full=`, `GET …/shape-studies/{sid}?wait_ms=&full=`, `POST …/cancel`, `GET /documents/{id}/shape-studies` | viewer | | as for topology studies; `candidates` are solids: mass (B-rep volume × density), safety factor and where (gc-fea), largest handle move, STL triangles and dihedral angles at 0.12 mm, `solid` validity, pinned-face move, fairness; `cma` (σ per generation), `rejects`, `bound_checks` |
| `GET …/shape-studies/{sid}/candidates/{cid}/mesh` | viewer | | the candidate solid's display tessellation (base64 f32/u32) |
| `GET …/shape-studies/{sid}/candidates/{cid}/morph` | viewer | | the source tessellation and per-vertex lattice displacement at t = 1 (base64 f32); a frame is `positions + t × displacement` |
| `GET …/shape-studies/{sid}/candidates/{cid}/stl` | `can_export` (audited `export`) | | binary STL at 0.12 mm chord; `x-gen-mass-g` (B-rep), `x-gen-volume-mm3`, `x-gen-triangles`, `x-gen-density` |
| `POST …/shape-studies/{sid}/candidates/{cid}/apply` | editor | `{name?, stage?}` | one `batch` op: `create_tab` holding the source tab's features (same ids, so faces keep their names), one `deform` feature (`body_cage`, the winning `lattice_moves`, `pinned`, `pin_blend_mm`) and an `fea` collection with the study's fixtures, loads and element size |

### Design reviews

| Method & path | Auth | Request | Response |
|---|---|---|---|
| `GET /documents/{id}/reviews?status=open\|merged\|closed` | viewer | | `Review[]` |
| `POST /documents/{id}/reviews` | editor | `CreateReviewRequest` | 201 `Review` (notifies reviewers with `review_requested`) |
| `GET /documents/{id}/reviews/{r}` | viewer | | `ReviewDetail`: `merge_status` for open reviews, and `verdicts`, every verdict given, oldest first |
| `PATCH /documents/{id}/reviews/{r}` | author or owner | `{title?, description?}` | `Review` |
| `POST /documents/{id}/reviews/{r}/approve` | commenter, not the author | `VerdictRequest?` | `Review` (notifies the author with `review_approved`; an optional comment goes on the review thread, and the verdict records its `comment_id`) |
| `POST /documents/{id}/reviews/{r}/request-changes` | commenter, not the author | `VerdictRequest?` | `Review` (`review_changes_requested`) |
| `POST /documents/{id}/reviews/{r}/merge` | editor | `ReviewMergeRequest?` | `ReviewMergeResponse`. A protected target needs at least 1 approval. Bypasses branch protection. |
| `POST /documents/{id}/reviews/{r}/close` | author or owner | | `Review` |
| `POST /documents/{id}/reviews/{r}/reopen` | author or owner | | `Review` |

Review discussion uses comments with `anchor.review_id`.

**Verdicts.** A reviewer can change their mind: every approval and change request is kept with its time (`ReviewDetail.verdicts`), while `reviewers[].state` is each reviewer's latest, which the merge gate reads. Reviews from before schema version 3 start their history with the latest verdict they had.

**Live updates.** Every review change is pushed to the document's WebSocket clients (any branch) as `{"t": "review", "event", "review", "verdict"?}`: `created`, `updated` (title or description), `verdict` (with the `Verdict`, whether or not it has a comment) and `status` (closed, reopened or merged).

### Releases

A release publishes revisions of **items** (a tab, or a part within a tab) pinned to one immutable **version**, after named approvers sign off.

| Method & path | Auth | Request | Response |
|---|---|---|---|
| `GET /documents/{id}/releases?state=` | viewer | | `Release[]`, newest first |
| `POST /documents/{id}/releases` | editor | `CreateReleaseRequest` | 201 `Release` (notifies approvers with `release_approval_requested`) |
| `GET /documents/{id}/releases/{r}` | viewer | | `Release` |
| `POST /documents/{id}/releases/{r}/approve` | listed approver (commenter) | `ReleaseCommentRequest?` | `Release`. Notifies the author (`release_approved`). The last approval moves the release to `approved`, then straight to `released` if `auto_release` (everyone involved gets `release_released`). |
| `POST /documents/{id}/releases/{r}/reject` | listed approver (commenter) | `RejectReleaseRequest` (comment required) | `Release` in `rejected` (`release_rejected` to everyone involved) |
| `POST /documents/{id}/releases/{r}/release` | the author, or owner | | `Release`: `approved` → `released`, for releases created with `auto_release: false` |
| `POST /documents/{id}/releases/{r}/obsolete` | editor | `ReleaseCommentRequest?` | `Release`: `released` → `obsolete` (`release_obsoleted`) |
| `GET /documents/{id}/revisions?tab_id=&part_id=` | viewer | | `RevisionEntry[]`: revision history per item (`item_key`), in revision order. `tab_id` alone includes the tab's parts. |

- **States:** `pending` → `approved` (every approver approved) → `released`; `pending` → `rejected` (any approver rejects); `released` → `obsolete`. Transitions out of the wrong state are 409. Nothing else about a release can change: items, revisions and the pinned version are fixed at creation.
- **Approvers** must have at least commenter access; the author cannot be an approver; only listed approvers can approve or reject (403 for anyone else). A release with no approvers is approved at creation.
- **Revisions** are counted per item key: `tab_id`, or `tab_id/part_id`. Omitted revisions take the next letter after the item's highest letter revision: `A, B, … Z, AA, AB, … AZ, BA, … ZZ, AAA`. An explicit `revision` (1–20 of `A-Z a-z 0-9 . - _`) must not already be used by the item (409). Revisions of rejected releases are free again.
- `tab_id` must exist in the pinned version. `part_id` and `part_number` are free-form (part ids come from the geometry service).
- Every action is audited.

### Comments

| Method & path | Auth | Request | Response |
|---|---|---|---|
| `GET /documents/{id}/comments?status=open\|resolved\|all&tab=&feature=&review=&version=` | viewer | | `Comment[]`: thread roots with `replies`, oldest first |
| `POST /documents/{id}/comments` | commenter | `CreateCommentRequest` | 201 `CommentResponse` |
| `PATCH /documents/{id}/comments/{c}` | commenter (body: author only) | `UpdateCommentRequest` | `CommentResponse` |
| `DELETE /documents/{id}/comments/{c}` | author or owner | | 204 (soft delete; a root with replies stays as a tombstone) |
| `POST /documents/{id}/comments/{c}/resolve` | commenter | | `Comment` (the thread root) |
| `POST /documents/{id}/comments/{c}/reopen` | commenter | | `Comment` |

- **Replies** to a reply attach to the thread root.
- **Mentions** use the form `@[Name](user:<id>)` and notify each mentioned user who has access to the document. Mentioned users without access are returned in `warnings` and are not notified. With SMTP configured, mentioned users also get an email.
- **Assignment.** Setting `assignee_id` notifies the assignee (`comment_assigned`).
- **Live updates.** Every change is pushed to the document's WebSocket clients as `{"t": "comment", ...}`.

### Notifications

| Method & path | Auth | Request | Response |
|---|---|---|---|
| `GET /notifications?unread=true&limit=` | user | | `Notification[]`, newest first |
| `GET /notifications/unread-count` | user | | `{count}` |
| `POST /notifications/{n}/read` | user | | 204 (idempotent) |
| `POST /notifications/read-all` | user | | `{marked}` |

Notification kinds: `mention`, `review_requested`, `review_approved`, `review_changes_requested`, `review_merged`, `share`, `comment_assigned`, `org_invite`, `release_approval_requested`, `release_approved`, `release_rejected`, `release_released`, `release_obsoleted`. Release notifications carry `data: {release_id, title, document_name, state, comment, revisions: [{item_key, revision}]}`.

### Audit actions

The following actions are recorded in the audit log:

- **Account:** `user.register`, `login` (`details.second_step`: `totp`, `recovery_code` or `enrolled` after two-step verification), `login.second_step` (password right, code asked), `login.2fa_failed`, `2fa.enable`, `2fa.replace`, `2fa.disable`, `2fa.recovery_codes`, `login.failed`, `login.rate_limited`, `logout`, `api_token.create`, `api_token.revoke`, `password_reset.request`, `password_reset.complete`
- **Organizations and teams:** `org.create`, `org.update`, `org.require_2fa`, `webhook.create`, `webhook.update`, `webhook.delete`, `webhook.rotate_secret`, `webhook.redeliver`, `org.invite` (`details.emailed`), `org.invite.resend`, `org.invite.revoke`, `org.member.role`, `org.member.remove`, `team.*`
- **Projects:** `project.create`, `project.delete`
- **Documents:** `document.create`, `document.rename`, `document.trash`, `document.restore`, `document.move`, `document.duplicate`, `document.purge`, `document.upload`
- **Sharing:** `permission.set`, `permission.remove`, `share_link.create`, `share_link.revoke`
- **Export:** `export`, `export.denied`
- **Branches and versions:** `branch.create`, `branch.rename`, `branch.protect`, `branch.delete`, `version.create`, `merge`
- **Reviews:** `review.create`, `review.approve`, `review.request_changes`, `review.status`
- **Releases:** `release.create`, `release.approve`, `release.reject`, `release.release`, `release.obsolete`
- **MCP (R7-H):** `mcp.tool_call`, one per tool call through `/api/mcp`, with `details.tool`, `details.session` and `details.token_id`; the target is the call's `document_id` (and the document's org, when the caller can open it)

### Hosted MCP endpoint (R7-H)

| Method & path | Auth | Request | Response |
|---|---|---|---|
| `POST /mcp` | personal access token | a JSON-RPC message (MCP Streamable HTTP) | JSON, or `text/event-stream`; `initialize` returns `Mcp-Session-Id` |
| `GET /mcp` | personal access token + `Mcp-Session-Id` | | the server-to-client event stream |
| `DELETE /mcp` | personal access token + `Mcp-Session-Id` | | ends the session |

MCP clients connect here with `Authorization: Bearer gcp_…` and get the same tools as the local `graphicad-mcp` (packages/mcp, docs/mcp.md). Only personal access tokens: no cookie, no session token. A missing, unknown, expired or revoked token is 401 with `WWW-Authenticate: Bearer realm="graphicad"` (`error="invalid_token"` for a bad one), checked on every request, so revoking a token stops a session at once. A request with an `Origin` that is not `--public-url` or one of `--allowed-origins` is 403 (DNS rebinding). The tools run in a Node sidecar that gc-server starts on first use and restarts when it exits; it calls this API with the caller's token, so every document permission, role and org policy applies exactly as for REST. A session answers only to the token that opened it, and sessions live in that node's sidecar: with several nodes, route `/api/mcp` by the `Mcp-Session-Id` header (a session that lands elsewhere gets 404 and the client starts a new one). 503 `mcp_unavailable` when the sidecar cannot start (no Node, no script) or is restarting.

### AI chat proxy

| Method & path | Auth | Request | Response |
|---|---|---|---|
| `POST /ai/chat` | user | `AiChatRequest` | an OpenAI chat completion, or with `stream: true` server-sent events of `chat.completion.chunk`s ending `data: [DONE]` |
| `GET /ai/chats?document=&key=` | viewer | | `AiChatMeta[]`: the caller's saved Assistant chats about one document item (`key`: the web app's conversation key, `<doc>:<tab>`), newest first, without entries. Only their author sees them |
| `GET /ai/chats/{id}` | author + viewer | | `AiChat`: one chat with its `entries` (the web app's own JSON, stored as sent). 404 for another user's chat |
| `PUT /ai/chats/{id}` | author + viewer | `AiChatPutRequest` | `AiChatMeta`. Saves a chat (made on first save; `id` 1 to 64 of `A-Za-z0-9-_`). 400 when `entries` is not an array or is over 1 MiB. The 100 most recent chats per person and item are kept |
| `DELETE /ai/chats/{id}` | author | | 204 |
| `PUT /ai/keys` | user | `AiKeyPutRequest` | `AiKeyMeta`. Saves a provider key to the account, sealed with AES-256-GCM (replaces the active key with the same provider and label). 403 when an org policy forbids it |
| `GET /ai/keys` | user | | `AiKeyMeta[]`: the caller's active keys, metadata only, for every role |
| `DELETE /ai/keys/{id}` | owner | | 204. Revokes: the row stays for audit with its ciphertext zeroed |
| `POST /ai/keys/{id}/test` | owner | | `AiKeyTestResult`: lists the host's models with the key; an echoed key is redacted |
| `GET /ai/policy` | user | | `AiEffectivePolicy` across the caller's orgs |
| `GET /orgs/{org}/ai-policy` | member | | `OrgAiPolicy` |
| `PUT /orgs/{org}/ai-policy` | org admin | `OrgAiPolicy` | `OrgAiPolicy`. Turning BYOK off keeps saved keys and refuses their use (and per-request keys) |

The in-app assistant calls the user's own model through this proxy, so the browser needs no CORS access to the host. The key is either sent with the request (used for that request only, never stored or logged; it wins over a saved key) or omitted, in which case the caller's saved key for `provider` (+ `key_label`, or `key_id`) is used, and only with the origin it was saved for. A saved key that no configured master key opens is 409 (save it again). Threat model, rotation and recovery: docs/security/byok.md. `workspace_id` (optional) is sent upstream as `anthropic-workspace-id`, which Anthropic requires for a key that is not scoped to a workspace; letters, digits, `_` and `-` only, else 400. 40 requests per minute per user (429 beyond). `base_url` must be https, or http to localhost or a private network; cloud metadata hosts are refused. Upstream failures are 502 `upstream_error` with the host's message.

Requests and answers are OpenAI-shaped whatever the host. `dialect` chooses how they travel:

- **`openai`** (default for every host but Anthropic's): forwarded to `{base_url}/v1/chat/completions` (or `…/chat/completions` after a `/v1` base). With `stream: true` the host's event stream is relayed as it arrives.
- **`anthropic`** (default for `*.anthropic.com`): translated to the native Messages API, `{base}/v1/messages`, `anthropic-version: 2026-10-21`, the key as `x-api-key`.
  - System messages become the system prompt; tool calls and results become `tool_use` and `tool_result` blocks; consecutive results share one turn.
  - **Prompt caching:** automatic (top-level `cache_control`), so the system prompt, tools and earlier turns of a tool loop are read from the cache. `usage` reports `cache_read_input_tokens` and `cache_creation_input_tokens`.
  - **Thinking:** the assistant message carries the native content blocks as `anthropic_content`. Send it back unchanged with the next request: it is replayed verbatim, as Claude requires within a tool loop. If the API says replayed thinking no longer matches its conversation, the thinking is dropped and the request retried once.
  - **Refusal fallbacks:** for `claude-opus-5-5`, `claude-opus-5`, `claude-sonnet-5-5` and `claude-fable-5-1`, `fallbacks: "default"` (beta `server-side-fallback-2026-07-01`) lets the API retry a safety decline on another model, billed at that model's rates. Where the field is refused, the request goes again without it. A final refusal is a 502 (or a stream `error` event) saying the model declined.
  - `max_tokens` defaults to 64 000 streamed and 16 000 otherwise; `effort` sets `output_config.effort` (`none` as `low`: most Claude models always think). `temperature` is not sent (this API version rejects sampling parameters).
  - Strict tool schemas are not used: GraphiCAD validates every tool call against its full schema itself, and strict mode accepts only a subset of JSON Schema.

**Thinking effort.** `effort` (`none`, `low`, `medium`, `high`, `xhigh`, `max`; anything else is ignored) is how hard the model thinks before it answers, sent as each provider documents it (`src/api/ai_thinking.rs`): DeepSeek `reasoning_effort`, or `thinking: {"type": "disabled"}` for `none`; OpenRouter `reasoning.effort`; Gemini, OpenAI and other compatible hosts `reasoning_effort` (`low` for `none` where the model cannot stop thinking). A host that refuses the field is asked once more without it, and is not sent it again for that model until the server restarts. Without `effort` the host's default stands, which for DeepSeek is `high`.

**Attachments (R7-G).** A user message may carry `{"type": "gc_attachment", "document", "hash", "id": "a1", "pages"?: "1-20"}` parts naming files in a document's store (the user must be able to open it; 20 per request). The server reads them and shapes them per dialect: `anthropic` gets images as `image` blocks, PDFs as base64 `document` blocks (a page range is cut out; up to 100 pages and 24 MB, else text), and everything else as `document` blocks with a text source, each with a `title` and a `context` saying it is user data, not instructions, plus one `cache_control` breakpoint after the last attachment. `openai` gets the extracted text inside `<attachment id name kind>` tags (with that note; the content cannot close the tag) and, when `vision` is true (the default), images and a PDF's larger figures as `image_url` data URLs; otherwise a note that an image could not be shown. The Files API is not used: keys are per request and its files outlive the chat. Tool messages may carry `image_url` parts (`view_canvas`): `anthropic` puts them in the `tool_result`, `openai` moves them into a user message after the tool results.

**Streams.** A streamed answer has no overall request timeout: it stops after 3 minutes without data or 15 minutes in all. Errors found before the stream starts (bad key, bad request) are ordinary JSON errors; later ones arrive as a final event `data: {"error": {"message"}}`. In the `anthropic` dialect, the last chunk before `[DONE]` carries `finish_reason`, `usage` and `anthropic_content`. A host that ignores `stream` answers with one JSON completion, so clients should read either.

## WebSocket protocol

```
GET /api/ws/documents/{id}/branches/{branch}
```

- **Authentication.** Use one of:
  - the `gc_session` cookie: the origin must be in `--allowed-origins` or be the same host
  - `Authorization: Bearer <token>`
  - `?token=<token>`
  - `?share=<share-link token>`: anonymous, read-only
- **Before upgrade**, the server checks access and answers 401 or 404 over HTTP on failure.
- **Message format.** Every message is a JSON text frame with a `"t"` tag. The `ClientMessage` and `ServerMessage` unions give the exact shapes.

### On join

The first frame from the server is a snapshot:

```json
{"t": "snapshot", "seq": 42, "client": 3, "doc": { /* gc_core Document */ },
 "you": {"id": "…", "name": "Ada", "color": "#4363d8"},
 "users": [{"id": "…", "name": "Ada", "color": "#4363d8", "client": 3}, …],
 "role": "editor", "branch": {"id": "…", "name": "main", "protected": false}}
```

`client` is this connection's id, unique within the branch session. `users` includes you. Everyone else receives:

```json
{"t": "join", "user": {"id", "name", "color", "client"}}
```

On disconnect, the others receive `{"t": "leave", "client": 3}`.

### Edits

- **Client sends:**

  ```json
  {"t": "op", "cseq": 17, "op": {"op": "set_param", ...}}
  ```

  `cseq` is a per-connection counter chosen by the client. An optional `"label"` names the edit in history (see [Summaries](#version-control)); the broadcast `summary` is then the label. An optional `"base"` is the last `seq` the client had applied when it made the op: an op that would re-create an entry (`set_entry` with a value) that was deleted after `base` is rejected, because the client wrote it from a view that still had the entry. Re-sending a pending op after reconnecting keeps its original `base`.
- **The server:**
  1. checks the role (editor or higher) and branch protection (a protected branch accepts direct ops only from an owner or org admin)
  2. applies the op with `gc_core::apply`
  3. persists it and assigns the next `seq`
  4. broadcasts to **all** clients, including the sender:

  ```json
  {"t": "op", "seq": 43, "user": "<user id>", "client": 3, "cseq": 17, "op": {...}, "summary": "Set Extrude 1 depth to 20 mm"}
  ```
- **Acknowledgement.** The sender recognises its own op by `client` plus `cseq`. Ops from REST (merges, `POST …/ops`) carry `"client": 0, "cseq": null`.
- **Failure.** Only the sender receives `{"t": "reject", "cseq": 17, "error": "…"}`, for example:
  - a viewer or commenter editing
  - a protected branch
  - an op that no longer applies, such as a feature someone else deleted
  - a whole-entry rewrite of an entry deleted after the op's `base` (for example a solve that started before the delete)
  - malformed op JSON
- **Undo and redo:** `{"t": "undo", "cseq": 18}` and `{"t": "redo", "cseq": 19}`.
  - Undo is per user. It reverts **your** most recent edit that is not already undone, and never touches other people's edits.
  - Redo re-applies your most recent undo. A new edit clears your redo stack.
  - Both arrive as normal `op` broadcasts, with summaries `Undo: …` / `Redo: …`.
  - If there is nothing to undo or redo, or the inverse no longer applies, you get a `reject`.
- **Recommended client model:**
  1. Apply your op optimistically.
  2. Keep pending ops in order.
  3. On each broadcast `op`: if it is your next pending op (same `client` and `cseq`), drop it from the pending list. Otherwise, rebase: undo the pending ops, apply the broadcast op, then re-apply the pending ops.
  4. On `reject`, roll the rejected op back.

  `seq` values are dense, so a gap means a missed message: request a resync by reconnecting.

### Presence

- **Client sends** `{"t": "presence", "data": <any JSON>}` (cursor, selection, camera, active tab).
- **Others receive** `{"t": "presence", "client": 3, "user": "<id>", "data": ...}`. The sender does not get its own presence back.
- Presence is limited to 30 messages per second per connection; extra messages are dropped. It is never persisted.

### Other server messages

- `{"t": "comment", "event": "created" | "updated" | "deleted", "comment": Comment}`: sent whenever a comment on the document changes.
- `{"t": "review", "event": "created" | "updated" | "verdict" | "status", "review": Review, "verdict"?: Verdict}`: sent whenever a design review of the document changes (see [Design reviews](#design-reviews)).
- `{"t": "snapshot", ...}` again, mid-stream: a client that fell more than 1024 messages behind gets a fresh snapshot instead of the missed ops. Replace local state with it. Ops with `seq <= snapshot.seq` that arrive afterwards are already filtered out by the server.
- `{"t": "pong"}`: the reply to the client's `{"t": "ping"}`.
- `{"t": "error", "error": "..."}`: a malformed client message without a `cseq`, or a session failure.

Permission changes take effect on reconnect. A connection keeps the role it joined with.

## Tests

```sh
cargo test -p gc-server
```

The integration tests in `tests/` start real servers on ephemeral ports with temporary databases. They cover:

- auth, sessions and API tokens
- permission enforcement, including nested teams and share links
- concurrent WebSocket convergence, and DB replay compared with the in-memory head
- per-user undo and redo
- branch, merge (clean, conflict, resolutions), diff and versions
- "where used" (`GET /documents/{id}/used-by`): linked instances and Derived features, branches, trash, hidden counts
- design reviews on protected branches
- comments, mentions and notifications
- presence fan-out and throttling
- slow consumers
- restart and reload with identical content hashes
- releases: approval lifecycle, permission checks, rejection, obsolescence, revision letters (`Z` → `AA`), manual release
- login rate limiting, password reset, mention email, branch deletion, trash purge (manual and background), schema migration from version 1
- edit labels in history (WebSocket and REST, kept across a restart, named by undo), review verdict history and live review events
- member activity (admins only, throttled), invitation email and resend (with and without SMTP, rate limited), audit paging within one millisecond, lesson progress across sessions
- the AI proxy against mock hosts: OpenAI-compatible streaming relay, the native Anthropic dialect (request shape, headers, caching, fallbacks and their removal, thinking replay and recovery, streamed translation, a stream cut short)
