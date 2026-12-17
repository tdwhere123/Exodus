import { BackupError, type BackupManageRequest } from "@exodus/contracts/host";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { defaultHomeDirectory, restoreBackup, verifyBackup } from "./BackupRestore.ts";

type Request = Extract<BackupManageRequest, { action: "restore" }>;
export const OfflineRestore = Context.Reference<Effect.Success<
  ReturnType<typeof makeOfflineRestore>
> | null>("exodus/OfflineRestore", { defaultValue: () => null });

// The supervising CLI owns this closure beyond the server scope. No request or passphrase on disk.
export const makeOfflineRestore = Effect.fn("OfflineRestore.open")(function* (baseDir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const status = path.join(baseDir, "runtime", "restore-result");
  const homeDir = defaultHomeDirectory();
  let pending: { input: Request; buildMigrationHead: number } | undefined;
  const queue = Effect.fn("OfflineRestore.queue")(function* (
    input: Request,
    buildMigrationHead: number,
  ) {
    const preview = yield* verifyBackup({
      ...input.request,
      homeDir,
      protectedBaseDir: baseDir,
      buildMigrationHead,
      restorePreview: { remap: input.request.remap ?? [] },
    });
    if (
      !preview.digest ||
      preview.digest !== input.digest ||
      preview.restorePreview?.projects.some((p) => p.status === "conflict") ||
      pending
    )
      return yield* new BackupError({
        code: "ARCHIVE_INVALID",
        detail: "Check the archive and mappings before restarting.",
      });
    pending = { input, buildMigrationHead };
  });
  const finish = Effect.suspend(() => {
    if (!pending) return Effect.void;
    const { input, buildMigrationHead } = pending;
    pending = undefined;
    return restoreBackup({
      ...input.request,
      baseDir,
      homeDir,
      buildMigrationHead,
      expectedDigest: input.digest,
    }).pipe(
      Effect.match({
        onFailure: (error) => "Failed · " + error.code,
        onSuccess: (result) => "Restored · " + result.rollbackArchivePath,
      }),
      Effect.flatMap((result) =>
        fs
          .makeDirectory(path.dirname(status), { recursive: true })
          .pipe(Effect.andThen(fs.writeFileString(status, result, { mode: 0o600 }))),
      ),
      Effect.catchCause((cause) => Effect.logError("Restore outcome could not be recorded", cause)),
    );
  });
  return { queue, finish, last: fs.readFileString(status).pipe(Effect.orElseSucceed(() => null)) };
});
