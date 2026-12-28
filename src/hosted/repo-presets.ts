import { PRESET_LIMITS, type CriteriaPreset } from "../recs/presets.ts";
import type { D1Database } from "./d1.ts";
import { HttpError } from "./errors.ts";
import { ensureAccount, getAccount } from "./repo-accounts.ts";

function rowToPreset(row: Record<string, unknown>): CriteriaPreset {
  return {
    id: String(row.preset_id),
    name: String(row.name),
    criteria: String(row.criteria),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function isPresetNameConflict(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /UNIQUE constraint failed:\s*criteria_presets\./i.test(message);
}

export async function listPresets(
  db: D1Database,
  userId: string,
): Promise<CriteriaPreset[]> {
  const { results } = await db
    .prepare(
      `SELECT preset_id, name, criteria, created_at, updated_at
       FROM criteria_presets WHERE user_id = ?
       ORDER BY created_at ASC, preset_id ASC`,
    )
    .bind(userId)
    .all<Record<string, unknown>>();
  return results.map(rowToPreset);
}

export async function getPreset(
  db: D1Database,
  userId: string,
  presetId: string,
): Promise<CriteriaPreset | null> {
  const row = await db
    .prepare(
      `SELECT preset_id, name, criteria, created_at, updated_at
       FROM criteria_presets WHERE user_id = ? AND preset_id = ?`,
    )
    .bind(userId, presetId)
    .first<Record<string, unknown>>();
  return row ? rowToPreset(row) : null;
}

export async function createPreset(
  db: D1Database,
  userId: string,
  input: { name: string; criteria: string },
  now: string,
): Promise<CriteriaPreset> {
  await ensureAccount(db, userId, now);
  const presetId = crypto.randomUUID();
  let changes = 0;
  try {
    const result = await db
      .prepare(
        `INSERT INTO criteria_presets(user_id, preset_id, name, criteria, created_at, updated_at)
         SELECT ?, ?, ?, ?, ?, ?
         WHERE (SELECT COUNT(*) FROM criteria_presets WHERE user_id = ?) < ?`,
      )
      .bind(
        userId,
        presetId,
        input.name,
        input.criteria,
        now,
        now,
        userId,
        PRESET_LIMITS.maxPresetsPerUser,
      )
      .run();
    changes = Number(result.meta?.changes ?? 0);
  } catch (error) {
    if (isPresetNameConflict(error)) {
      throw new HttpError(409, "Preset name already exists");
    }
    throw error;
  }
  if (changes === 0) {
    throw new HttpError(409, "Preset limit reached");
  }
  return {
    id: presetId,
    name: input.name,
    criteria: input.criteria,
    createdAt: now,
    updatedAt: now,
  };
}

export async function updatePreset(
  db: D1Database,
  userId: string,
  presetId: string,
  patch: { name?: string; criteria?: string },
  now: string,
): Promise<CriteriaPreset | null> {
  const existing = await getPreset(db, userId, presetId);
  if (!existing) return null;
  const name = patch.name ?? existing.name;
  const criteria = patch.criteria ?? existing.criteria;
  let changes = 0;
  try {
    const result = await db
      .prepare(
        `UPDATE criteria_presets
         SET name = ?, criteria = ?, updated_at = ?
         WHERE user_id = ? AND preset_id = ?`,
      )
      .bind(name, criteria, now, userId, presetId)
      .run();
    changes = Number(result.meta?.changes ?? 0);
  } catch (error) {
    if (isPresetNameConflict(error)) {
      throw new HttpError(409, "Preset name already exists");
    }
    throw error;
  }
  if (changes === 0) return null;
  return { ...existing, name, criteria, updatedAt: now };
}

export async function deletePreset(
  db: D1Database,
  userId: string,
  presetId: string,
  now: string,
): Promise<{ deleted: boolean; activePresetId: string | null }> {
  const results = await db.batch([
    db
      .prepare(
        "DELETE FROM criteria_presets WHERE user_id = ? AND preset_id = ?",
      )
      .bind(userId, presetId),
    db
      .prepare(
        `UPDATE accounts
         SET active_preset_id = NULL, updated_at = ?
         WHERE user_id = ? AND active_preset_id = ?`,
      )
      .bind(now, userId, presetId),
  ]);
  const deleted = Number(results[0]?.meta?.changes ?? 0) > 0;
  if (!deleted) return { deleted: false, activePresetId: null };
  const account = await getAccount(db, userId);
  return { deleted: true, activePresetId: account?.activePresetId ?? null };
}

export async function applyPreset(
  db: D1Database,
  userId: string,
  presetId: string,
  now: string,
): Promise<{ criteria: string; activePresetId: string }> {
  const preset = await getPreset(db, userId, presetId);
  if (!preset) throw new HttpError(404, "Preset not found");
  await ensureAccount(db, userId, now);
  const result = await db
    .prepare(
      `UPDATE accounts
       SET criteria = ?, criteria_updated_at = ?, active_preset_id = ?, updated_at = ?
       WHERE user_id = ?
         AND EXISTS (
           SELECT 1 FROM criteria_presets
           WHERE user_id = ? AND preset_id = ?
         )`,
    )
    .bind(preset.criteria, now, preset.id, now, userId, userId, preset.id)
    .run();
  if (Number(result.meta?.changes ?? 0) === 0) {
    throw new HttpError(404, "Preset not found");
  }
  return { criteria: preset.criteria, activePresetId: preset.id };
}

export async function clearActivePreset(
  db: D1Database,
  userId: string,
  now: string,
): Promise<{ criteria: string; activePresetId: null }> {
  const account = await ensureAccount(db, userId, now);
  await db
    .prepare(
      `UPDATE accounts
       SET active_preset_id = NULL, updated_at = ?
       WHERE user_id = ? AND active_preset_id IS NOT NULL`,
    )
    .bind(now, userId)
    .run();
  return { criteria: account.criteria, activePresetId: null };
}
