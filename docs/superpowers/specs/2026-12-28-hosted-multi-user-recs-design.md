# Hosted multi-user Moviesync Recs — design

Date: 2026-12-28
Status: Awaiting approval

## Intent

Make Moviesync Recs a normal public web app at `https://movies.alexjust.xyz` where each person signs in, gets recommendations ranked from their own ratings, and has their filters, skips, and profile persisted to their account.

The existing local app stays the collector and the source of truth for taste data. Scraping and scoring continue to run on each user's machine with their own Chrome sessions; the hosted app receives a sanitized snapshot and serves account-scoped browsing. This keeps all six sites, preserves the current scoring ensemble, never stores third-party cookies, and lets the hosted service run for free.

## Goals

- A user can sign up / sign in, sign out, manage their account, and land in the same Recs UI they know locally.
- A signed-in user sees only their own picks, profile, skips, and saved filter criteria.
- Filter criteria persist per account server-side and are restored on any device.
- A new CLI command, `moviesync recs push`, uploads a versioned snapshot to the signed-in account using a revocable token created in the web app.
- Hosting and deploy cost stay at $0 with no credit card and no surprise billing: Cloudflare Pages + Pages Functions (Workers runtime) + D1 + Clerk Hobby, with domain DNS kept at Namecheap.
- Existing local CLI behavior, local server API, local SQLite schema, localStorage criteria, and local skip behavior remain non-breaking. The hosted app is additive.

## Non-goals

- Server-side scraping, storing site credentials/cookies, or running Playwright in the cloud.
- Importing official Letterboxd/IMDb/etc. exports in the first release.
- Billing, teams, sharing picks between accounts, comments, or notifications.
- Redesigning the UI or changing the scoring formula.
- Pushing hosted-side skips back to the local SQLite database.
- Full account deletion flows inside the app beyond deleting synced data; Clerk's Account Portal handles identity/profile deletion.

## Constraints and findings that shape the design

- **Ingestion:** No site offers a self-serve API for a user's own ratings; four prohibit automated access; picks depend on personalized site feeds. The only low-risk, high-fidelity path is local-first collection + snapshot upload.
- **Free hosting:** Cloudflare Workers/D1 has the only zero-card, no-pause, no-expiry free tier with no overage billing. Clerk Hobby provides 50k monthly retained users with no card and prebuilt hosted sign-in/account pages.
- **DNS:** `alexjust.xyz` is on Namecheap nameservers with active email forwarding MX records. Cloudflare Workers custom domains require an active Cloudflare zone (nameserver move). **Cloudflare Pages custom domains support a subdomain on external DNS via a CNAME**, so the app can live at `movies.alexjust.xyz` without moving DNS or touching email. Pages Functions run on the same Workers runtime and can bind D1.
- **Clerk production:** requires a custom production domain. Using `movies.alexjust.xyz` as the Clerk primary domain yields Account Portal links at `https://accounts.movies.alexjust.xyz` and requires five Namecheap CNAMEs shown by Clerk (`clerk.movies`, `accounts.movies`, `clkmail.movies`, and two DKIM records).
- **Clerk SPA sessions:** Clerk session tokens in the `__session` cookie are short-lived (~60 s) and a client-side SDK keeps them fresh. A hosted-only Account Portal flow without ClerkJS cannot keep an open SPA authenticated, and its handshake cannot run on static Pages assets. Hosted pages therefore load the Clerk browser SDK from the instance's FAPI and send a fresh session token as `Authorization: Bearer` on API requests; Clerk's Account Portal remains the sign-in/up/account profile UI. This requires a Clerk-aware CSP on the hosted origin (the local app keeps its strict self-only CSP).
- **Free limits that matter:** Workers/Pages Functions 10 ms CPU per request and 100k requests/day; D1 500 MB/DB, 5M reads/day, 100k writes/day, 2 MB max row; static asset requests are free. Hosted handlers stay thin, reads paginate, snapshots are capped at 2,000 recommendations, and uploads are batched.
- **No timer/cron requirement:** snapshots are pushed by users; no scheduled hosted job is needed for the first release. Static assets carry security headers through Pages `_headers`, and API responses carry them from the Function. One unauthenticated webhook endpoint exists for Clerk `user.deleted` cleanup.

## Approaches considered

Research compared three stacks:

1. **Cloudflare (Workers/Functions) + D1 + Clerk** — zero card, no idle pause, fail-closed limits. Requires rewriting the DB layer for D1 and thin handlers.
2. **Railway Free + existing Node server + SQLite volume + Better Auth** — minimum rewrite, but sleeps, no custom domain on free containers, and the $5 credit can run out mid-month.
3. **Cloudflare/Render + Neon Postgres + Better Auth** — durable Postgres, but more moving parts, UI and email work, and Render sleeps.

Chosen: **1, via Cloudflare Pages Functions**. Pages is selected over standalone Workers only because it allows the Namecheap CNAME setup for `movies.alexjust.xyz`; the runtime, D1, Clerk choice, and app code remain the same. This is a deliberate, documented deviation from the research report's "Workers" label.

Ingestion path chosen by the user: **their own recommendations**, via local CLI sync. Export upload and shared-catalog options are rejected for this release.

## Architecture

```text
Local machine                                      Cloudflare Pages + Functions
┌──────────────────────────────────────┐          ┌──────────────────────────────┐
│ Chrome sessions → moviesync recs     │          │ Static assets (same UI)      │
│ refresh → ~/.moviesync/recs.sqlite3  │          │  index.html/app.js/styles.css│
│        │                             │          │  _headers (CSP etc.)         │
│        │ moviesync recs push         │  HTTPS   │                              │
│        └── Bearer sync token ────────┼─────────►│ /api/* Pages Function        │
│            (small versioned snapshot)│          │  Hono app + Clerk backend    │
└──────────────────────────────────────┘          │  D1 (SQLite)                 │
                                                  └──────────────────────────────┘
Browser → https://movies.alexjust.xyz → Clerk Account Portal sign-in/account links
```

### Hosting and DNS

- Pages project name: `moviesync-recs`; static output directory `src/recs/web`; Pages Function at `functions/api/[[path]].ts` delegates to the shared app handler in `src/hosted/`.
- D1 database `moviesync-recs`, binding `DB`; migrations in `src/hosted/migrations/0001_init.sql`; managed by Wrangler.
- First deploy is on `<project>.pages.dev`; production custom domain is `movies.alexjust.xyz`.
- Namecheap records (documented in README/deploy notes):
  - `CNAME movies → moviesync-recs.pages.dev` (added only after adding the custom domain in Pages).
  - Clerk production domain `movies.alexjust.xyz` CNAMEs from the Clerk Domains page (`clerk.movies`, `accounts.movies`, `clkmail.movies`, `clk._domainkey.movies`, `clk2._domainkey.movies`; exact targets are instance-specific). Existing MX/apex records stay untouched.
- Environment/config:
  - `DB` D1 binding.
  - `APP_ORIGIN=https://movies.alexjust.xyz` (used for `authorizedParties` and allowed redirect origins).
  - `CLERK_ACCOUNTS_URL=https://accounts.movies.alexjust.xyz` (hosted Account Portal base for sign-in/up/account links).
  - `CLERK_FRONTEND_API=https://clerk.movies.alexjust.xyz` (FAPI host that serves the Clerk browser SDK and receives SDK calls).
  - `CLERK_PUBLISHABLE_KEY` (public; returned by `/api/config` for ClerkJS initialization).
  - Secrets: `CLERK_SECRET_KEY`, `CLERK_JWT_KEY` (networkless JWT verification), `CLERK_WEBHOOK_SIGNING_SECRET` (Clerk `user.deleted` webhook). Local dev uses git-ignored `.dev.vars`.
- Static `_headers` sets security headers for hosted assets with a Clerk-aware CSP: self plus the instance FAPI host for `script-src`/`connect-src`, `https://challenges.cloudflare.com` and `https://*.protect.clerk.com` as required by Clerk, `img-src` incl. `https://img.clerk.com`, `style-src 'self' 'unsafe-inline'` (Clerk's runtime CSS-in-JS), `worker-src 'self' blob:`, and the existing frame/base/form/object restrictions. The Function applies the same hosted policy to API responses. The local server's stricter self-only CSP is unchanged.
- Deployment scripts in `package.json`: `hosted:migrate`, `hosted:deploy`, `hosted:dev` (Wrangler pinned as a dev dependency). No CI deploy job in this change; GitHub Actions remains test/typecheck only.

### Authentication and profile management

- **Clerk Hobby production instance** with primary domain `movies.alexjust.xyz`. The hosted frontend loads the Clerk browser SDK from the instance FAPI (`<FAPI>/npm/@clerk/clerk-js@<pinned-major>/dist/browser.js`; exact major verified against npm at implementation) and calls `Clerk.load({ telemetry: false })`. This handles the production session/cookie handshake after Account Portal redirects and keeps session tokens fresh for an open SPA.
- `/api/config` returns `{ hosted: true, accountsUrl, clerkFrontendApi, clerkPublishableKey }` on hosted and `{ hosted: false }` locally. The frontend builds `<accountsUrl>/sign-in?redirect_url=<current>`, `/sign-up?redirect_url=<current>`, and `/user?redirect_url=<current>`. Sign-in returns to the same URL so filters in the URL survive.
- Every hosted data fetch sends `Authorization: Bearer <clerk.session.getToken()>`; ClerkJS refreshes the token as needed. Backend session verification uses `@clerk/backend`'s `authenticateRequest` with `authorizedParties: [APP_ORIGIN]`, `acceptsToken: "session_token"`, and `jwtKey` for networkless verification. `userId` from Clerk is the only account key. Cookies alone are not relied on for API auth.
- Hosted API returns `401` for unauthenticated `/api/*` (except `/api/config`, `/api/health`, and the signed Clerk webhook). The frontend shows a signed-out landing panel with Sign in / Create account buttons instead of failing.
- Profile/identity management (email, name, password, social accounts, account deletion) is delegated to the Clerk Account Portal (`/user`). The app's Profile tab adds an Account panel with email/name, Manage account, and Sign out. Sign out calls `clerk.signOut()` and returns the UI to the signed-out state; no custom session-revocation endpoint is needed.
- Account deletion cleanup: `POST /api/webhooks/clerk` verifies the Clerk webhook signature and, on `user.deleted`, wipes all D1 rows for that user (same cleanup as Delete synced data). It is unauthenticated but signature-verified, size-bounded, and returns 200 for ignored event types. Clerk Dashboard webhook endpoint and `user.deleted` event are part of deployment notes. If an account is deleted before the webhook is configured, the documented fallback is Delete synced data first.
- Auth is abstracted behind a small `AuthService` interface (`authenticate(request) → { userId } | null`, `getUser(userId) → { id, email?, name? }`, `verifyWebhook(request) → { type, userId? } | null`), with a Clerk implementation in production and a fake implementation in tests. `authenticateRequest` handshake redirects for page loads are handled by ClerkJS on the hosted origin, not by the API.

### Account data model (D1)

All rows are keyed by Clerk `user_id`. Active snapshot reads always join through `accounts.active_upload_id`; an uncommitted upload is invisible.

- `accounts(user_id PK, active_upload_id, criteria TEXT NOT NULL DEFAULT '', criteria_updated_at, last_sync_at, sync_consent_at, consent_version, created_at, updated_at)`
- `uploads(user_id, upload_id, schema_version, expected_recommendations, expected_ratings, generated_at, meta_json, profile_json, created_at, committed_at, PK(user_id, upload_id))`
  - Child rows reference `(user_id, upload_id)` with `ON DELETE CASCADE`, so replacing a snapshot or discarding an abandoned upload is a single delete per upload.
- `user_titles(user_id, upload_id, id, imdb_id, title, original_title, year, kind, genres, plot, poster_url, runtime, PK(user_id, upload_id, id))` — columns mirror local `titles`.
- `user_ratings(user_id, upload_id, title_id, site, raw_value, normalized, observed_at, PK(user_id, upload_id, title_id, site))` — only ratings attached to recommendation titles in the snapshot.
- `upload_skips(user_id, upload_id, title_id, skipped_at, PK(user_id, upload_id, title_id))` — staged first-sync skips, cascade-deleted with the upload.
- `user_recommendations(user_id, upload_id, title_id, rank_score, score, base_score, quality, source_count, site_mask, genres_text, signals, updated_at, PK(user_id, upload_id, title_id))` — columns mirror local `recommendations`; `genres_text` is derived server-side from the title's genres.
- `user_skips(user_id, title_id, skipped_at, PK(user_id, title_id))` — independent of upload so skips survive refreshes and are hidden if a title leaves/returns.
- `sync_tokens(id PK, user_id, token_hash UNIQUE, prefix, label, created_at, last_used_at)`.

Indexes: `user_recommendations(user_id, upload_id, rank_score DESC)`, `sync_tokens(user_id)`. Other primary keys cover their access paths.

`accounts` row is created lazily by mutations (`criteria`, token create, sync start); read endpoints treat a missing row as empty state. Deleting synced data deletes child rows/uploads, skips, criteria, consent record, tokens, and the account row for that user; identity stays in Clerk until deleted there (with the webhook cleaning any remaining rows).

### Snapshot format and sync protocol

Shared pure TypeScript module `src/recs/snapshot.ts` (used by CLI, Worker, tests):

```ts
schemaVersion: 1
manifest: {
  schemaVersion: 1,
  generatedAt: ISO string,
  counts: { recommendations: number, ratings: number, skips: number },
  meta: { totalTitles, totalRatings, lastRefreshAt, recommendationsUpdatedAt, sourceStatuses, ... },
  profile: HistoryProfile
}
recommendations: RecommendationRecord[]   // includes skipped picks too; title + signals + scores
ratings: { titleId, site, rawValue, normalized, observedAt }[] // ratings for snapshot rec titles
skips: { titleId, skippedAt }[]           // local skips, applied only on first commit
```

- Snapshot exporter in `RecsStore` (`exportRecsSnapshot`) is read-only. It exports **all current recommendations including skipped ones**, so the Skipped tab and future unskip work; `meta` is the local `getMetaData()` (excluding skips), `profile` is `getProfile()` (full rated-library aggregates), and skips are all local `skipped_titles` rows. Ratings uploaded are only those for recommendation titles; no full rating library, handles, config, cookies, reviews, diary, or raw files are sent. `sourceStatuses` error text is length-bounded.
- The Worker recomputes the dynamic part of `/api/meta` from active recommendations excluding current skips (counts, kinds, years, genres, countries, sources) and merges static fields (`totalTitles`, `totalRatings`, `lastRefreshAt`, `recommendationsUpdatedAt`, `sourceStatuses`), so skips immediately adjust badges/options/counts exactly like local. To stay inside the 10 ms CPU budget, the meta query selects only the small aggregate columns (`kind`, `year`, `genres`, `site_mask`, plus `json_extract(signals, '$.kp.countries')`), not full signal/poster/plot blobs, and the snapshot cap is 2,000 recommendations (currently ~321). A test exercises the 2,000-row path.
- Limits enforced by Worker: `schemaVersion` must be 1; snapshot ≤ 2,000 recommendations, ≤ 12,000 ratings, and ≤ 5,000 skips; batches ≤ 100 recommendations, ≤ 500 ratings, or ≤ 500 skips; start/commit body ≤ 128 KB, batch body ≤ 256 KB; strings and JSON blobs bounded. All wire rows are validated before storage. The CLI fails clearly before upload if a local snapshot exceeds a limit.
- Preflight: `POST /api/sync/start` validates the manifest, deletes any previous non-active upload for that user (cascade, including staged skips), inserts a new upload row in `uploading` state, returns `{ uploadId, limits }`.
- Upload: `POST /api/sync/:uploadId/batches` with `{ kind: "recommendations" | "ratings" | "skips", items }`; idempotent `INSERT OR REPLACE` keyed by snapshot/upload. Recommendation rows also derive and insert their `user_titles` row. Ratings and skips are staged in their upload tables; ratings must target titles in the same upload (enforced at commit). Skips are uploaded in their own batches so large skip sets never bloat the commit body.
- Commit: `POST /api/sync/:uploadId/commit` (empty JSON body). Verifies uploaded row counts equal manifest counts for recommendations, ratings, and skips, and that ratings have matching titles; rejects incomplete uploads with `409` and leaves the old snapshot active. On success, one D1 batch: if the account had no prior active snapshot, copy staged `upload_skips` into `user_skips` (`INSERT OR IGNORE ... SELECT`); set `accounts.active_upload_id`/`last_sync_at`; mark upload committed; delete older uploads for the user (cascade removes old snapshot rows and staged skips). On later syncs staged skips are validated but ignored. Commit is idempotent if the same upload is already active. The previous snapshot remains readable until the atomic switch.
- Authentication: `Authorization: Bearer msr_<32 random bytes base64url>`. Only SHA-256 hash, prefix, and metadata are stored. Token verification is constant-flow by hashing and lookup; `last_used_at` updates on start. Bearer endpoints ignore Clerk cookies. Creation requires a Clerk session + same-origin mutation guard; tokens are listed by prefix/label/timestamps, shown in plaintext once at creation, revocable, max 20 per user.
- CLI `moviesync recs push`:
  - Flags `--server <url>` (default `https://movies.alexjust.xyz`; env `MOVIESYNC_RECS_SERVER`) and `--token <token>` (env `MOVIESYNC_RECS_TOKEN`). HTTPS required except loopback `http://127.0.0.1` for tests/dev. `--home` works; `--config`, `--existing`, `--yes`, `--limit`, `--verbose`, `--port` rejected for push. No Chrome or config needed.
  - Reads local `recs.sqlite3` (helpful error if missing), exports snapshot, uploads recommendations, ratings, and skip batches sequentially (skips are still uploaded so manifest counts are complete), then commits. Retries network/5xx/429 twice with short backoff; 4xx fails immediately with server error. Never prints the token. Prints a concise summary (picks, ratings, skips, server).
  - Local skips are imported on first commit only. After linking, hosted skips are managed on the web and later pushes do not overwrite or re-import local skips (staged skips are ignored by the server after the first snapshot).

### Hosted API and query reuse

Shared pure modules extracted from existing code, with local server/store re-exporting/using them so behavior stays identical:

- `parseRecommendationsQuery` + `BadRequestError` moved to `src/recs/query-params.ts`; `server.ts` re-exports for compatibility.
- SQL filter/sort builder (`buildRecommendationFilter`) + row mappers (`rowToRecommendation`, `rowToTitleMeta`) and sort map moved to `src/recs/query.ts` / `src/recs/records.ts`; `RecsStore` uses them; hosted queries use the same builder with `(user_id, upload_id)` scope and `user_skips` exclusion.
- `buildMetaData` pure aggregator shared by local `getMetaData()` and hosted `/api/meta`; `buildHistoryProfile` already pure and reused for empty profile. `genresText`/`normGenre` shared for snapshot import and query filtering.
- Local `server.ts` only adds `GET /api/config → { hosted: false }`; all existing routes/behavior unchanged.

Hosted endpoints (all JSON, `cache-control: no-store`, security headers):

| Route | Auth | Behavior |
| --- | --- | --- |
| `GET /api/config` | public | `{ hosted: true, accountsUrl, clerkFrontendApi, clerkPublishableKey }` |
| `GET /api/health` | public | `{ ok: true }` |
| `POST /api/webhooks/clerk` | Clerk signature | verifies webhook; on `user.deleted` wipes that user's D1 rows; ignores other events with 200 |
| `GET /api/me` | Clerk | `{ user, criteria, hasSnapshot, lastSyncAt, syncConsentAt }` |
| `PUT /api/me/criteria` | Clerk + same-origin JSON | validates criteria via `parseRecommendationsQuery`, stores canonical query string (≤ 4096 chars), returns `{ criteria }` |
| `GET /api/me/tokens` | Clerk | list token metadata (never hashes/plaintext) |
| `POST /api/me/tokens` | Clerk + same-origin JSON | requires `{ consent: true, consentVersion: 1 }` for a user's first token (recorded in `accounts.sync_consent_at`/`consent_version`); creates token, returns plaintext once + metadata |
| `DELETE /api/me/tokens/:id` | Clerk + same-origin JSON | revoke own token; `404` unknown |
| `DELETE /api/me/data` | Clerk + same-origin JSON | wipe all hosted data for user (including tokens, criteria, consent record) |
| `GET /api/recommendations` | Clerk | same query params/response shape as local; active snapshot only; empty page if no snapshot |
| `GET /api/titles/:id` | Clerk | same detail shape as local for snapshot titles; `404` otherwise |
| `GET /api/skipped` | Clerk | active snapshot recs joined with user skips, same ordering/shape |
| `GET /api/profile` | Clerk | stored snapshot profile; empty profile if none |
| `GET /api/meta` | Clerk | recomputed dynamic meta + static snapshot fields; empty meta if none |
| `POST/DELETE /api/titles/:id/skip` | Clerk + same-origin JSON | account-scoped skip/unskip of active rec; same response statuses as local |
| `POST /api/sync/start`, `/api/sync/:uploadId/batches`, `/api/sync/:uploadId/commit` | sync token | snapshot upload protocol above (`commit` takes `{}`) |

Same-origin mutation guard (Clerk routes): require `Content-Type: application/json`, `Origin` equal to request origin, and `Sec-Fetch-Site` `same-origin` or `none`; otherwise `403`/`415`. Sync token routes require JSON but no Origin (CLI). Clerk webhook is signature-verified and has no session/origin guard. Unknown `/api/*` returns 404 JSON; wrong methods 405 with Allow.

### Frontend (shared local/hosted)

The existing static files remain the UI; hosted mode is detected via `/api/config` before rendering.

- Local mode keeps the exact current behavior: localStorage criteria, same copy, same skip semantics, no account UI visible, no Clerk script loaded.
- Hosted boot: fetch `/api/config`, load ClerkJS from the returned FAPI host, initialize with the publishable key and `telemetry: false`, and call `load()`. If there is no Clerk user, show a signed-out panel with Sign in / Create account links (and no data calls); the Clerk SDK handles the return handshake. If signed in, API helpers attach the current Clerk session token as a Bearer header; a `401` drops back to the signed-out panel. Account Portal links use `accountsUrl` and preserve the current URL in `redirect_url`.
- Hosted signed-in: topbar shows account email/name, Account link (Clerk portal), and Sign out (via `clerk.signOut()`). Existing Picks/Skipped/Profile tabs work against the user-scoped API.
- Criteria persistence: hosted mode loads criteria from `/api/me`; explicit URL criteria still win; otherwise saved account criteria restore and rewrite the URL. Editing/saving criteria debounces and `PUT`s to the server (flush on pagehide with keepalive); Reset sends empty criteria. Local mode still writes `localStorage` only.
- Hosted onboarding: with no snapshot, Picks shows a clear "Sync your ratings from your computer" empty state with the three steps and points to Profile → Sync. Empty meta/profile responses keep all tabs renderable.
- Profile "Sync from your computer" panel (hosted only): short plain-language privacy disclosure (what is uploaded, what never is, how to delete it), required consent checkbox on first token creation (recorded server-side), last sync time, last refresh info, create-token form, one-time token reveal with copy button and exact command (`MOVIESYNC_RECS_TOKEN=… moviesync recs push`), token list with prefix/last-used/revoke, and "Delete synced data" with confirmation. Account panel holds Manage account + Sign out. No separate hosted export endpoint in v1: the local CLI database remains the user's complete source/export, and the hosted copy can be regenerated by pushing again.
- Existing low-contrast/flat styling is extended using current CSS tokens/components; new controls keep WCAG AA contrast and keyboard/focus behavior. No new frontend framework or build step.
- Skip/skipped copy adapts slightly in hosted mode ("hidden from your picks" vs "hidden locally from picks on this device").

### Security, privacy, and failure handling

- No secrets in repo; `.dev.vars`/Wrangler state git-ignored. No config handles, cookies, tokens, or raw site exports are uploaded. Hosted sync tokens are hashed; Clerk session tokens are sent only as Bearer headers over HTTPS and never logged; Clerk manages its own browser cookies.
- Account scoping is enforced only from authenticated `user_id` on every query/mutation; IDOR tests cover cross-user reads/writes. No CORS headers. Body sizes and counts bounded.
- Local CSP stays self-only and unchanged. Hosted CSP in `_headers`/Function responses adds only the Clerk FAPI host, Clerk challenge/protect/telemetry-free requirements, `style-src 'unsafe-inline'` (Clerk CSS-in-JS), and `worker-src 'self' blob:`, while keeping `object-src 'none'`, frame deny, base-uri none, and form-action self. Plus `nosniff`, `no-referrer`, frame deny, CORP; HSTS at Cloudflare/Pages edge.
- D1 outage / unexpected error returns generic 500 JSON and logs only error message (no tokens/cookies); CLI/mutations never leave a half-active snapshot (staging + atomic commit). Old snapshot remains on failed sync. Local app unaffected if hosted service is down.
- Delete-synced-data removes all user rows in D1; UI confirms and signs user out of data view back to empty state. The Clerk `user.deleted` webhook performs the same cleanup when identity is deleted in Clerk. Local CLI retains the user's source data and remains the export.

## Testing and verification

- `npm test` (Node test runner, no Bun migration) keeps all 254 existing tests passing, plus new tests:
  - Snapshot export: counts, includes skipped picks, ratings only for rec titles, skips, meta/profile shape, no config/Chrome access.
  - D1 schema applied via a test-only in-memory `node:sqlite` adapter implementing the D1 prepare/bind/all/first/run/batch subset; migration SQL is the single source of truth.
  - Hosted app integration tests with fake `AuthService`: auth gating, `/api/me`, criteria validation/persistence, consent-gated token creation, token lifecycle (hash not plaintext, revoke, limit), full sync flow (start → recommendation/rating/skip batches → commit), incomplete commit 409, old snapshot remains active, first-sync skip import, later skip ownership, skip batching beyond a single commit body, account isolation, same-origin/content-type guards, dynamic meta after skips (including the 2,000-row cap), empty states, signed webhook `user.deleted` cleanup, delete data, error statuses.
  - CLI push tests: batching (including 5,000 skips), retry, auth header, token never logged, server/token validation, full end-to-end push from a seeded local store into the hosted app via a local loopback bridge.
  - Shared query/record refactor covered by existing and new parity tests (hosted results match local `RecsStore` for representative filters/sorts/pages).
- `npm run typecheck` covers `src/**/*.ts`, `functions/**/*.ts`, and `test/**/*.ts` (hosted code uses narrow local D1/Pages types to avoid conflicting global Workers types).
- `qlty check --all` and `qlty fmt --all` clean.
- Browser QA: existing flat/contrast/mobile audit still passes on local mode; hosted mode tested in a harness with a fake Clerk SDK/auth bridge against the real app handler for signed-out, onboarding, consent + token creation/revoke, criteria persistence across reload, skip/unskip, sync panel, delete, and CSP/console cleanliness (Clerk domains allowed, no other external requests). Final deployed smoke test on `https://movies.alexjust.xyz` once credentials/DNS are configured, including a real Clerk sign-in and `moviesync recs push`.
- README: document hosted app usage, `recs push`, tokens, account/privacy model, sync behavior, API additions, deployment, and the exact Namecheap DNS records. No breaking changes to existing docs.

## Deployment rollout (needs external accounts/access)

1. Implement + tests on a feature branch; open PR (do not merge until reviewed).
2. Create Cloudflare Pages project `moviesync-recs` and D1 `moviesync-recs`; apply migration; set env/secrets; deploy to `*.pages.dev`.
3. Add custom domain `movies.alexjust.xyz` to Pages; add Namecheap CNAME `movies → moviesync-recs.pages.dev`; verify HTTPS.
4. Create Clerk production instance with primary domain `movies.alexjust.xyz`; add Clerk's Namecheap CNAMEs; set production keys/secrets; redeploy. Add the Clerk webhook endpoint `https://movies.alexjust.xyz/api/webhooks/clerk` subscribed to `user.deleted`; store its signing secret as `CLERK_WEBHOOK_SIGNING_SECRET`.
5. Run a real sync from local `recs.sqlite3` (after accepting the in-app sync disclosure/consent), verify picks/filters/skips/profile/account isolation, sign-out, token revoke, delete synced data, webhook cleanup, and security headers on the live domain.
6. If Cloudflare/Clerk account access isn't available in this environment, stop after code/tests and hand over exact commands/records to the user; no fake deployment claims.

## Open decisions left to the builder (sensible defaults, not blocking)

- Exact Hono middleware structure and whether `@clerk/backend` is wrapped directly vs a tiny adapter module.
- Exact validation helper style (hand-written validators vs a small schema dependency); prefer no new validation framework unless it materially shortens code.
- Exact `wrangler.toml` field layout and deployment script names, verified against installed Wrangler 4.x.
- Exact CSS for new panels using existing tokens; follow the existing flat accessible style.
- Whether the frontend queues/debounces criteria as `PUT` only or also keeps a local cache; server remains source of truth in hosted mode.
