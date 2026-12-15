import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2ExecutionNode,
  OrchestrationV2ProviderThread,
  OrchestrationV2Run,
  OrchestrationV2RunAttempt,
} from "@exodus/contracts/execution";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { recordProviderExecutionAdoption } from "../../../binding/executionAdoption.ts";
import { ProviderResumeUnsupportedError } from "../../policy/runtime/providerRuntimeErrors.ts";
import type { captureTurnStartDependencies } from "./turnStartDependencies.ts";
import type { freezeTurnStartInput } from "./freezeTurnStartInput.ts";
import type { makeTurnStartSettlement } from "./turnStartSettlement.ts";
import type { prepareTurnStartPermit } from "./turnStartPermit.ts";
import type { prepareTurnStartContext } from "./prepareTurnStartContext.ts";

function startAttempt(
  attempt: OrchestrationV2RunAttempt,
  thread: OrchestrationV2ProviderThread,
  startedAt: DateTime.Utc,
): OrchestrationV2RunAttempt {
  const nativeThreadId = thread.nativeThreadRef?.nativeId;
  return {
    ...attempt,
    ...(nativeThreadId == null ? {} : { nativeThreadId }),
    status: "running",
    startedAt,
  };
}

export const commitTurnStart = Effect.fnUntraced(function* ({
  eventSink,
  settleNativeFork,
  sql,
  idAllocator,
  runId,
  projection,
  snapshot,
  run,
  rootNode,
  attempt,
  providerThread,
  sideChatHandoff,
  nativeForkTransfer,
  manualResume,
  unsentResumeMessage,
  settleStartFailure,
  providerSessionId,
  frozenStart,
  resolvedRuntimePolicy,
  skills,
  session,
  effectiveHandoffs,
  noteContinuation,
  restartNote,
  handoffContextForThread,
  prepareRetryHandoff,
  resumedRetryHandoff,
  resumedHandoffContext,
  portableForkFallback,
  recoveryTurnItem,
  loadedProviderThread,
}: Pick<
  Effect.Success<ReturnType<typeof captureTurnStartDependencies>>,
  "eventSink" | "settleNativeFork" | "sql" | "idAllocator"
> &
  Pick<
    NonNullable<Effect.Success<ReturnType<typeof freezeTurnStartInput>>>,
    | "runId"
    | "projection"
    | "snapshot"
    | "run"
    | "rootNode"
    | "attempt"
    | "providerThread"
    | "sideChatHandoff"
    | "nativeForkTransfer"
    | "manualResume"
    | "unsentResumeMessage"
  > &
  Pick<ReturnType<typeof makeTurnStartSettlement>, "settleStartFailure"> &
  Pick<
    NonNullable<Effect.Success<ReturnType<typeof prepareTurnStartPermit>>>,
    "providerSessionId" | "frozenStart" | "resolvedRuntimePolicy" | "skills" | "session"
  > &
  Pick<
    NonNullable<Effect.Success<ReturnType<typeof prepareTurnStartContext>>>,
    | "effectiveHandoffs"
    | "noteContinuation"
    | "restartNote"
    | "handoffContextForThread"
    | "prepareRetryHandoff"
    | "resumedRetryHandoff"
    | "resumedHandoffContext"
    | "portableForkFallback"
    | "recoveryTurnItem"
    | "loadedProviderThread"
  >) {
  const now = yield* DateTime.now;
  const handoffContext = resumedHandoffContext ?? handoffContextForThread(loadedProviderThread);
  const {
    sameNativeThread,
    handoffUsage,
    deliveredItemIds,
    acceptedAttempts,
    nativeInputRunIds,
    legacyInputRunIds,
    budget,
  } = handoffContext;
  const retryHandoff = resumedRetryHandoff ?? (yield* prepareRetryHandoff(handoffContext));
  const carriesPendingContext =
    effectiveHandoffs.length > 0 ||
    retryHandoff.handoffs.length > 0 ||
    retryHandoff.attachments.length > 0 ||
    sideChatHandoff !== undefined ||
    restartNote !== "" ||
    noteContinuation;
  // Pending context turns the resume into a prompted turn, which needs no native resume.
  if (
    manualResume &&
    unsentResumeMessage === undefined &&
    session.resumeTurn === undefined &&
    !carriesPendingContext
  ) {
    yield* settleStartFailure({
      signal: "resume-unsupported",
      title: "Native resume is unavailable",
      error: new ProviderResumeUnsupportedError({
        driver: session.driver,
        providerThreadId: providerThread.id,
      }),
    });
    return;
  }
  let executionLocation: OrchestrationV2Run["executionLocation"];
  if (sql !== undefined && snapshot !== undefined && frozenStart?._tag === "Success") {
    const observation = yield* recordProviderExecutionAdoption({
      runId,
      session,
      skills,
      hostToolPolicyRevision: snapshot.toolPolicyRevision,
      workspaceIdentity: frozenStart.success.workspaceIdentity,
      multiRootDegraded: resolvedRuntimePolicy.workspaceResolution?.multiRootDegraded ?? null,
    }).pipe(Effect.provideService(SqlClient.SqlClient, sql));
    if (!observation.adopted) {
      yield* settleStartFailure({
        signal: "execution-adoption",
        title: "Pi did not adopt the frozen execution",
        error: new Error("Pi's reported execution does not match the frozen configuration."),
      });
      return;
    }
    if (snapshot.projectId !== null) executionLocation = observation.executionLocation;
  }
  const runningProviderThread: OrchestrationV2ProviderThread = {
    ...loadedProviderThread,
    contextUsage: handoffUsage,
    id: providerThread.id,
    driver: session.driver,
    providerInstanceId: run.providerInstanceId,
    providerSessionId,
    appThreadId: projection.thread.id,
    ownerNodeId: providerThread.ownerNodeId,
    firstRunOrdinal: providerThread.firstRunOrdinal ?? run.ordinal,
    lastRunOrdinal: run.ordinal,
    handoffIds:
      portableForkFallback === undefined
        ? providerThread.handoffIds
        : [...providerThread.handoffIds, portableForkFallback.id],
    forkedFrom: portableForkFallback === undefined ? providerThread.forkedFrom : null,
    status: "active",
    createdAt: providerThread.createdAt,
    updatedAt: now,
  };
  const runningRun: OrchestrationV2Run = {
    ...run,
    ...(executionLocation ? { executionLocation } : {}),
    status: "running",
    startedAt: run.startedAt ?? now,
  };
  const runningAttempt = startAttempt(attempt, runningProviderThread, now);
  const runningRootNode: OrchestrationV2ExecutionNode = {
    ...rootNode,
    status: "running",
    startedAt: now,
  };
  const events: Array<OrchestrationV2DomainEvent> = [
    {
      id: yield* idAllocator.allocate.event({
        threadId: projection.thread.id,
        providerSessionId,
      }),
      type: "provider-session.updated",
      threadId: projection.thread.id,
      driver: session.driver,
      providerInstanceId: run.providerInstanceId,
      occurredAt: now,
      payload: session.providerSession,
    },
    {
      id: yield* idAllocator.allocate.event({ threadId: projection.thread.id }),
      type: "provider-thread.updated",
      threadId: projection.thread.id,
      driver: session.driver,
      providerInstanceId: run.providerInstanceId,
      occurredAt: now,
      payload: runningProviderThread,
    },
    ...(nativeForkTransfer === undefined ||
    portableForkFallback !== undefined ||
    runningProviderThread.nativeThreadRef === null
      ? []
      : [
          {
            id: yield* idAllocator.allocate.event({ threadId: projection.thread.id }),
            type: "context-transfer.updated" as const,
            threadId: projection.thread.id,
            runId: run.id,
            driver: session.driver,
            providerInstanceId: run.providerInstanceId,
            occurredAt: now,
            payload: {
              ...nativeForkTransfer,
              targetProviderInstanceId: run.providerInstanceId,
              targetRunId: run.id,
              status: "consumed" as const,
              resolution: {
                strategy: "native_fork" as const,
                providerThreadRef: runningProviderThread.nativeThreadRef,
              },
              error: null,
              updatedAt: now,
              consumedAt: now,
            },
          },
        ]),
    // Shown only once the replacement session commits with the running transition.
    ...(recoveryTurnItem === undefined
      ? []
      : [
          {
            id: yield* idAllocator.allocate.event({ threadId: projection.thread.id }),
            type: "turn-item.updated" as const,
            threadId: projection.thread.id,
            runId: run.id,
            providerInstanceId: run.providerInstanceId,
            occurredAt: now,
            payload: recoveryTurnItem,
          },
        ]),
    {
      id: yield* idAllocator.allocate.event({ threadId: projection.thread.id }),
      type: "run.updated",
      threadId: projection.thread.id,
      runId: run.id,
      nodeId: rootNode.id,
      providerInstanceId: run.providerInstanceId,
      occurredAt: now,
      payload: runningRun,
    },
    {
      id: yield* idAllocator.allocate.event({ threadId: projection.thread.id }),
      type: "run-attempt.updated",
      threadId: projection.thread.id,
      runId: run.id,
      nodeId: rootNode.id,
      providerInstanceId: run.providerInstanceId,
      occurredAt: now,
      payload: runningAttempt,
    },
    {
      id: yield* idAllocator.allocate.event({ threadId: projection.thread.id }),
      type: "node.updated",
      threadId: projection.thread.id,
      runId: run.id,
      nodeId: rootNode.id,
      providerInstanceId: run.providerInstanceId,
      occurredAt: now,
      payload: runningRootNode,
    },
  ];
  const runningWrite = yield* eventSink
    .writeIfRunCurrent({
      threadId: projection.thread.id,
      runId: run.id,
      activeAttemptId: attempt.id,
      expectedStatus: "starting",
      events,
    })
    .pipe(settleNativeFork(run.threadId, nativeForkTransfer?.basePoint != null));
  if (!runningWrite.committed) {
    return;
  }
  return {
    sameNativeThread,
    deliveredItemIds,
    acceptedAttempts,
    nativeInputRunIds,
    legacyInputRunIds,
    budget,
    retryHandoff,
    carriesPendingContext,
    runningProviderThread,
    runningRun,
    runningAttempt,
    runningRootNode,
  };
});
