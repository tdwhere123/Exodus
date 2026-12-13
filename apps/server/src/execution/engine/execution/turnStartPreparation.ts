import {
  isDeliveredProviderTurn,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ContextTransfer,
  type OrchestrationV2ExecutionNode,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2Run,
  type OrchestrationV2RunAttempt,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
} from "@exodus/contracts/execution";
import type { RunId, NodeId, ThreadId } from "@exodus/contracts/protocol/identity";
import type * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import { resolveFrozenExecutionSkills } from "../../binding/skillResolution.ts";
import type * as ProviderInstanceRegistry from "../../provider/registry/ProviderInstanceRegistry.ts";
import type * as EventSink from "../commit/EventSink.ts";
import type * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import type * as ProjectionStore from "../projection/ProjectionStore.ts";
import { selectInheritedBackgroundTurnItems } from "./providerEventRouting.ts";

/** Runs that ended without completing: their provider turn may still project as running. */
const NON_COMPLETING_TERMINAL_RUN_STATUSES: ReadonlySet<OrchestrationV2Run["status"]> = new Set([
  "failed",
  "interrupted",
  "cancelled",
  "rolled_back",
]);

export function abandonedProviderTurns(
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "attempts" | "providerTurns">,
  run: Pick<OrchestrationV2Run, "ordinal">,
  providerThreadId: OrchestrationV2ProviderThread["id"],
) {
  const attemptsByRun = Map.groupBy(projection.attempts, (attempt) => attempt.runId);
  const abandonedRuns = new Map<string | null, OrchestrationV2Run>();
  for (const previous of projection.runs) {
    if (
      previous.ordinal >= run.ordinal ||
      previous.providerThreadId !== providerThreadId ||
      !NON_COMPLETING_TERMINAL_RUN_STATUSES.has(previous.status)
    ) {
      continue;
    }
    if (previous.activeAttemptId !== null) {
      abandonedRuns.set(previous.activeAttemptId, previous);
    }
    for (const attempt of attemptsByRun.get(previous.id) ?? []) {
      abandonedRuns.set(attempt.id, previous);
    }
  }
  return projection.providerTurns.flatMap((turn) => {
    const previous = abandonedRuns.get(turn.runAttemptId);
    return turn.providerThreadId === providerThreadId &&
      turn.status === "running" &&
      previous !== undefined
      ? [{ turn, run: previous }]
      : [];
  });
}

/**
 * Whether a non-truncating provider's native session lost the conversation kept before `run`.
 * Rollback resets it: the newest accepted turn was rolled back (works without legacy-missing
 * native ids) or ran under another native id (rollback of runs the provider never accepted).
 */
export const nativeSessionMissesKeptTurns = (
  projection: Pick<
    OrchestrationV2ThreadProjection,
    "thread" | "runs" | "attempts" | "providerTurns" | "contextHandoffs"
  >,
  providerThread: OrchestrationV2ProviderThread,
  run: OrchestrationV2Run,
): boolean => {
  const nativeId = providerThread.nativeThreadRef?.nativeId;
  if (nativeId === undefined) return false;
  const acceptedAttemptIds = new Set(
    projection.providerTurns.filter(isDeliveredProviderTurn).map((turn) => turn.runAttemptId),
  );
  const accepted = projection.attempts.filter((attempt) => acceptedAttemptIds.has(attempt.id));
  const runsById = new Map(projection.runs.map((source) => [source.id, source]));
  const ordinalOf = (attempt: OrchestrationV2RunAttempt) =>
    runsById.get(attempt.runId)?.ordinal ?? 0;
  const newest = accepted
    .filter((attempt) => attempt.providerThreadId === providerThread.id)
    .toSorted((a, b) => ordinalOf(a) - ordinalOf(b) || a.attemptOrdinal - b.attemptOrdinal)
    .at(-1);
  if (newest === undefined) return false;
  // Inherited fork history is kept even when every local run was rolled back.
  const keepsHistory =
    (projection.thread.forkedFrom?.type === "run" && projection.thread.lineage.sideChat !== true) ||
    accepted.some((attempt) => {
      const source = runsById.get(attempt.runId);
      return (
        source !== undefined && source.ordinal < run.ordinal && source.status !== "rolled_back"
      );
    });
  return (
    keepsHistory &&
    (runsById.get(newest.runId)?.status === "rolled_back" ||
      (newest.nativeThreadId !== undefined && newest.nativeThreadId !== nativeId)) &&
    !projection.contextHandoffs.some(
      (handoff) =>
        handoff.toProviderThreadId === providerThread.id &&
        handoff.delivery?.nativeThreadId === nativeId &&
        handoff.delivery.status !== "pending",
    )
  );
};

// Build draining callbacks outside startup scope so they cannot retain full thread history.
export const makeRunControls = (
  projectionStore: ProjectionStore.ProjectionStoreV2["Service"],
  idAllocator: IdAllocator.IdAllocatorV2["Service"],
  input: {
    readonly threadId: ThreadId;
    readonly runId: RunId;
    readonly attemptId: OrchestrationV2RunAttempt["id"];
    readonly providerThreadId: OrchestrationV2ProviderThread["id"];
    readonly runOrdinal: number;
    readonly worktreePath: string | null;
    readonly inheritedBackgroundTurnItems: ReturnType<typeof selectInheritedBackgroundTurnItems>;
  },
) => {
  const isCurrentAttemptIn = (statuses: ReadonlyArray<OrchestrationV2Run["status"]>) =>
    projectionStore
      .getRun(input.threadId, input.runId)
      .pipe(
        Effect.map(
          (run) => run?.activeAttemptId === input.attemptId && statuses.includes(run.status),
        ),
      );
  const isCurrentAttemptInStatus = (expectedStatus: OrchestrationV2Run["status"]) =>
    isCurrentAttemptIn([expectedStatus]);
  return {
    isCurrentAttemptInStatus,
    loadInheritedBackgroundTurnItems: () =>
      projectionStore.getRuntimeRecoveryProjection(input.threadId).pipe(
        Effect.map((current) =>
          selectInheritedBackgroundTurnItems({
            threadId: input.threadId,
            currentProviderThreadId: input.providerThreadId,
            currentRunOrdinal: input.runOrdinal,
            runs: current.runs,
            turnItems: current.turnItems,
          }),
        ),
        Effect.catchCause(() => Effect.succeed(input.inheritedBackgroundTurnItems)),
      ),
    shouldStartProviderTurn: () => isCurrentAttemptInStatus("running"),
    shouldFinalizeRun: () => isCurrentAttemptIn(["starting", "running"]),
    hasUnpairedRunInterruptRequest: () =>
      projectionStore
        .hasUnpairedRunInterruptRequest(
          input.threadId,
          idAllocator.derive.runSignalTurnItem({
            runId: input.runId,
            signal: "interrupt-request",
          }),
          idAllocator.derive.runSignalTurnItem({
            runId: input.runId,
            signal: "interrupt-result",
          }),
        )
        .pipe(Effect.catchCause(() => Effect.succeed(false))),
    hasWorkspaceMoved: () =>
      projectionStore.getRuntimeRecoveryProjection(input.threadId).pipe(
        Effect.map((current) => current.thread.worktreePath !== input.worktreePath),
        Effect.catchCause(() => Effect.succeed(false)),
      ),
    loadUnsettledWork: (threadId: ThreadId, nodeIds: ReadonlyArray<NodeId>) =>
      projectionStore
        .getThreadRecords(threadId, ["subagents", "nodes", "turnItems"], {
          nodeIds,
          subagentIds: nodeIds,
          turnItemStatuses: ["pending", "running", "waiting"],
        })
        .pipe(
          Effect.catchTags({
            ProjectionStoreThreadNotFoundError: () =>
              Effect.succeed({ subagents: [], nodes: [], turnItems: [] }),
          }),
        ),
    loadRunInterruptReason: () =>
      projectionStore
        .getThreadRecords(input.threadId, ["turnItems"], {
          turnItemTypes: ["run_interrupt_request"],
          turnItemRunIds: [input.runId],
        })
        .pipe(
          Effect.map(({ turnItems }) => {
            const request = turnItems.find((item) => item.type === "run_interrupt_request");
            return request?.type === "run_interrupt_request" ? request.message : undefined;
          }),
          Effect.catchCause(() => Effect.undefined),
        ),
  };
};

export const makeSettleRunBeforeStart = (
  idAllocator: IdAllocator.IdAllocatorV2["Service"],
  eventSink: EventSink.EventSinkV2["Service"],
) =>
  Effect.fn("orchestrationV2.providerTurnStart.settleBeforeStart")(function* (input: {
    readonly run: OrchestrationV2Run;
    readonly rootNode: OrchestrationV2ExecutionNode;
    readonly attempt: OrchestrationV2RunAttempt;
    readonly turnItems: ReadonlyArray<OrchestrationV2TurnItem>;
    readonly signal: string;
    readonly status: "completed" | "failed";
    readonly now: DateTime.Utc;
    readonly startedAt?: DateTime.Utc;
    readonly providerInstanceId: OrchestrationV2Run["providerInstanceId"];
    readonly itemProviderThreadId: OrchestrationV2ProviderThread["id"] | null;
    readonly item:
      | Pick<Extract<OrchestrationV2TurnItem, { type: "error" }>, "type" | "title" | "failure">
      | Pick<
          Extract<OrchestrationV2TurnItem, { type: "command_execution" }>,
          "type" | "title" | "input" | "output" | "exitCode"
        >;
    readonly providerThreadUpdate?: OrchestrationV2ProviderThread;
    readonly failedFork?: OrchestrationV2ContextTransfer;
  }) {
    const { run, rootNode, attempt, turnItems, now, status } = input;
    const runId = run.id;
    const started = input.startedAt === undefined ? {} : { startedAt: input.startedAt };
    const item: OrchestrationV2TurnItem = {
      id: idAllocator.derive.runSignalTurnItem({ runId, signal: input.signal }),
      threadId: run.threadId,
      runId,
      nodeId: rootNode.id,
      providerThreadId: input.itemProviderThreadId,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal:
        Math.max(
          0,
          ...turnItems.filter((item) => item.runId === runId).map((item) => item.ordinal),
        ) + 1,
      status,
      startedAt: now,
      completedAt: now,
      updatedAt: now,
      ...input.item,
    };
    const eventPayloads = [
      { type: "turn-item.updated", payload: item },
      { type: "run.updated", payload: { ...run, status, ...started, completedAt: now } },
      {
        type: "run-attempt.updated",
        payload: { ...attempt, status, ...started, completedAt: now },
      },
      {
        type: "node.updated",
        payload: { ...rootNode, status, ...started, completedAt: now },
      },
      ...(input.providerThreadUpdate === undefined
        ? []
        : [
            {
              type: "provider-thread.updated" as const,
              payload: input.providerThreadUpdate,
            },
          ]),
      ...(input.failedFork === undefined
        ? []
        : [{ type: "context-transfer.updated" as const, payload: input.failedFork }]),
    ] as const;
    const events = yield* Effect.forEach(eventPayloads, (event) =>
      Effect.gen(function* () {
        return {
          ...event,
          id: yield* idAllocator.allocate.event({ threadId: run.threadId }),
          threadId: run.threadId,
          runId,
          nodeId: rootNode.id,
          providerInstanceId: input.providerInstanceId,
          occurredAt: now,
        } satisfies OrchestrationV2DomainEvent;
      }),
    );
    yield* eventSink.writeIfRunCurrent({
      threadId: run.threadId,
      runId,
      activeAttemptId: attempt.id,
      expectedStatus: "starting",
      events,
    });
  });

export const makeResolveStartExecutionSkills = (
  skillCatalog: Parameters<typeof resolveFrozenExecutionSkills>[1],
  instances: Option.Option<ProviderInstanceRegistry.ProviderInstanceRegistry["Service"]>,
  fileSystem: FileSystem.FileSystem,
  path: Path.Path,
  resolveManaged?: Parameters<typeof resolveFrozenExecutionSkills>[3],
) =>
  Effect.fn("ProviderTurnStartService.resolveSkills")(function* <E>(
    snapshot: Parameters<typeof resolveFrozenExecutionSkills>[0],
    failStart: (failed: {
      readonly signal: string;
      readonly title: string;
      readonly error: Error;
    }) => Effect.Effect<void, E>,
  ) {
    const res = yield* resolveFrozenExecutionSkills(
      snapshot,
      skillCatalog,
      Option.getOrUndefined(instances),
      resolveManaged,
    ).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
      Effect.result,
    );
    if (res._tag === "Success") return Option.some(res.success);
    yield* failStart({
      signal: "execution-skill-resolution",
      title: "Frozen execution skills could not be resolved",
      error: res.failure,
    });
    return Option.none();
  });
