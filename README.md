# moviesync

[![CI](https://github.com/Alex-Just/moviesync/actions/workflows/ci.yml/badge.svg)](https://github.com/Alex-Just/moviesync/actions/workflows/ci.yml)

A small local CLI that fills **missing** film and TV ratings across six accounts so a title rated on one site gets the nearest equivalent rating on the others where that kind of title is supported:

- Criticker
- IMDb
- Kinopoisk
- Letterboxd
- MovieLens
- MyShows

Films sync across Letterboxd, Kinopoisk, Criticker, IMDb, MovieLens and MyShows. TV shows sync across Kinopoisk, Criticker, IMDb and MyShows; Letterboxd and MovieLens carry films only.

It is deliberately additive. **Existing ratings are never changed, overwritten, or deleted**, even when two sites disagree. Rating edits and deletions are not propagated. Titles without a rating (watched-only, watchlist) are ignored completely.

It also includes a local recommendations web app (`moviesync recs refresh` + `moviesync recs serve`) that ranks unwatched film and TV picks from the same six profiles. Picks can be synced to a free hosted multi-user app at **<https://movies.alexjust.xyz>** (`moviesync recs push`) with per-account login, saved filters, skips, and profile.

## Requirements

- macOS with Google Chrome installed
- Node.js 26 or newer
- Network access to the six sites and Wikidata
- Optional for `--existing`: a separately installed `browse` CLI and Chrome extension connected to your normal Chrome (not included in this repo)

## Install

```bash
npm install
npm link        # optional: makes the `moviesync` command available globally
```

Without `npm link`, use `npm run moviesync -- <command> ...`.

## First-time use

First copy `config.example.json` to `config.json` and fill in your handles (see [Configuration](#configuration)).

### Use the Chrome you're already logged into (browse extension)

If the `browse` CLI/extension is connected to your normal Chrome, add `--existing`:

```bash
moviesync check --existing    # read-only preview using your already-open Chrome tabs
moviesync sync --existing     # preview, confirm, apply
```

The tool opens its own background tab group (`moviesync-existing`), leaves your tabs alone, and closes only the tabs it opened when it finishes. It re-checks each site's logged-in account before writing.

### Or use the app's dedicated Chrome profile

```bash
moviesync login               # opens Chrome with the app's own profile; log in to all six sites there
moviesync check               # read-only preview of what would be added
moviesync sync --limit 5      # optional: apply the first five additions only
moviesync sync                # preview, confirm, apply the rest
moviesync check --verbose     # list every planned addition and every differing title
```

`moviesync login` opens six login tabs in a dedicated Chrome window and polls until all six accounts match `config.json`. You can close it with Ctrl-C and run it again later. It never asks for, reads, or stores passwords.

The first `check` maps the Letterboxd library to IMDb IDs by visiting each film page once (one page per rated film; about 2–3 minutes for 1,250 films) and queries Wikidata for Kinopoisk IDs. Results are cached in SQLite, so later runs are much faster. Expect the first `sync` to add hundreds of ratings, mostly on IMDb and Criticker; use `--limit` to stage it.

## Commands

| Command | What it does |
| --- | --- |
| `moviesync login` | Opens the app's Chrome window on the six sites and waits until all six logins are confirmed. |
| `moviesync check [--limit N] [--verbose]` | Reads all six sites and prints the plan. Never writes ratings or creates a run. |
| `moviesync sync [--yes] [--limit N] [--verbose]` | Shows the plan, asks `Apply N addition(s)? [y/N]`, then writes, verifies and reports. `--yes` skips the prompt. |
| `moviesync recs refresh [--existing] [--verbose]` | Reads all six sites and rebuilds local recommendations in `~/.moviesync/recs.sqlite3`. Read-only against the sites. `--verbose` prints the JSON refresh report. |
| `moviesync recs serve [--port N]` | Serves the local recommendations web app and JSON API on `127.0.0.1` (default port `4310`). Needs no Chrome session, `--existing`, or `config.json`. |
| `moviesync recs push [--server URL] [--token TOKEN]` | Uploads a sanitized local recommendations snapshot to a hosted account (default `https://movies.alexjust.xyz`). Token can come from `--token` or `MOVIESYNC_RECS_TOKEN`; server can come from `--server` or `MOVIESYNC_RECS_SERVER`. Needs no Chrome session, `--existing`, or `config.json`. |

Options: `--config <path>` (default `./config.json`), `--home <path>` (data directory, default `~/.moviesync`), `--existing` (use your already-open Chrome through the browse extension instead of the app's own Chrome profile), `--port <n>` (port for `recs serve`, default `4310`), `--server <url>` / `--token <token>` (for `recs push`).

Exit codes: `0` success or cancelled, `1` error, incomplete/failed verification, or a failed `recs refresh` task, `2` usage error, `130` interrupted.

## Local recommendations app

`moviesync recs` turns your consolidated ratings into a fast, local-only browsing app. It is strictly additive: it uses a separate database (`~/.moviesync/recs.sqlite3`), leaves `state.sqlite3` schema and existing sync behavior untouched, never writes ratings, and reads all six sites with the same adapters as `check`.

### Refresh and serve

```bash
moviesync recs refresh --existing   # read ratings + recommendation feeds with your already-open Chrome
moviesync recs serve                # open http://127.0.0.1:4310/ in your browser
```

Without `--existing`, `recs refresh` uses the app's dedicated Chrome profile exactly like `check`/`sync` (run `moviesync login` first if needed). `recs serve` only opens `recs.sqlite3`; it never starts Chrome, calls a site, or needs config. The server binds `127.0.0.1` only; use `--port <n>` to pick another loopback port.

Run `recs refresh` whenever you want fresh picks, then press the reload button (or reload the page). While the server is running it serves the UI stored in `src/recs/web/`.

### What it reads

Each refresh runs independent, bounded tasks and keeps the last good data when one fails:

| Source | Feed used | Enrichment lookup |
| --- | --- | --- |
| Ratings (all six sites) | Existing read adapters: Criticker, IMDb, Kinopoisk, Letterboxd, MovieLens, MyShows | — |
| MovieLens | Frontpage sections plus up to 9 all-time explore pages and up to 9 explore pages restricted to `minYear = current year − 5` (`hasRated=no`, sorted by prediction; later pages stop on an empty response) | Search lookup by IMDb ID or title/year for candidates without a MovieLens signal (cached in `lookup_cache`) |
| Criticker | Up to 180 unrated-film cards carrying PSI across `/films/?ratings=unrated&p=1..3` (later pages stop on end/error; retained at most as PSI/lookup seeds unless another direct signal applies) | PSI search lookup (`/?type=films` or `/?type=tv&search=...`) for candidates without PSI, matched by normalized title or candidate alias and year (±1), cached including misses |
| Kinopoisk | Paginated `/lists/movies/recommendation/?page=N` (50 cards per page, up to 3 pages, including production countries from each card's `Страна • жанр` line; later pages stop on end/error) | — |
| IMDb | Rendered `what-to-watch/top-picks/` links (top 36) plus each title page's JSON-LD metadata | — |
| MyShows | `recommendation.Get {count: 300}` using the session token obtained in memory from `/api/session` (never stored), falling back to `{count: 100}` if the larger count is rejected | — |
| Letterboxd | Similar Films pages for up to 10 of your top-rated (4.5–5★; normally all 5★) favorite films from your Letterboxd ratings, aggregated across favorites; favorites with no Nanocrowd similar-film data are skipped | — |

- Ratings are consolidated by normalized IMDb ID, or by title + year when an IMDb ID is absent, and stored as one title with per-site raw and 1–10 normalized ratings. `rating_history` grows only when a stored rating value changes; failed site reads keep that site's previous ratings and status.
- Recommendation feed payloads are stored in `source_items` per site and only replaced when that site's task succeeds. Lookup results (`found` hits and misses) are cached in `lookup_cache`; each refresh spends a bounded budget on uncached lookups (Criticker: 108 overall + 60 recent targets, at most 120 fetches; MovieLens: 90 + 54 targets, at most 90 fetches), selecting targets by preliminary score and alternating film/TV when both kinds are available.
- Picks are regenerated from the stored feeds + lookup cache after every refresh. A candidate must have a direct personal signal (MovieLens, Kinopoisk, IMDb Top Picks, or MyShows); a lone Criticker PSI or Letterboxd similarity score only amplifies an eligible candidate. Any title already rated on any connected site is excluded by IMDb ID or normalized title + year.

### Scoring

The app computes a match score from 0–10 using the same ensemble that produced the taste-ranked top lists:

| Signal | Weight / effect |
| --- | --- |
| MovieLens prediction | `blend = (prediction × 2 + fallback × 2) / 2`; weight `1.0` (0–10) |
| Criticker PSI | `PSI / 10`; weight `0.9` |
| Kinopoisk recommendations | `rank` mapped to `clamp(10 − 2 × (rank − 1) / 49, 8, 10)`; weight `0.9` |
| IMDb Top Picks | `rank` mapped to `clamp(10 − 1.5 × (rank − 1) / 11, 8.5, 10)`; weight `0.8` |
| MyShows match % | `percent / 10`; weight `0.8` |
| Community quality | Average of available ratings on a 10-point scale (MovieLens avg × 2, Kinopoisk rating, IMDb rating, MyShows rating × 2); weight `0.3` |
| History affinity | Smoothed average of your ratings for the same kind + decade (at least 3 titles, prior weight 5 at your overall average); weight `0.15` |
| Consensus | `+0.2` for each direct site beyond the first |
| Letterboxd Similar Films | `+0.1 × min(3, similar-score)` from the aggregated favorites signal |

The base score is the weighted average of present signals (including quality and history), then consensus and Letterboxd bonuses are added; the displayed score is capped at `10`. The detail dialog shows the base score, inferred consensus/Letterboxd bonus, history/community components, each site signal, and a link to the matching page on that site (Criticker falls back to a search link using the original title when no direct lookup is cached).

### Web app

- **Picks**: search by title or original title, type (All / Films / TV), sorting (best match, newest, oldest, community rating, most sources, title A–Z), inclusive year from/to, decade, multi-select genres with Any/All match mode, minimum sources, and min/max match score. Source-site chips support Any/All match mode.
- **More filters** (collapsible panel, opened automatically for deep links): exact year, exclude genres, country and exclude country (from Kinopoisk cards), and paired ranges for IMDb rating, Kinopoisk rating, Criticker PSI (0–100), MovieLens average (0–5), MyShows match % (0–100), and community score (0–10), plus a minimum votes input with a source selector (IMDb votes, MovieLens ratings, MyShows votes, or best of any source). Exact year, year range and decade clear each other when edited; inverted ranges show an inline message instead of querying. A badge on **More filters** counts active advanced filters. Range filters exclude titles that lack that signal.
- Results are paginated (24/48/96 per page) and every filter is kept in the URL so views can be bookmarked or shared. Legacy `?after=&before=&genre=` links are migrated to inclusive `yearFrom`/`yearTo` and `genres` when loaded. Clicking a card opens a detail dialog with poster, synopsis, score breakdown, per-site explanation (including Kinopoisk production countries when known), your ratings for that title, and external links — a JustWatch search link for every title (title + year), a Criticker search link when no direct Criticker page is known (original title preferred), a RuTracker UHD foreign-film search link (`f=1457&nm=…`) for films, plus the available site pages.
- **Remembered criteria:** the latest search/filter/sort/per-page criteria (everything except the active tab and page number) are saved in the browser's `localStorage` under `moviesync.recs.criteria.v1`. Opening the app without criteria in the URL (for example a new tab at `http://127.0.0.1:4310/`) restores them, rewrites the URL to match, and starts at page 1. Explicit URLs with criteria (shared links) take precedence and do not overwrite stored criteria until you change a control; **Reset filters** clears the stored criteria. The criteria never leave the browser, and storage failures are ignored safely.
- **Filter presets:** save the current search/filter/sort/per-page criteria as named presets, switch between them from the **Preset** selector at the top of the filters, **Save preset** for a new name, and **Manage** to use, rename, overwrite with current filters, or delete presets. Selecting a preset applies its criteria; editing filters afterward marks it **edited** with a **Reset changes** action that restores the saved criteria. In local mode presets and the active selection are stored in `localStorage` under `moviesync.recs.presets.v1` (up to 30 presets, names up to 60 characters); in hosted mode the same preset list and active selection are synced to the account.
- **Skip (local only):** every card and detail dialog has a **Skip** action that hides the title from all Picks views, filters, search, and counts on this device. Skips live in `skipped_titles` inside `recs.sqlite3`, survive refreshes, never touch any site account, and can be undone immediately from the toast. The **Skipped** tab (with a live count badge) lists hidden titles, most recently skipped first, and lets you open details or **Unskip** to restore them.
- **Profile**: consolidated title and rating counts, average rating, film/TV split, ratings by site with averages, rating distribution, averages and counts by decade, plus the health of all 14 refresh tasks (ratings, feeds, lookups) with last success/attempt times and failure messages.

### JSON API

The same server exposes JSON endpoints for reading picks and managing local skips (invalid parameters return `400 {"error": "..."}`):

| Endpoint | Returns |
| --- | --- |
| `GET /api/recommendations` | Paginated picks (skipped titles excluded); each item's `title` includes `justwatchUrl`. Query parameters are listed below. Response: `{ total, limit, offset, items }`. |
| `GET /api/titles/:id` | Title metadata (including `countries` when known from Kinopoisk and `justwatchUrl` for every title), per-site rating rows, `skipped` flag, and the recommendation record (signals + score breakdown inputs) when the title is a pick. `404` if unknown. |
| `GET /api/skipped` | Locally skipped recommendations, most recently skipped first: `{ total, items }`. |
| `POST /api/titles/:id/skip` | Hides a current recommendation locally: `200 { titleId, skipped: true, skippedAt }` (idempotent); `404` if the title is not a current pick. Requires `Content-Type: application/json` (`415` otherwise) and rejects cross-origin / `Sec-Fetch-Site` requests (`403`). |
| `DELETE /api/titles/:id/skip` | Removes the local skip: `200 { titleId, skipped: false }` (idempotent); `404` if the title is not a current pick. Same JSON/origin guards as `POST`. |
| `GET /api/profile` | Consolidated history profile: site counts/averages, kind counts, rating distribution, overall average, decades and kind+decade buckets. |
| `GET /api/meta` | Counts (including `skippedCount`), kind/genre/year ranges, `decades` and `countries` counts, per-site coverage, last refresh time, and all task statuses. |
| `GET /api/health` | `{ "ok": true }`. |
| `GET /api/config` | Local server mode: `{ "hosted": false }` (used by the shared UI to keep local mode unchanged). |

`GET /api/recommendations` query parameters (invalid values return `400`):

- **Paging/sort/search:** `q`, `type=film|tv`, `sort=score|year_desc|year_asc|title|community|sources`, `limit` (1–100, default 50), `offset`.
- **Years:** `year` (exact), `yearFrom` and `yearTo` (inclusive), `decade` (multiple of 10, e.g. `1990` covers 1990–1999). Legacy `after`/`before` remain exclusive lower/upper bounds.
- **Genres:** `genres` (repeatable or comma-separated; `genre` is accepted as a legacy alias) with `genreMode=any|all` (default `any`), plus `excludeGenres`.
- **Countries:** `countries` and `excludeCountries` (repeatable or comma-separated names from `/api/meta`, sourced from Kinopoisk cards). Multiple included countries match any listed country.
- **Ratings (paired min/max):** `minImdbRating`/`maxImdbRating` (0–10), `minKpRating`/`maxKpRating` (0–10), `minCritickerPsi`/`maxCritickerPsi` (0–100), `minMlAvg`/`maxMlAvg` (0–5), `minMsPercent`/`maxMsPercent` (0–100), `minQuality`/`maxQuality` (0–10). Titles missing that signal are excluded when the range is set.
- **Votes:** `minVotes` (integer) with `votesSource=any|imdb|movielens|myshows` (default `any`, which compares the best available count among IMDb votes, MovieLens ratings, and MyShows votes).
- **Recommendation sources and match score:** `source`/`sources` (repeatable or comma-separated site keys), `sourceMode=any|all`, `minSources`, `minScore`/`maxScore` (0–10).

Site keys for `source` filters are `movielens`, `criticker`, `kinopoisk`, `imdb`, `myshows`, and `letterboxd`. Skip state is strictly local to `recs.sqlite3`: it changes no rating, never propagates to any site, and persists across refreshes for current or returning recommendations.

The server rejects requests whose `Host` header is not `127.0.0.1`, `localhost`, or `[::1]` (DNS-rebinding protection), sends a restrictive Content-Security-Policy plus `nosniff`/`no-referrer`/frame-deny/CORP headers, and never serves files outside its fixed static allowlist.

### Failure handling

Every ratings read, feed fetch, and lookup phase is recorded in `source_status` with `ok`, `last_attempt_at`, `last_success_at`, `item_count`, and `error`. A failed task leaves its previous ratings/source items/lookup cache in place while successful tasks are saved; recommendations are then recomputed from the best available data. The app's Profile tab lists all task statuses. `moviesync recs refresh` exits `1` if any task failed (with a summary of failures) and `0` only when every task succeeded.

## Hosted web app (`movies.alexjust.xyz`)

`https://movies.alexjust.xyz` serves the same Recs UI as a free multi-user web app running on Cloudflare Pages Functions + D1 with Clerk Hobby authentication. It is additive to the local app and remains local-first: scraping, scoring, Chrome sessions, and the complete rating library stay on each user's computer; the hosted app receives only a sanitized snapshot pushed by `moviesync recs push`.

### Using it

1. Sign in or create an account at `https://movies.alexjust.xyz` (Clerk Account Portal; account profile, password, and account deletion live there too).
2. Run `moviesync recs refresh` locally as usual.
3. Open **Profile → Sync from your computer**, read the disclosure, tick consent, and create a CLI token. Copy the one-time token/command displayed there.
4. Run `MOVIESYNC_RECS_TOKEN=<token> moviesync recs push` (or pass `--token`), then reload the hosted app. Repeat refresh + push whenever you want fresh picks.

- **What is uploaded:** current picks (including skipped picks), their title metadata, ratings attached to those picks, profile aggregates, refresh task statuses, saved skips, and filter criteria. Site logins, cookies, passwords, config handles, raw reviews/diaries, and raw exports are never uploaded. Snapshot limits are 2,000 recommendations, 12,000 ratings, and 5,000 skips; `recs push` fails locally before upload if the snapshot is larger. Uploads are batched (100 picks / 500 ratings / 500 skips) and committed atomically: a failed or incomplete push leaves the previous active snapshot untouched, and partial staged uploads are discarded by the next sync.
- **Account data:** picks, saved filters, filter presets, skips, and profile are per account. Filter criteria are persisted server-side (debounced on change, flushed when leaving the page) and restored on any device; explicit URL criteria still win without overwriting stored criteria until you edit a control, and **Reset filters** clears the saved criteria and active preset. Presets (name + canonical criteria), the active preset selection, and edits are synced to the account and restored on any device; up to 30 presets are allowed per account with names up to 60 characters. Up to 20 CLI tokens can exist per account; only a token's prefix, label, and timestamps are shown later. Tokens are stored hashed (SHA-256) and can be revoked at any time.
- **Skips:** local `skipped_titles` are imported only on the **first** sync. After that, hosted skips are managed in the web app and later pushes never overwrite or re-import local skips; local skips created after linking stay local. Hosted skips survive refreshes and hide titles from picks, filters, and meta counts.
- **Privacy and deletion:** the first token creation requires explicit consent to the in-app disclosure; consent time/version is recorded with the account. **Delete synced data** removes picks, profile, skips, tokens, saved filters and presets, and the consent record from the hosted database (the Clerk identity remains separate; the local database is untouched and remains the full export). Deleting the Clerk account triggers the signed `user.deleted` webhook, which wipes the same hosted rows. The local `recs serve` app is unchanged: loopback-only, browser `localStorage` criteria, local skips, and its stricter self-only CSP. Hosted mode loads ClerkJS from the Clerk Frontend API, sends short-lived Clerk session tokens as `Authorization: Bearer` headers, and uses a Clerk-aware CSP in `src/recs/web/_headers`.

### Hosted API

The hosted Function (`functions/api/[[path]].ts` → `src/hosted/app.ts`) mirrors the local recommendation/title/skipped/profile/meta/skip endpoints and adds account and sync endpoints. All data endpoints are scoped to the authenticated account and return JSON with `cache-control: no-store` and the hosted security headers.

| Endpoint | Auth | Purpose |
| --- | --- | --- |
| `GET /api/config` | public | `{ hosted, accountsUrl, clerkFrontendApi, clerkPublishableKey }`. |
| `GET /api/health` | public | `{ "ok": true }`. |
| `POST /api/webhooks/clerk` | Clerk signature | Verifies `user.deleted` (and ignores other events with `200`) and wipes the deleted user's hosted rows. |
| `GET /api/me` | Clerk Bearer | `{ user, criteria, activePresetId, presets, hasSnapshot, lastSyncAt, syncConsentAt, consentVersion, requiredConsentVersion }`. |
| `PUT /api/me/criteria` | Clerk Bearer + same-origin JSON | Validates and stores canonical filter criteria (`≤ 4096` characters); returns `{ criteria }`; leaves the active preset unchanged. |
| `GET /api/me/presets` | Clerk Bearer | Lists `{ presets, activePresetId }`, ordered by creation time. |
| `POST /api/me/presets` | Clerk Bearer + same-origin JSON | Creates `{ name, criteria }` after validating both; returns `{ preset }`; duplicate names (case-insensitive) return 409, limit 30. |
| `PUT /api/me/presets/:id` | Clerk Bearer + same-origin JSON | Renames or replaces criteria for one of your presets (`{ name?, criteria? }`); returns `{ preset }`. |
| `DELETE /api/me/presets/:id` | Clerk Bearer + same-origin JSON | Deletes one of your presets; clears the active selection if it was active; returns `{ deleted, activePresetId }`. |
| `PUT /api/me/active-preset` | Clerk Bearer + same-origin JSON | `{ presetId }` applies that preset's criteria and stores it as active; `{ presetId: null }` clears the active selection without changing criteria; returns `{ activePresetId, criteria }`. |
| `GET /api/me/tokens` | Clerk Bearer | Lists `{ tokens }` metadata (id, label, prefix, createdAt, lastUsedAt); never returns hashes or plaintext. |
| `POST /api/me/tokens` | Clerk Bearer + same-origin JSON | Creates a token; first token requires `{ consent: true, consentVersion: 1 }`; returns `{ token, item }` with plaintext shown only once. Limit 20; 409 when full. |
| `DELETE /api/me/tokens/:id` | Clerk Bearer + same-origin JSON | Revokes one of your tokens (`404` if unknown/not yours). |
| `DELETE /api/me/data` | Clerk Bearer + same-origin JSON | Deletes all synced data for your account; returns `{ deleted: true }`. |
| `GET /api/recommendations`, `GET /api/titles/:id`, `GET /api/skipped`, `GET /api/profile`, `GET /api/meta` | Clerk Bearer | Same query parameters/shapes as local, scoped to your active snapshot; empty states are returned if you have no snapshot. |
| `POST` / `DELETE /api/titles/:id/skip` | Clerk Bearer + same-origin JSON | Account-scoped skip/unskip; same response shapes as local. |
| `POST /api/sync/start` | Sync token Bearer | Validates a snapshot manifest (`schemaVersion: 1`) and starts a staged upload; returns `{ uploadId, limits }`. |
| `POST /api/sync/:uploadId/batches` | Sync token Bearer | Stages `{ kind: "recommendations" \| "ratings" \| "skips", items }` batches; idempotent; returns `{ ok, kind, count }`. |
| `POST /api/sync/:uploadId/commit` | Sync token Bearer | Verifies counts/completeness, imports skips only on first sync, atomically switches the active snapshot, cleans old rows; returns `{ ok, syncedAt, counts }`. |

Same-origin cookie-route mutations require `Content-Type: application/json`, matching `Origin`, and `Sec-Fetch-Site` `same-origin`/`none` (`415`/`403` otherwise). Sync token routes require JSON but no Origin. Invalid/missing auth returns `401` (`WWW-Authenticate: Bearer` for sync routes). Standard errors are `{ "error": "..." }`.

### Deploying for free (`movies.alexjust.xyz`)

The hosting path is Cloudflare Pages Functions + D1 + Clerk Hobby at $0. Namecheap keeps the domain and MX records; only CNAME records are added — no nameserver move. `wrangler.toml` is already configured for the production `moviesync-recs` D1 database (`database_id` is an identifier, not a secret); forks should create their own database and replace it. Never commit `.dev.vars`, real keys, or tokens.

1. **Cloudflare project and database.** Install, authenticate, and create the D1 database:

   ```bash
   npm install
   npx wrangler login   # or set CLOUDFLARE_API_TOKEN
   npx wrangler d1 create moviesync-recs
   ```

   If you created a new database, paste the returned `database_id` into `wrangler.toml`. Then migrate and deploy (the Pages project creation is one-time; skip it if the project already exists):

   ```bash
   npx wrangler d1 migrations apply moviesync-recs --remote
   npx wrangler pages project create moviesync-recs --production-branch main
   npm run hosted:deploy
   ```

2. **Clerk production instance.** Create a Clerk application/production instance with primary domain `movies.alexjust.xyz` (Account Portal: `https://accounts.movies.alexjust.xyz`, Frontend API: `https://clerk.movies.alexjust.xyz`). These values are already in `wrangler.toml`; adjust them there if you choose a different domain. Set production secrets on the Pages project:

   ```bash
   npx wrangler pages secret put CLERK_PUBLISHABLE_KEY --project-name moviesync-recs
   ```

   ```bash
   npx wrangler pages secret put CLERK_SECRET_KEY --project-name moviesync-recs
   ```

   ```bash
   npx wrangler pages secret put CLERK_JWT_KEY --project-name moviesync-recs
   ```

   ```bash
   npx wrangler pages secret put CLERK_WEBHOOK_SIGNING_SECRET --project-name moviesync-recs
   ```

   (`CLERK_JWT_KEY` is the PEM public key for networkless session verification; paste the full PEM.) In Clerk **Domains**, add the CNAME records shown for your instance at Namecheap **Advanced DNS**. For primary domain `movies.alexjust.xyz` they are typically:

   - `clerk.movies` → `frontend-api.clerk.services`
   - `accounts.movies` → `accounts.clerk.services`
   - `clkmail.movies`, `clk._domainkey.movies`, `clk2._domainkey.movies` → the instance-specific targets Clerk displays (they include your Clerk mail token).

   Do not edit existing apex/MX records.

3. **Pages custom domain + Namecheap CNAME for the app.** In Cloudflare Pages → `moviesync-recs` → **Custom domains**, add `movies.alexjust.xyz` first (so the hostname is assigned to the project). Then at Namecheap **Advanced DNS**, add `CNAME` host `movies` → `moviesync-recs.pages.dev` (adjust if Cloudflare shows a different pages.dev target). Keep Namecheap nameservers and email records.

4. **Clerk webhook cleanup.** In Clerk → Webhooks, add endpoint `https://movies.alexjust.xyz/api/webhooks/clerk`, subscribe to `user.deleted`, copy the signing secret into `CLERK_WEBHOOK_SIGNING_SECRET` (`npx wrangler pages secret put CLERK_WEBHOOK_SIGNING_SECRET --project-name moviesync-recs`), and redeploy with `npm run hosted:deploy`.

5. **Smoke test.** `curl -s https://movies.alexjust.xyz/api/config` returns hosted config; `curl -sI https://movies.alexjust.xyz/` shows the hosted CSP. Sign in at `https://movies.alexjust.xyz`, open Profile, accept consent, create a token, run `MOVIESYNC_RECS_TOKEN=<token> moviesync recs push`, verify picks/filters/skips/profile, revoke a token, and exercise Delete synced data (and Clerk account deletion cleanup).

6. **Other domains/dev.** Copy `.dev.vars.example` to `.dev.vars` for local `npm run hosted:dev`; update `CLERK_FRONTEND_API` in `wrangler.toml`, the CSP host in `src/recs/web/_headers`, and `HOSTED_CSP`/headers in `src/hosted/http.ts` if using a different Clerk Frontend API hostname. Re-run the `_headers` consistency test.

Free-tier envelopes (as of late 2026): Cloudflare Pages Functions 100,000 requests/day and 10 ms CPU/request, D1 5M row reads + 100k row writes/day and 500 MB per database, static assets unlimited; Clerk Hobby 50,000 monthly retained users with no card. Static asset requests do not invoke the Function.

## Configuration

Copy `config.example.json` to `config.json` and fill in your six public handles:

```bash
cp config.example.json config.json
```

`config.json` is git-ignored and contains public handles only — never passwords, cookies, or tokens:

```json
{
  "critickerUsername": "sample_criticker",
  "imdbUserId": "ur12345678",
  "kinopoiskUserId": "1234567",
  "letterboxdUsername": "sample_user",
  "movielensUsername": "sample_movielens",
  "myshowsUsername": "sample_myshows"
}
```

Every command checks that the logged-in account on each site matches these handles and aborts before reading/writing if a session is logged out, challenged, or logged in as someone else. To target different accounts, edit `config.json`.

Data lives in `~/.moviesync` (override with `--home` or `MOVIESYNC_HOME`):

- `chrome-profile/` — the app's own Chrome profile (cookies/session stay here; never copied from your everyday Chrome)
- `state.sqlite3` — cached film-ID links, run/action audit log (no cookies, tokens, or passwords)
- `recs.sqlite3` — consolidated ratings + rating history, recommendation feed snapshots, lookup cache, scored recommendations, local skips (`skipped_titles`), and refresh statuses for the local recommendations app (separate from `state.sqlite3`; no cookies, tokens, or passwords)
- `sync.lock`, `chrome.json` — runtime lock and Chrome debugging-port info
- `chrome.log` — Chrome's stderr, useful if the window fails to start

## Rules

### Additive only

For every film rated on at least one site, and every TV show rated on at least one TV-capable site:

1. If a site already has a rating, it is left untouched even when values differ.
2. If a supported site has no rating, one is added using the first available source in priority order:
   - **Films:** Letterboxd → Kinopoisk → Criticker → IMDb → MovieLens → MyShows
   - **TV:** Kinopoisk → Criticker → IMDb → MyShows
3. Before writing, the target is re-read; the action is skipped if the title now has a rating under either its IMDb ID **or** its site-native ID (this catches target rows whose IMDb ID is missing or whose type is unknown). If a title is already rated under the other kind for the same IMDb ID (for example, classified as a film on one site and TV on another), it is not rated a second time.
4. Each write is verified by re-reading the target. A title marked watched-but-unrated on the target is still filled with a rating.
5. Running again is idempotent: verified/now-rated titles are never planned again.

If a site has duplicate entries for the same IMDb ID with different scores, that site counts as rated there but is withheld as a source; those conflicts are reported. If target lookup finds more than one exact match, the action is unresolved and not written. No fuzzy title matching is used for writes.

### Rating scale

Everything is normalized to an integer 1–10, then mapped back on write:

| Site | Stored scale | Read → 1–10 | Write |
| --- | --- | --- | --- |
| IMDb | 1–10 integer | as-is | `k` |
| Kinopoisk | 1–10 integer | as-is | `k` |
| Letterboxd | 0.5–5.0 half-stars | `stars × 2` | `k / 2` |
| MovieLens | 0.5–5.0 half-stars | `stars × 2` | `k / 2` |
| MyShows | 0.5–5.0 half-stars | `stars × 2` | `k / 2` |
| Criticker | 0–100 integer | `clamp(round(score / 10), 1, 10)` | `k × 10` |

For Letterboxd, `k / 2` is the star value shown in the UI; the rating form endpoint encodes it as Letterboxd's internal integer half-star scale (`k`, 1–10).

MyShows accepts half-stars from 0.5 to 5.0 (the site's rating widget offers a half-star on each side of every star), so `k / 2` round-trips exactly.

Existing Criticker scores not on the 10-point grid (e.g. 73) are read at the nearest level for propagation elsewhere but are never changed. Criticker scores 0–14 normalize to 1.

### Scope

- **Included films:** films, shorts, documentaries, TV movies and film-like Kinopoisk `Video` entries that have an exact IMDb ID. MovieLens ratings are read from its ratings CSV export (`/api/users/me/movielens-ratings.csv`); MyShows movie ratings are read from `profile.MovieStatuses` with `movies.GetById` supplying the IMDb ID.
- **Included TV:** TV series, mini-series and TV specials on Kinopoisk (`TvSeries`, `TvShow`, `MiniSeries`), Criticker (`/tv/` rows), IMDb series-like title types and MyShows tracked shows with a rating, matched by exact IMDb ID. TV rows without an IMDb ID are reported as unresolved.
- **Targets:** Letterboxd and MovieLens are film-only. Film additions are planned for all six sites; TV additions are planned only for Kinopoisk, Criticker, IMDb and MyShows. MovieLens target lookups use its search API and accept only an exact IMDb ID match; writes use MovieLens's own rating endpoint. MyShows show target lookups use its external-IMDb lookup (`shows.GetByExternalId`) and writes use `manage.RateShow`. MyShows movie target lookups search TMDB titles via `movies.SearchExternalMovies`, check candidate details with `movies.GetById` for an exact IMDb ID match, and write through `manage.RateMovie`. If MyShows rejects a show rating because the show is not tracked yet, the adapter first adds it with `manage.SetShowStatus` (`watching`, the same flow as the site's rating widget) and retries `manage.RateShow` once.
- **Excluded:** unknown title types, and IMDb episodes and podcasts (reported as unresolved), so episodes are never fanned out as shows.
- **Ignored:** items without a rating, watch status, watchlists, reviews, diaries, likes and favourites.

## Safety and privacy

- The app launches installed Google Chrome normally with its own profile and debugging port, then attaches with Playwright over CDP. It does not use Playwright's own launcher and never tries to bypass captchas or Cloudflare checks.
- A Cloudflare/captcha/login challenge stops automated work for that site and asks you to run `moviesync login`. Automated work never clicks human checks.
- Every target batch re-checks that site's logged-in account before writing, and `sync` re-checks all six accounts after you confirm. If an account was switched in the Chrome window, the affected batch is not written.
- Every write is one-at-a-time with pacing. Rate limits/5xx are retried with backoff; a mutation is retried only after re-reading the target and confirming it is still unrated. Auth/challenge/schema/network/5xx failures stop that site while other sites may continue.
- Pressing Ctrl-C once asks the current step to stop cooperatively: in-flight writes are verified when possible, remaining actions are recorded as not attempted, the run is finalized and the report is printed. Press Ctrl-C a second time to force exit.
- Only `moviesync sync` writes ratings. `login`, `check`, and `recs refresh` never mutate site data (reads, ID-lookup caches, and recommendations feeds only). `recs serve` binds `127.0.0.1`; its only write endpoint is the local Skip/Unskip state in `recs.sqlite3` (JSON + same-origin guarded), which never touches ratings or site accounts.
- No passwords, cookies, or session tokens are stored in SQLite or `config.json`; the dedicated session lives only in `~/.moviesync/chrome-profile`. With `--existing`, requests use the logged-in session already open in your own Chrome. The MyShows session token used during a refresh is held in memory only and never written to `recs.sqlite3`.
- `config.json`, Chrome profiles, logs, and SQLite state are git-ignored. Never commit them. Report security issues privately as described in [SECURITY.md](SECURITY.md).

## Limitations and risks

- Writes and some reads use undocumented internal endpoints (IMDb GraphQL `rateTitle`, Letterboxd rating form, Kinopoisk `MovieSetVote`, Criticker `submitRating.php`, MovieLens ratings and search APIs, MyShows JSON-RPC `manage.RateShow` and `manage.RateMovie`). A site change can break an adapter; adapters fail closed with an error instead of guessing.
- Automated rating on Kinopoisk may violate its terms of use. The tool is personal, paced, additive, and only runs when you call `sync`, but you use it at your own risk.
- There is no overwrite/undo feature by design. To remove a rating added by the tool, remove it on that site directly; re-running will not re-add it unless the rating disappears.
- TV sync covers Kinopoisk, Criticker, IMDb and MyShows; Letterboxd and MovieLens have no TV libraries. TV titles are matched by exact IMDb ID, and Criticker TV rows are verified on their `/tv/` page before writing.
- MyShows has no reverse IMDb lookup for movies, so film targets are found by searching TMDB titles on MyShows and checking up to 12 candidate details per title query for an exact IMDb ID match. Search results not yet linked to a MyShows movie (id 0) are skipped. If nothing matches, the action is reported as unresolved and nothing is written; a cached link is reused on later runs.
- Users with very large IMDb libraries (multiple pages) should verify the first `check` report; pagination is implemented defensively and fails closed if pages repeat or counts mismatch.

## Unresolved and conflicts

- **Unresolved / not found** — every entry is listed, including source rows with no exact ID mapping (for example, a Criticker row with a blank `IMDB ID`, a Letterboxd film page without an IMDb link, a MyShows show or movie without an IMDb ID, a MyShows movie search with no exact IMDb match, a film or TV row without a Wikidata Kinopoisk mapping, an ambiguous Wikidata IMDb ID, or an ambiguous Kinopoisk candidate failing its title/year check) and target lookups with no exact match. Nothing is written for those entries; fix manually or ignore.
- **Conflicts** — duplicate entries for one IMDb ID on one site with different scores. The site counts as already rated and is withheld as a source; existing entries are never modified.
- **Different ratings already present** — the title is rated on every supported site (or matched natively), so nothing is written; values are shown with `--verbose`.

## Troubleshooting

- **`Account preflight failed ... Run: moviesync login`** — for the default mode, run `moviesync login` and log in (or switch to the configured account) in the app's window. For `--existing`, make sure the browse extension is connected to your normal Chrome and logged in to the configured accounts.
- **`Your existing Chrome is not connected through the browse extension`** — run `browse status`; reconnect the extension (or omit `--existing` and use `moviesync login`).
- **Cloudflare/challenge loop** — finish the check manually in the app's login window; automated work will not solve it.
- **`Another moviesync run is active`** — another `moviesync` process owns `~/.moviesync/sync.lock`. Wait or stop it; a lock whose process is gone is replaced automatically.
- **Chrome did not open its debugging port** — check `~/.moviesync/chrome.log`; set `MOVIESYNC_CHROME_PATH` if Chrome is not at `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`.
- **Site format changed / count mismatch** — the adapter failed closed. Update the affected parser/adapter and its fixture tests; no partial snapshot is used for writes.

## Code quality (Qlty + pre-push)

```bash
curl https://qlty.sh | sh   # once per machine
git config core.hooksPath .githooks
```

`pre-push` runs `npm test`, `npm run typecheck`, then `qlty check` on the
commits being pushed. Existing issues on the upstream branch do not block a
push; new issues in changed files do. Bypass once with `git push --no-verify`
if needed.

`.qlty/qlty.toml` enables `biome`, `markdownlint`, `trufflehog`, `osv-scanner`,
and `ripgrep`. Run the full tree with:

```bash
qlty check --all
```

## Development

```bash
npm test            # node --test (unit, planner, parser, executor, CLI tests; no live browser)
npm run typecheck   # tsc --noEmit on native TypeScript
```

Native TypeScript (`.ts` run directly by Node 26; no enums/namespaces/parameter properties). Runtime dependencies: `playwright-core`, `hono`, and `@clerk/backend`; SQLite uses built-in `node:sqlite`; Wrangler is a dev dependency for hosted deployment. Hosted tests use an in-memory D1 adapter and fake auth, so `npm test` needs no Cloudflare/Clerk credentials or browser.

## License

MIT — see [LICENSE](LICENSE).
