// @effect-diagnostics nodeBuiltinImport:off -- installs a verified snapshot with an offline filesystem journal.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { BackupError } from "@exodus/contracts/host";

import { isWithinRoot } from "../../filesystem/rootPath.ts";
import {
  prepareSpaceRestore,
  publishFreshSpaceIdentity,
  type SpaceRestoreNotice,
} from "./portableSpace.ts";
import { integrityOk } from "./snapshot.ts";

export const DATABASE_NAME = "statev2.sqlite";

export const isEnoent = (cause: unknown) =>
  cause instanceof Error && "code" in cause && cause.code === "ENOENT";

type OriginalTarget =
  | { readonly kind: "absent-file"; readonly path: string }
  | { readonly kind: "absent-directory"; readonly path: string }
  | { readonly kind: "directory"; readonly path: string }
  | {
      readonly kind: "file";
      readonly path: string;
      readonly savedPath: string;
      readonly mode: number;
    };

/** Records every path install will replace, including paths that do not exist yet. */
export class InstallJournal {
  private readonly records: Array<OriginalTarget> = [];
  private readonly seen = new Set<string>();
  private readonly recoveryRoot: string;

  constructor(recoveryRoot: string) {
    this.recoveryRoot = recoveryRoot;
  }

  get hasRecords(): boolean {
    return this.records.length > 0;
  }

  // Only after an exclusive link succeeded: never remove another initializer's file on failure.
  rememberNewFile(path: string): void {
    this.records.push({ kind: "absent-file", path });
  }

  async rememberFile(path: string): Promise<void> {
    await this.record(NodePath.resolve(path), "file");
  }

  async ensureDirectory(directory: string, baseDir: string): Promise<void> {
    const root = NodePath.resolve(baseDir);
    const resolved = NodePath.resolve(directory);
    if (resolved !== root && !isWithinRoot(NodePath, resolved, root)) {
      throw new BackupError({
        code: "ARCHIVE_INVALID",
        detail: "An archive entry escapes the Exodus home.",
      });
    }
    await NodeFSP.mkdir(root, { recursive: true });
    const relative = NodePath.relative(root, resolved);
    if (relative.length === 0) return;
    let current = root;
    for (const segment of relative.split(NodePath.sep)) {
      current = NodePath.join(current, segment);
      await this.record(current, "directory");
      await NodeFSP.mkdir(current, { recursive: true });
    }
  }

  async rollback(): Promise<void> {
    for (const record of [...this.records].reverse()) {
      if (record.kind === "directory") continue;
      if (record.kind === "file") {
        await NodeFSP.copyFile(record.savedPath, record.path);
        await NodeFSP.chmod(record.path, record.mode);
        continue;
      }
      if (record.kind === "absent-directory") {
        await NodeFSP.rmdir(record.path).catch((cause: unknown) => {
          if (!isEnoent(cause)) throw cause;
        });
        continue;
      }
      await NodeFSP.rm(record.path, { force: true });
    }
  }

  private async record(resolved: string, role: "file" | "directory"): Promise<void> {
    if (this.seen.has(resolved)) return;
    let info: Awaited<ReturnType<typeof NodeFSP.lstat>> | undefined;
    try {
      info = await NodeFSP.lstat(resolved);
    } catch (cause) {
      if (!isEnoent(cause)) throw cause;
      this.seen.add(resolved);
      this.records.push(
        role === "file"
          ? { kind: "absent-file", path: resolved }
          : { kind: "absent-directory", path: resolved },
      );
      return;
    }
    if (info.isSymbolicLink()) {
      throw new BackupError({
        code: "RESTORE_FAILED",
        detail: "A restore target is a symlink, so the original path was left unchanged.",
      });
    }
    if (info.isDirectory()) {
      if (role === "file") {
        throw new BackupError({
          code: "RESTORE_FAILED",
          detail: "A restore target is a directory, so it was left unchanged.",
        });
      }
      this.seen.add(resolved);
      this.records.push({ kind: "directory", path: resolved });
      return;
    }
    if (!info.isFile() || role === "directory") {
      throw new BackupError({
        code: "RESTORE_FAILED",
        detail: "A restore target is not a regular file, so it was left unchanged.",
      });
    }
    const savedPath = NodePath.join(this.recoveryRoot, String(this.records.length));
    await NodeFSP.copyFile(resolved, savedPath);
    this.seen.add(resolved);
    this.records.push({ kind: "file", path: resolved, savedPath, mode: info.mode });
  }
}

const placeFile = async (
  source: string,
  destination: string,
  baseDir: string,
  journal: InstallJournal,
) => {
  await journal.ensureDirectory(NodePath.dirname(destination), baseDir);
  await journal.rememberFile(destination);
  try {
    await NodeFSP.rename(source, destination);
  } catch {
    await NodeFSP.copyFile(source, destination);
    await NodeFSP.rm(source, { force: true });
  }
};

export const installTree = async (
  stageRoot: string,
  baseDir: string,
  assertUnprotected: (path: string) => void,
  journal: InstallJournal,
  layoutSource: unknown,
) => {
  const database = NodePath.join(stageRoot, "database", DATABASE_NAME);
  let stagedDatabase = false;
  let layoutNotice: SpaceRestoreNotice | undefined;
  try {
    await NodeFSP.stat(database);
    stagedDatabase = true;
  } catch (cause) {
    if (!isEnoent(cause)) throw cause;
  }
  if (stagedDatabase) {
    if (!integrityOk(database)) {
      throw new BackupError({
        code: "ARCHIVE_INVALID",
        detail: "The restored database failed its integrity check.",
      });
    }
    const destination = NodePath.join(baseDir, "userdata", DATABASE_NAME);
    await journal.ensureDirectory(NodePath.dirname(destination), baseDir);
    const { freshId, layoutNotice: notice } = await prepareSpaceRestore(
      database,
      NodePath.dirname(destination),
      layoutSource,
    );
    layoutNotice = notice;
    if (freshId) {
      const path = NodePath.join(NodePath.dirname(destination), "environment-id");
      await publishFreshSpaceIdentity(path, freshId, () => journal.rememberNewFile(path));
    }
    await journal.rememberFile(`${destination}-wal`);
    await NodeFSP.rm(`${destination}-wal`, { force: true });
    await journal.rememberFile(`${destination}-shm`);
    await NodeFSP.rm(`${destination}-shm`, { force: true });
    await placeFile(database, destination, baseDir, journal);
  }
  const filesRoot = NodePath.join(stageRoot, "files");
  const visit = async (directory: string, relative: string) => {
    let entries;
    try {
      entries = await NodeFSP.readdir(directory, { withFileTypes: true });
    } catch (cause) {
      const missing = cause instanceof Error && "code" in cause && cause.code === "ENOENT";
      if (missing) return;
      throw cause;
    }
    for (const entry of entries) {
      const nextRelative = relative.length === 0 ? entry.name : `${relative}/${entry.name}`;
      const source = NodePath.join(directory, entry.name);
      const destination = NodePath.join(baseDir, nextRelative);
      // Identity is destination-owned and the DB was verified and installed above.
      // Neither the plain nor the optional credential tree may replace either.
      if (
        /^userdata\/(?:environment-id(?:\.recovery)?|statev2\.sqlite(?:-wal|-shm)?)$/i.test(
          nextRelative,
        )
      ) {
        throw new BackupError({
          code: "ARCHIVE_INVALID",
          detail: "The backup files tree contains a reserved restore target.",
        });
      }
      assertUnprotected(destination);
      if (!isWithinRoot(NodePath, NodePath.resolve(destination), baseDir)) {
        throw new BackupError({
          code: "ARCHIVE_INVALID",
          detail: "An archive entry escapes the Exodus home.",
        });
      }
      if (entry.isDirectory()) await visit(source, nextRelative);
      else if (entry.isFile()) await placeFile(source, destination, baseDir, journal);
    }
  };
  await visit(filesRoot, "");
  const runtimeFile = NodePath.join(baseDir, "userdata", "server-runtime.json");
  await journal.rememberFile(runtimeFile);
  await NodeFSP.rm(runtimeFile, { force: true });
  return layoutNotice;
};
