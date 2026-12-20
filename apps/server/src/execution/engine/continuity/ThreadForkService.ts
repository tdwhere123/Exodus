import { type ContextTransferId, ThreadId } from "@exodus/contracts/protocol/identity";
import {
  type OrchestrationV2Actor,
  PI_DRIVER_KIND,
  type OrchestrationV2AppThread,
  type OrchestrationV2ContextSourcePoint,
  type OrchestrationV2ContextTransfer,
  type OrchestrationV2CreationSource,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2ProviderTurnTokenUsage,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadProjection,
  latestProviderTurnForAttempt,
  type OrchestrationV2ExecutionNode,
  type OrchestrationV2TurnItem,
  type OrchestrationV2ProviderTurn,
} from "@exodus/contracts/execution";
import type { ProviderAdapterV2SessionRuntime } from "../policy/runtime/providerRuntimeTypes.ts";
import type { ProviderRuntimePolicy } from "../../provider/providerRuntimePolicy.ts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import {
  canForkBusySourceNatively,
  forkBindingMismatch,
  readForkBindings,
  StrictNativeForkUnavailableError,
} from "../policy/CommandPolicy.ts";
import { isActiveRun } from "../../kernel/queue/queueOrder.ts";
import { StrictForkCutProvider } from "./StrictForkCutProvider.ts";
import type { ProjectionStoreV2 } from "../projection/ProjectionStore.ts";
import {
  type ContextHandoffServiceV2,
  readForkHistoryItems,
  visibleDeltaRunOrdinals,
} from "./ContextHandoffService.ts";

export interface ThreadForkPlanV2 {
  readonly targetThread: OrchestrationV2AppThread;
  readonly transfer: OrchestrationV2ContextTransfer;
}

export class ThreadForkPlanError extends Schema.TaggedError<ThreadForkPlanError>()(
  "ThreadForkPlanError",
  {
    sourceThreadId: ThreadId,
    targetThreadId: ThreadId,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

/** waiting means provider-finished with checkpoint capture pending. */
function isForkableSourceRunStatus(status: OrchestrationV2Run["status"]): boolean {
  return (
    status === "completed" ||
    status === "waiting" ||
    status === "failed" ||
    status === "interrupted" ||
    status === "cancelled"
  );
}

function forkableSourceRunStatusError(run: Pick<OrchestrationV2Run, "id" | "status">): string {
  return `Fork source run ${run.id} is ${run.status}; in-progress and rolled-back runs cannot be forked.`;
}

export interface ThreadForkServiceV2Shape {
  readonly plan: (input: {
    readonly sourceProjection: Pick<OrchestrationV2ThreadProjection, "thread">;
    /** Null only for a side chat whose parent has no stable run yet. */
    readonly sourceRun: OrchestrationV2Run | null;
    readonly sourcePointType?: "latest_stable" | "run" | "checkpoint";
    readonly sourceProviderThread: OrchestrationV2ProviderThread | undefined;
    readonly sourceProviderTurn?: OrchestrationV2ProviderTurn | undefined;
    readonly sourceProviderTurns?: ReadonlyArray<OrchestrationV2ProviderTurn>;
    readonly sourceTokenUsage?: OrchestrationV2ProviderTurnTokenUsage | undefined;
    readonly canonicalSourcePoint: OrchestrationV2ContextSourcePoint;
    readonly transferId: ContextTransferId;
    readonly targetThreadId: ThreadId;
    readonly title?: string;
    readonly sideChat?: boolean;
    readonly strictNativeFork?: boolean;
    readonly createdBy: OrchestrationV2Actor;
    readonly creationSource: OrchestrationV2CreationSource;
    readonly createdAt: DateTime.Utc;
  }) => Effect.Effect<ThreadForkPlanV2, ThreadForkPlanError | StrictNativeForkUnavailableError>;
}

export class ThreadForkServiceV2 extends Context.Service<
  ThreadForkServiceV2,
  ThreadForkServiceV2Shape
>()("@exodus/server/execution/engine/continuity/ThreadForkService/ThreadForkServiceV2") {}

export function strictForkCutForTransfer(transfer: OrchestrationV2ContextTransfer) {
  if (transfer.type !== "fork" || transfer.basePoint === null) return undefined;
  const sessionFile = transfer.basePoint.providerThreadRef?.nativeId;
  const entryId = transfer.basePoint.providerTurnRef?.nativeId;
  return sessionFile == null || entryId == null ? undefined : { sessionFile, entryId };
}

export function pendingNativeForkForRun(
  transfer: OrchestrationV2ContextTransfer | undefined,
  runId: OrchestrationV2Run["id"],
) {
  return transfer?.targetRunId === runId &&
    transfer.status === "pending" &&
    transfer.resolution === null
    ? transfer
    : undefined;
}

export function forkProviderTurns(
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "attempts" | "providerTurns">,
) {
  const rolledBackRuns = new Set(
    projection.runs.filter((run) => run.status === "rolled_back").map((run) => run.id),
  );
  const rolledBackAttempts = new Set(
    projection.attempts
      .filter((attempt) => rolledBackRuns.has(attempt.runId))
      .map((attempt) => attempt.id),
  );
  return projection.providerTurns.filter(
    (turn) => turn.runAttemptId === null || !rolledBackAttempts.has(turn.runAttemptId),
  );
}

export const prepareLegacyForkHandoff = Effect.fn("ThreadForkService.prepareLegacyForkHandoff")(
  function* ({
    contextHandoffService,
    projectionStore,
    transfer,
    sourceProjection,
    sourceRun,
    sourceProviderThread,
    providerThread,
    run,
  }: {
    readonly contextHandoffService: Pick<
      ContextHandoffServiceV2["Service"],
      "prepareProviderHandoff"
    >;
    readonly projectionStore: Parameters<typeof readForkHistoryItems>[0];
    readonly transfer: OrchestrationV2ContextTransfer;
    readonly sourceProjection: Parameters<typeof readForkHistoryItems>[1] &
      Pick<OrchestrationV2ThreadProjection, "runs">;
    readonly sourceRun: OrchestrationV2Run;
    readonly sourceProviderThread: OrchestrationV2ProviderThread;
    readonly providerThread: OrchestrationV2ProviderThread;
    readonly run: OrchestrationV2Run;
  }) {
    const sourceItems = yield* readForkHistoryItems(projectionStore, sourceProjection, sourceRun);
    const createdAt = yield* DateTime.now;
    const handoff = yield* contextHandoffService.prepareProviderHandoff({
      threadId: run.threadId,
      targetRunId: run.id,
      transferId: transfer.id,
      fromProviderThreadIds: [sourceProviderThread.id],
      toProviderThreadId: providerThread.id,
      fromProviderInstanceId: sourceRun.providerInstanceId,
      toProviderInstanceId: run.providerInstanceId,
      coveredRunOrdinals: visibleDeltaRunOrdinals(sourceProjection, sourceItems),
      strategy: "full_thread_summary",
      items: sourceItems,
      runs: sourceProjection.runs,
      createdAt,
    });
    return { handoff, createdAt };
  },
);

export function legacyForkFallbackNotice({
  id,
  run,
  rootNode,
  providerThread,
  createdAt,
  turnItems,
  nativeForkFailure,
}: {
  readonly id: OrchestrationV2TurnItem["id"];
  readonly run: OrchestrationV2Run;
  readonly rootNode: OrchestrationV2ExecutionNode;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly createdAt: DateTime.Utc;
  readonly turnItems: ReadonlyArray<OrchestrationV2TurnItem>;
  readonly nativeForkFailure: string;
}): Extract<OrchestrationV2TurnItem, { type: "system_notice" }> {
  return {
    id,
    threadId: run.threadId,
    runId: run.id,
    nodeId: rootNode.id,
    providerThreadId: providerThread.id,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal:
      Math.max(
        0,
        ...turnItems.filter((item) => item.runId === run.id).map(({ ordinal }) => ordinal),
      ) + 1,
    status: "completed",
    title: "Native fork failed",
    startedAt: createdAt,
    completedAt: createdAt,
    updatedAt: createdAt,
    type: "system_notice",
    message: `Could not fork the source conversation natively (${nativeForkFailure}). Started a fresh session with its history.`,
  };
}

interface StrictForkStart {
  readonly targetProviderThreadId: OrchestrationV2ProviderThread["id"];
  readonly transfer: OrchestrationV2ContextTransfer;
  readonly thread: OrchestrationV2AppThread;
  readonly run: OrchestrationV2Run;
  readonly session: Pick<
    ProviderAdapterV2SessionRuntime,
    "driver" | "forkThread" | "providerSession"
  >;
  readonly runtimePolicy: ProviderRuntimePolicy;
  readonly projectionStore: Pick<ProjectionStoreV2["Service"], "getThreadRecords">;
  readonly sql: SqlClient.SqlClient | undefined;
}

const executeStrictFork = Effect.fn("ThreadForkService.executeStrictFork")(function* (
  {
    transfer,
    thread,
    run,
    session,
    runtimePolicy,
    projectionStore,
    targetProviderThreadId,
  }: StrictForkStart,
  bindings: Effect.Success<ReturnType<typeof readForkBindings>>,
) {
  if (pendingNativeForkForRun(transfer, run.id) === undefined) {
    return yield* new StrictNativeForkUnavailableError({ reason: "native_fork_failed" });
  }
  const mismatch = forkBindingMismatch(bindings, transfer.sourceThreadId, thread.id, true);
  if (mismatch !== undefined)
    return yield* new StrictNativeForkUnavailableError({ reason: mismatch });
  const expectedForkCut = strictForkCutForTransfer(transfer);
  if (expectedForkCut === undefined) {
    return yield* new StrictNativeForkUnavailableError({ reason: "unprovable_session_boundary" });
  }
  const source = yield* projectionStore
    .getThreadRecords(transfer.sourceThreadId, [
      "runs",
      "providerThreads",
      "attempts",
      "providerTurns",
    ])
    .pipe(
      Effect.mapError(
        (cause) =>
          new StrictNativeForkUnavailableError({ reason: "unprovable_session_boundary", cause }),
      ),
    );
  if (source.thread.projectId !== thread.projectId) {
    return yield* new StrictNativeForkUnavailableError({
      reason: "cross_project_requires_summary_continuation",
    });
  }
  const sourceRun = source.runs.find(({ id }) => id === transfer.sourcePoint.runId);
  if (sourceRun?.status !== "completed" || sourceRun.completedAt === null) {
    return yield* new StrictNativeForkUnavailableError({ reason: "unclosed_cut_point" });
  }
  const sourceProviderThread = source.providerThreads.find(
    ({ id }) => id === sourceRun.providerThreadId,
  );
  if (sourceProviderThread?.nativeThreadRef?.nativeId == null) {
    return yield* new StrictNativeForkUnavailableError({ reason: "missing_native_session" });
  }
  if (
    session.driver !== PI_DRIVER_KIND ||
    sourceProviderThread.driver !== session.driver ||
    sourceProviderThread.providerInstanceId !== run.providerInstanceId ||
    sourceRun.providerInstanceId !== run.providerInstanceId
  ) {
    return yield* new StrictNativeForkUnavailableError({ reason: "provider_mismatch" });
  }
  const sourceTurn = latestProviderTurnForAttempt(
    source.providerTurns,
    sourceRun.activeAttemptId ?? undefined,
  );
  if (
    sourceTurn === undefined ||
    sourceTurn.nativeTurnRef?.strength !== "strong" ||
    sourceTurn.nativeTurnRef.nativeId !== transfer.sourcePoint.providerTurnRef?.nativeId ||
    (source.runs.some(
      (candidate) => candidate.ordinal > sourceRun.ordinal && isActiveRun(candidate),
    ) &&
      !canForkBusySourceNatively(session.providerSession.capabilities, true))
  ) {
    return yield* new StrictNativeForkUnavailableError({ reason: "unprovable_session_boundary" });
  }
  const input = {
    sourceProviderThread,
    sourceProviderTurns: forkProviderTurns(source),
    providerTurnId: sourceTurn.id,
    targetThreadId: thread.id,
    targetProviderThreadId,
    modelSelection: run.modelSelection,
    runtimePolicy,
    strictNativeFork: true,
    expectedForkCut,
  };
  const child = yield* session
    .forkThread(input)
    .pipe(
      Effect.mapError(
        (cause) => new StrictNativeForkUnavailableError({ reason: "native_fork_failed", cause }),
      ),
    );
  if (
    child.nativeThreadRef?.strength !== "strong" ||
    child.nativeThreadRef.nativeId === null ||
    child.nativeThreadRef.nativeId === expectedForkCut.sessionFile ||
    child.nativeThreadRef.nativeId === sourceProviderThread.nativeThreadRef.nativeId
  ) {
    return yield* new StrictNativeForkUnavailableError({ reason: "native_fork_failed" });
  }
  return child;
});

export const startStrictForkIfRequired = Effect.fn("ThreadForkService.startStrictForkIfRequired")(
  function* (input: StrictForkStart) {
    const { transfer } = input;
    if (transfer.status === "consumed") return null;
    const bindings = yield* readForkBindings(
      input.sql,
      transfer.sourceThreadId,
      transfer.targetThreadId,
    );
    if (transfer.basePoint === null && bindings.length === 0) return null;
    return yield* Effect.result(executeStrictFork(input, bindings));
  },
);

const planStrictForkCut = Effect.fn("ThreadForkService.planStrictForkCut")(function* (
  input: Parameters<ThreadForkServiceV2Shape["plan"]>[0],
  fileSystem: FileSystem.FileSystem | undefined,
  provider: StrictForkCutProvider["Service"] | undefined,
) {
  const { sourceRun, sourceProviderThread, sourceProviderTurn } = input;
  if (sourceRun?.status !== "completed" || sourceRun.completedAt === null) {
    return yield* new StrictNativeForkUnavailableError({ reason: "unclosed_cut_point" });
  }
  if (
    sourceProviderThread === undefined ||
    sourceProviderThread.nativeThreadRef?.nativeId == null ||
    sourceProviderThread.nativeThreadRef.strength !== "strong"
  ) {
    return yield* new StrictNativeForkUnavailableError({ reason: "missing_native_session" });
  }
  if (
    sourceProviderThread.driver !== PI_DRIVER_KIND ||
    sourceProviderThread.providerInstanceId !== sourceRun.providerInstanceId ||
    input.sourceProjection.thread.modelSelection.instanceId !== sourceRun.providerInstanceId
  ) {
    return yield* new StrictNativeForkUnavailableError({ reason: "provider_mismatch" });
  }
  if (
    fileSystem === undefined ||
    provider === undefined ||
    sourceProviderTurn === undefined ||
    sourceRun.activeAttemptId === null ||
    sourceProviderTurn.runAttemptId !== sourceRun.activeAttemptId ||
    sourceProviderTurn.providerThreadId !== sourceProviderThread.id ||
    sourceProviderTurn.nativeThreadRef === undefined
  ) {
    return yield* new StrictNativeForkUnavailableError({ reason: "unprovable_session_boundary" });
  }
  const cut = yield* provider
    .proveStrictForkCut(sourceProviderTurn, input.sourceProviderTurns ?? [])
    .pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.mapError(
        (cause) =>
          new StrictNativeForkUnavailableError({ reason: "unprovable_session_boundary", cause }),
      ),
    );
  return {
    sourcePoint: {
      ...input.canonicalSourcePoint,
      providerThreadRef: sourceProviderTurn.nativeThreadRef,
    },
    // Pi's RPC forks before this entry. Keep the exact cut pinned until first execution.
    basePoint: {
      threadId: input.sourceProjection.thread.id,
      providerThreadRef: sourceProviderTurn.nativeThreadRef,
      providerTurnRef: {
        driver: PI_DRIVER_KIND,
        strength: "strong",
        nativeId: cut.boundary.entryId,
      },
    },
  } as const;
});

function createForkThread(
  input: Parameters<ThreadForkServiceV2Shape["plan"]>[0],
  strict: boolean,
  sideChat: boolean,
): OrchestrationV2AppThread {
  const { sourceRun } = input;
  // The remote parent delegated the source thread, not its forks.
  // Nor is a fork a step of the run its source was one of.
  const {
    delegatedFrom: _delegatedFrom,
    workflowRun: _workflowRun,
    queuePause,
    limitRecovery,
    ...inherited
  } = input.sourceProjection.thread;
  return {
    ...inherited,
    ...(!strict && queuePause !== undefined ? { queuePause } : {}),
    ...(!strict && limitRecovery !== undefined ? { limitRecovery } : {}),
    // PR context follows the conversation; watching remains the source thread's responsibility.
    pullRequests: input.sourceProjection.thread.pullRequests?.map(
      ({ watch: _watch, ...link }) => link,
    ),
    createdBy: input.createdBy,
    creationSource: input.creationSource,
    id: input.targetThreadId,
    title: input.title ?? `${input.sourceProjection.thread.title} fork`,
    // The source's title job and rename stay with the source thread.
    titleRegeneration: null,
    titleRenamed: false,
    activeProviderThreadId: null,
    lineage: {
      parentThreadId: input.sourceProjection.thread.id,
      relationshipToParent: "fork",
      rootThreadId: input.sourceProjection.thread.lineage.rootThreadId,
      ...(sideChat ? { sideChat: true } : {}),
    },
    forkedFrom:
      sourceRun === null
        ? null
        : { type: "run", threadId: input.sourceProjection.thread.id, runId: sourceRun.id },
    createdAt: input.createdAt,
    updatedAt: input.createdAt,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    snoozedUntil: null,
    snoozedAt: null,
    lastSnoozeWakeAt: null,
    pinnedAt: null,
    pinOrderKey: null,
    activeOrderKey: null,
    autoSettleDisabledAt: null,
    lastVisitedAt: null,
    // A fork is a new thread; it does not inherit how often the source was opened.
    opens: null,
    deletedAt: null,
  };
}

export const layer: Layer.Layer<ThreadForkServiceV2> = Layer.effect(
  ThreadForkServiceV2,
  Effect.gen(function* () {
    const sql = Option.getOrUndefined(yield* Effect.serviceOption(SqlClient.SqlClient));
    const fileSystem = Option.getOrUndefined(yield* Effect.serviceOption(FileSystem.FileSystem));
    const strictForkCutProvider = Option.getOrUndefined(
      yield* Effect.serviceOption(StrictForkCutProvider),
    );
    return ThreadForkServiceV2.of({
      plan: Effect.fn("ThreadForkService.plan")(function* (input) {
        const { sourceRun } = input;
        const sourceThread = input.sourceProjection.thread;
        const bindings = yield* readForkBindings(sql, sourceThread.id, input.targetThreadId).pipe(
          Effect.mapError(
            (cause) =>
              new ThreadForkPlanError({
                sourceThreadId: sourceThread.id,
                targetThreadId: input.targetThreadId,
                cause,
              }),
          ),
        );
        const strict = input.strictNativeFork === true || bindings.length > 0;
        const sideChat = !strict && input.sideChat === true;
        const sourceLineage = sourceThread.lineage;
        // A task a linked environment delegated here is a subagent of a remote thread.
        if (
          sideChat &&
          (sourceLineage.sideChat ||
            sourceLineage.relationshipToParent === "subagent" ||
            input.sourceProjection.thread.delegatedFrom !== undefined)
        ) {
          return yield* new ThreadForkPlanError({
            sourceThreadId: input.sourceProjection.thread.id,
            targetThreadId: input.targetThreadId,
            cause: sourceLineage.sideChat
              ? "A side chat cannot start another side chat."
              : "A subagent cannot start a side chat.",
          });
        }
        if (!strict && sourceRun === null && !sideChat) {
          return yield* new ThreadForkPlanError({
            sourceThreadId: sourceThread.id,
            targetThreadId: input.targetThreadId,
            cause: `No stable source run was found for fork source ${input.sourcePointType ?? "latest_stable"}.`,
          });
        }
        if (!strict && sourceRun !== null && !isForkableSourceRunStatus(sourceRun.status)) {
          return yield* new ThreadForkPlanError({
            sourceThreadId: input.sourceProjection.thread.id,
            targetThreadId: input.targetThreadId,
            cause: forkableSourceRunStatusError(sourceRun),
          });
        }
        let cut: Effect.Success<ReturnType<typeof planStrictForkCut>> | undefined;
        if (strict) {
          const reason = forkBindingMismatch(bindings, sourceThread.id, input.targetThreadId);
          if (reason !== undefined) return yield* new StrictNativeForkUnavailableError({ reason });
          cut = yield* planStrictForkCut(input, fileSystem, strictForkCutProvider);
        }
        const targetThread = createForkThread(input, strict, sideChat);
        const transfer: OrchestrationV2ContextTransfer = {
          id: input.transferId,
          type: "fork",
          sourceThreadId: input.sourceProjection.thread.id,
          targetThreadId: input.targetThreadId,
          sourcePoint: cut?.sourcePoint ?? input.canonicalSourcePoint,
          basePoint: cut?.basePoint ?? null,
          sourceProviderInstanceId:
            sourceRun?.providerInstanceId ?? input.sourceProjection.thread.providerInstanceId,
          // Only native forks retain this context; portable handoffs rebuild it.
          sourceTokenUsage:
            (sourceRun?.status === "completed" || sourceRun?.status === "waiting") &&
            input.sourceProviderThread?.nativeThreadRef?.strength === "strong"
              ? input.sourceTokenUsage
              : undefined,
          targetProviderInstanceId: null,
          targetRunId: null,
          status: "pending",
          resolution: null,
          createdBy: input.createdBy,
          error:
            input.sourceProviderThread?.nativeThreadRef?.strength === "strong"
              ? null
              : "Source provider thread does not expose a strong native thread ref.",
          createdAt: input.createdAt,
          updatedAt: input.createdAt,
          consumedAt: null,
        };
        return { targetThread, transfer };
      }),
    });
  }),
);
