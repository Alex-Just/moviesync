import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { AddAction, FilmKind, LinkRecord, Site } from "./types.ts";

function nowIso(): string {
  return new Date().toISOString();
}

export class StateStore {
  private db: DatabaseSync;

  constructor(dbPath: string) {
    if (dbPath !== ":memory:") {
      mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec("PRAGMA foreign_keys = ON");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS film_links (
        site TEXT NOT NULL,
        site_key TEXT NOT NULL,
        imdb_id TEXT NOT NULL,
        tmdb_id TEXT,
        title TEXT,
        original_title TEXT,
        year INTEGER,
        kind TEXT,
        site_ref TEXT,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (site, site_key)
      );
      CREATE INDEX IF NOT EXISTS idx_film_links_imdb ON film_links(site, imdb_id);

      CREATE TABLE IF NOT EXISTS runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        mode TEXT NOT NULL,
        started_at TEXT NOT NULL,
        finished_at TEXT,
        planned INTEGER NOT NULL DEFAULT 0,
        applied INTEGER NOT NULL DEFAULT 0,
        verified INTEGER NOT NULL DEFAULT 0,
        failed INTEGER NOT NULL DEFAULT 0,
        skipped INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS actions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id INTEGER NOT NULL REFERENCES runs(id),
        imdb_id TEXT NOT NULL,
        title TEXT,
        year INTEGER,
        target_site TEXT NOT NULL,
        source_site TEXT NOT NULL,
        normalized INTEGER NOT NULL,
        target_value REAL NOT NULL,
        target_ref TEXT NOT NULL,
        status TEXT NOT NULL,
        detail TEXT,
        updated_at TEXT NOT NULL
      );
    `);
  }

  close(): void {
    this.db.close();
  }

  putLink(link: LinkRecord): void {
    this.db
      .prepare(
        `INSERT INTO film_links
          (site, site_key, imdb_id, tmdb_id, title, original_title, year, kind, site_ref, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(site, site_key) DO UPDATE SET
           imdb_id = excluded.imdb_id,
           tmdb_id = excluded.tmdb_id,
           title = excluded.title,
           original_title = excluded.original_title,
           year = excluded.year,
           kind = excluded.kind,
           site_ref = excluded.site_ref,
           updated_at = excluded.updated_at`,
      )
      .run(
        link.site,
        link.siteKey,
        link.imdbId,
        link.tmdbId ?? null,
        link.title ?? null,
        link.originalTitle ?? null,
        link.year ?? null,
        link.kind ?? null,
        link.siteRef ? JSON.stringify(link.siteRef) : null,
        nowIso(),
      );
  }

  getLink(site: Site, siteKey: string): LinkRecord | undefined {
    const row = this.db
      .prepare("SELECT * FROM film_links WHERE site = ? AND site_key = ?")
      .get(site, siteKey) as Record<string, unknown> | undefined;
    return row ? this.toLink(row) : undefined;
  }

  findLinksByImdb(site: Site, imdbId: string): LinkRecord[] {
    const rows = this.db
      .prepare(
        "SELECT * FROM film_links WHERE site = ? AND imdb_id = ? ORDER BY site_key ASC",
      )
      .all(site, imdbId) as Record<string, unknown>[];
    return rows.map((row) => this.toLink(row));
  }

  private toLink(row: Record<string, unknown>): LinkRecord {
    const link: LinkRecord = {
      site: row.site as Site,
      siteKey: String(row.site_key),
      imdbId: String(row.imdb_id),
    };
    if (row.tmdb_id != null) link.tmdbId = String(row.tmdb_id);
    if (row.title != null) link.title = String(row.title);
    if (row.original_title != null)
      link.originalTitle = String(row.original_title);
    if (row.year != null) link.year = Number(row.year);
    if (row.kind != null) link.kind = row.kind as FilmKind;
    if (row.site_ref != null)
      link.siteRef = JSON.parse(String(row.site_ref)) as Record<string, string>;
    return link;
  }

  startRun(mode: "check" | "sync", planned: number): number {
    const result = this.db
      .prepare("INSERT INTO runs (mode, started_at, planned) VALUES (?, ?, ?)")
      .run(mode, nowIso(), planned);
    return Number(result.lastInsertRowid);
  }

  finishRun(
    runId: number,
    totals: {
      applied: number;
      verified: number;
      failed: number;
      skipped: number;
    },
  ): void {
    this.db
      .prepare(
        `UPDATE runs
         SET finished_at = ?, applied = ?, verified = ?, failed = ?, skipped = ?
         WHERE id = ?`,
      )
      .run(
        nowIso(),
        totals.applied,
        totals.verified,
        totals.failed,
        totals.skipped,
        runId,
      );
  }

  insertAction(
    runId: number,
    action: AddAction,
    status: string,
    detail?: string,
  ): number {
    const result = this.db
      .prepare(
        `INSERT INTO actions
          (run_id, imdb_id, title, year, target_site, source_site, normalized, target_value, target_ref, status, detail, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        runId,
        action.imdbId,
        action.title,
        action.year ?? null,
        action.target,
        action.source,
        action.normalized,
        action.targetValue,
        JSON.stringify(action.targetRef),
        status,
        detail ?? null,
        nowIso(),
      );
    return Number(result.lastInsertRowid);
  }

  updateAction(id: number, status: string, detail?: string): void {
    this.db
      .prepare(
        "UPDATE actions SET status = ?, detail = ?, updated_at = ? WHERE id = ?",
      )
      .run(status, detail ?? null, nowIso(), id);
  }
}
