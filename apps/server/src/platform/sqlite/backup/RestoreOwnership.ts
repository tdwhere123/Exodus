// @effect-diagnostics nodeBuiltinImport:off -- native path to the local runtime ownership lock.
import * as NodePath from "node:path";
import { BackupError } from "@exodus/contracts/host";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { DatabaseOwnershipLock, ServerOwnsDatabaseError } from "../SqliteMigrationSupport.ts";

const isAlreadyRunning = Schema.is(ServerOwnsDatabaseError);

/** Acquire the existing database ownership lock for the caller's entire restore scope. */
export const acquireRestoreOwnership = Effect.fn("BackupRestore.acquireOwnership")(function* (
  baseDir: string,
) {
  const acquire = yield* DatabaseOwnershipLock;
  if (acquire === undefined) {
    return yield* new BackupError({
      code: "RESTORE_FAILED",
      detail: "The ownership lock is not configured, so nothing was restored.",
    });
  }
  const runtimeState = NodePath.join(NodePath.resolve(baseDir), "userdata", "server-runtime.json");
  return yield* acquire(runtimeState).pipe(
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
});
