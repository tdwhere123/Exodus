import { ErrorCode } from "@exodus/contracts";
import { profilePaths } from "./paths.js";
import { readDataVersionFile, type DataVersionDoc } from "./data-version.js";
import { resolveProfileDir } from "./resolve.js";

export type OpenProfileResult =
  | { ok: true; profileDir: string; dataVersion: DataVersionDoc; paths: ReturnType<typeof profilePaths> }
  | {
      ok: false;
      code:
        | typeof ErrorCode.VALIDATION
        | typeof ErrorCode.STORAGE_UNAVAILABLE
        | typeof ErrorCode.RUNTIME_INCOMPATIBLE;
      detail: string;
      reason?: "missing" | "corrupt" | "incompatible";
    };

/**
 * Open an existing Profile for Runtime use.
 * Never creates directories or rewrites a damaged marker into a fresh empty Profile.
 */
export function openProfile(explicitDir?: string | null): OpenProfileResult {
  const resolved = resolveProfileDir(explicitDir);
  if (!resolved.ok) {
    return { ok: false, code: resolved.code, detail: resolved.detail };
  }
  const paths = profilePaths(resolved.profileDir);
  const version = readDataVersionFile(paths.dataVersion);
  if (!version.ok) {
    return {
      ok: false,
      code: version.code,
      detail: version.detail,
      reason: version.reason,
    };
  }
  return {
    ok: true,
    profileDir: resolved.profileDir,
    dataVersion: version.doc,
    paths,
  };
}
