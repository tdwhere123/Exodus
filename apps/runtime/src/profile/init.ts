import { mkdirSync, existsSync } from "node:fs";
import path from "node:path";
import { ErrorCode } from "@exodus/contracts";
import { profilePaths } from "./paths.js";
import { writeDataVersionFile, readDataVersionFile } from "./data-version.js";

export type InitProfileResult =
  | { ok: true; profileDir: string }
  | {
      ok: false;
      code: typeof ErrorCode.VALIDATION | typeof ErrorCode.STORAGE_UNAVAILABLE | typeof ErrorCode.REVISION_CONFLICT;
      detail: string;
    };

/**
 * Explicit Profile creation. Refuses to overwrite an existing data-version marker.
 * Bootstrap / open must never call this on missing or corrupt data.
 */
export function initProfile(targetDir: string): InitProfileResult {
  const raw = targetDir.trim();
  if (!raw) {
    return { ok: false, code: ErrorCode.VALIDATION, detail: "init requires a profile directory path" };
  }
  const profileDir = path.resolve(raw);
  try {
    mkdirSync(profileDir, { recursive: true });
  } catch (err) {
    return {
      ok: false,
      code: ErrorCode.STORAGE_UNAVAILABLE,
      detail: `cannot create profile dir: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  const paths = profilePaths(profileDir);
  if (existsSync(paths.dataVersion)) {
    const existing = readDataVersionFile(paths.dataVersion);
    if (existing.ok) {
      return {
        ok: false,
        code: ErrorCode.REVISION_CONFLICT,
        detail: `profile already initialized at ${paths.dataVersion}`,
      };
    }
    return {
      ok: false,
      code: ErrorCode.STORAGE_UNAVAILABLE,
      detail: `refusing to init over damaged data-version: ${existing.detail}`,
    };
  }
  try {
    writeDataVersionFile(paths.dataVersion);
  } catch (err) {
    return {
      ok: false,
      code: ErrorCode.STORAGE_UNAVAILABLE,
      detail: `failed to write data-version: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  return { ok: true, profileDir };
}
