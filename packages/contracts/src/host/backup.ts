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
}) {
  override get message(): string {
    return `${this.code}: ${this.detail}`;
  }
}

export const BackupExclusion = Schema.Struct({
  pattern: Schema.String,
  reason: Schema.String,
});
export type BackupExclusion = typeof BackupExclusion.Type;

export const BackupManifestSummary = Schema.Struct({
  encrypted: Schema.optionalKey(Schema.Boolean),
  createdAt: Schema.optionalKey(Schema.String),
  formatVersion: Schema.Number,
  databaseMigrationHead: Schema.Number,
  fileCount: Schema.Number,
  credentialsIncluded: Schema.Boolean,
  exclusions: Schema.Array(BackupExclusion),
});
export type BackupManifestSummary = typeof BackupManifestSummary.Type;

export const BackupCreateRequest = Schema.Struct({
  encryptArchive: Schema.optionalKey(Schema.Boolean),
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

const BackupWorkspaceReference = Schema.Struct({
  kind: Schema.Literals(["tracked-folder", "task-anchor", "repository", "worktree"]),
  originalPath: Schema.String,
  targetPath: Schema.String,
});

export const BackupVerifyResult = Schema.Struct({
  digest: Schema.optionalKey(Schema.String),
  valid: Schema.Literal(true),
  manifest: BackupManifestSummary,
  restorePreview: Schema.optionalKey(
    Schema.Struct({
      databasePresent: Schema.Boolean,
      truncated: Schema.Boolean,
      missingReferences: Schema.optionalKey(Schema.Array(BackupWorkspaceReference)),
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
  missingReferences: Schema.optionalKey(Schema.Array(BackupWorkspaceReference)),
  appliedRemaps: Schema.Array(BackupPathRemap),
});
export type BackupRestoreResult = typeof BackupRestoreResult.Type;

const schedule = Schema.Struct({
  folder: Schema.String,
  days: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 365 })),
  keep: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 })),
});
export const BackupManageRequest = Schema.Union([
  Schema.Struct({
    confirmed: Schema.Literal(true),
    action: Schema.Literal("restore"),
    request: BackupRestoreRequest,
    digest: Schema.String,
  }),
  Schema.Struct({ confirmed: Schema.Literal(true), action: Schema.Literal("inspect") }),
  Schema.Struct({ confirmed: Schema.Literal(true), action: Schema.Literal("clearCache") }),
  Schema.Struct({
    confirmed: Schema.Literal(true),
    action: Schema.Literal("schedule"),
    schedule: Schema.NullOr(schedule),
  }),
  Schema.Struct({
    confirmed: Schema.Literal(true),
    action: Schema.Literal("delete"),
    id: Schema.String,
  }),
]);
export type BackupManageRequest = typeof BackupManageRequest.Type;
const usage = Schema.Struct({ bytes: Schema.Number, eligible: Schema.Number });
export const BackupManageResult = Schema.Struct({
  canRestore: Schema.Boolean,
  lastRestore: Schema.NullOr(Schema.String),
  schedule: Schema.NullOr(schedule),
  history: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      archivePath: Schema.String,
      createdAt: Schema.String,
      bytes: Schema.Number,
      automatic: Schema.Boolean,
      encrypted: Schema.Boolean,
      digest: Schema.String,
    }),
  ),
  cache: Schema.NullOr(usage),
  logs: Schema.NullOr(usage),
  attachments: Schema.NullOr(usage),
  workflows: Schema.NullOr(usage),
  documents: Schema.NullOr(usage),
  persona: Schema.NullOr(usage),
});
export type BackupManageResult = typeof BackupManageResult.Type;
