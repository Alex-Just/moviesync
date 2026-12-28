import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type {
  D1Database,
  D1PreparedStatement,
  D1Value,
} from "../../src/hosted/d1.ts";

const MIGRATIONS_DIR = path.resolve(
  import.meta.dirname,
  "../../src/hosted/migrations",
);

class SqliteStatement implements D1PreparedStatement {
  private readonly raw: DatabaseSync;
  readonly sql: string;
  readonly values: D1Value[];

  constructor(raw: DatabaseSync, sql: string, values: D1Value[] = []) {
    this.raw = raw;
    this.sql = sql;
    this.values = values;
  }

  bind(...values: D1Value[]): D1PreparedStatement {
    return new SqliteStatement(this.raw, this.sql, values);
  }

  async first<T = Record<string, unknown>>(column?: string): Promise<T | null> {
    const row = this.raw.prepare(this.sql).get(...this.values) as
      | Record<string, unknown>
      | undefined;
    if (!row) return null;
    const plain = { ...row };
    if (column !== undefined) return (plain[column] ?? null) as T;
    return plain as T;
  }

  async all<T = Record<string, unknown>>(): Promise<{ results: T[] }> {
    const rows = this.raw.prepare(this.sql).all(...this.values) as Record<
      string,
      unknown
    >[];
    return { results: rows.map((row) => ({ ...row })) as T[] };
  }

  async run(): Promise<{ success: boolean; meta: { changes?: number } }> {
    const result = this.raw.prepare(this.sql).run(...this.values);
    return { success: true, meta: { changes: Number(result.changes) } };
  }
}

export interface TestDb {
  db: D1Database;
  sql(query: string, params?: D1Value[]): Record<string, unknown>[];
  close(): void;
}

export function createTestDb(): TestDb {
  const raw = new DatabaseSync(":memory:");
  raw.exec("PRAGMA foreign_keys = ON");
  for (const file of readdirSync(MIGRATIONS_DIR)
    .filter((name) => name.endsWith(".sql"))
    .sort()) {
    raw.exec(readFileSync(path.join(MIGRATIONS_DIR, file), "utf8"));
  }

  const db: D1Database = {
    prepare(sql: string) {
      return new SqliteStatement(raw, sql);
    },
    async batch<T = Record<string, unknown>>(
      statements: D1PreparedStatement[],
    ) {
      raw.exec("BEGIN");
      try {
        const results: Array<{
          results?: T[];
          success: boolean;
          meta?: { changes?: number };
        }> = [];
        for (const statement of statements) {
          if (!(statement instanceof SqliteStatement)) {
            throw new TypeError("Expected a SQLite-backed D1 statement");
          }
          const prepared = raw.prepare(statement.sql);
          if (/^\s*(SELECT|PRAGMA|WITH)\b/i.test(statement.sql)) {
            const rows = prepared
              .all(...statement.values)
              .map((row) => ({ ...row })) as T[];
            results.push({
              results: rows,
              success: true,
              meta: { changes: 0 },
            });
          } else {
            const info = prepared.run(...statement.values);
            results.push({
              success: true,
              meta: { changes: Number(info.changes) },
            });
          }
        }
        raw.exec("COMMIT");
        return results;
      } catch (error) {
        raw.exec("ROLLBACK");
        throw error;
      }
    },
  };

  return {
    db,
    sql(query: string, params: D1Value[] = []) {
      const rows = raw.prepare(query).all(...params) as Record<
        string,
        unknown
      >[];
      return rows.map((row) => ({ ...row }));
    },
    close() {
      raw.close();
    },
  };
}
