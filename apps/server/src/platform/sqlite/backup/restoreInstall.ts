// @effect-diagnostics nodeBuiltinImport:off -- installs a verified snapshot with an offline filesystem journal.
import * as NodeFSP from "node:fs/promises";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { BackupError } from "@exodus/contracts/host";
import * as Schema from "effect/Schema";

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

const JournalRecord = Schema.Union([
  Schema.Struct({
    kind: Schema.Literals(["absent-file", "absent-directory", "directory"]),
    path: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("file"),
    path: Schema.String,
    savedPath: Schema.String,
    mode: Schema.Number,
  }),
]);
type OriginalTarget = typeof JournalRecord.Type;

const decodeJournal = Schema.decodeUnknownSync(
  Schema.Struct({
    version: Schema.Literal(1),
    state: Schema.Literals(["installing", "committed", "rolled-back"]),
    baseDir: Schema.String,
    recoveryRoot: Schema.String,
    records: Schema.Array(JournalRecord),
  }),
);

const syncFile = (path: string) => {
  const fd = NodeFS.openSync(path, "r");
  try {
    NodeFS.fsyncSync(fd);
  } finally {
    NodeFS.closeSync(fd);
  }
};

// This is the native filesystem adapter: Windows does not support opening directories for fsync.
const syncDirectory = (path: string, platform: NodeJS.Platform) => {
  if (platform !== "win32") syncFile(path);
};

// Ownership already creates userdata. Keeping each journal directly here avoids creating
// unjournaled parent directories during an otherwise reversible failed restore.
const journalDirectory = (baseDir: string) => NodePath.join(baseDir, "userdata");

// Only under offline ownership, after journaling the original. A crash between unlink
// and copy replays the same record. Never truncate a read-only or shared inode in place.
const replaceJournaledFile = async (source: string, destination: string) => {
  await NodeFSP.rm(destination, { force: true });
  await NodeFSP.copyFile(source, destination, NodeFS.constants.COPYFILE_EXCL);
};

/** Write ahead of every replacement; startup rolls an unfinished install back before opening SQLite. */
export class InstallJournal {
  private readonly records: Array<OriginalTarget> = [];
  private readonly seen = new Set<string>();
  private readonly recoveryRoot: string;
  private committed = false;
  readonly platform: NodeJS.Platform;

  constructor(recoveryRoot: string, platform: NodeJS.Platform) {
    this.recoveryRoot = NodePath.resolve(recoveryRoot);
    this.platform = platform;
  }

  private persist(state: "installing" | "committed" | "rolled-back" = "installing"): void {
    const temporary = NodePath.join(this.recoveryRoot, "journal.next");
    NodeFS.writeFileSync(
      temporary,
      JSON.stringify({
        version: 1,
        state,
        records: this.records,
        baseDir: NodePath.resolve(this.recoveryRoot, "../.."),
        recoveryRoot: NodePath.resolve(this.recoveryRoot),
      }),
      {
        mode: 0o600,
      },
    );
    syncFile(temporary);
    NodeFS.renameSync(temporary, NodePath.join(this.recoveryRoot, "journal.json"));
    if (state === "committed") this.committed = true;
    syncDirectory(this.recoveryRoot, this.platform);
  }

  commit(): void {
    for (const record of this.records) {
      if (
        (record.kind === "file" || record.kind === "absent-file") &&
        NodeFS.existsSync(record.path)
      )
        syncFile(record.path);
    }
    const directories = new Set(this.records.map(({ path }) => NodePath.dirname(path)));
    for (const directory of directories) syncDirectory(directory, this.platform);
    this.persist("committed");
  }

  get hasCommitted(): boolean {
    return this.committed;
  }

  static async recover(
    recoveryRoot: string,
    baseDir: string,
    platform: NodeJS.Platform,
  ): Promise<void> {
    const saved = decodeJournal(
      JSON.parse(await NodeFSP.readFile(NodePath.join(recoveryRoot, "journal.json"), "utf8")),
    );
    const base = NodePath.resolve(baseDir);
    const root = NodePath.resolve(recoveryRoot);
    if (saved.baseDir !== base || saved.recoveryRoot !== root)
      throw new Error(
        "The restore journal belongs to a different home or recovery directory. Startup is blocked.",
      );
    // Validate the complete log before replaying a single record. A moved profile, replaced
    // directory or corrupt saved-path must never make recovery overwrite another home.
    const paths = new Set<string>();
    for (const [index, record] of saved.records.entries()) {
      if (
        record.path === base ||
        NodePath.resolve(record.path) !== record.path ||
        !isWithinRoot(NodePath, record.path, base) ||
        isWithinRoot(NodePath, record.path, root) ||
        paths.has(record.path)
      )
        throw new Error("Invalid restore target in journal.");
      paths.add(record.path);
      let ancestor = record.path;
      while (ancestor !== base) {
        const info = NodeFS.lstatSync(ancestor, { throwIfNoEntry: false });
        if (info?.isSymbolicLink())
          throw new Error("A restore journal target was replaced by a symlink.");
        ancestor = NodePath.dirname(ancestor);
      }
      if (record.kind === "file") {
        if (
          record.savedPath !== NodePath.join(root, String(index)) ||
          !Number.isInteger(record.mode) ||
          record.mode < 0 ||
          record.mode > 0o177777
        )
          throw new Error("Invalid saved file in restore journal.");
        if (saved.state === "installing" && !NodeFS.lstatSync(record.savedPath).isFile())
          throw new Error("A restore journal original is missing or is not a regular file.");
      }
    }
    if (saved.state === "installing") {
      const journal = new InstallJournal(recoveryRoot, platform);
      journal.records.push(...saved.records);
      await journal.rollback();
    }
  }

  get hasRecords(): boolean {
    return this.records.length > 0;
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
    if (this.committed) throw new Error("A published restore commit cannot be rolled back.");
    for (const record of [...this.records].reverse()) {
      if (record.kind === "directory") continue;
      if (record.kind === "file") {
        await replaceJournaledFile(record.savedPath, record.path);
        await NodeFSP.chmod(record.path, record.mode);
        syncFile(record.path);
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
    const parents = new Set(this.records.map(({ path }) => NodePath.dirname(path)));
    for (const parent of parents)
      if (NodeFS.existsSync(parent)) syncDirectory(parent, this.platform);
    this.persist("rolled-back");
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
      this.persist();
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
    syncFile(savedPath);
    this.seen.add(resolved);
    this.records.push({ kind: "file", path: resolved, savedPath, mode: info.mode });
    this.persist();
  }
}

export const createInstallJournalRoot = async (baseDir: string, platform: NodeJS.Platform) => {
  const directory = journalDirectory(baseDir);
  await NodeFSP.mkdir(directory, { recursive: true, mode: 0o700 });
  const preparation = await NodeFSP.mkdtemp(NodePath.join(directory, ".exodus-restore-recovery-"));
  const root = NodePath.join(directory, NodePath.basename(preparation).slice(1));
  const log = NodePath.join(preparation, "journal.json");
  await NodeFSP.writeFile(
    log,
    JSON.stringify({
      version: 1,
      state: "installing",
      records: [],
      baseDir: NodePath.resolve(baseDir),
      recoveryRoot: NodePath.resolve(root),
    }),
    { mode: 0o600 },
  );
  syncFile(log);
  syncDirectory(preparation, platform);
  await NodeFSP.rename(preparation, root);
  for (const path of [directory, baseDir]) syncDirectory(path, platform);
  return root;
};

/** Caller must hold offline database ownership, before any statev2 SQLite connection is opened. */
export const recoverInterruptedRestore = async (
  baseDir: string,
  platform: NodeJS.Platform,
): Promise<void> => {
  const directory = journalDirectory(baseDir);
  let entries;
  try {
    entries = await NodeFSP.readdir(directory, { withFileTypes: true });
  } catch (cause) {
    if (isEnoent(cause)) return;
    throw cause;
  }
  for (const entry of entries) {
    if (entry.name.startsWith(".exodus-restore-recovery-")) {
      await NodeFSP.rm(NodePath.join(directory, entry.name), { recursive: true, force: true });
      continue;
    }
    if (entry.name.startsWith("exodus-restore-complete-")) {
      await NodeFSP.rm(NodePath.join(directory, entry.name), { recursive: true, force: true });
      continue;
    }
    if (!entry.name.startsWith("exodus-restore-recovery-")) continue;
    if (!entry.isDirectory()) throw new Error("The restore journal directory is not a directory.");
    const root = NodePath.join(directory, entry.name);
    await InstallJournal.recover(root, baseDir, platform);
    await discardInstallJournal(root, platform);
  }
};

/** Rename the completed transaction out of the replay set before recursively deleting it. */
export const discardInstallJournal = async (
  root: string,
  platform: NodeJS.Platform,
): Promise<void> => {
  const complete = NodePath.join(
    NodePath.dirname(root),
    NodePath.basename(root).replace("exodus-restore-recovery-", "exodus-restore-complete-"),
  );
  await NodeFSP.rename(root, complete);
  syncDirectory(NodePath.dirname(root), platform);
  await NodeFSP.rm(complete, { recursive: true, force: true });
};

/** Conservatively blocks readers while recovery exists, including a partially published journal. */
export const hasPendingRestore = async (baseDir: string): Promise<boolean> => {
  try {
    return (await NodeFSP.readdir(journalDirectory(baseDir), { withFileTypes: true })).some(
      (entry) => entry.name.startsWith("exodus-restore-recovery-"),
    );
  } catch (cause) {
    if (isEnoent(cause)) return false;
    throw cause;
  }
};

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
  } catch (cause) {
    if (!(cause instanceof Error && "code" in cause && cause.code === "EXDEV")) throw cause;
    await replaceJournaledFile(source, destination);
    await NodeFSP.rm(source, { force: true });
  }
  syncFile(destination);
  syncDirectory(NodePath.dirname(destination), journal.platform);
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
      await journal.rememberFile(path);
      await publishFreshSpaceIdentity(path, freshId, () => {});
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
        ) ||
        /^userdata\/\.?exodus-restore-(?:recovery|complete)-/i.test(nextRelative)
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
