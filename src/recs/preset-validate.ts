import { PRESET_LIMITS } from "./presets.ts";
import {
  parseCriteriaBody,
  SnapshotValidationError,
} from "./snapshot-validate.ts";

function fail(message: string): never {
  throw new SnapshotValidationError(message);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

function requireObject(value: unknown, name: string): Record<string, unknown> {
  if (!isPlainObject(value)) fail(`${name} must be an object`);
  return value;
}

function parsePresetName(value: unknown): string {
  if (typeof value !== "string") fail("name must be a string");
  const name = value.trim();
  if (name === "") fail("name must not be empty");
  if (name.length > PRESET_LIMITS.maxNameLength) {
    fail(`name must be at most ${PRESET_LIMITS.maxNameLength} characters`);
  }
  return name;
}

export interface ParsedPresetCreateBody {
  name: string;
  criteria: string;
}

export function parsePresetCreateBody(value: unknown): ParsedPresetCreateBody {
  const body = requireObject(value, "preset body");
  return {
    name: parsePresetName(body.name),
    criteria: parseCriteriaBody({ criteria: body.criteria }),
  };
}

export interface ParsedPresetUpdateBody {
  name?: string;
  criteria?: string;
}

export function parsePresetUpdateBody(value: unknown): ParsedPresetUpdateBody {
  const body = requireObject(value, "preset body");
  const parsed: ParsedPresetUpdateBody = {};
  if (body.name !== undefined) parsed.name = parsePresetName(body.name);
  if (body.criteria !== undefined) {
    parsed.criteria = parseCriteriaBody({ criteria: body.criteria });
  }
  if (parsed.name === undefined && parsed.criteria === undefined) {
    fail("name or criteria is required");
  }
  return parsed;
}

export function parseActivePresetBody(value: unknown): {
  presetId: string | null;
} {
  const body = requireObject(value, "active preset body");
  if (body.presetId === null) return { presetId: null };
  if (typeof body.presetId !== "string") {
    fail("presetId must be a string or null");
  }
  const presetId = body.presetId.trim();
  if (presetId === "") fail("presetId must not be empty");
  if (presetId.length > PRESET_LIMITS.maxPresetIdLength) {
    fail(
      `presetId must be at most ${PRESET_LIMITS.maxPresetIdLength} characters`,
    );
  }
  return { presetId };
}
