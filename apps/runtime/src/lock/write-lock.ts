import {
  existsSync,
  readFileSync,
  writeFileSync,
  unlinkSync,
  openSync,
  closeSync,
  mkdirSync,
} from "node:fs";
import { ErrorCode } from "@exodus/contracts";

export type LockHolder = {
  pid: number;
  startedAt: string;
  nonce: string;
};

export type AcquireLockResult =
  | { ok: true; holder: LockHolder; release: () => void }
  | {
      ok: false;
      code: typeof ErrorCode.RESOURCE_LIMIT | typeof ErrorCode.STORAGE_UNAVAILABLE;
      detail: string;
      holder?: LockHolder;
    };

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    // EPERM: process exists but we cannot signal it — treat as alive.
    if (code === "EPERM") return true;
    return false;
  }
}

function readHolder(lockPath: string): LockHolder | null {
  try {
    const raw = readFileSync(lockPath, "utf8");
    const parsed = JSON.parse(raw) as Partial<LockHolder>;
    if (
      typeof parsed.pid !== "number" ||
      typeof parsed.startedAt !== "string" ||
      typeof parsed.nonce !== "string"
    ) {
      return null;
    }
    return { pid: parsed.pid, startedAt: parsed.startedAt, nonce: parsed.nonce };
  } catch {
    return null;
  }
}

function holdersMatch(a: LockHolder, b: LockHolder): boolean {
  return a.pid === b.pid && a.startedAt === b.startedAt && a.nonce === b.nonce;
}

/**
 * Exclusive write lock for one Profile Runtime.
 * Uses O_EXCL create of the lock file; stale locks (dead pid) are reclaimed.
 * Callers that fail to acquire must not open the Profile for writes.
 */
export function acquireWriteLock(lockPath: string): AcquireLockResult {
  const dir = lockPath.includes("/") ? lockPath.slice(0, lockPath.lastIndexOf("/")) : ".";
  try {
    mkdirSync(dir, { recursive: true });
  } catch (err) {
    return {
      ok: false,
      code: ErrorCode.STORAGE_UNAVAILABLE,
      detail: `cannot ensure lock parent dir: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  const holder: LockHolder = {
    pid: process.pid,
    startedAt: new Date().toISOString(),
    nonce: `${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`,
  };

  const tryCreate = (): boolean => {
    try {
      const fd = openSync(lockPath, "wx");
      try {
        writeFileSync(fd, `${JSON.stringify(holder, null, 2)}\n`, "utf8");
      } finally {
        closeSync(fd);
      }
      return true;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "EEXIST") return false;
      throw err;
    }
  };

  try {
    if (tryCreate()) {
      return {
        ok: true,
        holder,
        release: () => releaseWriteLock(lockPath, holder),
      };
    }
  } catch (err) {
    return {
      ok: false,
      code: ErrorCode.STORAGE_UNAVAILABLE,
      detail: `lock create failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  const existing = readHolder(lockPath);
  if (existing && isProcessAlive(existing.pid)) {
    return {
      ok: false,
      code: ErrorCode.RESOURCE_LIMIT,
      detail: `write lock held by pid ${existing.pid} (started ${existing.startedAt})`,
      holder: existing,
    };
  }

  // Stale or corrupt lock: remove and retry once.
  try {
    if (existsSync(lockPath)) unlinkSync(lockPath);
  } catch (err) {
    const fail: AcquireLockResult = {
      ok: false,
      code: ErrorCode.STORAGE_UNAVAILABLE,
      detail: `cannot clear stale lock: ${err instanceof Error ? err.message : String(err)}`,
    };
    if (existing) fail.holder = existing;
    return fail;
  }

  try {
    if (tryCreate()) {
      return {
        ok: true,
        holder,
        release: () => releaseWriteLock(lockPath, holder),
      };
    }
  } catch (err) {
    return {
      ok: false,
      code: ErrorCode.STORAGE_UNAVAILABLE,
      detail: `lock recreate failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  const raced = readHolder(lockPath);
  const fail: AcquireLockResult = {
    ok: false,
    code: ErrorCode.RESOURCE_LIMIT,
    detail: raced
      ? `write lock held by pid ${raced.pid} (started ${raced.startedAt})`
      : "write lock unavailable after contest",
  };
  if (raced) fail.holder = raced;
  return fail;
}

/** Release only if the on-disk holder still matches this process identity. */
export function releaseWriteLock(lockPath: string, expected: LockHolder): void {
  const current = readHolder(lockPath);
  if (!current || !holdersMatch(current, expected)) {
    return;
  }
  if (current.pid !== process.pid) {
    return;
  }
  try {
    unlinkSync(lockPath);
  } catch {
    // Best-effort release.
  }
}

export function inspectWriteLock(lockPath: string): {
  present: boolean;
  holder: LockHolder | null;
  alive: boolean | null;
} {
  if (!existsSync(lockPath)) {
    return { present: false, holder: null, alive: null };
  }
  const holder = readHolder(lockPath);
  if (!holder) {
    return { present: true, holder: null, alive: null };
  }
  return { present: true, holder, alive: isProcessAlive(holder.pid) };
}
