import type {
  ModelSelection,
  OrchestrationV2ProviderThread,
  OrchestrationV2ThreadProjection,
} from "@exodus/contracts/execution";
import type { RunId } from "@exodus/contracts/protocol/identity";
import type * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { prepareRootRunScope } from "../../../../workspace/source-control/git/checkpoint/CheckpointScopes.ts";
import { mapDispatchError, OrchestratorProviderAdapterError } from "../router/errors.ts";
import type { MessageDispatchCommand } from "../dispatch/messageDispatchPlanning.ts";
import type { makeMessageHandoffStart } from "../dispatch/messageHandoffStart.ts";

function buildProviderThreadRecord(input: {
  readonly reusableProviderThread: OrchestrationV2ProviderThread | undefined;
  readonly providerThreadId: OrchestrationV2ProviderThread["id"];
  readonly driver: OrchestrationV2ProviderThread["driver"];
  readonly providerInstanceId: ModelSelection["instanceId"];
  readonly providerSessionId: OrchestrationV2ProviderThread["providerSessionId"];
  readonly threadId: OrchestrationV2ThreadProjection["thread"]["id"];
  readonly ordinal: number;
  readonly now: DateTime.Utc;
}): OrchestrationV2ProviderThread {
  return input.reusableProviderThread === undefined
    ? {
        id: input.providerThreadId,
        driver: input.driver,
        providerInstanceId: input.providerInstanceId,
        providerSessionId: input.providerSessionId,
        appThreadId: input.threadId,
        ownerNodeId: null,
        nativeThreadRef: null,
        nativeConversationHeadRef: null,
        status: "not_loaded",
        firstRunOrdinal: input.ordinal,
        lastRunOrdinal: input.ordinal,
        handoffIds: [],
        forkedFrom: null,
        createdAt: input.now,
        updatedAt: input.now,
      }
    : {
        ...input.reusableProviderThread,
        providerSessionId: input.providerSessionId,
        lastRunOrdinal: input.ordinal,
        updatedAt: input.now,
      };
}

export const makeMessageDirectStart = (
  dependencies: Pick<
    Parameters<typeof makeMessageHandoffStart>[0],
    "idAllocator" | "providerAdapters" | "providerSessionIdFor" | "runtimePolicy"
  > & {
    readonly prepareRootRunScope?: (
      input: Parameters<typeof prepareRootRunScope>[1],
    ) => ReturnType<typeof prepareRootRunScope>;
  },
) => {
  const {
    idAllocator,
    providerAdapters,
    providerSessionIdFor,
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
    const providerThread = buildProviderThreadRecord({
      reusableProviderThread,
      providerThreadId,
      driver: adapter.driver,
      providerInstanceId: modelSelection.instanceId,
      providerSessionId,
      threadId: command.threadId,
      ordinal,
      now,
    });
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
      attemptId,
      rootNodeId,
      checkpointScope,
      driver: adapter.driver,
    };
  });
};
