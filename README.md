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

Options: `--config <path>` (default `./config.json`), `--home <path>` (data directory, default `~/.moviesync`), `--existing` (use your already-open Chrome through the browse extension instead of the app's own Chrome profile).

Exit codes: `0` success or cancelled, `1` error or incomplete/failed verification, `2` usage error, `130` interrupted.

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
- Only `moviesync sync` writes ratings. `login` and `check` never mutate site data (reads and ID-lookup caches only).
- No passwords, cookies, or session tokens are stored in SQLite or `config.json`; the dedicated session lives only in `~/.moviesync/chrome-profile`. With `--existing`, requests use the logged-in session already open in your own Chrome.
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

Native TypeScript (`.ts` run directly by Node 26; no enums/namespaces/parameter properties). Runtime dependency: `playwright-core`; SQLite uses built-in `node:sqlite`; no API keys required.

## License

MIT — see [LICENSE](LICENSE).
