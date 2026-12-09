import {
  BACKUP_FORMAT_VERSION,
  BackupError,
  type BackupExclusion,
  type BackupManifestSummary,
} from "@exodus/contracts/host";
import * as DateTime from "effect/DateTime";

export interface ManifestFile {
  readonly path: string;
  readonly sha256: string;
  readonly bytes: number;
}

export interface BackupManifest {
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
  readonly projectPaths: ReadonlyArray<{
    readonly projectId: string;
    readonly workspaceRoot: string;
  }>;
  readonly spaceLayout: "database";
  /** Optional v1 provenance for this snapshot only; never used as a Host identity. */
  readonly spaceLayoutSourceScope?: string;
}

export const summaryOf = (manifest: BackupManifest): BackupManifestSummary => {
  const createdAt = typeof manifest.createdAt === "string" ? Date.parse(manifest.createdAt) : NaN;
  return {
    ...(Number.isFinite(createdAt)
      ? { createdAt: DateTime.formatIso(DateTime.makeUnsafe(createdAt)) }
      : {}),
    formatVersion: manifest.formatVersion,
    databaseMigrationHead: manifest.databaseMigration.recordedHead,
    fileCount: manifest.files.length,
    credentialsIncluded: manifest.credentials.included,
    exclusions: manifest.exclusions,
  };
};

export const assertManifest = (
  manifest: BackupManifest,
  files: Map<string, ManifestFile>,
  buildMigrationHead: number,
) => {
  if (manifest.formatVersion !== BACKUP_FORMAT_VERSION) {
    throw new BackupError({
      code: "ARCHIVE_INVALID",
      detail: "This backup format is not supported.",
    });
  }
  if (manifest.databaseMigration.recordedHead > buildMigrationHead) {
    throw new BackupError({
      code: "MIGRATION_INCOMPATIBLE",
      detail: `The backup was written by migration ${manifest.databaseMigration.recordedHead}, and this build stops at ${buildMigrationHead}.`,
    });
  }
  if (files.size !== manifest.files.length) {
    throw new BackupError({
      code: "ARCHIVE_INVALID",
      detail: "The archive contents do not match the manifest.",
    });
  }
  for (const expected of manifest.files) {
    const actual = files.get(expected.path);
    if (
      actual === undefined ||
      actual.sha256 !== expected.sha256 ||
      actual.bytes !== expected.bytes
    ) {
      throw new BackupError({
        code: "CHECKSUM_MISMATCH",
        detail: `The checksum for ${expected.path} does not match the manifest.`,
      });
    }
  }
};
