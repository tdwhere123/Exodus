import type {
  ModelSelection,
  OrchestrationV2ProviderThread,
  OrchestrationV2ThreadProjection,
} from "@exodus/contracts/execution";
import type { RunId } from "@exodus/contracts/protocol/identity";
import type * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type { CheckpointServiceV2 } from "../../checkpoints/CheckpointService.ts";
import {
  mapDispatchError,
  OrchestratorProviderAdapterError,
} from "../router/errors.ts";
import type { MessageDispatchCommand } from "../dispatch/messageDispatchPlanning.ts";
import type { makeMessageHandoffStart } from "../dispatch/messageHandoffStart.ts";

export const makeMessageDirectStart = (
  dependencies: Pick<
    Parameters<typeof makeMessageHandoffStart>[0],
    "idAllocator" | "providerAdapters" | "providerSessionIdFor" | "runtimePolicy"
  > & {
    readonly checkpointService: Pick<CheckpointServiceV2["Service"], "prepareRootRunScope">;
  },
) => {
  const { idAllocator, providerAdapters, providerSessionIdFor, runtimePolicy, checkpointService } =
    dependencies;
  // Direct and handoff starts publish in the same dispatch transaction and span.
  return Effect.fnUntraced(function* ({
    command,
    projection,
    modelSelection,
    now,
    ordinal,
    runId,
    freshContext,
    activeProviderThread,
    deferred,
  }: {
    readonly command: MessageDispatchCommand;
    readonly projection: OrchestrationV2ThreadProjection;
    readonly modelSelection: ModelSelection;
    readonly now: DateTime.Utc;
    readonly ordinal: number;
    readonly runId: RunId;
    readonly freshContext: boolean;
    readonly activeProviderThread: OrchestrationV2ProviderThread | undefined;
    readonly deferred: boolean;
  }) {
    const reusableProviderThread = freshContext ? undefined : activeProviderThread;
    const adapter = yield* providerAdapters.get(modelSelection.instanceId).pipe(
      Effect.mapError(
        (cause) =>
          new OrchestratorProviderAdapterError({
            commandId: command.commandId,
            providerInstanceId: modelSelection.instanceId,
            cause,
          }),
      ),
    );
    const providerSessionId =
      reusableProviderThread?.providerSessionId ??
      (yield* mapDispatchError(command)(
        providerSessionIdFor({
          adapter,
          providerInstanceId: modelSelection.instanceId,
          threadId: command.threadId,
        }),
      ));
    const providerThreadId =
      reusableProviderThread?.id ??
      idAllocator.derive.providerThread({
        driver: adapter.driver,
        nativeThreadId: `pending:${runId}`,
      });
    const providerThread: OrchestrationV2ProviderThread =
      reusableProviderThread === undefined
        ? {
            id: providerThreadId,
            driver: adapter.driver,
            providerInstanceId: modelSelection.instanceId,
            providerSessionId,
            appThreadId: command.threadId,
            ownerNodeId: null,
            nativeThreadRef: null,
            nativeConversationHeadRef: null,
            status: "not_loaded",
            firstRunOrdinal: ordinal,
            lastRunOrdinal: ordinal,
            handoffIds: [],
            forkedFrom: null,
            createdAt: now,
            updatedAt: now,
          }
        : {
            ...reusableProviderThread,
            providerSessionId,
            lastRunOrdinal: ordinal,
            updatedAt: now,
          };
    const attemptId = idAllocator.derive.runAttempt({ runId, attemptOrdinal: 1 });
    const rootNodeId = idAllocator.derive.rootNode({ runId });
    const checkpointScope = deferred
      ? null
      : yield* runtimePolicy
          .resolve({
            thread: projection.thread,
            modelSelection,
          })
          .pipe(
            mapDispatchError(command),
            Effect.flatMap((resolvedRuntimePolicy) =>
              checkpointService.prepareRootRunScope({
                threadId: command.threadId,
                runId,
                rootNodeId,
                providerThreadId,
                cwd: resolvedRuntimePolicy.cwd ?? projection.thread.worktreePath ?? process.cwd(),
                createdAt: now,
              }),
            ),
            mapDispatchError(command),
          );

    return {
      providerThread,
      providerSessionId,
      attemptId,
      rootNodeId,
      checkpointScope,
      driver: adapter.driver,
    };
  });
};
