import { sessionSigningKeyName } from "../../identity/ServerEnvironmentTag.ts";
import {
  differentProfileMessage,
  inspectDatabaseFormat,
  profileDatabaseIncompatibility,
} from "../releaseDatabaseFormat.ts";
// @effect-diagnostics nodeBuiltinImport:off -- backup reads and writes the Exodus home and a SQLite snapshot.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  BACKUP_FORMAT_VERSION,
  BackupError,
  type BackupCreateResult,
  type BackupPathRemap,
  type BackupRestoreResult,
  type BackupVerifyRequest,
  type BackupVerifyResult,
} from "@exodus/contracts/host";
import * as HostProcess from "@exodus/shared/HostProcess";
import { isNetworkPath } from "@exodus/shared/path";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { acquireRestoreOwnership } from "./RestoreOwnership.ts";
import { makeProtectedPathPolicy } from "../../filesystem/protectedPath.ts";
import { recordedMigrations } from "../databaseMigrationHead.ts";
import { hashFile, readArchive, writeArchive, readMember } from "./archive.ts";
import {
  assertManifest,
  summaryOf,
  type BackupManifest,
  type ManifestFile,
} from "./backupManifest.ts";
import {
  decryptCredentials,
  sealArchive,
  openArchive,
  encryptCredentialPackage,
} from "./credentials.ts";
import { assertHomeIsSafe, planBackupFiles, type PlannedFile } from "./layout.ts";
import { readBackupScope, snapshotHasScope, type SpaceRestoreNotice } from "./portableSpace.ts";
import {
  DATABASE_NAME,
  InstallJournal,
  installTree,
  isEnoent,
  createInstallJournalRoot,
  recoverInterruptedRestore,
  discardInstallJournal,
  hasPendingRestore,
} from "./restoreInstall.ts";
import {
  assertAttachmentMembers,
  pinSnapshotAttachments,
  assertWorkbenchMembers,
  clearClientTrust,
  integrityOk,
  readProjectPaths,
  readWorkbenchCut,
  readArchivedWorkbenchVersions,
  vacuumInto,
} from "./snapshot.ts";

import {
  missingProjects,
  validatePathRemaps,
  previewProjectPaths,
  rejectProtected,
} from "./restoreProjectPaths.ts";

const { isWithin } = makeProtectedPathPolicy(NodePath);

const isBackupError = Schema.is(BackupError);

export const defaultHomeDirectory = () => NodeOS.homedir();

/**
 * NOT_VERIFIED: multi-gigabyte libraries and restoring the same archive on Windows or macOS.
 * The portable archive never includes OS keyring material.
 */

interface CreateInput {
  readonly baseDir: string;
  readonly outputPath: string;
  readonly homeDir: string;
  readonly buildMigrationHead: number;
  readonly includePiAgent?: boolean;
  readonly includeSecrets?: boolean;
  readonly encryptArchive?: boolean;
  readonly passphrase?: string;
  readonly purpose?: "export" | "rollback";
}

const DATABASE_MEMBER = `database/${DATABASE_NAME}`;

function assertReleaseDatabase(path: string): void {
  const detail = profileDatabaseIncompatibility(path, true);
  if (detail !== undefined) throw new BackupError({ code: "MIGRATION_INCOMPATIBLE", detail });
}

const asBackupError = (cause: unknown, code: BackupError["code"], detail: string) =>
  isBackupError(cause) ? cause : new BackupError({ code, detail });

const stageCopy = async (sourcePath: string, archivePath: string, stageRoot: string) => {
  const destination = NodePath.join(stageRoot, archivePath);
  await NodeFSP.mkdir(NodePath.dirname(destination), { recursive: true });
  await NodeFSP.copyFile(sourcePath, destination);
  const hashed = await hashFile(destination);
  return { path: archivePath, ...hashed, stagedPath: destination };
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

type ArchiveHost = {
  readonly platform: NodeJS.Platform;
  readonly arch: NodeJS.Architecture;
  readonly nowMs: () => number;
};
const readArchiveHost = Effect.gen(function* () {
  const clock = yield* Clock.Clock;
  return {
    platform: yield* HostProcess.Platform,
    arch: yield* HostProcess.Architecture,
    nowMs: () => clock.currentTimeMillisUnsafe(),
  };
});

const createBackupArchive = async (input: CreateInput, host: ArchiveHost) => {
  const purpose = input.purpose ?? "export";
  const baseDir = NodePath.resolve(input.baseDir);
  if (purpose === "export" && (await hasPendingRestore(baseDir)))
    throw new BackupError({
      code: "RESTORE_FAILED",
      detail: "An unfinished restore must be recovered before exporting this home.",
    });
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
  if (
    purpose === "rollback" &&
    !isWithin(NodePath.join(baseDir, "runtime", "restore-rollback"), outputPath)
  ) {
    throw new BackupError({
      code: "PROTECTED_PATH",
      detail: "A rollback snapshot stays inside the Exodus home.",
    });
  }
  const includeSecrets = input.includeSecrets === true || purpose === "rollback";
  if (
    (includeSecrets || input.encryptArchive) &&
    purpose === "export" &&
    (input.passphrase === undefined || input.passphrase.length === 0)
  ) {
    throw new BackupError({
      code: "PASSPHRASE_REJECTED",
      detail: "Including secrets requires a passphrase. The archive was not written.",
    });
  }
  const stageRoot = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "exodus-backup-"));
  try {
    const staged: Array<{ path: string; sha256: string; bytes: number; stagedPath: string }> = [];
    const databasePath = NodePath.join(baseDir, "userdata", DATABASE_NAME);
    let recorded: ReadonlyArray<{ id: number; name: string }> = [];
    let spaceLayoutSourceScope: string | undefined;
    let projectPaths: BackupManifest["projectPaths"] = [];
    let workbench: ReturnType<typeof readWorkbenchCut> | undefined;
    let pinnedAttachments: string[] = [];
    try {
      await NodeFSP.stat(databasePath);
      assertReleaseDatabase(databasePath);
      const snapshotPath = NodePath.join(stageRoot, "database", DATABASE_NAME);
      await NodeFSP.mkdir(NodePath.dirname(snapshotPath), { recursive: true });
      const before = await readBackupScope(databasePath);
      vacuumInto(databasePath, snapshotPath);
      pinnedAttachments = pinSnapshotAttachments(snapshotPath, baseDir, stageRoot);
      clearClientTrust(snapshotPath);
      if (!integrityOk(snapshotPath)) {
        throw new BackupError({
          code: "ARCHIVE_INVALID",
          detail: "The database snapshot failed its integrity check.",
        });
      }
      const migrations = recordedMigrations(snapshotPath);
      if (migrations === null) {
        throw new BackupError({
          code: "ARCHIVE_INVALID",
          detail: "The database snapshot migrations could not be read.",
        });
      }
      recorded = migrations;
      projectPaths = readProjectPaths(snapshotPath);
      workbench = readWorkbenchCut(snapshotPath);
      if (before) {
        const after = await readBackupScope(databasePath);
        if (
          after?.scope === before.scope &&
          after.dev === before.dev &&
          after.ino === before.ino &&
          snapshotHasScope(snapshotPath, before.scope)
        ) {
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
    const planned = await planBackupFiles({
      baseDir,
      homeDir: input.homeDir,
      includePiAgent: input.includePiAgent === true,
      includeSecrets: purpose === "export" && includeSecrets,
    });
    for (const path of pinnedAttachments) {
      const stagedPath = NodePath.join(stageRoot, path);
      staged.push({ path, stagedPath, ...(await hashFile(stagedPath)) });
    }
    for (const file of planned.files) {
      if (pinnedAttachments.includes(`files/${file.relativePath}`)) continue;
      staged.push(await stageCopy(file.sourcePath, `files/${file.relativePath}`, stageRoot));
    }
    if (workbench !== undefined) {
      // A completed write must be wholly before or after this file copy. The immutable
      // SQLite cut also includes the revision intent, so a write in flight cannot masquerade as old.
      if (JSON.stringify(readWorkbenchCut(databasePath)) !== JSON.stringify(workbench))
        throw new BackupError({
          code: "RESTORE_FAILED",
          detail: "A document changed while saving this backup. No archive was written; try again.",
        });
      assertWorkbenchMembers(workbench, new Set(staged.map(({ path }) => path)));
    }
    if (staged.some(({ path }) => path === DATABASE_MEMBER))
      assertAttachmentMembers(
        NodePath.join(stageRoot, DATABASE_MEMBER),
        new Map(staged.map((file) => [file.path, file])),
      );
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
      await writeArchive(secretArchive, secretMembers, host.nowMs());
      const encrypted = encryptCredentialPackage(
        await NodeFSP.readFile(secretArchive),
        input.passphrase,
      );
      const packaged = NodePath.join(stageRoot, "credentials.enc");
      await NodeFSP.writeFile(packaged, encrypted, { mode: 0o600 });
      const hashed = await hashFile(packaged);
      staged.push({ path: "credentials.enc", ...hashed, stagedPath: packaged });
      credentialsIncluded = true;
    }
    const recordedHead = recorded.reduce((max, row) => Math.max(max, row.id), 0);
    const createdAtMs = host.nowMs();
    const manifest: BackupManifest = {
      formatVersion: BACKUP_FORMAT_VERSION,
      createdAt: DateTime.formatIso(DateTime.makeUnsafe(createdAtMs)),
      databaseMigration: { buildHead: input.buildMigrationHead, recordedHead, recorded },
      source: { platform: host.platform, arch: host.arch, node: process.version },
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
    await writeArchive(
      input.encryptArchive ? NodePath.join(stageRoot, "plain.tar.gz") : outputPath,
      [
        ...staged.map((file) => ({ archivePath: file.path, sourcePath: file.stagedPath })),
        { archivePath: "manifest.json", sourcePath: manifestPath },
      ],
      createdAtMs,
    );
    if (input.encryptArchive)
      await sealArchive(NodePath.join(stageRoot, "plain.tar.gz"), outputPath, input.passphrase!);
    await NodeFSP.chmod(outputPath, 0o600);
    const result: BackupCreateResult = {
      archivePath: outputPath,
      manifest: { ...summaryOf(manifest), encrypted: !!input.encryptArchive },
    };
    return result;
  } finally {
    await NodeFSP.rm(stageRoot, { recursive: true, force: true });
  }
};

const verifyArchive = async (
  input: {
    readonly archivePath: string;
    readonly homeDir: string;
    readonly buildMigrationHead: number;
    readonly passphrase?: string;
    readonly restorePreview?: BackupVerifyRequest["restorePreview"];
    readonly protectedBaseDir?: string;
  },
  platform: NodeJS.Platform,
  revision?: { readonly documentId: string; readonly digest: string },
): Promise<
  BackupVerifyResult & { readonly salvage?: ReturnType<typeof readArchivedWorkbenchVersions> }
> => {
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
    protectedBases.push(
      liveBase,
      await NodeFSP.realpath(liveBase).catch((cause) => {
        if (isEnoent(cause)) return liveBase;
        throw cause;
      }),
    );
  }
  const localArchive = await NodeFSP.realpath(resolved);
  if (isNetworkPath(localArchive)) {
    throw new BackupError({ code: "PROTECTED_PATH", detail: "Select a local backup archive." });
  }
  rejectProtected(localArchive, input.homeDir);
  if (protectedBases.some((base) => isWithin(base, localArchive))) rejectLiveArchive();
  const stage = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "exodus-backup-verify-"));
  try {
    const members = new Set(["credentials.enc", DATABASE_MEMBER]);
    const before = await archiveStamp(localArchive);
    const opened = await openArchive(localArchive, stage, input.passphrase);
    const { manifest, files } = await collectArchive(opened, stage, members);
    const digest = input.restorePreview ? (await hashFile(localArchive)).sha256 : undefined;
    if (JSON.stringify(before) !== JSON.stringify(await archiveStamp(localArchive)))
      throw new BackupError({
        code: "CHECKSUM_MISMATCH",
        detail: "Archive changed during verification.",
      });
    assertManifest(manifest, files, input.buildMigrationHead);
    let salvage: ReturnType<typeof readArchivedWorkbenchVersions> | undefined;
    if (files.has(DATABASE_MEMBER)) {
      const database = NodePath.join(stage, DATABASE_MEMBER);
      assertReleaseDatabase(database);
      if (revision === undefined) {
        assertAttachmentMembers(database, files);
        assertWorkbenchMembers(readWorkbenchCut(database), new Set(files.keys()));
      } else {
        if (!integrityOk(database))
          throw new BackupError({
            code: "ARCHIVE_INVALID",
            detail: "The archive database failed its integrity check.",
          });
        salvage = readArchivedWorkbenchVersions(database, revision);
      }
    }
    if (manifest.credentials.included) {
      await decryptCredentials(NodePath.join(stage, "credentials.enc"), input.passphrase);
    }
    return {
      valid: true,
      ...(salvage === undefined ? {} : { salvage }),
      ...(digest ? { digest } : {}),
      manifest: { ...summaryOf(manifest), encrypted: opened !== localArchive },
      ...(input.restorePreview === undefined
        ? {}
        : {
            restorePreview: files.has(DATABASE_MEMBER)
              ? await previewProjectPaths(
                  NodePath.join(stage, DATABASE_MEMBER),
                  input.homeDir,
                  input.restorePreview.remap,
                  protectedBases,
                  platform,
                )
              : { databasePresent: false, truncated: false, projects: [] },
          }),
    };
  } finally {
    await NodeFSP.rm(stage, { recursive: true, force: true });
  }
};

/** List or read an exact captured revision from a verified archive without installing it. */
export const salvageBackupDocument = Effect.fn("BackupRestore.salvageDocument")(function* (
  input: Parameters<typeof verifyArchive>[0] & {
    readonly revision: NonNullable<Parameters<typeof verifyArchive>[2]>;
  },
) {
  const platform = yield* HostProcess.Platform;
  const result = yield* Effect.tryPromise({
    try: () => verifyArchive(input, platform, input.revision),
    catch: (cause) =>
      asBackupError(cause, "ARCHIVE_INVALID", "Could not read the archived document history."),
  });
  if (!result.salvage)
    return yield* new BackupError({
      code: "ARCHIVE_INVALID",
      detail: "The archive contains no usable document database.",
    });
  return result.salvage;
});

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
  expectedDigest?: string,
) => {
  const resolved = NodePath.resolve(archivePath);
  rejectProtected(resolved, homeDir);
  const stageRoot = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "exodus-restore-"));
  try {
    const before = await archiveStamp(resolved);
    if (expectedDigest && (await hashFile(resolved)).sha256 !== expectedDigest)
      throw new BackupError({
        code: "CHECKSUM_MISMATCH",
        detail: "Archive changed since preview.",
      });
    const collected = await collectArchive(
      await openArchive(resolved, stageRoot, passphrase),
      stageRoot,
    );
    assertManifest(collected.manifest, collected.files, buildMigrationHead);
    if (collected.files.has(DATABASE_MEMBER)) {
      const database = NodePath.join(stageRoot, DATABASE_MEMBER);
      assertReleaseDatabase(database);
      assertAttachmentMembers(database, collected.files);
      assertWorkbenchMembers(readWorkbenchCut(database), new Set(collected.files.keys()));
    }
    if (collected.manifest.credentials.included) {
      const plain = await decryptCredentials(
        NodePath.join(stageRoot, "credentials.enc"),
        passphrase,
      );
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

const causeText = (cause: unknown) => {
  if (isBackupError(cause)) return `${cause.code}: ${cause.detail}`;
  if (cause instanceof Error && cause.message.length > 0) return cause.message;
  return "unknown restore failure";
};

// Installation requires offline ownership after the running host releases the database.
type OfflineBackupRestoreResult = BackupRestoreResult & {
  readonly layoutNotice?: SpaceRestoreNotice;
};

const restoreArchive = async (
  input: {
    readonly baseDir: string;
    readonly archivePath: string;
    readonly homeDir: string;
    readonly buildMigrationHead: number;
    readonly passphrase?: string;
    readonly remap?: ReadonlyArray<BackupPathRemap>;
    readonly snapshotRollback: boolean;
    readonly expectedDigest?: string;
  },
  host: ArchiveHost,
) => {
  const baseDir = NodePath.resolve(input.baseDir);
  const archivePath = NodePath.resolve(input.archivePath);
  const blocked = assertHomeIsSafe(baseDir, input.homeDir);
  if (blocked !== undefined) throw new BackupError({ code: "PROTECTED_PATH", detail: blocked });
  rejectProtected(archivePath, input.homeDir);
  validatePathRemaps(input.remap ?? [], input.homeDir);
  await recoverInterruptedRestore(baseDir, host.platform);
  const liveDatabase = NodePath.join(baseDir, "userdata", DATABASE_NAME);
  // Inspect only the main header here: SQLite even in read-only mode can update WAL reader marks.
  if (inspectDatabaseFormat(liveDatabase) === "unrecognized") {
    throw new BackupError({ code: "MIGRATION_INCOMPATIBLE", detail: differentProfileMessage });
  }
  // Verify the staged copy before the snapshot opens the live database.
  const staged = await stageVerifiedArchive(
    archivePath,
    input.homeDir,
    baseDir,
    input.buildMigrationHead,
    input.passphrase,
    input.expectedDigest,
  );
  const verified: BackupVerifyResult = { valid: true, manifest: summaryOf(staged.manifest) };
  const stageRoot = staged.stageRoot;
  let recoveryRoot: string | undefined;
  let journal: InstallJournal | undefined;
  let installed = false;
  let discardRecovery = false;
  let rollbackArchivePath = "";
  let missingReferences: BackupRestoreResult["missingReferences"];
  try {
    const database = NodePath.join(stageRoot, "database", DATABASE_NAME);
    try {
      await NodeFSP.stat(database);
      const preview = await previewProjectPaths(
        database,
        input.homeDir,
        input.remap ?? [],
        [baseDir],
        host.platform,
      );
      missingReferences = preview.missingReferences;
      if (preview.projects.some(({ status }) => status === "conflict"))
        throw new BackupError({
          code: "RESTORE_FAILED",
          detail: "Resolve conflicting project folder mappings before restoring.",
        });
      if (
        preview.projects.some(
          ({ status, originalPath, targetPath }) =>
            status === "unavailable" && originalPath !== targetPath,
        )
      )
        throw new BackupError({
          code: "RESTORE_FAILED",
          detail: "Choose valid local folders for the explicit project mappings before restoring.",
        });
      clearClientTrust(database);
    } catch (cause) {
      if (!isEnoent(cause)) throw cause;
    }
    await NodeFSP.rm(
      NodePath.join(stageRoot, "files", "userdata", "secrets", `${sessionSigningKeyName}.bin`),
      { force: true },
    );
    recoveryRoot = await createInstallJournalRoot(baseDir, host.platform);
    journal = new InstallJournal(recoveryRoot, host.platform);
    if (input.snapshotRollback) {
      rollbackArchivePath = NodePath.join(
        baseDir,
        "runtime",
        "restore-rollback",
        `${host.nowMs()}-${NodeCrypto.randomUUID()}.exodus-backup.tar.gz`,
      );
      await journal.ensureDirectory(NodePath.dirname(rollbackArchivePath), baseDir);
      await journal.rememberFile(rollbackArchivePath);
    }
    // Remember existing release data before even opening a reader; restore errors must leave
    // the database and both WAL sidecars exactly as the caller found them.
    if (inspectDatabaseFormat(liveDatabase) === "release") {
      await journal.rememberFile(liveDatabase + "-wal");
      await journal.rememberFile(liveDatabase + "-shm");
      await journal.rememberFile(liveDatabase);
      assertReleaseDatabase(liveDatabase);
    }

    if (input.snapshotRollback) {
      try {
        await createBackupArchive(
          {
            baseDir,
            outputPath: rollbackArchivePath,
            homeDir: input.homeDir,
            buildMigrationHead: input.buildMigrationHead,
            includePiAgent: true,
            purpose: "rollback",
          },
          host,
        );
      } catch (cause) {
        throw new BackupError({
          code: "RESTORE_FAILED",
          detail: isBackupError(cause)
            ? "The destination could not be backed up. Nothing was installed. " + cause.detail
            : "The destination could not be backed up. Nothing was installed.",
        });
      }
    }
    const layoutNotice = await installTree(
      stageRoot,
      baseDir,
      (destination) => rejectProtected(destination, input.homeDir),
      journal,
      staged.manifest.spaceLayoutSourceScope,
    );
    const result: OfflineBackupRestoreResult = {
      restored: true,
      rollbackArchivePath,
      missingProjectPaths: await missingProjects(
        NodePath.join(baseDir, "userdata", DATABASE_NAME),
        input.homeDir,
      ),
      appliedRemaps: [...(input.remap ?? [])],
      ...(missingReferences === undefined ? {} : { missingReferences }),
      ...(layoutNotice === undefined ? {} : { layoutNotice }),
    };
    journal.commit();
    installed = true;
    discardRecovery = true;
    return { result, verified };
  } catch (cause) {
    if (
      !installed &&
      journal !== undefined &&
      recoveryRoot !== undefined &&
      !journal.hasCommitted
    ) {
      try {
        if (journal.hasRecords) await journal.rollback();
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
      await discardInstallJournal(recoveryRoot, host.platform);
    }
  }
};

export const createBackup = Effect.fn("BackupRestore.create")(function* (input: CreateInput) {
  const host = yield* readArchiveHost;
  return yield* Effect.tryPromise({
    try: () => createBackupArchive(input, host),
    catch: (cause) => asBackupError(cause, "RESTORE_FAILED", "The backup could not be created."),
  });
});

export const verifyBackup = Effect.fn("BackupRestore.verify")(function* (
  input: Parameters<typeof verifyArchive>[0],
) {
  const platform = yield* HostProcess.Platform;
  return yield* Effect.tryPromise({
    try: () => verifyArchive(input, platform),
    catch: (cause) => asBackupError(cause, "ARCHIVE_INVALID", "The backup could not be verified."),
  });
});

/** The online server already holds the lock, so it refuses instead of swapping its own database. */
export const refuseOnlineRestore = Effect.fail(
  new BackupError({
    code: "SERVER_RUNNING",
    detail:
      "This server is online. Stop it and run `exodus backup restore` so an offline process can hold the ownership lock. Nothing was changed.",
  }),
);

export const restoreBackup = Effect.fn("BackupRestore.restore")(function* (input: {
  readonly expectedDigest?: string;
  readonly baseDir: string;
  readonly archivePath: string;
  readonly homeDir: string;
  readonly buildMigrationHead: number;
  readonly passphrase?: string;
  readonly remap?: ReadonlyArray<BackupPathRemap>;
}) {
  return yield* Effect.scoped(
    Effect.gen(function* () {
      yield* acquireRestoreOwnership(input.baseDir);
      const host = yield* readArchiveHost;
      // The native restore promise cannot be aborted. Stay uninterruptible so a
      // cancel cannot release the ownership lock while install or rollback is still writing.
      return yield* Effect.uninterruptible(
        Effect.tryPromise({
          try: () =>
            restoreArchive({ ...input, snapshotRollback: true }, host).then(
              (restored) => restored.result,
            ),
          catch: (cause) =>
            asBackupError(cause, "RESTORE_FAILED", "The backup could not be restored."),
        }),
      );
    }),
  );
});

export type { PlannedFile };
