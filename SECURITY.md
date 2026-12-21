# Security

## Reporting a vulnerability

Please do not open a public issue for a security problem. Use the repository's
**Security → Report a vulnerability** private advisory instead. Include the
affected version or commit, reproduction steps, and the impact you expect.
Reports are reviewed on a best-effort basis.

## Scope notes

- `moviesync` is a local command-line tool. It does not run a server, and it
  has no telemetry, analytics, or update check.
- `config.json` contains only public account handles. It is git-ignored and
  must never contain passwords, cookies, session tokens, or API keys.
- The default login mode stores browser cookies only in a dedicated Chrome
  profile under `~/.moviesync/chrome-profile` (or the directory passed with
  `--home`). The SQLite database stores film-ID caches and an action audit log,
  not session credentials.
- `--existing` sends requests through your already-open Chrome session. Only
  use it with code you trust, and review changes before running a new version
  against logged-in accounts.
- Never commit a real `config.json`, Chrome profile, SQLite database, log,
  `.env` file, or captured session data. `config.example.json` is the only
  configuration file that belongs in the repository.
- Automated rating relies on undocumented site endpoints and is provided as-is
  under the MIT license. You are responsible for complying with the terms of
  service of each site you use it with.
