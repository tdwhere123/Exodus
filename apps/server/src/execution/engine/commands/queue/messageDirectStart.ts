import { pendingProviderThread } from "../../../provider/providerThread.ts";
import type {
  ModelSelection,
  OrchestrationV2ProviderThread,
  OrchestrationV2ThreadProjection,
} from "@exodus/contracts/execution";
import type { NodeId, RunId } from "@exodus/contracts/protocol/identity";
import type * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { prepareRootRunScope } from "../../../../workspace/source-control/git/checkpoint/CheckpointScopes.ts";
import {
  mapDispatchError,
  OrchestratorProviderAdapterError,
} from "../../../kernel/commandErrors.ts";
import type { MessageDispatchCommand } from "../dispatch/messageDispatchPlanning.ts";
import type { makeMessageHandoffStart } from "../dispatch/messageHandoffStart.ts";

export const makeMessageDirectStart = (
  dependencies: Pick<
    Parameters<typeof makeMessageHandoffStart>[0],
    "idAllocator" | "providerAdapters" | "runtimePolicy"
  > & {
    readonly prepareRootRunScope?: (
      input: Parameters<typeof prepareRootRunScope>[1],
    ) => ReturnType<typeof prepareRootRunScope>;
  },
) => {
  const {
    idAllocator,
    providerAdapters,
    runtimePolicy,
    prepareRootRunScope: allocateScope = (input) => prepareRootRunScope(idAllocator, input),
  } = dependencies;
  // Direct and handoff starts publish in the same dispatch transaction and span.
  return Effect.fnUntraced(function* ({
    command,
    projection,
    modelSelection,
    now,
    ordinal,
    runId,
    rootNodeId,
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
    readonly rootNodeId: NodeId;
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
        idAllocator.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId: command.threadId,
        }),
      ));
    const providerThread =
      reusableProviderThread === undefined
        ? pendingProviderThread(idAllocator, {
            driver: adapter.driver,
            providerInstanceId: modelSelection.instanceId,
            providerSessionId,
            threadId: command.threadId,
            runId,
            ordinal,
            now,
          })
        : { ...reusableProviderThread, providerSessionId, lastRunOrdinal: ordinal, updatedAt: now };
    const providerThreadId = providerThread.id;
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
              allocateScope({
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
      checkpointScope,
      driver: adapter.driver,
    };
  });
};
