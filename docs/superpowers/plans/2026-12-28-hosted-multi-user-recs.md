# Hosted Multi-User Recs Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn Moviesync Recs into a free hosted multi-user web app at `https://movies.alexjust.xyz` where each user signs in, pushes a sanitized snapshot from their local CLI, and has picks, filters, skips, and profile persisted to their own account.

**Architecture:** Local CLI keeps scraping/scoring and pushes a versioned snapshot to Cloudflare Pages Functions (Workers runtime) backed by D1; ClerkJS manages browser sessions and `@clerk/backend` verifies bearer tokens. The existing static UI is shared by local and hosted modes, selected via `/api/config`; local mode and its strict self-only CSP stay unchanged.

**Tech Stack:** Node 26 native TypeScript + `node:test`, Hono 5, `@clerk/backend` 3, ClerkJS 6, Cloudflare Pages Functions + D1, Wrangler 4 (dev dependency).

**Spec:** [docs/superpowers/specs/2026-12-28-hosted-multi-user-recs-design.md](../specs/2026-12-28-hosted-multi-user-recs-design.md)

## Global Constraints

- Existing local CLI behavior, local server API, local SQLite schema, localStorage criteria, local skip behavior, and the local self-only CSP must remain non-breaking; hosted behavior is additive.
- Stay on Node 26's native test runner (`npm test`), `npm run typecheck`, `qlty fmt --all`, and `qlty check --all`; do not introduce Bun.
- Free stack only: Cloudflare Pages + D1 + Clerk Hobby, no paid add-ons, no card-required services; Namecheap DNS stays in place via CNAMEs (do not move nameservers).
- No site handles, cookies, tokens, passwords, config, raw exports, reviews, or diary data leave the user's machine. Sync tokens are stored hashed. Secrets stay in git-ignored `.dev.vars` / Wrangler secrets.
- Snapshot limits: ≤ 2,000 recommendations, ≤ 12,000 ratings, ≤ 5,000 skips; batches ≤ 100 recommendations / 500 ratings / 500 skips; start/commit body ≤ 128 KB (commit ≤ 8 KB), batch body ≤ 256 KB; criteria ≤ 4,096 chars; 20 sync tokens/user; 60-char token label.
- Hosted sync token format is `msr_` + 43 base64url chars (32 random bytes); prefix shown in UI is first 12 chars; consent version is `1`.
- Hosted CSP must allow only self plus Clerk requirements in `_headers`/API responses; local CSP stays exactly as-is.
- All hosted handlers stay thin (10 ms Workers CPU), queries are account-scoped by authenticated `user_id`, and no new external frontend dependencies are added beyond ClerkJS loaded from the Clerk FAPI.

## Review Focus

1. **Local mode regression after shared-UI/auth changes:** local `http://127.0.0.1:4310/` must still use localStorage only, hide all account UI, keep the strict CSP, and keep exact local skip copy. Pinned by `test/recs-server.test.ts` config/CSP assertions and Task 9 browser QA.
2. **Cross-account IDOR / confused-deputy requests:** user B must not read, skip, unskip, commit, or delete user A's data, and a valid sync token must never authorize a different user's upload ID. Pinned by Task 7 IDOR tests and Task 6 wrong-user commit tests.
3. **Interrupted/retried sync and old-snapshot safety:** lost responses, retried batches/commit, count mismatches, orphan ratings, and concurrent failed uploads must never replace the active snapshot; older snapshot remains readable until commit. Pinned by Task 6 tests and Task 8 end-to-end push.
4. **Hostile/malformed input at HTTP edges:** oversized/non-JSON bodies, invalid query/criteria, bad bearer token, missing/wrong Origin, wrong `Sec-Fetch-Site`, invalid webhook signature, and snapshot counts over limits must fail with 4xx/401/403/409/413/415 and no 500/secret leak. Pinned by Tasks 2, 5, 6, 7 tests.
5. **Skip and meta semantics across refreshes:** first-sync local skips import once, later web skips survive later pushes, skipped titles disappear from picks/meta/filter options, and unskipping restores them; large skip sets still upload in batches. Pinned by Task 6, 7, 8 tests.

---

### Task 1: Extract shared query, record, meta, and query-param modules

**Files:**

- Create: `src/recs/query.ts`
- Create: `src/recs/records.ts`
- Create: `src/recs/meta.ts`
- Create: `src/recs/query-params.ts`
- Modify: `src/recs/db.ts`
- Modify: `src/recs/server.ts`
- Create: `test/recs-query.test.ts`

**Interfaces:**

- Consumes: existing types in `src/recs/types.ts`, `justwatchSearchUrl` from `src/recs/links.ts`.
- Produces:
  - `src/recs/query.ts`: `type SqlValue = string | number | null`; `const RECOMMENDATION_SORTS: readonly RecSort[]`; `const RECOMMENDATION_SELECT_COLUMNS: string`; `normGenre(value: string): string`; `genresText(genres: string[]): string`; `escapeLike(value: string): string`; `parseJson<T>(value: unknown, fallback: T): T`; `optionalNumber(value: unknown): number | undefined`; `clampInt(value: number, min: number, max: number): number`; `interface RecommendationFilter { where: string[]; params: SqlValue[]; orderBy: string; limit: number; offset: number }`; `buildRecommendationFilter(query?: RecommendationsQuery): RecommendationFilter` (uses aliases `r` and `t`; does not add skip/user scope).
  - `src/recs/records.ts`: `rowToTitleMeta(row: Record<string, unknown>): RecTitleMeta`; `rowToRecommendation(row: Record<string, unknown>): RecommendationRecord`.
  - `src/recs/meta.ts`: `interface MetaRecommendationRow { kind: unknown; year: unknown; genres: unknown; countries?: unknown; siteMask: unknown }`; `interface MetaDataInput { recommendations: MetaRecommendationRow[]; skippedCount: number; totalTitles: number; totalRatings: number; lastRefreshAt: string | null; recommendationsUpdatedAt: string | null; sourceStatuses: SourceStatus[] }`; `interface RecsMeta { totalRecommendations: number; skippedCount: number; kinds: { film: number; tv: number }; minYear?: number; maxYear?: number; genres: { name: string; count: number }[]; decades: { decade: number; count: number }[]; countries: { name: string; count: number }[]; sources: { site: RecSite; label: string; count: number }[]; totalTitles: number; totalRatings: number; lastRefreshAt: string | null; recommendationsUpdatedAt: string | null; sourceStatuses: SourceStatus[] }`; `buildMetaData(input: MetaDataInput): RecsMeta`.
  - `src/recs/query-params.ts`: `class BadRequestError extends Error`; `parseRecommendationsQuery(params: URLSearchParams): RecommendationsQuery`.
- `src/recs/server.ts` re-exports `parseRecommendationsQuery` for compatibility; local API behavior/SQL results are identical.
- `RecsStore.queryRecommendations`, `getMetaData`, `getTitleDetail` use the shared modules; `getMetaData(): RecsMeta`.

- [ ] **Step 1: Write failing shared-module tests** in `test/recs-query.test.ts`

Assertions:

- `buildRecommendationFilter({ q: "50%_off", genres: ["Sci-Fi", "Drama"], genreMode: "all", excludeGenres: ["Horror"], countries: ["США"], minImdbRating: 7.5, minVotes: 1000, votesSource: "imdb", sources: ["imdb", "kinopoisk"], sourceMode: "all", sort: "title", limit: 500, offset: -3 })` yields escaped `LIKE` params (`%50\\%\\_off%`), `genreMode` `AND` clauses, `json_each(r.signals, '$.kp.countries')`, two source mask params, `orderBy` starting `t.title COLLATE NOCASE ASC`, `limit === 100`, `offset === 0`.
- `genresText(["Sci-Fi", " sci-fi ", "Drama"]) === "|sci-fi|drama|"`; `normGenre("  Sci   Fi ") === "sci fi"`.
- `rowToRecommendation`/`rowToTitleMeta` derive `justwatchUrl`, `countries` from `signals.kp.countries`, `baseSourceCount`, and omit missing optional fields.
- `buildMetaData` over two rows (one film with `genres: '["Drama","Sci-Fi"]'`, `countries: ["США"]`, `siteMask: 5`, `year: 1999`; one TV `genres: '[]'`, `countries: []`, `siteMask: 0`, no year) returns `totalRecommendations: 2`, `kinds: {film:1,tv:1}`, `minYear:1999`, `maxYear:1999`, genre/country/decade/source counts, and passes through static fields/skippedCount.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `node --test test/recs-query.test.ts`
Expected: FAIL because the modules do not exist.

- [ ] **Step 3: Implement the shared modules and switch `db.ts`/`server.ts` to them**

Move the existing private helpers/query-building/mappers/parsers verbatim, preserving exact SQL strings and error messages. `db.ts` adds its local skip condition `NOT EXISTS (SELECT 1 FROM skipped_titles s WHERE s.title_id = r.title_id)` around `buildRecommendationFilter`; hosted queries will add their own scope later. Do not change public behavior.

- [ ] **Step 4: Run tests and verification**

Run: `node --test test/recs-query.test.ts`, then `npm run typecheck`, `npm test`.
Expected: new tests PASS; all existing 254 tests PASS; typecheck clean.

- [ ] **Step 5: Commit**

```bash
git add src/recs/query.ts src/recs/records.ts src/recs/meta.ts src/recs/query-params.ts src/recs/db.ts src/recs/server.ts test/recs-query.test.ts
git commit -m "refactor: share recommendation query and meta logic"
```

---

### Task 2: Snapshot contract, validators, and local exporter

**Files:**

- Create: `src/recs/snapshot.ts`
- Create: `src/recs/snapshot-validate.ts`
- Modify: `src/recs/db.ts`
- Create: `test/recs-snapshot.test.ts`
- Create: `test/recs-snapshot-validate.test.ts`

**Interfaces:**

- Consumes: `RecommendationRecord`, `HistoryProfile`, `RecSite`; `parseRecommendationsQuery` from Task 1.
- Produces in `src/recs/snapshot.ts`:
  - `const SNAPSHOT_SCHEMA_VERSION = 1`
  - `const SNAPSHOT_LIMITS = { maxRecommendations: 2000, maxRatings: 12000, maxSkips: 5000, maxRecommendationsPerBatch: 100, maxRatingsPerBatch: 500, maxSkipsPerBatch: 500, maxStartBodyBytes: 131072, maxBatchBodyBytes: 262144, maxCommitBodyBytes: 8192, maxCriteriaLength: 4096, maxTokensPerUser: 20, maxTokenLabelLength: 60, consentVersion: 1 } as const`
  - `interface SnapshotSourceStatus { task: string; ok: boolean; lastAttemptAt: string; lastSuccessAt?: string; itemCount: number; error?: string }`
  - `interface SnapshotMeta { totalTitles: number; totalRatings: number; lastRefreshAt: string | null; recommendationsUpdatedAt: string | null; sourceStatuses: SnapshotSourceStatus[] }`
  - `interface SnapshotRating { titleId: string; site: RecSite; rawValue: string; normalized: number; observedAt: string }`
  - `interface SnapshotSkip { titleId: string; skippedAt: string }`
  - `interface SnapshotCounts { recommendations: number; ratings: number; skips: number }`
  - `interface SnapshotManifest { schemaVersion: 1; generatedAt: string; counts: SnapshotCounts; meta: SnapshotMeta; profile: HistoryProfile }`
  - `interface RecsSnapshot { manifest: SnapshotManifest; recommendations: RecommendationRecord[]; ratings: SnapshotRating[]; skips: SnapshotSkip[] }`
  - `type SnapshotBatchKind = "recommendations" | "ratings" | "skips"`
  - `RecsStore.exportRecsSnapshot(generatedAt?: string): RecsSnapshot` (read-only; throws `Error` with limit name if local counts exceed limits; `generatedAt` defaults to `new Date().toISOString()`).
- Produces in `src/recs/snapshot-validate.ts`:
  - `class SnapshotValidationError extends Error`
  - `parseSnapshotManifest(value: unknown): SnapshotManifest`
  - `type ValidatedSnapshotBatch = { kind: "recommendations"; items: RecommendationRecord[] } | { kind: "ratings"; items: SnapshotRating[] } | { kind: "skips"; items: SnapshotSkip[] }`
  - `parseSnapshotBatch(value: unknown): ValidatedSnapshotBatch`
  - `parseCommitBody(value: unknown): Record<string, never>`
  - `parseCriteriaBody(value: unknown): string` (returns canonical `URLSearchParams.toString()`, validates via `parseRecommendationsQuery`, max 4096 chars)
  - `parseTokenCreateBody(value: unknown): { label: string; consent: boolean; consentVersion?: number }` (default label `"CLI token"`, max 60 chars; rejects non-boolean consent, non-integer version)
  - All validators throw `SnapshotValidationError` with specific messages; they never throw raw `TypeError`.

**Validator rules (pin these):**

- Manifest `schemaVersion === 1`; `generatedAt` parseable date string ≤ 40 chars; counts integers within limits; `meta` only the 5 fields with `totalTitles/totalRatings` non-negative integers, nullable date strings, and `sourceStatuses` ≤ 30 entries with task ≤ 80 chars, booleans, optional timestamps ≤ 40 chars, integer itemCount, optional error ≤ 300 chars; `profile` plain object/JSON ≤ 64 KB.
- Recommendation items: plain object; title `{id: non-empty ≤300, title: non-empty ≤500, kind: film|tv, genres: string[] ≤50 items each ≤60 chars, plot: string ≤10000}` + optional `originalTitle ≤500`, `year` integer 1800–2200, `imdbId ≤40`, `posterUrl ≤2000`, `runtime` finite 0–100000; ignore incoming `justwatchUrl`/`countries`; numeric `rankScore`, `score`, `baseScore` finite; optional `quality` finite; `sourceCount` integer 0–100; `updatedAt` string ≤40; `signals` plain object whose `JSON.stringify` is ≤65,536 chars; `historyAffinity` optional finite. Rebuild returned item with only expected fields.
- Rating items: `titleId` ≤300, `site` one of `REC_SITES`, `rawValue` string ≤200, `normalized` finite 0–10, `observedAt` string ≤40.
- Skip items: `titleId` ≤300, `skippedAt` string ≤40.
- Batch body: `{ kind, items }`, items array within per-kind batch limits; extra fields ignored. Commit body must be a plain object (not array/null) and is returned as `{}`.

- [ ] **Step 1: Write failing exporter tests** in `test/recs-snapshot.test.ts`

Seed an in-memory `RecsStore` with three rated titles (two current picks, one rated-only), one skipped pick, ratings on a pick and the rated-only title, and a failing `sourceStatus` error longer than 300 chars. Assert:

- `exportRecsSnapshot("2026-12-28T00:00:00.000Z")`: `manifest.schemaVersion === 1`, `generatedAt` fixed, counts match, recommendations include the skipped pick, ratings include only rec titles (not the rated-only rating), skips include the skipped row.
- `manifest.meta` has static fields and truncated error ≤300 chars; `manifest.profile.totalTitles >= 3`; JSON output contains no temp directory path or config handles.
- Exporting with a store whose skips exceed `maxSkips` (insert 5,001 skipped rows directly) throws an error mentioning skips/limit.

- [ ] **Step 2: Write failing validator tests** in `test/recs-snapshot-validate.test.ts`

Assert valid exported pieces round-trip through JSON; reject with `SnapshotValidationError`: version 2; counts over limit/fractional/negative; missing meta fields; malformed source statuses; non-object profile; recommendation batch with 101 items; invalid title kind/missing id/too-long plot; non-finite score; signals >64 KB; rating with `site: "bogus"` or normalized 11; skip batch with 501 items; batch kind `"bogus"`; `parseCriteriaBody({criteria: "yearFrom=2020&yearTo=2010"})` and >4096 chars; `parseCriteriaBody({criteria: "sort=bogus"})`; `parseTokenCreateBody({label: "x".repeat(61)})`; non-object commit/batch bodies.

- [ ] **Step 3: Run tests to verify they fail**

Run: `node --test test/recs-snapshot.test.ts test/recs-snapshot-validate.test.ts`
Expected: FAIL because modules/method do not exist.

- [ ] **Step 4: Implement snapshot modules and `RecsStore.exportRecsSnapshot`**

Export query includes all current recommendations (not only non-skipped) joined with titles; ratings query joins `ratings` to `recommendations`; skips query reads `skipped_titles`; `meta` comes from `getMetaData()` plus sanitized `listSourceStatuses()`; `profile` from `getProfile()`. Exporter never reads config, Chrome, or temp files.

- [ ] **Step 5: Run tests and verification**

Run: `node --test test/recs-snapshot.test.ts test/recs-snapshot-validate.test.ts`, `npm run typecheck`, `npm test`.
Expected: PASS, all existing tests still pass.

- [ ] **Step 6: Commit**

```bash
git add src/recs/snapshot.ts src/recs/snapshot-validate.ts src/recs/db.ts test/recs-snapshot.test.ts test/recs-snapshot-validate.test.ts
git commit -m "feat: add recs snapshot export and validation"
```

---

### Task 3: CLI `moviesync recs push` command and uploader

**Files:**

- Create: `src/recs/push.ts`
- Modify: `src/cli.ts`
- Modify: `test/recs-cli.test.ts`
- Create: `test/recs-push.test.ts`

**Interfaces:**

- Consumes: `RecsStore.exportRecsSnapshot`, `RecsSnapshot`, `SNAPSHOT_LIMITS` from Task 2.
- Produces in `src/recs/push.ts`:
  - `const DEFAULT_RECS_SERVER = "https://movies.alexjust.xyz"`
  - `normalizeRecsServerUrl(raw: string): string` — trims, parses URL, allows `https:` anywhere or `http:` only for `127.0.0.1`/`localhost`/`[::1]`; rejects credentials, search, hash, non-root path; returns origin without trailing slash.
  - `interface PushRecsOptions { server: string; token: string; snapshot: RecsSnapshot; fetchImpl?: typeof fetch; sleep?: (ms: number) => Promise<void> }`
  - `interface PushRecsResult { uploadId: string; syncedAt: string; counts: SnapshotCounts }`
  - `pushRecsSnapshot(options: PushRecsOptions): Promise<PushRecsResult>` — calls `POST /api/sync/start`, batches recommendations (100), ratings (500), skips (500) to `POST /api/sync/:uploadId/batches` with `{kind, items}`, then `POST /api/sync/:uploadId/commit` with `{}`; `Authorization: Bearer <token>` on every request; retries network errors/429/5xx twice using delays 250ms/750ms; immediate failure on other 4xx with server `{error}` if JSON; never includes token in thrown messages.
  - `interface RunRecsPushOptions { dbPath: string; server: string; token: string; fetchImpl?: typeof fetch; sleep?: (ms: number) => Promise<void>; write?: (line: string) => void }`
  - `runRecsPush(options: RunRecsPushOptions): Promise<PushRecsResult>` — throws helpful error if db file missing; normalizes server; opens `RecsStore`, exports snapshot, closes in `finally`, pushes, writes `Synced to <server>: <n> picks, <n> ratings, <n> skips.`
- `src/cli.ts`: `RecsAction` includes `"push"`; `CliArgs` adds `server?: string; token?: string`; usage adds `moviesync recs push [--server <url>] [--token <token>]` and notes `MOVIESYNC_RECS_SERVER` / `MOVIESYNC_RECS_TOKEN`; `--server`/`--token` valid only with `recs push` (env fallbacks); `recs push` rejects `--yes`, `--limit`, `--verbose`, `--existing`, `--config`, `--port`; dispatch happens before config/Chrome like `recs serve`; missing token throws `UsageError`.

- [ ] **Step 1: Write failing CLI parsing tests** in `test/recs-cli.test.ts`

Add tests: parsing `["recs","push","--server","https://example.test","--token","msr_x"]` yields action `push`, server/token; `["recs","push","-h"]` action push + help; rejects `recs push --yes`, `--limit 1`, `--verbose`, `--existing`, `--config x`, `--port 4000`, `recs serve --token x`, `recs refresh --server x`; usage contains `recs push`, `--server`, `--token`, `MOVIESYNC_RECS_TOKEN`.

- [ ] **Step 2: Write failing uploader tests** in `test/recs-push.test.ts`

Assertions:

- `normalizeRecsServerUrl`: `https://movies.alexjust.xyz/` → `https://movies.alexjust.xyz`; `http://127.0.0.1:8788/` allowed; `http://example.com` rejected; credentials/query/hash/path rejected; garbage rejected.
- Uploader with fake fetch: snapshot with 205 recs, 501 ratings, 1200 skips emits start, 3 recommendation batches (100/100/5), 2 rating batches (500/1), 3 skip batches (500/500/200), commit `{}`; all include `authorization: Bearer msr_test`; returned counts/id/syncedAt parsed; body bodies match manifest.
- Retry: first batch returns 503 then 200 → succeeds with sleep `[250]`; 429 retried; 400 fails immediately without retry and message includes server error but never token; 401 message mentions creating a new token (and never includes token).
- `runRecsPush` missing DB rejects with message containing `moviesync recs refresh`; existing temp DB with a pick exports and calls fake fetch, writes summary line and does not write token.

- [ ] **Step 3: Run tests to verify they fail**

Run: `node --test test/recs-cli.test.ts test/recs-push.test.ts`
Expected: FAIL (unknown action/module).

- [ ] **Step 4: Implement push module and CLI wiring**

Keep local `recs refresh`/`recs serve` dispatch and outputs unchanged. In `main`, special-case `args.command === "recs" && args.recsAction === "push"` before `resolvePaths` config/Chrome setup, resolve env/flag values, and map `UsageError` to exit 2 / runtime errors to exit 1 like existing commands.

- [ ] **Step 5: Run tests and verification**

Run: `node --test test/recs-cli.test.ts test/recs-push.test.ts`, `npm run typecheck`, `npm test`.
Expected: PASS; existing CLI tests unchanged pass.

- [ ] **Step 6: Commit**

```bash
git add src/recs/push.ts src/cli.ts test/recs-cli.test.ts test/recs-push.test.ts
git commit -m "feat: add recs push command"
```

---

### Task 4: Hosted foundation — dependencies, D1 schema/test adapter, Pages entry, config/health, Clerk adapter

**Files:**

- Modify: `package.json`, `package-lock.json`, `.gitignore`, `tsconfig.json`
- Create: `wrangler.toml`
- Create: `src/hosted/migrations/0001_init.sql`
- Create: `src/hosted/d1.ts`
- Create: `src/hosted/errors.ts`
- Create: `src/hosted/http.ts`
- Create: `src/hosted/env.ts`
- Create: `src/hosted/auth.ts`
- Create: `src/hosted/clerk.ts`
- Create: `src/hosted/app.ts`
- Create: `functions/api/[[path]].ts`
- Create: `src/recs/web/_headers`
- Create: `test/helpers/d1-sqlite.ts`
- Create: `test/hosted-foundation.test.ts`

**Interfaces:**

- `package.json` dependencies: `hono` `^5.0.6`, `@clerk/backend` `^3.41.0`; devDependency `wrangler` `^4.177.0`; scripts `"hosted:dev": "wrangler pages dev src/recs/web"`, `"hosted:migrate": "wrangler d1 migrations apply moviesync-recs --remote"`, `"hosted:deploy": "wrangler pages deploy src/recs/web --project-name moviesync-recs --branch main"`.
- `.gitignore` adds `.dev.vars`, `.wrangler/`. `tsconfig.json` includes `functions/**/*.ts`.
- `src/hosted/d1.ts`: narrow `D1Value = string | number | null`; `D1PreparedStatement` with `bind(...values: D1Value[])`, `first<T>(column?: string): Promise<T | null>`, `all<T>(): Promise<{ results: T[] }>`, `run(): Promise<{ success: boolean; meta: { changes?: number } }>`; `D1Database` with `prepare(sql)` and `batch<T>(statements: D1PreparedStatement[]): Promise<Array<{ results?: T[]; success: boolean; meta?: { changes?: number } }>>`.
- `src/hosted/errors.ts`: `class HttpError extends Error { constructor(readonly status: number, message: string) }`.
- `src/hosted/http.ts`: `HOSTED_SECURITY_HEADERS: Record<string, string>` (hosted CSP plus `x-content-type-options: nosniff`, `referrer-policy: no-referrer`, `x-frame-options: DENY`, `cross-origin-resource-policy: same-origin`), `NO_STORE_HEADERS`, `readBoundedJson(request: Request, maxBytes: number): Promise<unknown>`, `readBoundedText(request: Request, maxBytes: number): Promise<string>`, `assertSameOriginJson(request: Request, expectedOrigin: string): Promise<void>`.
  - Hosted CSP exact: `default-src 'self'; script-src 'self' https://clerk.movies.alexjust.xyz https://challenges.cloudflare.com; style-src 'self' 'unsafe-inline'; img-src 'self' https: data: https://img.clerk.com; connect-src 'self' https://clerk.movies.alexjust.xyz https://*.protect.clerk.com:*; frame-src 'self' https://challenges.cloudflare.com https://*.protect.clerk.com; worker-src 'self' blob:; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; object-src 'none'`.
  - `readBoundedJson` checks `content-length` then streams chunks with byte cap, rejects oversize with `HttpError(413, "Request body too large")`, invalid JSON with `HttpError(400, "Invalid JSON body")`.
  - `assertSameOriginJson` requires `content-type` starting `application/json` (else 415), `sec-fetch-site` absent/empty/`same-origin`/`none` (else 403), and `origin` present and equal to `new URL(expectedOrigin).origin` (else 403).
- `src/hosted/env.ts`: `interface HostedEnv { DB: D1Database; APP_ORIGIN: string; CLERK_ACCOUNTS_URL: string; CLERK_FRONTEND_API: string; CLERK_PUBLISHABLE_KEY: string; CLERK_SECRET_KEY: string; CLERK_JWT_KEY?: string; CLERK_WEBHOOK_SIGNING_SECRET?: string }`.
- `src/hosted/auth.ts`: `interface AuthUser { id: string; email?: string; name?: string }`; `interface WebhookEvent { type: string; userId?: string }`; `interface AuthService { authenticate(request: Request): Promise<{ userId: string } | null>; getUser(userId: string): Promise<AuthUser>; verifyWebhook(request: Request): Promise<WebhookEvent | null> }`.
- `src/hosted/clerk.ts`: `createClerkAuth(env: HostedEnv): AuthService` using `@clerk/backend`'s `createClerkClient({ secretKey, publishableKey, jwtKey })`; `authenticate` uses `authenticateRequest(request, { authorizedParties: [env.APP_ORIGIN], acceptsToken: "session_token" })` and returns `{userId}` only when authenticated; `getUser` maps Clerk user email/name and falls back to `{id: userId}` if the Backend API fails; `verifyWebhook` uses Clerk's webhook verification with `CLERK_WEBHOOK_SIGNING_SECRET` (adapt exact SDK call to the installed @clerk/backend v3 API), maps `user.deleted` `data.id` to `userId`, and returns `null` on invalid/missing signature.
- `src/hosted/app.ts`: `createHostedApp(options: { authFor: (env: HostedEnv) => AuthService; now?: () => Date }): Hono<{ Bindings: HostedEnv; Variables: { userId: string; auth: AuthService } }>`; global security/no-store headers on all responses; JSON error handler maps `HttpError`, `BadRequestError`, `SnapshotValidationError` to `{error}` and status, else logs message and returns 500 `{error:"Internal server error"}`; routes `GET /api/config` → `{hosted:true, accountsUrl: env.CLERK_ACCOUNTS_URL, clerkFrontendApi: env.CLERK_FRONTEND_API, clerkPublishableKey: env.CLERK_PUBLISHABLE_KEY}` and `GET /api/health` → `{ok:true}`; unknown `/api/*` → 404 JSON. Hono does not emit 405 by itself: after registering each path's method handlers, register an `app.all(path)` fallback returning 405 JSON `{error:"Method not allowed"}` with the `allow` header; all later hosted routes follow this same pattern.
- `functions/api/[[path]].ts`: Pages Function `onRequest` delegates `context.request` + `context.env` to a module-level `createHostedApp({ authFor: createClerkAuth })`.
- `wrangler.toml`: `name = "moviesync-recs"`, `compatibility_date = "2026-12-28"`, `pages_build_output_dir = "src/recs/web"`, `[vars]` for `APP_ORIGIN = "https://movies.alexjust.xyz"`, `CLERK_ACCOUNTS_URL = "https://accounts.movies.alexjust.xyz"`, `CLERK_FRONTEND_API = "https://clerk.movies.alexjust.xyz"`, and `[[d1_databases]]` binding `DB`, database_name `moviesync-recs`, `database_id = "REPLACE_WITH_D1_DATABASE_ID"`, `migrations_dir = "src/hosted/migrations"`.
- `test/helpers/d1-sqlite.ts`: `createTestDb()` returns `{ db, sql, close }` where `db` implements `D1Database` over `node:sqlite` `:memory:` with `PRAGMA foreign_keys=ON`, applies `src/hosted/migrations/0001_init.sql`, `batch` runs inside a transaction, `first`/`all`/`run` match D1 shapes, and `sql(query, params?)` is a test-only raw query helper.
- Migration tables (exact names/columns from spec): `accounts`, `uploads`, `user_titles`, `user_ratings`, `user_recommendations`, `upload_skips`, `user_skips`, `sync_tokens`; child snapshot tables (`user_titles`, `user_ratings`, `user_recommendations`, `upload_skips`) have composite FK `(user_id, upload_id)` → `uploads` `ON DELETE CASCADE`; indexes `idx_user_recs_rank ON user_recommendations(user_id, upload_id, rank_score DESC)`, `idx_sync_tokens_user ON sync_tokens(user_id)`; `sync_tokens.token_hash UNIQUE`; `accounts` includes `sync_consent_at`, `consent_version`.

- [ ] **Step 1: Install dependencies and write failing foundation tests** in `test/hosted-foundation.test.ts`

Add dependencies with `npm install hono@^5.0.6 @clerk/backend@^3.41.0` and `npm install -D wrangler@^4.177.0` (pin resolved versions in lockfile). Write tests:

- `HOSTED_SECURITY_HEADERS` includes hosted CSP with `https://clerk.movies.alexjust.xyz`, `style-src 'self' 'unsafe-inline'`, `object-src 'none'`; `src/recs/web/_headers` normalized header map equals `HOSTED_SECURITY_HEADERS`; local strict CSP text is not used by hosted headers.
- `createTestDb()` creates all 8 tables/indexes; deleting an `uploads` row cascades its `user_titles`, `user_ratings`, `user_recommendations`, `upload_skips`; `batch` rolls back both statements if the second throws.
- `createHostedApp({ authFor })` with fake auth/env over `createTestDb().db`: `GET /api/config` returns exact public config JSON with hosted security/no-store headers; `GET /api/health` `{ok:true}`; unknown `/api/nope` returns 404 JSON; `POST /api/config` returns 405 JSON with `allow` header (or documented Hono behavior matching 405 JSON).
- `readBoundedJson` rejects body over cap with 413 and malformed JSON with 400; `assertSameOriginJson` rejects missing JSON content-type (415), missing/wrong origin (403), `sec-fetch-site: cross-site` (403), accepts matching origin + `same-origin` + JSON.

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test test/hosted-foundation.test.ts`
Expected: FAIL because modules do not exist.

- [ ] **Step 3: Implement schema, D1 adapter, HTTP helpers, auth adapter, app skeleton, Pages entry, config, `_headers`**

Ensure `functions/api/[[path]].ts` typechecks without `@cloudflare/workers-types`; define a local `{ request: Request; env: HostedEnv }` context type. Do not add hosted-only code to the local server or change its CSP.

- [ ] **Step 4: Verify foundation and Pages bundle build**

Run: `node --test test/hosted-foundation.test.ts`, `npm run typecheck`, `npx wrangler pages functions build --outfile /private/var/folders/d0/v0wcgsv91fs69jm0yw051nqr0000gn/T/opencode/moviesync-recs/pages-functions.js` (or equivalent current Wrangler syntax; fix any bundle/import errors).
Expected: tests PASS, typecheck clean, Pages Functions bundle builds without error.

- [ ] **Step 5: Commit**

```bash
git add package.json package-lock.json .gitignore tsconfig.json wrangler.toml src/hosted functions src/recs/web/_headers test/helpers/d1-sqlite.ts test/hosted-foundation.test.ts
git commit -m "feat: add hosted recs foundation on Cloudflare Pages and D1"
```

---

### Task 5: Hosted accounts — `/api/me`, criteria, sync tokens/consent, delete data, Clerk webhook

**Files:**

- Create: `src/hosted/repo-accounts.ts`
- Modify: `src/hosted/app.ts`
- Create: `test/hosted-accounts.test.ts`
- Create: `test/helpers/hosted-app.ts` (fake auth/env/app factory shared by hosted tests)

**Interfaces:**

- Consumes: `D1Database`, `AuthService`, `HostedEnv`, `HttpError`, `readBoundedJson`, `assertSameOriginJson`, `parseCriteriaBody`, `parseTokenCreateBody`, `SNAPSHOT_LIMITS`, `consentVersion`.
- Produces in `src/hosted/repo-accounts.ts`:
  - `interface AccountRow { userId: string; activeUploadId: string | null; criteria: string; lastSyncAt: string | null; syncConsentAt: string | null; consentVersion: number | null }`
  - `interface TokenListItem { id: string; label: string; prefix: string; createdAt: string; lastUsedAt: string | null }`
  - `getAccount(db, userId): Promise<AccountRow | null>`
  - `ensureAccount(db, userId, now): Promise<AccountRow>`
  - `saveCriteria(db, userId, criteria, now): Promise<void>`
  - `listSyncTokens(db, userId): Promise<TokenListItem[]>`
  - `createSyncToken(db, userId, label, consentVersionToRecord: number | null, now): Promise<{ token: string; item: TokenListItem }>` — enforces max 20 tokens, generates `msr_` + 32 random bytes base64url, stores SHA-256 hex hash + 12-char prefix, optionally records `sync_consent_at`/`consent_version` when null argument is a version.
  - `revokeSyncToken(db, userId, tokenId): Promise<boolean>`
  - `verifySyncToken(db, token, now, touch: boolean): Promise<{ userId: string; tokenId: string } | null>` — hashes token, looks up hash, updates `last_used_at` only when `touch`; never returns/store plaintext.
  - `wipeUserData(db, userId): Promise<void>` — deletes snapshot rows/uploads, skips, criteria/tokens/consent account row for user only.
- `test/helpers/hosted-app.ts`: `createFakeAuth(users?: Record<string, AuthUser>)`, `createHostedTestApp(options?)` returning `{ app, db, sql, auth, env, close }`; fake auth maps `Authorization: Bearer <userId-token>` (e.g. `Bearer alice` → userId `user_alice`), supports `getUser`, and `verifyWebhook` accepts header `x-test-webhook-signature: valid:<eventType>:<userId>` returning event else null.
- Hosted API additions in `src/hosted/app.ts`:
  - Auth middleware for `/api/me*` and other Clerk routes: `Authorization: Bearer <Clerk token>` verified via injected `AuthService.authenticate`; missing/invalid → 401 JSON `{error:"Unauthorized"}`. `GET /api/me` returns `{ user: await auth.getUser(userId), criteria, hasSnapshot: account?.activeUploadId != null, lastSyncAt: account?.lastSyncAt ?? null, syncConsentAt: account?.syncConsentAt ?? null }`; no account row creation on GET.
  - `PUT /api/me/criteria`: same-origin JSON; parse body via `parseCriteriaBody`; `saveCriteria`; returns `{criteria}`.
  - `GET /api/me/tokens`: returns `{tokens}`.
  - `POST /api/me/tokens`: same-origin JSON; parse via `parseTokenCreateBody`; if account has no `syncConsentAt`, require `consent === true && consentVersion === SNAPSHOT_LIMITS.consentVersion` else 400 `{error:"Sync consent is required"}`; call `createSyncToken` (recording consent version when needed); returns `{token, item}` (plaintext only here).
  - `DELETE /api/me/tokens/:id`: same-origin JSON; 200 `{revoked:true}` or 404 `{error:"Token not found"}`.
  - `DELETE /api/me/data`: same-origin JSON; `wipeUserData`; returns `{deleted:true}`.
  - `POST /api/webhooks/clerk`: public route (registered before auth middleware); read bounded text (≤128 KB, 413 if over), build a Request from the raw body/headers, call `auth.verifyWebhook`; null → 400 `{error:"Invalid webhook"}`; if `type === "user.deleted"` and `userId` then `wipeUserData(db, userId)`; always 200 `{received:true}` for valid ignored events.

- [ ] **Step 1: Write failing account/auth tests** in `test/hosted-accounts.test.ts`

Assertions:

- Unauthenticated `GET /api/me` / `PUT /api/me/criteria` / token routes → 401 JSON; invalid Bearer token → 401.
- `GET /api/me` for new user returns user email/name from fake auth, `criteria: ""`, `hasSnapshot: false`, `lastSyncAt: null`, `syncConsentAt: null`.
- Criteria: valid `PUT` stores canonical string and subsequent `GET /api/me` returns it; invalid range/sort → 400; >4096 → 400; missing JSON content-type → 415; missing/wrong Origin or `sec-fetch-site: cross-site` → 403; unauthenticated doesn't write.
- Tokens/consent: first `POST /api/me/tokens` without consent → 400 and no token; with `{consent:true,consentVersion:1}` → returns `token` matching `/^msr_[A-Za-z0-9_-]{43}$/`, `item.prefix === token.slice(0,12)`, token not present in `sync_tokens` rows (hash matches SHA-256 hex), `GET /api/me` now has `syncConsentAt`; second token without consent succeeds; label defaults/validation; list hides plaintext/hash; 20-token limit rejects 21st (400/409 exact documented); revoke own token → 200, unknown/other user's token → 404; `verifySyncToken` accepts valid original token, rejects after revoke, `last_used_at` updates only when `touch: true`.
- Webhook: invalid signature → 400; non-deleted event → 200 no deletion; valid `user.deleted` for a seeded user wipes only that user's rows (snapshot, skips, tokens, criteria/account); oversized webhook body → 413.
- `DELETE /api/me/data` wipes all rows for current user, leaves other user's rows untouched, returns `{deleted:true}`, subsequent `/api/me` is empty state with `syncConsentAt: null`; mutation guards enforced (415/403).

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test test/hosted-accounts.test.ts`
Expected: FAIL (routes/repo missing).

- [ ] **Step 3: Implement `repo-accounts.ts`, auth middleware, account/token/consent/webhook routes**

Keep all D1 queries parameterized and filter by `user_id` from auth only; never accept a userId from request bodies. Token creation returns plaintext only in the POST response; list/read queries never select `token_hash`. Hash with Web Crypto SHA-256 (`crypto.subtle.digest`) and hex-encode.

- [ ] **Step 4: Run tests and verification**

Run: `node --test test/hosted-accounts.test.ts`, `npm run typecheck`, `npm test`.
Expected: PASS; existing tests still pass.

- [ ] **Step 5: Commit**

```bash
git add src/hosted/repo-accounts.ts src/hosted/app.ts test/helpers/hosted-app.ts test/hosted-accounts.test.ts
git commit -m "feat: add hosted accounts, sync tokens, consent, and webhook cleanup"
```

---

### Task 6: Hosted snapshot upload protocol

**Files:**

- Create: `src/hosted/repo-sync.ts`
- Modify: `src/hosted/app.ts`
- Create: `test/hosted-sync.test.ts`

**Interfaces:**

- Consumes: `D1Database`, `HttpError`, `verifySyncToken`, `ensureAccount`, `parseSnapshotManifest`, `parseSnapshotBatch`, `parseCommitBody`, `ValidatedSnapshotBatch`, `SnapshotManifest`, `SnapshotCounts`, `SNAPSHOT_LIMITS`, `genresText`.
- Produces in `src/hosted/repo-sync.ts`:
  - `interface UploadRow { userId: string; uploadId: string; expectedRecommendations: number; expectedRatings: number; expectedSkips: number; generatedAt: string; metaJson: string; profileJson: string; createdAt: string; committedAt: string | null }`
  - `getUpload(db, userId, uploadId): Promise<UploadRow | null>`
  - `startUpload(db, userId, manifest, now): Promise<{ uploadId: string }>` — `crypto.randomUUID()` upload ID; ensures account row; deletes all non-active uploads for user (cascade); inserts new upload `meta_json = JSON.stringify(manifest.meta)`, `profile_json = JSON.stringify(manifest.profile)`, expected counts, generatedAt, createdAt.
  - `addUploadBatch(db, userId, uploadId, batch: ValidatedSnapshotBatch, now): Promise<void>` — 404 if upload missing; 409 if already committed; for recommendations inserts/replaces derived `user_titles` rows and `user_recommendations` rows (signals JSON string, `genres_text = genresText(title.genres)`); ratings insert/replace `user_ratings`; skips insert/replace `upload_skips`; all in one `db.batch`.
  - `commitUpload(db, userId, uploadId, now): Promise<{ syncedAt: string; counts: SnapshotCounts }>` — 404 if missing; idempotent if already committed and active; count checks against expected for recommendations/titles/ratings/skips and orphan rating check; 409 `Upload incomplete` on mismatch; D1 transaction copies staged skips to `user_skips` only when account had no active snapshot, updates `accounts.active_upload_id/last_sync_at`, marks upload committed, deletes other uploads (cascade); old snapshot stays readable until this batch succeeds.
- Routes in `app.ts` using Bearer middleware for `/api/sync/*`:
  - Bearer parsing: `Authorization: Bearer msr_...`, hash lookup via `verifySyncToken`; invalid/missing → 401 JSON with `www-authenticate: Bearer`; only `/api/sync/start` calls with `touch: true`.
  - `POST /api/sync/start`: read bounded JSON (128 KB), `parseSnapshotManifest`, `startUpload`, returns `{ uploadId, limits: { ...batch limits/body caps } }` (include `SNAPSHOT_LIMITS` values).
  - `POST /api/sync/:uploadId/batches`: read bounded JSON (256 KB), `parseSnapshotBatch`, `addUploadBatch`, returns `{ ok:true, kind, count: batch.items.length }`.
  - `POST /api/sync/:uploadId/commit`: read bounded JSON (8 KB), `parseCommitBody`, `commitUpload`, returns `{ ok:true, syncedAt, counts }`.
  - Sync token routes require JSON content-type but not Origin; sync endpoints never consult Clerk session.

- [ ] **Step 1: Write failing sync protocol tests** in `test/hosted-sync.test.ts`

Use `createHostedTestApp`, create an account/token through HTTP with fake Clerk Bearer, and build a small valid snapshot via `RecsStore.exportRecsSnapshot` or fixture (2 recs, 1 rating, 2 skips). Assertions:

- Valid token starts upload (`uploadId` UUID, limits exposed); recommendations/ratings/skips batches accepted with count response; commit returns `{ok:true,syncedAt,counts}`; DB rows active: `accounts.active_upload_id = uploadId`, `user_skips` has 2 imported skips, old non-active rows cleaned, upload `committed_at` set.
- Replaying same commit returns same `{syncedAt, counts}` (idempotent). Batch after commit → 409. Unknown upload ID for valid token → 404; another user's token using first user's upload ID → 404 and cannot read/write.
- Incomplete upload (missing rating/skip batch or wrong count) commit → 409, active snapshot remains previous upload ID, previous rows/skips untouched; starting a new upload discards the partial upload (cascade) without touching the active one.
- Second complete upload: staged skips are counted/validated but do **not** change `user_skips`; pre-existing web skips remain; old snapshot rows removed after commit; `accounts.active_upload_id` switches atomically.
- Orphan rating targeting title not in upload → 409 on commit; duplicate batches/retried batch are idempotent (upsert, counts still match manifest).
- Validation failures: manifest schema 2/over-limit → 400; batch 101 recs / 501 ratings / 501 skips → 400; invalid JSON → 400; oversized start/batch body → 413; non-JSON content-type → 415; missing/invalid/revoked Bearer token → 401; token `last_used_at` updated on start (not required on batches); sync query route with Clerk bearer doesn't authorize (401).

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test test/hosted-sync.test.ts`
Expected: FAIL (repo/routes missing).

- [ ] **Step 3: Implement `repo-sync.ts` and sync routes/bearer middleware**

Use `INSERT OR REPLACE` for batch idempotency; use one `db.batch([...])` for multi-row writes and commit. Ensure commit count checks run before the commit batch; compare expected counts from upload row to actual stage counts and report generic 409 without leaking other users' data.

- [ ] **Step 4: Run tests and verification**

Run: `node --test test/hosted-sync.test.ts`, `npm run typecheck`, `npm test`.
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/hosted/repo-sync.ts src/hosted/app.ts test/hosted-sync.test.ts
git commit -m "feat: add staged snapshot upload and atomic commit"
```

---

### Task 7: Hosted read endpoints, dynamic meta, skips, parity/IDOR tests

**Files:**

- Create: `src/hosted/repo-reads.ts`
- Modify: `src/hosted/app.ts`
- Create: `test/hosted-reads.test.ts`
- Create: `test/helpers/recs-fixture.ts` (shared seeded local store + snapshot fixture)

**Interfaces:**

- Consumes: `buildRecommendationFilter`, `RECOMMENDATION_SELECT_COLUMNS`, `rowToRecommendation`, `rowToTitleMeta`, `parseJson`, `buildMetaData`, `buildHistoryProfile`, `parseRecommendationsQuery`, `HttpError`, `getAccount`, snapshot rows types.
- Produces in `src/hosted/repo-reads.ts`:
  - `queryActiveRecommendations(db, userId, query: RecommendationsQuery): Promise<RecommendationPage>`
  - `getActiveTitleDetail(db, userId, titleId: string): Promise<{ title: RecTitleMeta; ratings: {site:string; rawValue:string; normalized:number; observedAt:string}[]; skipped: boolean; recommendation?: RecommendationRecord } | null>`
  - `listActiveSkipped(db, userId): Promise<RecommendationRecord[]>`
  - `getActiveProfile(db, userId): Promise<HistoryProfile>`
  - `getActiveMeta(db, userId): Promise<RecsMeta>`
  - `skipActiveTitle(db, userId, titleId: string, now: string): Promise<string | null>` (null when title is not in active snapshot)
  - `unskipActiveTitle(db, userId, titleId: string): Promise<boolean>` (false when title is not in active snapshot; true when active rec exists even if no skip row)
- Routes in `app.ts` (Clerk auth Bearer; read endpoints no Origin guard):
  - `GET /api/recommendations`: validate query via `parseRecommendationsQuery`; return page (empty page with limit/offset if no snapshot).
  - `GET /api/titles/:id`: mirror local validation (empty/path -> 404; malformed decode or id >300 -> 400; null detail -> 404) and JSON shape.
  - `GET /api/skipped`: `{total: items.length, items}`.
  - `GET /api/profile`: profile (empty profile if no snapshot).
  - `GET /api/meta`: `RecsMeta` (empty meta if no snapshot).
  - `POST /api/titles/:id/skip` and `DELETE /api/titles/:id/skip`: auth + same-origin JSON + validation; POST returns `{titleId, skipped:true, skippedAt}` or 404 `{error:"Recommendation not found"}`; DELETE returns `{titleId, skipped:false}` or 404 same.
- Query details:
  - Active snapshot lookup from account; FROM is `user_recommendations r JOIN user_titles t ON t.user_id=r.user_id AND t.upload_id=r.upload_id AND t.id=r.title_id`; base `where` = `r.user_id = ?`, `r.upload_id = ?`, `NOT EXISTS (SELECT 1 FROM user_skips s WHERE s.user_id = ? AND s.title_id = r.title_id)` then shared filter conditions; params order `[userId, uploadId, userId, ...filter.params]`; total count uses same FROM/WHERE; page uses `RECOMMENDATION_SELECT_COLUMNS`.
  - `getActiveMeta`: static fields from upload `meta_json` (parsed `SnapshotMeta`); compact rows query selects `t.kind, t.year, t.genres, r.site_mask, COALESCE(json_extract(r.signals, '$.kp.countries'), '[]') AS countries` excluding user skips; total rec count query; `skippedCount = total - rows.length`; map each row to `{kind, year, genres, countries: parseJson(row.countries, []), siteMask}` and call `buildMetaData` with static totals, lastRefreshAt, recommendationsUpdatedAt, sourceStatuses. Never select full signals/poster/plot for meta.
  - `getActiveProfile`: parse `uploads.profile_json`; no snapshot → `buildHistoryProfile([])`.
  - `skipActiveTitle` / `unskipActiveTitle`: check active recommendation exists using account active upload; write/delete `user_skips` scoped by userId.

- [ ] **Step 1: Write fixture helper and failing parity/IDOR tests** in `test/helpers/recs-fixture.ts` and `test/hosted-reads.test.ts`

Fixture: seeded in-memory `RecsStore` with at least 5 recommendations covering film/TV, years spanning decades, genres, countries in `signals.kp.countries`, sources, ratings/votes, and one skipped local pick; export snapshot. Helper `seedActiveSnapshot(app, token, snapshot)` runs start/batches/commit. Tests:

- Parity: for a table of queries (default; `q`; `type=tv`; `yearFrom/yearTo`; `decade`; genres any/all + exclude; countries include/exclude; `minImdbRating`; `minVotes` + each `votesSource`; sources any/all + `minSources`; score range; every sort; limit/offset), hosted `GET /api/recommendations` JSON equals expected local `RecsStore.queryRecommendations(parseRecommendationsQuery(params))` items/total/limit/offset (accounting for local skips imported). Invalid query params return 400 JSON.
- Detail: active pick returns title with `justwatchUrl`, ratings rows only for that title, `skipped:false`, recommendation record with countries; skipped pick has `skipped:true` and recommendation record; unknown id 404; malformed id 400.
- Skipped: returns imported skip most recent first; POST skip hides from recommendations/meta and increments skippedCount; DELETE restores; skip 404 for unknown/rated-only; deleting unskipped existing rec returns 200 idempotently.
- Meta: dynamic counts match local `getMetaData()` after skips/unskips (totalRecommendations, skippedCount, kinds, genres, decades, countries, sources, min/max year) while static fields (totalTitles/totalRatings/lastRefreshAt/sourceStatuses) pass through; empty meta for user with no snapshot.
- Profile: matches snapshot profile; no-snapshot profile is empty shape with empty arrays/zero counts.
- IDOR: two users each have distinct snapshots and skips; user B's recommendations/detail/skipped/profile/meta never include or modify user A data; B cannot skip/unskip A's title IDs unless present in B's own snapshot; skip/unskip for B doesn't affect A.
- Meta cap: seed 2,000 recommendations (lightweight objects) through sync or DB helper; `getActiveMeta` returns `totalRecommendations: 2000` and exercises compact query path (assert runtime < 100 ms on this machine or just correctness; record measured time in commit/PR notes).
- Empty state: newly created authenticated user with no snapshot gets empty recommendations page/skipped/profile/meta and 404 detail, no 500.

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test test/hosted-reads.test.ts`
Expected: FAIL (modules/routes missing).

- [ ] **Step 3: Implement `repo-reads.ts` and read/skip routes**

Use shared `buildRecommendationFilter` so filter SQL matches local exactly. Ensure all queries filter by authenticated userId and active uploadId. For meta, parse static JSON defensively; excerpt only aggregate columns. Register skip mutation routes with `assertSameOriginJson`.

- [ ] **Step 4: Run tests and verification**

Run: `node --test test/hosted-reads.test.ts`, `npm run typecheck`, `npm test`.
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/hosted/repo-reads.ts src/hosted/app.ts test/helpers/recs-fixture.ts test/hosted-reads.test.ts
git commit -m "feat: add hosted recs reads, dynamic meta, and account-scoped skips"
```

---

### Task 8: End-to-end CLI push through a loopback Pages bridge

**Files:**

- Create: `test/helpers/hosted-bridge.ts`
- Create: `test/hosted-push-e2e.test.ts`
- Modify: `test/recs-cli.test.ts`

**Interfaces:**

- `test/helpers/hosted-bridge.ts`: `startHostedBridge(app): Promise<{ url: string; close(): Promise<void> }>` using `node:http`; forwards method/headers/body (including empty JSON bodies) to `app.fetch(new Request(url, { method, headers, body }))`, copies response status/headers/body; build absolute URL from loopback server address.
- Uses real `RecsStore` temp home, `createHostedTestApp`, and actual `pushRecsSnapshot`/child CLI process.

- [ ] **Step 1: Write failing end-to-end tests** in `test/hosted-push-e2e.test.ts`

Seed a real local `recs.sqlite3` in a temp home via `RecsStore` with picks/ratings/skips; start hosted bridge with fake auth/D1; create token through HTTP with fake Clerk auth and consent. Tests:

- `pushRecsSnapshot` using loopback `url` uploads snapshot; commit succeeds; subsequent authenticated GET `/api/recommendations`, `/api/skipped`, `/api/meta`, `/api/profile` via bridge return seeded data; local skips imported; no token appears in bridge output/logs.
- Spawn `node src/cli.ts recs push --home <tmp> --server <url>` with env `MOVIESYNC_RECS_TOKEN=<token>`; exit code 0; stdout matches `Synced to http://127.0.0.1:<port>: <n> picks, <n> ratings, <n> skips.` and contains no full token; authenticated endpoints reflect data.
- Spawn with missing token → exit 2 with usage mentioning `MOVIESYNC_RECS_TOKEN`; missing local DB → exit 1 with message mentioning `moviesync recs refresh`; invalid token → exit 1 with server/auth error and no token printed.
- After web skip/unskip and a second CLI push, account skip state remains web-owned; picks/meta reflect second snapshot.

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test test/hosted-push-e2e.test.ts`
Expected: FAIL (bridge/CLI integration missing or mismatch).

- [ ] **Step 3: Implement bridge helper and fix integration gaps**

Do not weaken production auth/guards for tests; bridge passes through actual headers/bodies. If bugs surface in push or hosted routes, fix at the source and add regression assertions here.

- [ ] **Step 4: Run tests and verification**

Run: `node --test test/hosted-push-e2e.test.ts`, `npm test`, `npm run typecheck`.
Expected: PASS, all suites green.

- [ ] **Step 5: Commit**

```bash
git add test/helpers/hosted-bridge.ts test/hosted-push-e2e.test.ts src/recs/push.ts src/cli.ts test/recs-cli.test.ts src/hosted
git commit -m "test: verify recs push end to end against hosted worker"
```

---

### Task 9: Hosted frontend bootstrap, ClerkJS auth UI, server-side criteria persistence, onboarding shell

**Files:**

- Modify: `src/recs/web/index.html`
- Modify: `src/recs/web/app.js`
- Modify: `src/recs/web/styles.css`
- Modify: `src/recs/server.ts`
- Modify: `test/recs-server.test.ts`

**Interfaces:**

- Consumes hosted `/api/config`, `/api/me`, `/api/me/criteria`; ClerkJS v6 from `<clerkFrontendApi>/npm/@clerk/clerk-js@6/dist/browser.js`; local `/api/config → {hosted:false}`.
- Frontend internal contracts (in `app.js`; keep local behavior unchanged):
  - `const CLERK_JS_MAJOR = "6"`; `let hostedMode = false; let hostedConfig = null; let clerk = null; let currentUser = null; let currentAccount = null;`
  - `async function loadHostedConfig(): Promise<{hosted:boolean,...}>` fetch `/api/config` with no auth; on network failure default `{hosted:false}` so local app still works if config call fails? Local server always has config after this task; default safe.
  - `async function loadClerk(config): Promise<Clerk>` injects `<script src="${config.clerkFrontendApi}/npm/@clerk/clerk-js@${CLERK_JS_MAJOR}/dist/browser.js">` (crossorigin anonymous if supported), waits for load, creates `new window.Clerk(config.clerkPublishableKey)` (or uses auto instance verified against v6), `await clerk.load({ telemetry: false })`.
  - `async function hostedAuthHeaders(): Promise<Record<string,string>>` returns `{ authorization: "Bearer " + token }` for `clerk.session?.getToken()`; `apiGet`/`apiSend` await it in hosted mode; `apiSend(path, method, body?)` serializes JSON body when provided; 401 triggers `showSignedOutView()`.
  - `async function bootHosted()`: load config → load Clerk → if no `clerk.user` show signed-out view; else set user, bind events once, fetch `/api/me` (retry once if 401 after refresh?), set account, render account bar, initialize data state with hosted criteria precedence.
  - `function initWithState(urlState, restored, restoredCriteriaRaw?)` shared by local/hosted boot; local path preserves exact existing init logic and localStorage functions.
  - Criteria persistence: `saveSearchCriteria()` local writes localStorage; hosted calls `queueCriteriaSave()` (250ms debounce, `PUT /api/me/criteria` with `{criteria: pending}`; flush via `fetch(..., {keepalive:true})` on `pagehide`; errors show one toast, don't break UI). Hosted load: if URL has explicit criteria use URL; else if `me.criteria` non-empty parse via same `readStateFromParams(new URLSearchParams(raw))` helper, preserve `view` from URL, `page=1`, rewrite URL; else URL/default. Reset clears server criteria with empty string.
  - `showSignedOutView()` hides app data views/account bar, shows `#signed-out-view`, populates sign-in/sign-up hrefs: `${accountsUrl}/sign-in?redirect_url=${encodeURIComponent(window.location.href)}` and `/sign-up?...`; links open same tab.
  - `renderAccountBar()` shows `#account-bar` with email/name (`user.email || user.name || "Account"`), account link `${accountsUrl}/user?redirect_url=...`, sign-out button calls `await clerk.signOut()` then show signed-out view (or reload path without query).
  - Hosted onboarding: when `currentAccount.hasSnapshot === false`, show `#hosted-onboarding` in Picks and hide `#filters`, `.results-bar`, `#error-banner`, `#cards`, `#empty-state`, `#pagination`; onboarding button switches to Profile tab. When snapshot exists, reverse visibility and run normal loads.
  - Hosted copy helper `applyHostedCopy()` updates added elements: `#skipped-hero-copy`, `#skipped-empty-copy`, toast/skip strings via `skipScopeCopy()`; local mode keeps existing exact copy.
- `index.html` additions:
  - Topbar `#account-bar` (hidden) with `#account-name`, `#account-link`, `#sign-out-button`; add ids `#nav-tabs` and `#topbar-meta` (or hide via an `.is-signed-out` class on `.app-shell`) so tabs/refresh controls hide in the signed-out view.
  - `<section id="signed-out-view" class="view" hidden>` inside `<main>` before views: heading, short description, `#sign-in-link` (primary button), `#sign-up-link` (secondary button).
  - Picks `#hosted-onboarding` (hidden) before filters: heading "Sync your ratings from your computer", three-step ordered list, privacy-short note, `#onboarding-profile-button` ("Open Sync settings").
  - IDs on skipped hero/empty copy paragraphs and footer scope span for hosted copy updates.
- `server.ts`: add public `GET /api/config` returning `{hosted:false}` (with existing security/no-store headers) before GET route handling; all existing route behavior unchanged.
- CSS: add styles for `.account-bar`, `.account-name`, `.account-link`, `.account-button`, `.signed-out-view`, `.signed-out-actions`, `.hosted-onboarding`, `.onboarding-steps` using existing color/radius/border tokens; flat design, no shadows/gradients; responsive topbar wrap.

- [ ] **Step 1: Add failing local server config test** in `test/recs-server.test.ts`

Assert `GET /api/config` returns 200 JSON `{hosted:false}` with existing security headers/no-store; existing CSP test still passes unchanged. (Run: `node --test test/recs-server.test.ts` → fails until route added.)

- [ ] **Step 2: Update HTML/CSS/app.js bootstrap and local config route**

Implement the boot/hosted state and criteria persistence contracts above. Keep every existing element ID/event binding used by local picks/skipped/profile/detail/toast intact. Add IDs for hosted copy; do not load ClerkJS on local mode. Use `node --check src/recs/web/app.js` after edits.

- [ ] **Step 3: Run tests and syntax checks**

Run: `node --check src/recs/web/app.js`, `node --test test/recs-server.test.ts`, `npm test`, `npm run typecheck`.
Expected: PASS, local server config test passes, all existing tests pass.

- [ ] **Step 4: Browser QA local + hosted harness**

Run existing local flat/contrast audit (`node /private/var/folders/.../moviesync-recs/ui-flat-audit.mjs` against restarted local server): 13/13 pass, zero console errors, local CSP/headers unchanged. Build a temporary hosted harness page/server (fake Clerk global + fake `/api/config`/`/api/me` responses via test app/bridge) and verify in Chrome: signed-out panel with working Account Portal links; signed-in account bar/name; criteria save called on filter change and restored on reload; explicit URL criteria wins; admin/sign-out calls `clerk.signOut`; onboarding panel appears when `hasSnapshot:false` and Profile switch works; zero console/CSP errors. Record results in commit/PR notes.

- [ ] **Step 5: Commit**

```bash
git add src/recs/web/index.html src/recs/web/app.js src/recs/web/styles.css src/recs/server.ts test/recs-server.test.ts
git commit -m "feat: add hosted auth shell and account-persisted criteria to recs UI"
```

---

### Task 10: Hosted Profile sync panel — consent, token management, sync status, delete data, adaptive copy

**Files:**

- Modify: `src/recs/web/index.html`
- Modify: `src/recs/web/app.js`
- Modify: `src/recs/web/styles.css`

**Interfaces:**

- Consumes hosted `/api/me`, `/api/me/tokens` (GET/POST/DELETE), `/api/me/data` (DELETE); existing `showToast`, `apiGet`, `apiSend`, `fmtDateTime`, `renderView`, `loadProfile`, etc.
- Profile panel markup (`#hosted-sync-section`, hidden locally) inside Profile view above profile content:
  - Heading "Sync from your computer"; disclosure paragraphs covering uploaded data (picks, titles, ratings attached to picks, profile aggregates, skips, filters), excluded data (site logins/cookies/config/raw exports), first-sync skip import, hosted skips thereafter, delete option, and "local database remains your full export".
  - `#sync-status` line with last sync time or "No snapshot synced yet."
  - Token form: `#token-label` input (maxlength 60), `#sync-consent-row` with checkbox `#sync-consent` + label, `#create-token-button`, inline `#sync-token-error` alert.
  - `#token-reveal` (hidden): warning "Copy this token now — it won't be shown again", `<code id="token-reveal-value">`, copy button `#copy-token-command`, command preview `<code id="token-command">` showing `MOVIESYNC_RECS_TOKEN=<token> moviesync recs push`, dismiss button.
  - `#token-list` list/table of tokens (`prefix…`, label, created, last used, Revoke button with accessible label); empty note "No CLI tokens yet."
  - Danger zone: `#delete-data-button`; `<dialog id="delete-data-dialog">` with explanation, Cancel and `#confirm-delete-data-button`; on confirm DELETE `/api/me/data`, close dialog, `window.location.reload()` (fresh signed-in state/onboarding).
- Frontend functions:
  - `async function loadHostedSyncPanel()` (hosted only): fetch `/api/me` and `/api/me/tokens`; update consent row visibility (`hidden` when `syncConsentAt` set; checked state preserved), token list; called from `loadProfile()` and when switching to Profile.
  - `async function createHostedToken()`: validate consent required when shown; `apiSend("/api/me/tokens","POST",{label, ...(consentNeeded ? {consent: consentChecked, consentVersion: 1} : {})})`; on error show message; on success show reveal with plaintext token + command, clear label, reload `/api/me`/tokens, keep reveal until dismissed or next token create; token not written to localStorage/URL/DOM outside reveal.
  - `async function revokeHostedToken(id)`: DELETE; reload tokens; error toast.
  - Copy command uses `navigator.clipboard.writeText` with fallback/feedback (button text "Copied" then reset; non-secure clipboard failure shows selectable code).
  - `maybeShowOnboarding()` uses `currentAccount.hasSnapshot`; after delete reload shows onboarding.
- CSS: `.sync-panel`, `.sync-disclosure`, `.token-form`, `.token-reveal`, `.token-list`, `.danger-zone`, `.confirm-dialog` styles using existing tokens; flat/accessible.

- [ ] **Step 1: Add panel markup and styles + JS functions**

Implement contract above. Ensure panel hidden and all hosted API calls skipped when `hostedMode` is false; local Profile view unchanged. Ensure `bindEvents()` attaches handlers only for existing static elements (tokens use event delegation on token list for revoke buttons).

- [ ] **Step 2: Verify local and hosted UI in browser**

Run `node --check src/recs/web/app.js`; local flat/contrast browser audit still passes 13/13; hosted harness browser QA:

- Profile sync panel visible, disclosure and consent checkbox visible for new user; creating token without checking consent shows validation error and no request; checking consent sends `consent:true, consentVersion:1`; reveal displays `msr_...` token and `MOVIESYNC_RECS_TOKEN=... moviesync recs push`; token list shows prefix only; after simulated reload reveal is gone and token list persists.
- Second token creation hides consent row; revoke calls DELETE and list updates.
- Delete data dialog cancel leaves data; confirm calls DELETE and returns to onboarding after reload.
- Keyboard focus, button labels, toast, zero console/CSP errors; contrast audit includes new panel (WCAG AA).
- Sync status shows last sync time when snapshot exists.

- [ ] **Step 3: Run full local tests/typecheck**

Run: `npm run typecheck`, `npm test`, `qlty fmt --all`, `qlty check --all`.
Expected: all pass.

- [ ] **Step 4: Commit**

```bash
git add src/recs/web/index.html src/recs/web/app.js src/recs/web/styles.css
git commit -m "feat: add hosted sync panel with consent and token management"
```

---

### Task 11: Documentation, deployment notes, full verification, PR

**Files:**

- Modify: `README.md`
- Create: `.dev.vars.example` (no secrets; env names + placeholders)
- Modify: `test/hosted-foundation.test.ts` if needed for header/doc consistency

**Documentation content:**

- README commands table: `moviesync recs push [--server <url>] [--token <token>]`; env `MOVIESYNC_RECS_SERVER`/`MOVIESYNC_RECS_TOKEN`; stable default server `https://movies.alexjust.xyz`; local `recs serve` behavior unchanged.
- Hosted web app section: URL, sign in/up/account via Clerk Account Portal, per-account picks/filters/skips/profile, criteria persisted server-side, hosted skips account-owned (first sync imports local skips; local skips after that stay local), limits (2,000 picks/5,000 skips), privacy/consent, delete synced data, no site credentials stored, local DB remains full export.
- Hosted API table additions (config/me/criteria/tokens/data/webhook/recommendations/titles/skipped/profile/meta/skip/sync start/batches/commit) and note local API unchanged.
- Deployment section for `movies.alexjust.xyz` (exact Namecheap + Cloudflare + Clerk steps):
  1. `npm install`; `npx wrangler login` (or `CLOUDFLARE_API_TOKEN`).
  2. `npx wrangler d1 create moviesync-recs`; put returned ID into `wrangler.toml`.
  3. `npx wrangler d1 migrations apply moviesync-recs --remote`.
  4. `npx wrangler pages project create moviesync-recs --production-branch main` (once).
  5. Set secrets/vars: `CLERK_PUBLISHABLE_KEY` (Pages secret/var), `CLERK_SECRET_KEY`, `CLERK_JWT_KEY`, `CLERK_WEBHOOK_SIGNING_SECRET` via `wrangler pages secret put` (and `APP_ORIGIN`/`CLERK_ACCOUNTS_URL`/`CLERK_FRONTEND_API` from `wrangler.toml`).
  6. `npm run hosted:deploy`.
  7. Pages dashboard → Custom domains → add `movies.alexjust.xyz`; add Namecheap CNAME `movies` → `moviesync-recs.pages.dev` (after adding custom domain). Do not change nameservers/MX.
  8. Clerk production instance primary domain `movies.alexjust.xyz`; add the five Namecheap CNAMEs from Clerk Domains page (`clerk.movies` → `frontend-api.clerk.services`, `accounts.movies` → `accounts.clerk.services`, `clkmail.movies` + `clk._domainkey.movies` + `clk2._domainkey.movies` targets exactly as shown by Clerk, instance-specific).
  9. Clerk webhook `https://movies.alexjust.xyz/api/webhooks/clerk` subscribed to `user.deleted`; copy signing secret to `CLERK_WEBHOOK_SIGNING_SECRET`; redeploy.
  10. Update `src/recs/web/_headers` / env if using a different domain or dev FAPI; smoke test sign-in, consent+token, `moviesync recs push`, filters, skip/unskip, webhook/delete.
- Note `wrangler.toml` placeholder `database_id`, `.dev.vars.example`, and no secrets committed.

**Verification steps:**

- [ ] **Step 1: Update README and add `.dev.vars.example`**

Document all above; keep existing sections/tone and explicit non-breaking statement.

- [ ] **Step 2: Full automated verification**

Run: `npm run typecheck`, `npm test`, `qlty fmt --all`, `qlty check --all`, `npm audit --omit=dev`, `npx wrangler pages functions build --outfile /private/var/folders/d0/v0wcgsv91fs69jm0yw051nqr0000gn/T/opencode/moviesync-recs/pages-functions.js`.
Expected: typecheck clean; all tests pass (254 existing + new); qlty clean; audit 0 vulnerabilities; Pages Functions bundle builds.

- [ ] **Step 3: Final browser QA and local regression**

Restart local `node src/cli.ts recs serve`; run local flat/contrast/mobile audit + local-to-hosted parity QA; run hosted harness QA for Task 9/10 flows; verify no console/page/CSP errors and local CSP unchanged. Record exact pass counts in PR body.

- [ ] **Step 4: Check repo hygiene and diff**

Run: `git status --short`, `git diff --stat main...HEAD`, grep tracked files for real handles/secrets/tokens; ensure `.dev.vars`, `reports/`, `research_notes/`, temp/QA artifacts are not staged. Commit only intended files.

- [ ] **Step 5: Deploy if account access is available, otherwise prepare handoff**

Check for a logged-in Wrangler session or `CLOUDFLARE_API_TOKEN`; if present, create/verify D1, apply migration, create/verify Pages project, deploy, and report exact live URLs. Clerk production instance + DNS changes require the user's Clerk/Namecheap access; never invent or commit secrets. If account access is unavailable, stop after local verification and hand over the exact commands and Namecheap records from the README; do not claim deployment.

- [ ] **Step 6: Commit and open PR**

```bash
git add README.md .dev.vars.example docs/superpowers/specs/2026-12-28-hosted-multi-user-recs-design.md docs/superpowers/plans/2026-12-28-hosted-multi-user-recs.md
git commit -m "docs: document hosted recs app and deployment"
git push -u origin feat/hosted-recs
```

Open PR against `main` with summary, architecture/security notes, evidence (test counts, QA results), deployment status (what was/wasn't deployed due to account credentials), and merge danger. Link and watch it through T3 PR tools. If Cloudflare/Clerk credentials and DNS access are unavailable, do not claim deployment; hand over exact commands/records to the user.

## Self-Review

- Spec coverage: local-first snapshot/CLI push (Tasks 2/3/8), Cloudflare Pages/D1/Clerk infrastructure (4), auth/profile/tokens/consent/webhook (5/9/10), sync protocol/limits (6), shared query/meta parity and account-scoped reads/skips (1/7), frontend hosted UX/criteria/sync panel (9/10), docs/deploy/QA (11). All spec sections have an owning task.
- Type consistency: `RecsMeta`, `SnapshotManifest`, `SnapshotMeta`, `ValidatedSnapshotBatch`, `AuthService`, `HostedEnv`, `D1Database`, repo functions, and route response names are consistent across tasks; later tasks reference earlier `Interfaces` blocks.
- Review Focus: each listed failure mode has a pinned test/QA step (local regression Task 9; IDOR Task 7; interrupted/retried sync Tasks 6/8; malformed HTTP edges Tasks 2/5/6/7; skip/meta semantics Tasks 6/7/8).
- No unresolved placeholders except `REPLACE_WITH_D1_DATABASE_ID` in committed Wrangler config, explicitly documented as a deploy-time value.
