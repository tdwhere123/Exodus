import type {
  ExecutionDomainEvent,
  ExecutionNode,
  ExecutionProviderThread,
  ExecutionRun,
  ExecutionRunAttempt,
} from "@exodus/contracts/execution";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { recordProviderExecutionAdoption } from "../../binding/executionAdoption.ts";
import { ProviderResumeUnsupportedError } from "../../policy/runtime/providerRuntimeErrors.ts";
import type { captureTurnStartDependencies } from "./turnStartDependencies.ts";
import type { freezeTurnStartInput } from "./freezeTurnStartInput.ts";
import type { makeTurnStartSettlement } from "./turnStartSettlement.ts";
import type { prepareTurnStartPermit } from "./turnStartPermit.ts";
import type { prepareTurnStartContext } from "./prepareTurnStartContext.ts";

function startAttempt(
  attempt: ExecutionRunAttempt,
  thread: ExecutionProviderThread,
  startedAt: DateTime.Utc,
): ExecutionRunAttempt {
  const nativeThreadId = thread.nativeThreadRef?.nativeId;
  return {
    ...attempt,
    ...(nativeThreadId == null ? {} : { nativeThreadId }),
    status: "running",
    startedAt,
  };
}

type CommitTurnStartParams = Pick<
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
  >;

// Shares the enclosing turn-start span without allocating a separate child span.
const verifyExecutionAdoption = Effect.fnUntraced(function* ({
  sql,
  runId,
  snapshot,
  frozenStart,
  resolvedRuntimePolicy,
  skills,
  session,
  settleStartFailure,
}: Pick<
  CommitTurnStartParams,
  | "sql"
  | "runId"
  | "snapshot"
  | "frozenStart"
  | "resolvedRuntimePolicy"
  | "skills"
  | "session"
  | "settleStartFailure"
>) {
  if (sql === undefined || snapshot === undefined || frozenStart?._tag !== "Success") {
    return { ok: true as const, executionLocation: undefined };
  }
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
    return { ok: false as const };
  }
  return {
    ok: true as const,
    executionLocation: snapshot.projectId !== null ? observation.executionLocation : undefined,
  };
});

function buildRunningProviderThread({
  loadedProviderThread,
  handoffUsage,
  providerThread,
  session,
  run,
  providerSessionId,
  projection,
  portableForkFallback,
  now,
}: Pick<
  CommitTurnStartParams,
  | "loadedProviderThread"
  | "providerThread"
  | "session"
  | "run"
  | "providerSessionId"
  | "projection"
  | "portableForkFallback"
> & {
  readonly handoffUsage: CommitTurnStartParams["loadedProviderThread"]["contextUsage"];
  readonly now: DateTime.Utc;
}): ExecutionProviderThread {
  return {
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
}

// Shares the enclosing turn-start span without allocating a separate child span.
const buildOptionalCommitTurnStartEvents = Effect.fnUntraced(function* ({
  idAllocator,
  projection,
  session,
  run,
  nativeForkTransfer,
  portableForkFallback,
  recoveryTurnItem,
  runningProviderThread,
  now,
}: Pick<
  CommitTurnStartParams,
  | "idAllocator"
  | "projection"
  | "session"
  | "run"
  | "nativeForkTransfer"
  | "portableForkFallback"
  | "recoveryTurnItem"
> & {
  readonly runningProviderThread: ExecutionProviderThread;
  readonly now: DateTime.Utc;
}): Effect.Effect<Array<ExecutionDomainEvent>> {
  const events: Array<ExecutionDomainEvent> = [];
  if (
    nativeForkTransfer !== undefined &&
    portableForkFallback === undefined &&
    runningProviderThread.nativeThreadRef !== null
  ) {
    events.push({
      id: yield* idAllocator.allocate.event({ threadId: projection.thread.id }),
      type: "context-transfer.updated",
      threadId: projection.thread.id,
      runId: run.id,
      driver: session.driver,
      providerInstanceId: run.providerInstanceId,
      occurredAt: now,
      payload: {
        ...nativeForkTransfer,
        targetProviderInstanceId: run.providerInstanceId,
        targetRunId: run.id,
        status: "consumed",
        resolution: {
          strategy: "native_fork",
          providerThreadRef: runningProviderThread.nativeThreadRef,
        },
        error: null,
        updatedAt: now,
        consumedAt: now,
      },
    });
  }
  // Shown only once the replacement session commits with the running transition.
  if (recoveryTurnItem !== undefined) {
    events.push({
      id: yield* idAllocator.allocate.event({ threadId: projection.thread.id }),
      type: "turn-item.updated",
      threadId: projection.thread.id,
      runId: run.id,
      providerInstanceId: run.providerInstanceId,
      occurredAt: now,
      payload: recoveryTurnItem,
    });
  }
  return events;
});

// Shares the enclosing turn-start span without allocating a separate child span.
const buildCommitTurnStartEvents = Effect.fnUntraced(function* (
  params: Pick<
    CommitTurnStartParams,
    | "idAllocator"
    | "projection"
    | "providerSessionId"
    | "session"
    | "run"
    | "rootNode"
    | "nativeForkTransfer"
    | "portableForkFallback"
    | "recoveryTurnItem"
  > & {
    readonly runningProviderThread: ExecutionProviderThread;
    readonly runningRun: ExecutionRun;
    readonly runningAttempt: ExecutionRunAttempt;
    readonly runningRootNode: ExecutionNode;
    readonly now: DateTime.Utc;
  },
): Effect.Effect<Array<ExecutionDomainEvent>> {
  const { idAllocator, projection, providerSessionId, session, run, rootNode, now } = params;
  const optionalEvents = yield* buildOptionalCommitTurnStartEvents(params);
  return [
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
      payload: params.runningProviderThread,
    },
    ...optionalEvents,
    {
      id: yield* idAllocator.allocate.event({ threadId: projection.thread.id }),
      type: "run.updated",
      threadId: projection.thread.id,
      runId: run.id,
      nodeId: rootNode.id,
      providerInstanceId: run.providerInstanceId,
      occurredAt: now,
      payload: params.runningRun,
    },
    {
      id: yield* idAllocator.allocate.event({ threadId: projection.thread.id }),
      type: "run-attempt.updated",
      threadId: projection.thread.id,
      runId: run.id,
      nodeId: rootNode.id,
      providerInstanceId: run.providerInstanceId,
      occurredAt: now,
      payload: params.runningAttempt,
    },
    {
      id: yield* idAllocator.allocate.event({ threadId: projection.thread.id }),
      type: "node.updated",
      threadId: projection.thread.id,
      runId: run.id,
      nodeId: rootNode.id,
      providerInstanceId: run.providerInstanceId,
      occurredAt: now,
      payload: params.runningRootNode,
    },
  ];
});

export const commitTurnStart = Effect.fnUntraced(function* (params: CommitTurnStartParams) {
  const {
    eventSink,
    settleNativeFork,
    projection,
    run,
    rootNode,
    attempt,
    providerThread,
    sideChatHandoff,
    nativeForkTransfer,
    manualResume,
    unsentResumeMessage,
    settleStartFailure,
    session,
    effectiveHandoffs,
    noteContinuation,
    restartNote,
    handoffContextForThread,
    prepareRetryHandoff,
    resumedRetryHandoff,
    resumedHandoffContext,
    loadedProviderThread,
  } = params;
  const now = yield* DateTime.now;
  const handoffContext = resumedHandoffContext ?? handoffContextForThread(loadedProviderThread);
  const { handoffUsage, deliveredItemIds, budget } = handoffContext;
  const retryHandoff = resumedRetryHandoff ?? (yield* prepareRetryHandoff(handoffContext));
  const carriesPendingContext =
    effectiveHandoffs.length > 0 ||
    retryHandoff.handoffs.length > 0 ||
    retryHandoff.attachments.length > 0 ||
    sideChatHandoff !== undefined ||
    restartNote !== "" ||
    noteContinuation;
  // Pi can only continue with an undelivered message or new context.
  if (manualResume && unsentResumeMessage === undefined && !carriesPendingContext) {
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
  const adoption = yield* verifyExecutionAdoption(params);
  if (!adoption.ok) return;
  const runningProviderThread = buildRunningProviderThread({ ...params, handoffUsage, now });
  const runningRun: ExecutionRun = {
    ...run,
    ...(adoption.executionLocation ? { executionLocation: adoption.executionLocation } : {}),
    status: "running",
    startedAt: run.startedAt ?? now,
  };
  const runningAttempt = startAttempt(attempt, runningProviderThread, now);
  const runningRootNode: ExecutionNode = {
    ...rootNode,
    status: "running",
    startedAt: now,
  };
  const events = yield* buildCommitTurnStartEvents({
    ...params,
    runningProviderThread,
    runningRun,
    runningAttempt,
    runningRootNode,
    now,
  });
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
    deliveredItemIds,
    budget,
    retryHandoff,
    carriesPendingContext,
    runningProviderThread,
    runningRun,
    runningAttempt,
    runningRootNode,
  };
});
