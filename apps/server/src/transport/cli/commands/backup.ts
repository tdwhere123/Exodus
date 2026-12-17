import { BackupError } from "@exodus/contracts/host";
import { Command, Flag } from "effect/cli";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { layerDatabaseOwnershipLock } from "../../../host/connection/service/serverOwnership.ts";
import {
  createBackup,
  defaultHomeDirectory,
  restoreBackup,
  salvageBackupDocument,
  verifyBackup,
} from "../../../platform/sqlite/backup/BackupRestore.ts";
import { projectLocationFlags, resolveCliConfig } from "../runtime/config.ts";

const isBackupError = Schema.is(BackupError);

const printExpectedBackupError = (error: BackupError) =>
  Console.error(`${error.code}: ${error.detail}`).pipe(
    Effect.andThen(
      Effect.sync(() => {
        process.exitCode = 1;
      }),
    ),
  );

// Authentication mistakes are expected CLI failures; print only the safe guidance.
const reportPassphraseError = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.catchIf(
      (error): error is E & BackupError & { readonly code: "PASSPHRASE_REJECTED" } =>
        isBackupError(error) && error.code === "PASSPHRASE_REJECTED",
      (error) => printExpectedBackupError(error),
    ),
  );

const outputFlag = Flag.String("output").pipe(
  Flag.withDescription(
    "Where to write the .exodus-backup.tar.gz archive. It must sit outside the Exodus home.",
  ),
);
const archiveFlag = Flag.String("archive").pipe(
  Flag.withDescription("The .exodus-backup.tar.gz archive to read."),
);
const includePiAgentFlag = Flag.Boolean("include-pi-agent").pipe(
  Flag.withDescription(
    "Include pi/agent/sessions and pi/agent/models.json. auth.json stays out unless secrets are encrypted.",
  ),
  Flag.withDefault(false),
);
const includeSecretsFlag = Flag.Boolean("include-secrets").pipe(
  Flag.withDescription(
    "Encrypt secrets/*.bin and pi/agent/auth.json into the archive. Requires --passphrase-stdin.",
  ),
  Flag.withDefault(false),
);
const passphraseStdinFlag = Flag.Boolean("passphrase-stdin").pipe(
  Flag.withDescription(
    "Read the archive passphrase (encrypts the full package on create) from stdin. It is not taken as a flag value.",
  ),
  Flag.withDefault(false),
);
const remapFlag = Flag.String("remap").pipe(
  Flag.withDescription(
    "Project path remaps separated by '::', each /old=/new. Example: /old/app=/new/app",
  ),
  Flag.withDefault(""),
);

const readPassphrase = Effect.tryPromise({
  try: async () => {
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
    return Buffer.concat(chunks)
      .toString("utf8")
      .replace(/\r?\n$/, "");
  },
  catch: () =>
    new BackupError({
      code: "PASSPHRASE_REJECTED",
      detail: "The passphrase could not be read from stdin.",
    }),
});

const parseRemaps = Effect.fn("BackupCli.parseRemaps")(function* (value: string) {
  if (value.trim() === "") return [];
  const remaps = [];
  for (const pair of value.split("::")) {
    const split = pair.indexOf("=");
    if (split <= 0 || split === pair.length - 1) {
      return yield* new BackupError({
        code: "RESTORE_FAILED",
        detail: "Each remap must look like /old/path=/new/path.",
      });
    }
    remaps.push({ from: pair.slice(0, split), to: pair.slice(split + 1) });
  }
  return remaps;
});

const createBackupCommand = (buildMigrationHead: number) =>
  Command.make("create", {
    ...projectLocationFlags,
    output: outputFlag,
    includePiAgent: includePiAgentFlag,
    includeSecrets: includeSecretsFlag,
    passphraseStdin: passphraseStdinFlag,
  }).pipe(
    Command.withDescription(
      "Snapshot this Exodus home, including a consistent SQLite database. secrets/*.bin and pi/agent/auth.json are excluded unless you encrypt them.",
    ),
    Command.withHandler((flags) =>
      Effect.gen(function* () {
        const config = yield* resolveCliConfig(flags);
        const passphrase = flags.passphraseStdin ? yield* readPassphrase : undefined;
        const created = yield* createBackup({
          baseDir: config.baseDir,
          outputPath: flags.output,
          homeDir: defaultHomeDirectory(),
          buildMigrationHead,
          includePiAgent: flags.includePiAgent,
          includeSecrets: flags.includeSecrets,
          encryptArchive: flags.passphraseStdin,
          purpose: "export",
          ...(passphrase === undefined ? {} : { passphrase }),
        });
        yield* Console.log(
          `Wrote ${created.archivePath} (${created.manifest.fileCount} files, migration ${created.manifest.databaseMigrationHead}).`,
        );
        if (!created.manifest.credentialsIncluded) {
          yield* Console.log(
            "Credential files were left out. Pass --include-secrets and --passphrase-stdin to encrypt them.",
          );
        }
      }).pipe(reportPassphraseError),
    ),
  );

const verifyBackupCommand = (buildMigrationHead: number) =>
  Command.make("verify", {
    archive: archiveFlag,
    passphraseStdin: passphraseStdinFlag,
  }).pipe(
    Command.withDescription(
      "Check an archive's manifest, checksums, migration compatibility, and credential passphrase.",
    ),
    Command.withHandler((flags) =>
      Effect.gen(function* () {
        const passphrase = flags.passphraseStdin ? yield* readPassphrase : undefined;
        const verified = yield* verifyBackup({
          archivePath: flags.archive,
          homeDir: defaultHomeDirectory(),
          buildMigrationHead,
          ...(passphrase === undefined ? {} : { passphrase }),
        });
        yield* Console.log(
          `Verified ${flags.archive} (${verified.manifest.fileCount} files, migration ${verified.manifest.databaseMigrationHead}).`,
        );
      }).pipe(reportPassphraseError),
    ),
  );

const restoreBackupCommand = (buildMigrationHead: number) =>
  Command.make("restore", {
    ...projectLocationFlags,
    archive: archiveFlag,
    passphraseStdin: passphraseStdinFlag,
    remap: remapFlag,
  }).pipe(
    Command.withDescription(
      "Restore an archive into this Exodus home after saving a local rollback snapshot. Refuses to run while a server owns the home.",
    ),
    Command.withHandler((flags) =>
      Effect.gen(function* () {
        const remaps = yield* parseRemaps(flags.remap).pipe(
          Effect.catch((error) => printExpectedBackupError(error).pipe(Effect.as(undefined))),
        );
        if (remaps === undefined) return;
        const config = yield* resolveCliConfig(flags);
        const passphrase = flags.passphraseStdin ? yield* readPassphrase : undefined;
        const restored = yield* restoreBackup({
          baseDir: config.baseDir,
          archivePath: flags.archive,
          homeDir: defaultHomeDirectory(),
          buildMigrationHead,
          remap: remaps,
          ...(passphrase === undefined ? {} : { passphrase }),
        }).pipe(Effect.provide(layerDatabaseOwnershipLock));
        yield* Console.log(`Restored into ${config.baseDir}.`);
        yield* Console.log(`Rollback snapshot: ${restored.rollbackArchivePath}`);
        if (restored.layoutNotice === "preserved-unmatched") {
          yield* Console.log(
            "Saved Space layouts were kept, but none was matched to this host. Exodus may open with the default layout.",
          );
        }
        for (const row of restored.missingReferences ?? [])
          yield* Console.log("Folder reference to reconnect (" + row.kind + "): " + row.targetPath);
        if (restored.missingProjectPaths.length === 0) {
          yield* Console.log("Every restored project path is present on this machine.");
          return;
        }
        yield* Console.log(
          "These project paths are missing. Restore again with --remap /old=/new:",
        );
        for (const project of restored.missingProjectPaths) {
          yield* Console.log(`  ${project.projectId} ${project.workspaceRoot}`);
        }
      }).pipe(reportPassphraseError),
    ),
  );

const recoverBackupDocument = (buildMigrationHead: number) =>
  Command.make("recover-document", {
    ...projectLocationFlags,
    archivePath: archiveFlag,
    documentId: Flag.String("document").pipe(Flag.withDefault("")),
    digest: Flag.String("digest").pipe(Flag.withDefault("")),
    passphraseStdin: passphraseStdinFlag,
  }).pipe(
    Command.withDescription(
      "List captured document revisions, or read a specific ID and SHA-256 to stdout. Never installs the archive.",
    ),
    Command.withHandler((flags) =>
      Effect.gen(function* () {
        const config = yield* resolveCliConfig(flags);
        const passphrase = flags.passphraseStdin ? yield* readPassphrase : undefined;
        const result = yield* salvageBackupDocument({
          archivePath: flags.archivePath,
          homeDir: defaultHomeDirectory(),
          buildMigrationHead,
          protectedBaseDir: config.baseDir,
          ...(passphrase === undefined ? {} : { passphrase }),
          revision: { documentId: flags.documentId, digest: flags.digest },
        });
        const { contents } = result;
        if (contents === null) yield* Console.log(result.versions);
        else yield* Effect.sync(() => process.stdout.write(contents));
      }).pipe(Effect.catchIf(isBackupError, printExpectedBackupError)),
    ),
  );

export const makeBackupCommand = (buildMigrationHead: number) =>
  Command.make("backup").pipe(
    Command.withDescription("Create, verify, or restore a consistent Exodus backup."),
    Command.withSubcommands([
      createBackupCommand(buildMigrationHead),
      verifyBackupCommand(buildMigrationHead),
      restoreBackupCommand(buildMigrationHead),
      recoverBackupDocument(buildMigrationHead),
    ]),
  );
