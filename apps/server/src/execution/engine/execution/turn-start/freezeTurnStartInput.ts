import type { OrchestrationV2Run } from "@exodus/contracts/execution";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { readExecutionSnapshot } from "../../../binding/executionSnapshots.ts";
import { executionDispatchSelection } from "../../../binding/executionStart.ts";
import * as ThreadForkService from "../../continuity/ThreadForkService.ts";
import { isScheduledFreshRun } from "../../policy/messages/contextBoundary.ts";
import { unsentManualContinuationSource } from "@exodus/shared/orchestrationV2ManualContinuation";
import { pendingTurnHandoffs } from "../turnHandoffContext.ts";
import { ProviderTurnStartError } from "./turnStartTypes.ts";
import type { captureTurnStartDependencies } from "./turnStartDependencies.ts";
import type { TurnStartInput } from "./turnStartTypes.ts";

export const freezeTurnStartInput = Effect.fnUntraced(function* ({
  eventSink,
  sql,
  idAllocator,
  projectionStore,
  input,
  captureStartingRun,
}: Pick<
  Effect.Success<ReturnType<typeof captureTurnStartDependencies>>,
  "eventSink" | "sql" | "idAllocator" | "projectionStore"
> & {
  readonly input: TurnStartInput;
  readonly captureStartingRun: (run: OrchestrationV2Run) => void;
}) {
  const { runId } = input;
  const projection = yield* projectionStore.getTurnStartContext(input.threadId, runId);
  const persistedRun = projection.runs.find((candidate) => candidate.id === runId);
  if (persistedRun === undefined) {
    return yield* new ProviderTurnStartError({ runId, cause: `Run ${runId} was not found.` });
  }
  const snapshot =
    sql === undefined
      ? undefined
      : yield* readExecutionSnapshot({ runId }).pipe(
          Effect.provideService(SqlClient.SqlClient, sql),
        );
  const run =
    snapshot === undefined
      ? persistedRun
      : {
          ...persistedRun,
          modelSelection: executionDispatchSelection(snapshot.modelSelection),
        };
  if (run.status !== "starting") {
    return;
  }
  captureStartingRun(run);
  const rootNode = projection.nodes.find((candidate) => candidate.id === run.rootNodeId);
  const attempt = projection.attempts.find((candidate) => candidate.id === run.activeAttemptId);
  const providerThread = projection.providerThreads.find(
    (candidate) => candidate.id === run.providerThreadId,
  );
  const providerSessionId = providerThread?.providerSessionId;
  const message = projection.messages.find((candidate) => candidate.id === run.userMessageId);
  const checkpointScope = projection.checkpointScopes.find(
    (candidate) => candidate.id === rootNode?.checkpointScopeId,
  );
  const { handoffs, sideChatHandoff, carriedSideChatHandoffs } = pendingTurnHandoffs(
    projection,
    run,
  );
  const incomingFork = projection.contextTransfers.find(
    (transfer) => transfer.type === "fork" && transfer.targetThreadId === input.threadId,
  );
  const nativeForkTransfer = ThreadForkService.pendingNativeForkForRun(incomingFork, run.id);
  if (
    rootNode === undefined ||
    attempt === undefined ||
    providerThread === undefined ||
    providerSessionId == null ||
    message === undefined ||
    checkpointScope === undefined
  ) {
    return yield* new ProviderTurnStartError({
      runId,
      cause: `Run ${runId} is missing its execution projection state.`,
    });
  }
  if (
    carriedSideChatHandoffs.length > 0 &&
    run.freshContext === true &&
    !isScheduledFreshRun(run, projection.turnItems)
  ) {
    const updatedAt = yield* DateTime.now;
    const retired = yield* eventSink.writeIfRunCurrent({
      threadId: run.threadId,
      runId,
      activeAttemptId: attempt.id,
      expectedStatus: "starting",
      events: yield* Effect.forEach(carriedSideChatHandoffs, (handoff) =>
        Effect.map(idAllocator.allocate.event({ threadId: projection.thread.id }), (id) => ({
          id,
          type: "context-handoff.updated" as const,
          threadId: projection.thread.id,
          runId: run.id,
          providerInstanceId: run.providerInstanceId,
          occurredAt: updatedAt,
          payload: { ...handoff, status: "superseded" as const, updatedAt },
        })),
      ),
    });
    if (!retired.committed) return;
  }
  const manualResume =
    run.manualContinuationOfRunId !== undefined && attempt.reason !== "steering_restart";
  const resumeSource = manualResume ? unsentManualContinuationSource(run, projection) : undefined;
  const unsentResumeMessage =
    resumeSource !== undefined
      ? projection.messages.find((source) => source.id === resumeSource.userMessageId)
      : undefined;
  const providerMessage = unsentResumeMessage ?? message;
  return {
    runId,
    projection,
    snapshot,
    run,
    rootNode,
    attempt,
    providerThread,
    providerSessionId,
    message,
    checkpointScope,
    handoffs,
    sideChatHandoff,
    incomingFork,
    nativeForkTransfer,
    manualResume,
    unsentResumeMessage,
    providerMessage,
  };
});
