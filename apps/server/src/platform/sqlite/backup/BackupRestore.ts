// @effect-diagnostics nodeBuiltinImport:off -- backup reads and writes the Exodus home and a SQLite snapshot.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  BACKUP_FORMAT_VERSION,
  BackupError,
  type BackupCreateResult,
  type BackupExclusion,
  type BackupManifestSummary,
  type BackupPathRemap,
  type BackupRestoreResult,
  type BackupVerifyRequest,
  type BackupVerifyResult,
  type MissingProjectPath,
} from "@exodus/contracts/host";
import { isNetworkPath } from "@exodus/shared/path";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  holdServerOwnershipLock,
  ServerAlreadyRunningError,
} from "../../../host/connection/service/serverOwnership.ts";
import { isWithin, protectionReason } from "../../../content/conversion/pathAccess.ts";
import { recordedMigrations } from "../databaseMigrationHead.ts";
import { hashFile, readArchive, writeArchive, type ArchiveMember } from "./archive.ts";
import { CredentialCryptoError, decryptCredentialPackage, encryptCredentialPackage } from "./credentials.ts";
import { assertHomeIsSafe, planBackupFiles, type PlannedFile } from "./layout.ts";
import {
  prepareSpaceRestore,
  publishFreshSpaceIdentity,
  readBackupScope,
  snapshotHasScope,
  type SpaceRestoreNotice,
} from "./portableSpace.ts";
import { applyPathRemaps, integrityOk, isAbsoluteArchivedPath, readProjectPaths, vacuumInto } from "./snapshot.ts";

const DATABASE_NAME = "statev2.sqlite";
const isBackupError = Schema.is(BackupError);

export const defaultHomeDirectory = () => NodeOS.homedir();

/**
 * NOT_VERIFIED: multi-gigabyte libraries and restoring the same archive on Windows or macOS.
 * The portable archive never includes OS keyring material.
 */
export const BACKUP_TARGET_ENVIRONMENT_NOT_VERIFIED = [
  "multi-gigabyte media library restore",
  "windows and macos cross-restore",
] as const;

interface ManifestFile {
  readonly path: string;
  readonly sha256: string;
  readonly bytes: number;
}

interface BackupManifest {
  readonly formatVersion: number;
  readonly createdAt: string;
  readonly databaseMigration: {
    readonly buildHead: number;
    readonly recordedHead: number;
    readonly recorded: ReadonlyArray<{ readonly id: number; readonly name: string }>;
  };
  readonly source: { readonly platform: string; readonly arch: string; readonly node: string };
  readonly exclusions: ReadonlyArray<BackupExclusion>;
  readonly credentials: { readonly included: boolean; readonly kdf?: "scrypt" };
  readonly files: ReadonlyArray<ManifestFile>;
  readonly projectPaths: ReadonlyArray<{ readonly projectId: string; readonly workspaceRoot: string }>;
  readonly spaceLayout: "database";
  /** Optional v1 provenance for this snapshot only; never used as a Host identity. */
  readonly spaceLayoutSourceScope?: string;
}

interface CreateInput {
  readonly baseDir: string;
  readonly outputPath: string;
  readonly homeDir: string;
  readonly buildMigrationHead: number;
  readonly includePiAgent?: boolean;
  readonly includeSecrets?: boolean;
  readonly passphrase?: string;
  readonly purpose?: "export" | "rollback";
}

const asBackupError = (cause: unknown, code: BackupError["code"], detail: string) =>
  isBackupError(cause) ? cause : new BackupError({ code, detail });

const rejectProtected = (candidate: string, homeDir: string) => {
  const reason = protectionReason(candidate, homeDir);
  if (reason !== undefined) throw new BackupError({ code: "PROTECTED_PATH", detail: reason });
};

const summaryOf = (manifest: BackupManifest): BackupManifestSummary => {
  const createdAt = typeof manifest.createdAt === "string" ? Date.parse(manifest.createdAt) : NaN;
  return {
    ...(Number.isFinite(createdAt) ? { createdAt: new Date(createdAt).toISOString() } : {}),
    formatVersion: manifest.formatVersion,
    databaseMigrationHead: manifest.databaseMigration.recordedHead,
    fileCount: manifest.files.length,
    credentialsIncluded: manifest.credentials.included,
    exclusions: manifest.exclusions,
  };
};

const stageCopy = async (sourcePath: string, archivePath: string, stageRoot: string) => {
  const destination = NodePath.join(stageRoot, archivePath);
  await NodeFSP.mkdir(NodePath.dirname(destination), { recursive: true });
  await NodeFSP.copyFile(sourcePath, destination);
  const hashed = await hashFile(destination);
  return { path: archivePath, ...hashed, stagedPath: destination };
};

const readMember = async (member: ArchiveMember, destination: string | undefined) => {
  const hash = NodeCrypto.createHash("sha256");
  const handle = destination === undefined ? undefined : await NodeFSP.open(destination, "w", 0o600);
  let bytes = 0;
  try {
    for await (const chunk of member.read()) {
      hash.update(chunk);
      bytes += chunk.length;
      await handle?.write(chunk);
    }
  } finally {
    await handle?.close();
  }
  if (bytes !== member.size) throw new BackupError({ code: "ARCHIVE_INVALID", detail: "An archive entry length does not match its header." });
  return { path: member.path, sha256: hash.digest("hex"), bytes };
};

const collectArchive = async (
  archivePath: string,
  stageRoot: string | undefined,
  stageMembers?: ReadonlySet<string>,
) => {
  const files = new Map<string, ManifestFile>();
  let manifest: BackupManifest | undefined;
  await readArchive(archivePath, async (member) => {
    const destination =
      stageRoot === undefined ||
      member.path === "manifest.json" ||
      (stageMembers !== undefined && !stageMembers.has(member.path))
        ? undefined
        : NodePath.join(stageRoot, member.path);
    if (destination !== undefined)
      await NodeFSP.mkdir(NodePath.dirname(destination), { recursive: true });
    const chunks: Buffer[] = [];
    const hashed = await readMember(
      {
        path: member.path,
        size: member.size,
        async *read() {
          for await (const chunk of member.read()) {
            if (member.path === "manifest.json") chunks.push(Buffer.from(chunk));
            yield chunk;
          }
        },
      },
      destination,
    );
    if (member.path === "manifest.json") {
      try {
        manifest = JSON.parse(Buffer.concat(chunks).toString("utf8")) as BackupManifest;
      } catch {
        throw new BackupError({
          code: "ARCHIVE_INVALID",
          detail: "manifest.json is not valid JSON.",
        });
      }
    } else files.set(member.path, hashed);
  });
  if (manifest === undefined) {
    throw new BackupError({ code: "ARCHIVE_INVALID", detail: "The archive has no manifest.json." });
  }
  return { manifest, files };
};

const assertManifest = (
  manifest: BackupManifest,
  files: Map<string, ManifestFile>,
  buildMigrationHead: number,
) => {
  if (manifest.formatVersion !== BACKUP_FORMAT_VERSION) {
    throw new BackupError({ code: "ARCHIVE_INVALID", detail: "This backup format is not supported." });
  }
  if (manifest.databaseMigration.recordedHead > buildMigrationHead) {
    throw new BackupError({
      code: "MIGRATION_INCOMPATIBLE",
      detail: `The backup was written by migration ${manifest.databaseMigration.recordedHead}, and this build stops at ${buildMigrationHead}.`,
    });
  }
  if (files.size !== manifest.files.length) {
    throw new BackupError({ code: "ARCHIVE_INVALID", detail: "The archive contents do not match the manifest." });
  }
  for (const expected of manifest.files) {
    const actual = files.get(expected.path);
    if (actual === undefined || actual.sha256 !== expected.sha256 || actual.bytes !== expected.bytes) {
      throw new BackupError({
        code: "CHECKSUM_MISMATCH",
        detail: `The checksum for ${expected.path} does not match the manifest.`,
      });
    }
  }
};

const decryptCredentials = async (packaged: string, passphrase: string | undefined) => {
  if (passphrase === undefined || passphrase.length === 0) {
    throw new BackupError({
      code: "PASSPHRASE_REJECTED",
      detail: "This backup's credential package needs the passphrase that created it.",
    });
  }
  try {
    return decryptCredentialPackage(await NodeFSP.readFile(packaged), passphrase);
  } catch (cause) {
    if (cause instanceof CredentialCryptoError) {
      throw new BackupError({ code: "PASSPHRASE_REJECTED", detail: "The passphrase was rejected." });
    }
    throw cause;
  }
};

const createBackupArchive = async (input: CreateInput) => {
  const purpose = input.purpose ?? "export";
  const baseDir = NodePath.resolve(input.baseDir);
  const outputPath = NodePath.resolve(input.outputPath);
  const blocked = assertHomeIsSafe(baseDir, input.homeDir);
  if (blocked !== undefined) throw new BackupError({ code: "PROTECTED_PATH", detail: blocked });
  rejectProtected(outputPath, input.homeDir);
  if (purpose === "export" && (isWithin(baseDir, outputPath) || outputPath === baseDir)) {
    throw new BackupError({
      code: "PROTECTED_PATH",
      detail: "Write the backup outside the Exodus home so the archive is not packed into itself.",
    });
  }
  if (purpose === "rollback" && !isWithin(NodePath.join(baseDir, "runtime", "restore-rollback"), outputPath)) {
    throw new BackupError({ code: "PROTECTED_PATH", detail: "A rollback snapshot stays inside the Exodus home." });
  }
  const includeSecrets = input.includeSecrets === true || purpose === "rollback";
  if (includeSecrets && purpose === "export" && (input.passphrase === undefined || input.passphrase.length === 0)) {
    throw new BackupError({
      code: "PASSPHRASE_REJECTED",
      detail: "Including secrets requires a passphrase. The archive was not written.",
    });
  }
  const planned = await planBackupFiles({
    baseDir,
    homeDir: input.homeDir,
    includePiAgent: input.includePiAgent === true,
    includeSecrets: purpose === "export" && includeSecrets,
  });
  const stageRoot = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "exodus-backup-"));
  try {
    const staged: Array<{ path: string; sha256: string; bytes: number; stagedPath: string }> = [];
    const databasePath = NodePath.join(baseDir, "userdata", DATABASE_NAME);
    let recorded: ReadonlyArray<{ id: number; name: string }> = [];
    let spaceLayoutSourceScope: string | undefined;
    let projectPaths: BackupManifest["projectPaths"] = [];
    try {
      await NodeFSP.stat(databasePath);
      const snapshotPath = NodePath.join(stageRoot, "database", DATABASE_NAME);
      await NodeFSP.mkdir(NodePath.dirname(snapshotPath), { recursive: true });
      const before = await readBackupScope(databasePath);
      vacuumInto(databasePath, snapshotPath);
      if (!integrityOk(snapshotPath)) {
        throw new BackupError({ code: "ARCHIVE_INVALID", detail: "The database snapshot failed its integrity check." });
      }
      const migrations = recordedMigrations(snapshotPath);
      if (migrations === null) {
        throw new BackupError({ code: "ARCHIVE_INVALID", detail: "The database snapshot migrations could not be read." });
      }
      recorded = migrations;
      projectPaths = readProjectPaths(snapshotPath);
      if (before) {
        const after = await readBackupScope(databasePath);
        if (after?.scope === before.scope && after.dev === before.dev && after.ino === before.ino &&
            snapshotHasScope(snapshotPath, before.scope)) {
          spaceLayoutSourceScope = before.scope;
        }
      }
      const hashed = await hashFile(snapshotPath);
      staged.push({ path: `database/${DATABASE_NAME}`, ...hashed, stagedPath: snapshotPath });
    } catch (cause) {
      if (isBackupError(cause)) throw cause;
      const missing = cause instanceof Error && "code" in cause && cause.code === "ENOENT";
      if (!missing) {
        throw new BackupError({
          code: "RESTORE_FAILED",
          detail: "The live database could not be snapshotted.",
        });
      }
    }
    for (const file of planned.files) {
      staged.push(await stageCopy(file.sourcePath, `files/${file.relativePath}`, stageRoot));
    }
    let credentialsIncluded = false;
    if (purpose === "rollback") {
      for (const secret of planned.secrets) {
        staged.push(await stageCopy(secret.sourcePath, `files/${secret.relativePath}`, stageRoot));
      }
    } else if (includeSecrets && planned.secrets.length > 0 && input.passphrase !== undefined) {
      const secretStage = NodePath.join(stageRoot, "secret-plain");
      const secretArchive = NodePath.join(stageRoot, "secrets.tar.gz");
      const secretMembers: Array<{ archivePath: string; sourcePath: string }> = [];
      for (const secret of planned.secrets) {
        const copied = await stageCopy(secret.sourcePath, secret.relativePath, secretStage);
        secretMembers.push({ archivePath: copied.path, sourcePath: copied.stagedPath });
      }
      await writeArchive(secretArchive, secretMembers);
      const encrypted = encryptCredentialPackage(await NodeFSP.readFile(secretArchive), input.passphrase);
      const packaged = NodePath.join(stageRoot, "credentials.enc");
      await NodeFSP.writeFile(packaged, encrypted, { mode: 0o600 });
      const hashed = await hashFile(packaged);
      staged.push({ path: "credentials.enc", ...hashed, stagedPath: packaged });
      credentialsIncluded = true;
    }
    const recordedHead = recorded.reduce((max, row) => Math.max(max, row.id), 0);
    const manifest: BackupManifest = {
      formatVersion: BACKUP_FORMAT_VERSION,
      // @effect-diagnostics-next-line globalDate:off -- the manifest records a wall-clock creation time.
      createdAt: new Date().toISOString(),
      databaseMigration: { buildHead: input.buildMigrationHead, recordedHead, recorded },
      source: { platform: process.platform, arch: process.arch, node: process.version },
      exclusions: planned.exclusions,
      credentials: credentialsIncluded ? { included: true, kdf: "scrypt" } : { included: false },
      files: staged.map(({ path, sha256, bytes }) => ({ path, sha256, bytes })),
      projectPaths,
      spaceLayout: "database",
      ...(spaceLayoutSourceScope ? { spaceLayoutSourceScope } : {}),
    };
    const manifestPath = NodePath.join(stageRoot, "manifest.json");
    await NodeFSP.writeFile(manifestPath, JSON.stringify(manifest), { mode: 0o600 });
    await NodeFSP.mkdir(NodePath.dirname(outputPath), { recursive: true });
    await writeArchive(outputPath, [
      ...staged.map((file) => ({ archivePath: file.path, sourcePath: file.stagedPath })),
      { archivePath: "manifest.json", sourcePath: manifestPath },
    ]);
    await NodeFSP.chmod(outputPath, 0o600);
    const result: BackupCreateResult = { archivePath: outputPath, manifest: summaryOf(manifest) };
    return result;
  } finally {
    await NodeFSP.rm(stageRoot, { recursive: true, force: true });
  }
};

const verifyArchive = async (input: {
  readonly archivePath: string;
  readonly homeDir: string;
  readonly buildMigrationHead: number;
  readonly passphrase?: string;
  readonly restorePreview?: BackupVerifyRequest["restorePreview"];
  readonly protectedBaseDir?: string;
}): Promise<BackupVerifyResult> => {
  if (isNetworkPath(input.archivePath)) {
    throw new BackupError({ code: "PROTECTED_PATH", detail: "Select a local backup archive." });
  }
  const resolved = NodePath.resolve(input.archivePath);
  rejectProtected(resolved, input.homeDir);
  const protectedBases: string[] = [];
  const rejectLiveArchive = () => {
    throw new BackupError({
      code: "PROTECTED_PATH",
      detail: "Select a backup archive outside the running Exodus data directory.",
    });
  };
  if (input.protectedBaseDir !== undefined) {
    const liveBase = NodePath.resolve(input.protectedBaseDir);
    if (isWithin(liveBase, resolved)) rejectLiveArchive();
    protectedBases.push(liveBase, await NodeFSP.realpath(liveBase));
  }
  const localArchive = await NodeFSP.realpath(resolved);
  if (isNetworkPath(localArchive)) {
    throw new BackupError({ code: "PROTECTED_PATH", detail: "Select a local backup archive." });
  }
  rejectProtected(localArchive, input.homeDir);
  if (protectedBases.some((base) => isWithin(base, localArchive))) rejectLiveArchive();
  const stage = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "exodus-backup-verify-"));
  try {
    const databaseMember = `database/${DATABASE_NAME}`;
    const members = new Set(["credentials.enc"]);
    if (input.restorePreview !== undefined) members.add(databaseMember);
    const { manifest, files } = await collectArchive(localArchive, stage, members);
    assertManifest(manifest, files, input.buildMigrationHead);
    if (manifest.credentials.included) {
      await decryptCredentials(NodePath.join(stage, "credentials.enc"), input.passphrase);
    }
    return {
      valid: true,
      manifest: summaryOf(manifest),
      ...(input.restorePreview === undefined
        ? {}
        : {
            restorePreview: files.has(databaseMember)
              ? await previewProjectPaths(
                  NodePath.join(stage, databaseMember),
                  input.homeDir,
                  input.restorePreview.remap,
                  protectedBases,
                )
              : { databasePresent: false, truncated: false, projects: [] },
          }),
    };
  } finally {
    await NodeFSP.rm(stage, { recursive: true, force: true });
  }
};

const archiveStamp = async (archivePath: string) => {
  const stat = await NodeFSP.stat(archivePath);
  return { dev: stat.dev, ino: stat.ino, size: stat.size, mtimeMs: stat.mtimeMs };
};

/** Stage the archive once, verify that copy, and return it for install. The caller deletes `stageRoot`. */
const stageVerifiedArchive = async (
  archivePath: string,
  homeDir: string,
  baseDir: string,
  buildMigrationHead: number,
  passphrase: string | undefined,
) => {
  const resolved = NodePath.resolve(archivePath);
  rejectProtected(resolved, homeDir);
  const stageRoot = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "exodus-restore-"));
  try {
    const before = await archiveStamp(resolved);
    const collected = await collectArchive(resolved, stageRoot);
    assertManifest(collected.manifest, collected.files, buildMigrationHead);
    if (collected.manifest.credentials.included) {
      const plain = await decryptCredentials(NodePath.join(stageRoot, "credentials.enc"), passphrase);
      const secretArchive = NodePath.join(stageRoot, "secrets.tar.gz");
      await NodeFSP.writeFile(secretArchive, plain, { mode: 0o600 });
      const secretRoot = NodePath.join(stageRoot, "secret-files");
      await NodeFSP.mkdir(secretRoot);
      await readArchive(secretArchive, async (member) => {
        const destination = NodePath.join(stageRoot, "files", member.path);
        rejectProtected(NodePath.join(baseDir, member.path), homeDir);
        await NodeFSP.mkdir(NodePath.dirname(destination), { recursive: true });
        await readMember(member, destination);
      });
    }
    const after = await archiveStamp(resolved);
    if (
      before.dev !== after.dev ||
      before.ino !== after.ino ||
      before.size !== after.size ||
      before.mtimeMs !== after.mtimeMs
    ) {
      throw new BackupError({
        code: "ARCHIVE_INVALID",
        detail: "The backup file changed while it was being verified.",
      });
    }
    return { stageRoot, manifest: collected.manifest };
  } catch (cause) {
    await NodeFSP.rm(stageRoot, { recursive: true, force: true });
    throw cause;
  }
};

const isEnoent = (cause: unknown) =>
  cause instanceof Error && "code" in cause && cause.code === "ENOENT";

const causeText = (cause: unknown) => {
  if (isBackupError(cause)) return `${cause.code}: ${cause.detail}`;
  if (cause instanceof Error && cause.message.length > 0) return cause.message;
  return "unknown restore failure";
};

type OriginalTarget =
  | { readonly kind: "absent-file"; readonly path: string }
  | { readonly kind: "absent-directory"; readonly path: string }
  | { readonly kind: "directory"; readonly path: string }
  | { readonly kind: "file"; readonly path: string; readonly savedPath: string; readonly mode: number };

/** Records every path install will replace, including paths that do not exist yet. */
class InstallJournal {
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
    if (resolved !== root && !isWithin(root, resolved)) {
      throw new BackupError({ code: "ARCHIVE_INVALID", detail: "An archive entry escapes the Exodus home." });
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

const installTree = async (
  stageRoot: string,
  baseDir: string,
  homeDir: string,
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
      throw new BackupError({ code: "ARCHIVE_INVALID", detail: "The restored database failed its integrity check." });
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
      if (/^userdata\/(?:environment-id(?:\.recovery)?|statev2\.sqlite(?:-wal|-shm)?)$/i.test(nextRelative)) {
        throw new BackupError({ code: "ARCHIVE_INVALID", detail: "The backup files tree contains a reserved restore target." });
      }
      rejectProtected(destination, homeDir);
      if (!isWithin(baseDir, NodePath.resolve(destination))) {
        throw new BackupError({ code: "ARCHIVE_INVALID", detail: "An archive entry escapes the Exodus home." });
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

const missingProjects = async (
  databasePath: string,
  homeDir: string,
): Promise<MissingProjectPath[]> => {
  let projects: ReturnType<typeof readProjectPaths> = [];
  try {
    await NodeFSP.stat(databasePath);
    projects = readProjectPaths(databasePath);
  } catch {
    return [];
  }
  const missing: MissingProjectPath[] = [];
  for (const project of projects) {
    if (!NodePath.isAbsolute(project.workspaceRoot) || protectionReason(project.workspaceRoot, homeDir) !== undefined) {
      missing.push(project);
      continue;
    }
    try {
      if (!(await NodeFSP.stat(project.workspaceRoot)).isDirectory()) missing.push(project);
    } catch {
      missing.push(project);
    }
  }
  return missing;
};

const validatePathRemaps = (remaps: ReadonlyArray<BackupPathRemap>, homeDir: string) => {
  for (const remap of remaps) {
    rejectProtected(remap.from, homeDir);
    rejectProtected(remap.to, homeDir);
    if (!isAbsoluteArchivedPath(remap.from) || !NodePath.isAbsolute(remap.to)) {
      throw new BackupError({
        code: "RESTORE_FAILED",
        detail: "Path remaps must be absolute paths.",
      });
    }
  }
};

const MAX_PREVIEW_PROJECTS = 500;
type RestorePreview = NonNullable<BackupVerifyResult["restorePreview"]>;
type ProjectFolder = RestorePreview["projects"][number];

const localProjectFolder = async (
  path: string,
  homeDir: string,
  protectedBases: readonly string[],
) => {
  const protectedPath = (candidate: string) =>
    protectionReason(candidate, homeDir) !== undefined ||
    protectedBases.some((base) => isWithin(base, candidate));
  if (
    !NodePath.isAbsolute(path) ||
    isNetworkPath(path) ||
    (process.platform === "win32" && !/^[a-z]:[\\/]/iu.test(path)) ||
    protectedPath(path)
  ) {
    return { status: "unavailable" } as const;
  }
  try {
    const real = await NodeFSP.realpath(path);
    if (isNetworkPath(real) || protectedPath(real)) {
      return { status: "unavailable" } as const;
    }
    return (await NodeFSP.stat(real)).isDirectory()
      ? ({ status: "present", real } as const)
      : ({ status: "unavailable" } as const);
  } catch (cause) {
    return isEnoent(cause)
      ? ({ status: "missing" } as const)
      : ({ status: "unavailable" } as const);
  }
};

const previewProjectPaths = async (
  database: string,
  homeDir: string,
  remaps: ReadonlyArray<BackupPathRemap>,
  protectedBases: readonly string[],
): Promise<RestorePreview> => {
  validatePathRemaps(remaps, homeDir);
  if (!integrityOk(database)) {
    throw new BackupError({
      code: "ARCHIVE_INVALID",
      detail: "The archived database failed its integrity check.",
    });
  }
  const archived = readProjectPaths(database);
  // Use the same remapper as offline restore, including longest-prefix precedence.
  // This database belongs to the verifier's private staging directory, not the running host.
  applyPathRemaps(database, remaps, (value) => rejectProtected(value, homeDir));
  const mapped = new Map(
    readProjectPaths(database).map((project) => [project.projectId, project.workspaceRoot]),
  );
  const rows: Array<ProjectFolder & { readonly targetKey: string }> = [];
  const originalsByTarget = new Map<string, Set<string>>();
  for (const project of archived.slice(0, MAX_PREVIEW_PROJECTS)) {
    const originalPath = project.workspaceRoot;
    const targetPath = mapped.get(project.projectId) ?? originalPath;
    const folder = await localProjectFolder(targetPath, homeDir, protectedBases);
    const identity = "real" in folder ? folder.real : NodePath.normalize(targetPath);
    const targetKey = process.platform === "win32" ? identity.toLowerCase() : identity;
    const originals = originalsByTarget.get(targetKey) ?? new Set<string>();
    originals.add(originalPath);
    originalsByTarget.set(targetKey, originals);
    rows.push({
      projectId: project.projectId,
      originalPath,
      targetPath,
      status: folder.status,
      targetKey,
    });
  }
  return {
    databasePresent: true,
    truncated: archived.length > rows.length,
    projects: rows.map(({ targetKey, ...project }) => ({
      ...project,
      status:
        project.status !== "unavailable" && (originalsByTarget.get(targetKey)?.size ?? 0) > 1
          ? "conflict"
          : project.status,
    })),
  };
};

// Only the offline CLI completes an install. The online RPC still refuses it.
type OfflineBackupRestoreResult = BackupRestoreResult & {
  readonly layoutNotice?: SpaceRestoreNotice;
};

const restoreArchive = async (input: {
  readonly baseDir: string;
  readonly archivePath: string;
  readonly homeDir: string;
  readonly buildMigrationHead: number;
  readonly passphrase?: string;
  readonly remap?: ReadonlyArray<BackupPathRemap>;
  readonly snapshotRollback: boolean;
}) => {
  const baseDir = NodePath.resolve(input.baseDir);
  const archivePath = NodePath.resolve(input.archivePath);
  const blocked = assertHomeIsSafe(baseDir, input.homeDir);
  if (blocked !== undefined) throw new BackupError({ code: "PROTECTED_PATH", detail: blocked });
  rejectProtected(archivePath, input.homeDir);
  validatePathRemaps(input.remap ?? [], input.homeDir);
  // Verify the staged copy before the snapshot opens the live database.
  const staged = await stageVerifiedArchive(
    archivePath,
    input.homeDir,
    baseDir,
    input.buildMigrationHead,
    input.passphrase,
  );
  const verified: BackupVerifyResult = { valid: true, manifest: summaryOf(staged.manifest) };
  const stageRoot = staged.stageRoot;
  let recoveryRoot: string | undefined;
  let journal: InstallJournal | undefined;
  let installed = false;
  let discardRecovery = false;
  let rollbackArchivePath = "";
  try {
    recoveryRoot = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "exodus-restore-recovery-"));
    journal = new InstallJournal(recoveryRoot);
    if (input.snapshotRollback) {
      rollbackArchivePath = NodePath.join(
        baseDir,
        "runtime",
        "restore-rollback",
        // @effect-diagnostics-next-line globalDate:off -- the rollback filename needs a wall-clock stamp outside Effect.
        `${Date.now()}-${NodeCrypto.randomUUID()}.exodus-backup.tar.gz`,
      );
      await journal.ensureDirectory(NodePath.dirname(rollbackArchivePath), baseDir);
      await journal.rememberFile(rollbackArchivePath);
      // The snapshot opens the live database and SQLite removes its sidecars.
      // Record those bytes before that open so a later rollback can put them back.
      const liveDatabase = NodePath.join(baseDir, "userdata", DATABASE_NAME);
      await journal.ensureDirectory(NodePath.dirname(liveDatabase), baseDir);
      await journal.rememberFile(`${liveDatabase}-wal`);
      await journal.rememberFile(`${liveDatabase}-shm`);
      await journal.rememberFile(liveDatabase);
      await createBackupArchive({
        baseDir,
        outputPath: rollbackArchivePath,
        homeDir: input.homeDir,
        buildMigrationHead: input.buildMigrationHead,
        includePiAgent: true,
        purpose: "rollback",
      });
    }
    const database = NodePath.join(stageRoot, "database", DATABASE_NAME);
    try {
      await NodeFSP.stat(database);
      applyPathRemaps(database, input.remap ?? [], (value) => rejectProtected(value, input.homeDir));
    } catch (cause) {
      if (!isEnoent(cause)) throw cause;
    }
    const layoutNotice = await installTree(
      stageRoot,
      baseDir,
      input.homeDir,
      journal,
      staged.manifest.spaceLayoutSourceScope,
    );
    installed = true;
    discardRecovery = true;
    const result: OfflineBackupRestoreResult = {
      restored: true,
      rollbackArchivePath,
      missingProjectPaths: await missingProjects(NodePath.join(baseDir, "userdata", DATABASE_NAME), input.homeDir),
      appliedRemaps: [...(input.remap ?? [])],
      ...(layoutNotice === undefined ? {} : { layoutNotice }),
    };
    return { result, verified };
  } catch (cause) {
    if (!installed && journal !== undefined && recoveryRoot !== undefined && journal.hasRecords) {
      try {
        await journal.rollback();
        discardRecovery = true;
      } catch (rollbackCause) {
        // The snapshot and the saved originals stay on disk so a failed undo can still be repaired.
        throw new BackupError({
          code: "RESTORE_FAILED",
          detail: `Restore failed (${causeText(cause)}). Rollback failed (${causeText(rollbackCause)}). Recovery materials remain at ${rollbackArchivePath} and ${recoveryRoot}.`,
        });
      }
    }
    throw cause;
  } finally {
    await NodeFSP.rm(stageRoot, { recursive: true, force: true });
    if (discardRecovery && recoveryRoot !== undefined) {
      await NodeFSP.rm(recoveryRoot, { recursive: true, force: true });
    }
  }
};

export const createBackup = Effect.fn("BackupRestore.create")(function* (input: CreateInput) {
  return yield* Effect.tryPromise({
    try: () => createBackupArchive(input),
    catch: (cause) => asBackupError(cause, "RESTORE_FAILED", "The backup could not be created."),
  });
});

export const verifyBackup = Effect.fn("BackupRestore.verify")(function* (
  input: Parameters<typeof verifyArchive>[0],
) {
  return yield* Effect.tryPromise({
    try: () => verifyArchive(input),
    catch: (cause) => asBackupError(cause, "ARCHIVE_INVALID", "The backup could not be verified."),
  });
});

const isAlreadyRunning = Schema.is(ServerAlreadyRunningError);

/** The online server already holds the lock, so it refuses instead of swapping its own database. */
export const refuseOnlineRestore = Effect.fail(
  new BackupError({
    code: "SERVER_RUNNING",
    detail:
      "This server is online. Stop it and run `exodus backup restore` so an offline process can hold the ownership lock. Nothing was changed.",
  }),
);

export const restoreBackup = Effect.fn("BackupRestore.restore")(function* (input: {
  readonly baseDir: string;
  readonly archivePath: string;
  readonly homeDir: string;
  readonly buildMigrationHead: number;
  readonly passphrase?: string;
  readonly remap?: ReadonlyArray<BackupPathRemap>;
}) {
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const runtimeState = NodePath.join(
        NodePath.resolve(input.baseDir),
        "userdata",
        "server-runtime.json",
      );
      yield* holdServerOwnershipLock(runtimeState).pipe(
        Effect.mapError((cause) =>
          isAlreadyRunning(cause)
            ? new BackupError({
                code: "SERVER_RUNNING",
                detail: "Stop the Exodus server for this home before restoring. Nothing was changed.",
              })
            : new BackupError({
                code: "RESTORE_FAILED",
                detail: "The ownership lock could not be held, so nothing was restored.",
              }),
        ),
      );
      // The native restore promise cannot be aborted. Stay uninterruptible so a
      // cancel cannot release the ownership lock while install or rollback is still writing.
      return yield* Effect.uninterruptible(
        Effect.tryPromise({
          try: () => restoreArchive({ ...input, snapshotRollback: true }).then((restored) => restored.result),
          catch: (cause) => asBackupError(cause, "RESTORE_FAILED", "The backup could not be restored."),
        }),
      );
    }),
  );
});

export type { PlannedFile };
