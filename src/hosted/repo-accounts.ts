import { SNAPSHOT_LIMITS } from "../recs/snapshot.ts";
import type { D1Database } from "./d1.ts";
import { HttpError } from "./errors.ts";

export interface AccountRow {
  userId: string;
  activeUploadId: string | null;
  criteria: string;
  activePresetId: string | null;
  lastSyncAt: string | null;
  syncConsentAt: string | null;
  consentVersion: number | null;
}

export interface TokenListItem {
  id: string;
  label: string;
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function base64url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function rowToAccount(row: Record<string, unknown>): AccountRow {
  return {
    userId: String(row.user_id),
    activeUploadId:
      row.active_upload_id == null ? null : String(row.active_upload_id),
    criteria: typeof row.criteria === "string" ? row.criteria : "",
    activePresetId:
      row.active_preset_id == null ? null : String(row.active_preset_id),
    lastSyncAt: row.last_sync_at == null ? null : String(row.last_sync_at),
    syncConsentAt:
      row.sync_consent_at == null ? null : String(row.sync_consent_at),
    consentVersion:
      typeof row.consent_version === "number" ? row.consent_version : null,
  };
}

function rowToToken(row: Record<string, unknown>): TokenListItem {
  return {
    id: String(row.id),
    label: String(row.label),
    prefix: String(row.prefix),
    createdAt: String(row.created_at),
    lastUsedAt: row.last_used_at == null ? null : String(row.last_used_at),
  };
}

export async function getAccount(
  db: D1Database,
  userId: string,
): Promise<AccountRow | null> {
  const row = await db
    .prepare(
      `SELECT user_id, active_upload_id, criteria, active_preset_id,
              last_sync_at, sync_consent_at, consent_version
       FROM accounts WHERE user_id = ?`,
    )
    .bind(userId)
    .first<Record<string, unknown>>();
  return row ? rowToAccount(row) : null;
}

export async function ensureAccount(
  db: D1Database,
  userId: string,
  now: string,
): Promise<AccountRow> {
  await db
    .prepare(
      `INSERT OR IGNORE INTO accounts(user_id, created_at, updated_at)
       VALUES(?, ?, ?)`,
    )
    .bind(userId, now, now)
    .run();
  const account = await getAccount(db, userId);
  if (!account) throw new HttpError(500, "Could not create account");
  return account;
}

export async function saveCriteria(
  db: D1Database,
  userId: string,
  criteria: string,
  now: string,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO accounts(user_id, criteria, criteria_updated_at, created_at, updated_at)
       VALUES(?, ?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         criteria = excluded.criteria,
         criteria_updated_at = excluded.criteria_updated_at,
         updated_at = excluded.updated_at`,
    )
    .bind(userId, criteria, now, now, now)
    .run();
}

export async function listSyncTokens(
  db: D1Database,
  userId: string,
): Promise<TokenListItem[]> {
  const { results } = await db
    .prepare(
      `SELECT id, label, prefix, created_at, last_used_at
       FROM sync_tokens WHERE user_id = ?
       ORDER BY created_at ASC, id ASC`,
    )
    .bind(userId)
    .all<Record<string, unknown>>();
  return results.map(rowToToken);
}

export async function createSyncToken(
  db: D1Database,
  userId: string,
  label: string,
  consentVersionToRecord: number | null,
  now: string,
): Promise<{ token: string; item: TokenListItem }> {
  await ensureAccount(db, userId, now);
  const countRow = await db
    .prepare("SELECT COUNT(*) AS n FROM sync_tokens WHERE user_id = ?")
    .bind(userId)
    .first<{ n?: unknown }>();
  if (Number(countRow?.n) >= SNAPSHOT_LIMITS.maxTokensPerUser) {
    throw new HttpError(409, "Token limit reached");
  }

  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  const token = `msr_${base64url(bytes)}`;
  const tokenHash = await sha256Hex(token);
  const tokenId = crypto.randomUUID();
  const prefix = token.slice(0, 12);

  const statements = [
    db
      .prepare(
        `INSERT INTO sync_tokens(id, user_id, token_hash, prefix, label, created_at)
         SELECT ?, ?, ?, ?, ?, ?
         WHERE (SELECT COUNT(*) FROM sync_tokens WHERE user_id = ?) < ?`,
      )
      .bind(
        tokenId,
        userId,
        tokenHash,
        prefix,
        label,
        now,
        userId,
        SNAPSHOT_LIMITS.maxTokensPerUser,
      ),
  ];
  if (consentVersionToRecord !== null) {
    statements.push(
      db
        .prepare(
          `UPDATE accounts
           SET sync_consent_at = ?,
               consent_version = ?,
               updated_at = ?
           WHERE user_id = ?
             AND EXISTS (SELECT 1 FROM sync_tokens WHERE id = ? AND user_id = ?)`,
        )
        .bind(now, consentVersionToRecord, now, userId, tokenId, userId),
    );
  }
  const results = await db.batch(statements);
  if (!results[0]?.meta?.changes) {
    throw new HttpError(409, "Token limit reached");
  }
  return {
    token,
    item: {
      id: tokenId,
      label,
      prefix,
      createdAt: now,
      lastUsedAt: null,
    },
  };
}

export async function revokeSyncToken(
  db: D1Database,
  userId: string,
  tokenId: string,
): Promise<boolean> {
  const result = await db
    .prepare("DELETE FROM sync_tokens WHERE id = ? AND user_id = ?")
    .bind(tokenId, userId)
    .run();
  return Number(result.meta.changes ?? 0) > 0;
}

export async function verifySyncToken(
  db: D1Database,
  token: string,
  now: string,
  touch: boolean,
): Promise<{ userId: string; tokenId: string } | null> {
  if (!token.startsWith("msr_") || token.length !== 47) return null;
  const tokenHash = await sha256Hex(token);
  const row = await db
    .prepare("SELECT id, user_id FROM sync_tokens WHERE token_hash = ?")
    .bind(tokenHash)
    .first<{ id?: unknown; user_id?: unknown }>();
  if (!row || typeof row.id !== "string" || typeof row.user_id !== "string") {
    return null;
  }
  if (touch) {
    await db
      .prepare(
        "UPDATE sync_tokens SET last_used_at = ? WHERE id = ? AND user_id = ?",
      )
      .bind(now, row.id, row.user_id)
      .run();
  }
  return { userId: row.user_id, tokenId: row.id };
}

export async function wipeUserData(
  db: D1Database,
  userId: string,
): Promise<void> {
  await db.batch([
    db.prepare("DELETE FROM user_titles WHERE user_id = ?").bind(userId),
    db.prepare("DELETE FROM user_ratings WHERE user_id = ?").bind(userId),
    db
      .prepare("DELETE FROM user_recommendations WHERE user_id = ?")
      .bind(userId),
    db.prepare("DELETE FROM upload_skips WHERE user_id = ?").bind(userId),
    db.prepare("DELETE FROM uploads WHERE user_id = ?").bind(userId),
    db.prepare("DELETE FROM criteria_presets WHERE user_id = ?").bind(userId),
    db.prepare("DELETE FROM user_skips WHERE user_id = ?").bind(userId),
    db.prepare("DELETE FROM sync_tokens WHERE user_id = ?").bind(userId),
    db.prepare("DELETE FROM accounts WHERE user_id = ?").bind(userId),
  ]);
}
