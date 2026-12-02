// @effect-diagnostics nodeBuiltinImport:off -- Shared with the standalone launcher, which has no Effect runtime.
// @effect-diagnostics globalTimers:off -- Bounded lock polling in the standalone launcher.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { SERVICE_SERVING_LOCK_FILE } from "./serviceProtocol.ts";

const SQLITE_BUSY = 5;
const SQLITE_LOCKED = 6;

const servingLockPath = (baseDir: string) =>
  NodePath.join(baseDir, "runtime", SERVICE_SERVING_LOCK_FILE);

// Same-process exclusive holders often yield SQLITE_LOCKED; Node may put the code on `.code`.
function isSqliteLockContention(cause: unknown): boolean {
  if (!(cause instanceof Error)) return false;
  const errcode = "errcode" in cause ? cause.errcode : undefined;
  const code = "code" in cause ? cause.code : undefined;
  if (
    errcode === SQLITE_BUSY ||
    errcode === SQLITE_LOCKED ||
    code === SQLITE_BUSY ||
    code === SQLITE_LOCKED ||
    code === "SQLITE_BUSY" ||
    code === "SQLITE_LOCKED"
  ) {
    return true;
  }
  const message = cause.message.toLowerCase();
  return message.includes("database is locked") || message.includes("database table is locked");
}

// An exclusive SQLite transaction, like the server's owner lock: the OS drops it when the holder dies.
export async function tryAcquireSqliteLock(
  lockPath: string,
  busyTimeoutMs = 0,
): Promise<{ readonly close: () => void } | undefined> {
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(lockPath);
  try {
    db.exec(`PRAGMA busy_timeout = ${busyTimeoutMs}; BEGIN EXCLUSIVE;`);
    return db;
  } catch (cause) {
    db.close();
    if (isSqliteLockContention(cause)) return undefined;
    throw cause;
  }
}

export async function serviceLauncherIsRunning(lockPath: string): Promise<boolean> {
  if (!NodeFS.existsSync(lockPath)) return false;
  const lock = await tryAcquireSqliteLock(lockPath);
  lock?.close();
  return lock === undefined;
}

/** Whether a launcher has, or is about to start, a server for this home. An idle one does not. */
export const serviceLauncherIsServing = (baseDir: string): Promise<boolean> =>
  serviceLauncherIsRunning(servingLockPath(baseDir)).catch(() => false);

/** Resolves once no launcher holds the lock; the caller bounds the wait through `signal`. */
export async function waitForServiceLauncherExit(
  lockPath: string,
  signal: AbortSignal,
): Promise<void> {
  while (await serviceLauncherIsRunning(lockPath)) {
    signal.throwIfAborted();
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

// Mirror acquireServerOwnership: the SQLite ownership lock. Leave other failures for server startup.
export async function stateDirOwned(baseDir: string): Promise<boolean> {
  const stateDir = NodePath.join(baseDir, "userdata");
  const lock = await tryAcquireSqliteLock(NodePath.join(stateDir, "server-owner.sqlite")).catch(
    () => null,
  );
  if (lock === null) return false;
  if (lock === undefined) return true;
  lock.close();
  return false;
}

export { servingLockPath };
