import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import {
  BindingExecution,
  makeWorkOriginNoticeWrites,
  WorkOriginNoticeWrites,
} from "../../../src/execution/kernel/BindingExecution.ts";
import { ThreadManagementService } from "../../../src/execution/engine/threads/ThreadManagementService.ts";

// Existing Work scenarios describe notices as message commands. Route their fixtures through
// the new service, and fail if production still sends a notice through thread management.
export function mockWorkThreadCommands(commands: Partial<ThreadManagementService["Service"]>) {
  const write = (command: Parameters<NonNullable<typeof commands.dispatch>>[0]) =>
    (commands.dispatch?.(command) ?? Effect.die("Unexpected work command")).pipe(
      Effect.asVoid,
      Effect.mapError((error) => ({ _tag: "BindingCommandFailed" as const, cause: error.message })),
    );
  return Layer.mergeAll(
    Layer.mock(ThreadManagementService)({
      ...commands,
      dispatch: () => Effect.die("Work writes must go through the kernel"),
    }),
    Layer.mock(BindingExecution)({
      reconcileWorkerCompletion: commands.recoverDelegatedTask ?? (() => Effect.void),
      stopExecution: write,
      delegateWorker: (command, snapshotId) =>
        (
          commands.requestDelegatedTask?.(command, snapshotId) ??
          Effect.die("Unexpected Worker delegation")
        ).pipe(Effect.asVoid),
    }),
    Layer.succeed(WorkOriginNoticeWrites, makeWorkOriginNoticeWrites(write)),
  );
}
