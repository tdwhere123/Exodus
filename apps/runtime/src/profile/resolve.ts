import { existsSync, statSync } from "node:fs";
import path from "node:path";
import { ErrorCode } from "@exodus/contracts";

export type ResolveProfileResult =
  | { ok: true; profileDir: string }
  | { ok: false; code: typeof ErrorCode.VALIDATION | typeof ErrorCode.STORAGE_UNAVAILABLE; detail: string };

/**
 * Resolve Profile root from explicit dir or EXODUS_PROFILE_DIR.
 * Does not create directories.
 */
export function resolveProfileDir(explicit?: string | null): ResolveProfileResult {
  const raw = (explicit ?? process.env.EXODUS_PROFILE_DIR ?? "").trim();
  if (!raw) {
    return {
      ok: false,
      code: ErrorCode.VALIDATION,
      detail: "profile dir required (pass --profile or set EXODUS_PROFILE_DIR)",
    };
  }
  const profileDir = path.resolve(raw);
  if (!existsSync(profileDir)) {
    return {
      ok: false,
      code: ErrorCode.STORAGE_UNAVAILABLE,
      detail: `profile dir does not exist: ${profileDir}`,
    };
  }
  let st;
  try {
    st = statSync(profileDir);
  } catch (err) {
    return {
      ok: false,
      code: ErrorCode.STORAGE_UNAVAILABLE,
      detail: `profile dir unreadable: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  if (!st.isDirectory()) {
    return {
      ok: false,
      code: ErrorCode.STORAGE_UNAVAILABLE,
      detail: `profile path is not a directory: ${profileDir}`,
    };
  }
  return { ok: true, profileDir };
}
