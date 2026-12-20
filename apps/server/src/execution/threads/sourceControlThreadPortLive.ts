import { CommandId } from "@exodus/contracts/protocol/identity";
import { randomUuidV4 } from "@exodus/provider-core/server/randomUuid";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import {
  SourceControlDomainEventPort,
  SourceControlThreadPort,
  WorktreeBranchPort,
} from "../../workspace/source-control/thread/SourceControlThreadPort.ts";
import { ThreadLinkWrites } from "../commands/thread/threadLinks.ts";
import { InternalCommandWrites } from "../kernel/writeAuthority.ts";
import { mapProjectionError } from "../kernel/commandErrors.ts";
import { EventSinkV2, liveDomainEvents } from "../commit/EventSink.ts";
import { ProjectionStoreV2 } from "../projection/ProjectionStore.ts";
import { awaitStartupRecovery } from "../recovery/startupBarriers.ts";

export const sourceControlThreadPortLayer = Layer.effect(
  SourceControlThreadPort,
  Effect.gen(function* () {
    const writeThreadLink = yield* ThreadLinkWrites;
    const projections = yield* ProjectionStoreV2;
    return SourceControlThreadPort.of({
      writeThreadLink,
      getThreadShell: Effect.fn("SourceControlThreadPort.getThreadShell")((threadId, options) =>
        projections.getThreadShell(threadId, options).pipe(mapProjectionError(threadId)),
      ),
      getCheckpointContext: projections.getCheckpointContext,
      getPullRequestSnapshot: projections.getPullRequestSnapshot,
      getThreadsWithPullRequests: projections.getThreadsWithPullRequests,
    });
  }),
);

const sourceControlDomainEventPortLayer = Layer.effect(
  SourceControlDomainEventPort,
  Effect.gen(function* () {
    const eventSink = yield* EventSinkV2;
    return SourceControlDomainEventPort.of({
      liveDomainEvents: liveDomainEvents(eventSink).pipe(Stream.orDie),
      awaitReady: awaitStartupRecovery,
    });
  }),
);

export const pullRequestPorts = Layer.merge(
  sourceControlThreadPortLayer,
  sourceControlDomainEventPortLayer,
);

export const worktreeBranchPortLayer = Layer.effect(
  WorktreeBranchPort,
  Effect.gen(function* () {
    const projections = yield* ProjectionStoreV2;
    const write = yield* InternalCommandWrites;
    return WorktreeBranchPort.of({
      bindings: projections.getThreadWorktreePaths({ includeArchived: true }),
      updateBranch: Effect.fn("WorktreeBranchPort.updateBranch")(function* (binding, branch) {
        yield* write({
          type: "thread.metadata.update",
          commandId: CommandId.make(yield* randomUuidV4),
          threadId: binding.threadId,
          branch,
          expectedBranch: binding.branch,
          expectedWorktreePath: binding.worktreePath,
        }).pipe(
          Effect.catchTags({
            OrchestratorDispatchError: (cause) =>
              Effect.logWarning("Worktree branch update was rejected", {
                threadId: binding.threadId,
                cause,
              }),
          }),
        );
      }),
    });
  }),
);
