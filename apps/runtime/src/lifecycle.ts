import { ErrorCode } from "@exodus/contracts";
import { openProfile } from "./profile/open.js";
import { acquireWriteLock, type LockHolder } from "./lock/write-lock.js";
import { readGlobalStop, type GlobalStopDoc } from "./stop-state/global-stop.js";

export type RuntimeHandle = {
  profileDir: string;
  holder: LockHolder;
  stopped: boolean;
  stopDoc?: GlobalStopDoc;
  /** True only when lock held and global stop is not active. */
  writable: boolean;
  release: () => void;
};

export type StartRuntimeResult =
  | { ok: true; runtime: RuntimeHandle }
  | {
      ok: false;
      code:
        | typeof ErrorCode.VALIDATION
        | typeof ErrorCode.STORAGE_UNAVAILABLE
        | typeof ErrorCode.RUNTIME_INCOMPATIBLE
        | typeof ErrorCode.RESOURCE_LIMIT;
      detail: string;
      /** Set when lock acquisition failed; caller must not open storage for writes. */
      lockFailed?: boolean;
    };

/**
 * Cold-start order (design §21, minimal):
 * 1) open Profile (data version / integrity — never rebuild empty on damage)
 * 2) exclusive write lock + holder identity
 * 3) read global stop (must apply before any schedule restore / writable open)
 */
export function startRuntime(explicitProfileDir?: string | null): StartRuntimeResult {
  const opened = openProfile(explicitProfileDir);
  if (!opened.ok) {
    return { ok: false, code: opened.code, detail: opened.detail };
  }

  const locked = acquireWriteLock(opened.paths.writeLock);
  if (!locked.ok) {
    return {
      ok: false,
      code: locked.code,
      detail: locked.detail,
      lockFailed: true,
    };
  }

  const stop = readGlobalStop(opened.paths.globalStop);
  const stopped = stop.stopped;
  const writable = !stopped;

  const runtime: RuntimeHandle = {
    profileDir: opened.profileDir,
    holder: locked.holder,
    stopped,
    writable,
    release: locked.release,
  };
  if (stopped) {
    runtime.stopDoc = stop.doc;
  }
  return { ok: true, runtime };
}
