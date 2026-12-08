import * as Schema from "effect/Schema";

export const BACKUP_FORMAT_VERSION = 1;

export const BACKUP_ERROR_CODES = [
  "PROTECTED_PATH",
  "ARCHIVE_INVALID",
  "CHECKSUM_MISMATCH",
  "PASSPHRASE_REJECTED",
  "MIGRATION_INCOMPATIBLE",
  "SERVER_RUNNING",
  "CONFIRMATION_REQUIRED",
  "RESTORE_FAILED",
] as const;

export class BackupError extends Schema.TaggedError<BackupError>()("BackupError", {
  code: Schema.Literals(BACKUP_ERROR_CODES),
  detail: Schema.String,
}) {}

export const BackupExclusion = Schema.Struct({
  pattern: Schema.String,
  reason: Schema.String,
});
export type BackupExclusion = typeof BackupExclusion.Type;

export const BackupManifestSummary = Schema.Struct({
  createdAt: Schema.optionalKey(Schema.String),
  formatVersion: Schema.Number,
  databaseMigrationHead: Schema.Number,
  fileCount: Schema.Number,
  credentialsIncluded: Schema.Boolean,
  exclusions: Schema.Array(BackupExclusion),
});
export type BackupManifestSummary = typeof BackupManifestSummary.Type;

export const BackupCreateRequest = Schema.Struct({
  confirmed: Schema.Literal(true),
  outputPath: Schema.String,
  includePiAgent: Schema.optionalKey(Schema.Boolean),
  includeSecrets: Schema.optionalKey(Schema.Boolean),
  passphrase: Schema.optionalKey(Schema.String),
});
export type BackupCreateRequest = typeof BackupCreateRequest.Type;

export const BackupCreateResult = Schema.Struct({
  archivePath: Schema.String,
  manifest: BackupManifestSummary,
});
export type BackupCreateResult = typeof BackupCreateResult.Type;

export const BackupPathRemap = Schema.Struct({
  from: Schema.String,
  to: Schema.String,
});
export type BackupPathRemap = typeof BackupPathRemap.Type;

export const BackupVerifyRequest = Schema.Struct({
  confirmed: Schema.Literal(true),
  archivePath: Schema.String,
  passphrase: Schema.optionalKey(Schema.String),
  restorePreview: Schema.optionalKey(
    Schema.Struct({ remap: Schema.Array(BackupPathRemap).check(Schema.isMaxLength(500)) }),
  ),
});
export type BackupVerifyRequest = typeof BackupVerifyRequest.Type;

export const BackupVerifyResult = Schema.Struct({
  valid: Schema.Literal(true),
  manifest: BackupManifestSummary,
  restorePreview: Schema.optionalKey(
    Schema.Struct({
      databasePresent: Schema.Boolean,
      truncated: Schema.Boolean,
      projects: Schema.Array(
        Schema.Struct({
          projectId: Schema.String,
          originalPath: Schema.String,
          targetPath: Schema.String,
          status: Schema.Literals(["present", "missing", "unavailable", "conflict"]),
        }),
      ),
    }),
  ),
});
export type BackupVerifyResult = typeof BackupVerifyResult.Type;

export const MissingProjectPath = Schema.Struct({
  projectId: Schema.String,
  workspaceRoot: Schema.String,
});
export type MissingProjectPath = typeof MissingProjectPath.Type;

export const BackupRestoreRequest = Schema.Struct({
  confirmed: Schema.Literal(true),
  archivePath: Schema.String,
  passphrase: Schema.optionalKey(Schema.String),
  remap: Schema.optionalKey(Schema.Array(BackupPathRemap)),
});
export type BackupRestoreRequest = typeof BackupRestoreRequest.Type;

export const BackupRestoreResult = Schema.Struct({
  restored: Schema.Literal(true),
  rollbackArchivePath: Schema.String,
  missingProjectPaths: Schema.Array(MissingProjectPath),
  appliedRemaps: Schema.Array(BackupPathRemap),
});
export type BackupRestoreResult = typeof BackupRestoreResult.Type;
