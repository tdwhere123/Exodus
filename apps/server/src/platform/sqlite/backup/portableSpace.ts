// @effect-diagnostics nodeBuiltinImport:off -- offline backup operates on a private SQLite snapshot.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import { BackupError } from "@exodus/contracts/host";

const missing = (cause: unknown) =>
  cause instanceof Error && "code" in cause && cause.code === "ENOENT";

const lstat = (path: string) =>
  NodeFSP.lstat(path).catch((cause: unknown) => {
    if (missing(cause)) return undefined;
    throw cause;
  });

const validScope = (value: unknown): value is string =>
  typeof value === "string" &&
  value.length > 0 &&
  value.length <= 512 &&
  value.trim() === value &&
  !Array.from(value).some((c) => c.charCodeAt(0) < 32);

// undefined: absent on disk; null: present but not authoritative. Do not recover or replace it.
async function localScope(directory: string): Promise<string | null | undefined> {
  if (!(await lstat(directory))?.isDirectory()) return null;
  const path = NodePath.join(directory, "environment-id");
  const stat = await lstat(path);
  if (!stat) return undefined;
  if (!stat.isFile() || stat.size > 2048) return null;
  const file = await NodeFSP.open(path, "r");
  try {
    const opened = await file.stat();
    if (!opened.isFile() || opened.dev !== stat.dev || opened.ino !== stat.ino) return null;
    const value = (await file.readFile("utf8")).trim();
    return validScope(value) ? value : null;
  } finally {
    await file.close();
  }
}

export async function readBackupScope(database: string) {
  // A dev Host can export userdata while using dev itself. Only the DB's own
  // sibling identity is relevant; a renamed/symlinked DB has no certain provenance.
  try {
    const file = await lstat(database);
    if (!file?.isFile() || file.nlink !== 1) return undefined;
    const scope = await localScope(NodePath.dirname(database));
    return scope ? { scope, dev: file.dev, ino: file.ino } : undefined;
  } catch {
    // Optional provenance must not suppress the normal database snapshot, even
    // if the identity is unreadable or changes while an online backup is taken.
    return undefined;
  }
}

function hasLayoutTable(db: NodeSqlite.DatabaseSync) {
  return (
    db
      .prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'exodus_space_layout'")
      .get() !== undefined
  );
}

function containsScope(db: NodeSqlite.DatabaseSync, scope: string) {
  return (
    hasLayoutTable(db) &&
    db
      .prepare("SELECT 1 FROM exodus_space_layout WHERE scope_key = ? COLLATE BINARY LIMIT 1")
      .get(scope) !== undefined
  );
}

export function snapshotHasScope(database: string, scope: string) {
  const db = new NodeSqlite.DatabaseSync(database, { readOnly: true });
  try {
    return containsScope(db, scope);
  } finally {
    db.close();
  }
}

const hasPreviousIdentityState = async (directory: string) =>
  (await lstat(NodePath.join(directory, "environment-id.recovery"))) !== undefined ||
  (await lstat(NodePath.join(directory, "statev2.sqlite"))) !== undefined;

export type SpaceRestoreNotice = "preserved-unmatched";

interface SpaceRestorePreparation {
  readonly freshId?: string;
  readonly layoutNotice?: SpaceRestoreNotice;
}

// The legacy path always installs the raw DB. This read-only check only
// describes an established limitation; unreadable or incomplete evidence is silent.
async function describeUnmappedLayout(
  database: string,
  targetDirectory: string,
): Promise<SpaceRestorePreparation> {
  try {
    const target = await localScope(targetDirectory);
    if (
      target === null ||
      (target === undefined && (await hasPreviousIdentityState(targetDirectory)))
    ) {
      return {};
    }
    const db = new NodeSqlite.DatabaseSync(database, { readOnly: true });
    try {
      db.exec("PRAGMA trusted_schema = OFF");
      if (
        !hasLayoutTable(db) ||
        db.prepare("SELECT 1 FROM exodus_space_layout LIMIT 1").get() === undefined ||
        (target !== undefined && containsScope(db, target))
      ) {
        return {};
      }
      return { layoutNotice: "preserved-unmatched" };
    } finally {
      db.close();
    }
  } catch {
    return {};
  }
}

// Called ONLY on the verified, privately staged database, under the target's
// offline lock. No document, resource ID, timestamp, or authorization row is rewritten.
export async function prepareSpaceRestore(
  database: string,
  targetDirectory: string,
  source: unknown,
): Promise<SpaceRestorePreparation> {
  if (!validScope(source) || !snapshotHasScope(database, source)) {
    return describeUnmappedLayout(database, targetDirectory);
  }
  let target = await localScope(targetDirectory);
  if (target === null || target === source) return {};
  const fresh = target === undefined;
  if (!target) {
    // No inference for an old/partially initialized home. Let normal Host
    // recovery decide its own identity and leave all archived rows intact.
    if (await hasPreviousIdentityState(targetDirectory)) return {};
    target = NodeCrypto.randomUUID();
  }
  const db = new NodeSqlite.DatabaseSync(database);
  try {
    db.exec("PRAGMA trusted_schema = OFF; BEGIN IMMEDIATE");
    if (containsScope(db, target)) {
      throw new BackupError({
        code: "RESTORE_FAILED",
        detail:
          "The archive already contains a different Space layout for this destination. Nothing was installed.",
      });
    }
    const changed = db
      .prepare("UPDATE exodus_space_layout SET scope_key = ? WHERE scope_key = ? COLLATE BINARY")
      .run(target, source);
    if (changed.changes !== 1 || db.prepare("SELECT total_changes() AS n").get()?.n !== 1) {
      throw new BackupError({
        code: "RESTORE_FAILED",
        detail: "The Space layout could not be rebound without changing other rows.",
      });
    }
    db.exec("COMMIT");
  } finally {
    // Closing also rolls back an uncommitted update (including trigger writes).
    db.close();
  }
  return fresh ? { freshId: target } : {};
}

// Same publish-once semantics as ServerEnvironmentIdentity: link a completed
// target-local file rather than overwriting an existing Host identity or copying
// one from backup. The caller journals a successful publication for rollback.
export async function publishFreshSpaceIdentity(
  path: string,
  id: string,
  recordPublication: () => void,
) {
  const directory = await NodeFSP.mkdtemp(NodePath.join(NodePath.dirname(path), ".restore-id-"));
  try {
    const file = NodePath.join(directory, "id");
    await NodeFSP.writeFile(file, id + "\n", { mode: 0o600, flag: "wx" });
    await NodeFSP.link(file, path);
    recordPublication();
  } finally {
    await NodeFSP.rm(directory, { recursive: true, force: true });
  }
}
