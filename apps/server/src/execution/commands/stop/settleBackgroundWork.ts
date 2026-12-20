import type { ThreadId } from "@exodus/contracts/protocol/identity";
import type {
  ExecutionDomainEvent,
  ExecutionProviderThread,
  ExecutionServerCommand,
  ExecutionThreadProjection,
} from "@exodus/contracts/execution";
import type * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import { pendingBackgroundTurnItems } from "@exodus/shared/executionPendingBackgroundWork";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";

import type { ProviderSessionManagerV2 } from "../../sessions/ProviderSessionManager.ts";
import { emitCommandEvent } from "../router/context.ts";

export const makeSettleBackgroundWork = ({
  idAllocator,
  providerSessions,
}: {
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
  readonly providerSessions: Pick<ProviderSessionManagerV2["Service"], "get">;
}) =>
  Effect.fn("Orchestrator.settleBackgroundWork")(function* (input: {
    readonly command: Extract<
      ExecutionServerCommand,
      { readonly type: "run.interrupt" | "thread.background-work.settle" }
    >;
    readonly events: Ref.Ref<Array<ExecutionDomainEvent>>;
    readonly projection: Pick<ExecutionThreadProjection, "runs" | "turnItems" | "providerThreads">;
    readonly stoppedProviderThreadId: ExecutionProviderThread["id"] | null;
    readonly throughRunOrdinal: number;
    readonly now: DateTime.Utc;
  }) {
    const emitEvent = emitCommandEvent(idAllocator, input.events, input.command);
    const runOrdinals = new Map(input.projection.runs.map((run) => [run.id, run.ordinal]));
    const liveness = new Map<string, boolean>();
    const hasLiveSession = Effect.fn("Orchestrator.hasLiveSession")(function* (
      providerThreadId: ExecutionProviderThread["id"],
    ) {
      const known = liveness.get(providerThreadId);
      if (known !== undefined) return known;
      const sessionId = input.projection.providerThreads.find(
        (candidate) => candidate.id === providerThreadId,
      )?.providerSessionId;
      const live =
        sessionId !== null &&
        sessionId !== undefined &&
        Option.isSome(
          yield* providerSessions.get(sessionId).pipe(Effect.orElseSucceed(() => Option.none())),
        );
      liveness.set(providerThreadId, live);
      return live;
    });
    const stillReportsBackgroundWork = Effect.fnUntraced(function* (
      providerThread: ExecutionProviderThread,
    ) {
      if (providerThread.providerSessionId == null) return false;
      const session = yield* providerSessions
        .get(providerThread.providerSessionId)
        .pipe(Effect.orElseSucceed(() => Option.none()));
      if (Option.isNone(session) || session.value.hasPendingBackgroundWorkForThread === undefined) {
        return false;
      }
      return yield* session.value
        .hasPendingBackgroundWorkForThread(providerThread)
        // A failed probe cannot confirm that the work ended.
        .pipe(Effect.catchCause(() => Effect.succeed(true)));
    });
    for (const item of pendingBackgroundTurnItems({
      turnItems: input.projection.turnItems,
      runs: input.projection.runs,
    })) {
      const itemRunOrdinal = item.runId === null ? undefined : runOrdinals.get(item.runId);
      if (itemRunOrdinal !== undefined && itemRunOrdinal > input.throughRunOrdinal) continue;
      const providerThreadId = item.providerThreadId ?? null;
      if (
        providerThreadId !== null &&
        providerThreadId !== input.stoppedProviderThreadId &&
        (yield* hasLiveSession(providerThreadId))
      ) {
        continue;
      }
      const run = input.projection.runs.find((candidate) => candidate.id === item.runId);
      yield* emitEvent({
        type: "turn-item.updated",
        threadId: input.command.threadId,
        ...(item.runId === null ? {} : { runId: item.runId }),
        ...(item.nodeId === null ? {} : { nodeId: item.nodeId }),
        ...(run === undefined ? {} : { providerInstanceId: run.providerInstanceId }),
        occurredAt: input.now,
        payload: {
          ...item,
          status: "interrupted",
          completedAt: input.now,
          updatedAt: input.now,
        },
      });
    }
    yield* clearStoppedBackgroundRosters({
      emitEvent,
      hasLiveSession,
      stillReportsBackgroundWork,
      commandThreadId: input.command.threadId,
      projection: input.projection,
      stoppedProviderThreadId: input.stoppedProviderThreadId,
      throughRunOrdinal: input.throughRunOrdinal,
      now: input.now,
    });
  });

const clearStoppedBackgroundRosters = Effect.fnUntraced(function* (input: {
  readonly emitEvent: ReturnType<typeof emitCommandEvent>;
  readonly hasLiveSession: (
    providerThreadId: ExecutionProviderThread["id"],
  ) => Effect.Effect<boolean>;
  readonly stillReportsBackgroundWork: (
    providerThread: ExecutionProviderThread,
  ) => Effect.Effect<boolean>;
  readonly commandThreadId: ThreadId;
  readonly projection: Pick<ExecutionThreadProjection, "providerThreads">;
  readonly stoppedProviderThreadId: ExecutionProviderThread["id"] | null;
  readonly throughRunOrdinal: number;
  readonly now: DateTime.Utc;
}) {
  for (const providerThread of input.projection.providerThreads) {
    if ((providerThread.pendingBackgroundTasks?.length ?? 0) === 0) continue;
    if (providerThread.id === input.stoppedProviderThreadId) {
      // A refused newer start can take ownership and reject the stopped
      // turn's roster clear. Reconcile it without hiding surviving work.
      if (yield* input.stillReportsBackgroundWork(providerThread)) continue;
    } else if (yield* input.hasLiveSession(providerThread.id)) {
      continue;
    }
    yield* input.emitEvent({
      type: "provider-thread.updated",
      threadId: input.commandThreadId,
      driver: providerThread.driver,
      providerInstanceId: providerThread.providerInstanceId,
      occurredAt: input.now,
      payload: {
        ...providerThread,
        status:
          providerThread.status === "active" &&
          providerThread.lastRunOrdinal !== null &&
          providerThread.lastRunOrdinal <= input.throughRunOrdinal
            ? "idle"
            : providerThread.status,
        pendingBackgroundTasks: [],
        updatedAt: input.now,
      },
    });
  }
});
