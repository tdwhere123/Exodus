import { commandThreadId } from "../../kernel/commandScope.ts";
import type {
  ExecutionCommand,
  ExecutionDomainEvent,
  ExecutionServerCommand,
  ExecutionThreadProjection,
} from "@exodus/contracts/execution";
import type { ThreadId } from "@exodus/contracts/protocol/identity";
import type * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";

import type {
  ProjectionRecordField,
  ProjectionRecordFilter,
  ProjectionStoreV2,
} from "../../projection/ProjectionStore.ts";
import {
  mapDispatchError,
  mapProjectionError,
  type OrchestratorProjectionError,
} from "../../kernel/commandErrors.ts";

export const makeCommandEvent =
  /* This helper runs for individual orchestration events; the enclosing operation owns the span. */
  Effect.fnUntraced(function* <Event extends ExecutionDomainEvent>(
    idAllocator: IdAllocator.IdAllocatorV2["Service"],
    command: Pick<ExecutionServerCommand, "commandId" | "type">,
    event: Omit<Event, "id">,
  ) {
    const eventId = yield* mapDispatchError(command)(
      idAllocator.allocate.event({
        threadId: event.threadId,
        commandId: command.commandId,
      }),
    );
    return {
      ...event,
      id: eventId,
    } as Event;
  });

export const emitCommandEvent = (
  idAllocator: IdAllocator.IdAllocatorV2["Service"],
  events: Ref.Ref<Array<ExecutionDomainEvent>>,
  command: Pick<ExecutionServerCommand, "commandId" | "type">,
) =>
  /* This helper runs for individual orchestration events; the enclosing operation owns the span. */
  Effect.fnUntraced(function* <Event extends ExecutionDomainEvent>(event: Omit<Event, "id">) {
    const withId = yield* makeCommandEvent(idAllocator, command, event);
    yield* Ref.update(events, (existing) => [...existing, withId]);
    return withId;
  });

export const nextTurnItemOrdinalForProjection = (
  projectionStore: ProjectionStoreV2["Service"],
  projection: Pick<ExecutionThreadProjection, "thread"> &
    Partial<Pick<ExecutionThreadProjection, "turnItems">>,
): Effect.Effect<number, OrchestratorProjectionError> =>
  projectionStore.getNextTurnItemOrdinal(projection.thread.id).pipe(
    mapProjectionError(projection.thread.id),
    Effect.map((next) =>
      (projection.turnItems ?? []).reduce(
        (ordinal, item) => Math.max(ordinal, item.ordinal + 1),
        next,
      ),
    ),
  );

const COMMAND_PROJECTION_FIELDS = [
  "runs",
  "attempts",
  "nodes",
  "subagents",
  "providerSessions",
  "providerThreads",
  "providerTurns",
  "runtimeRequests",
  "messages",
  "turnItems",
  "checkpointScopes",
  "contextTransfers",
] as const;

const commandProjectionFilter = (
  recent?: ProjectionRecordFilter["sinceLastCompaction"],
): ProjectionRecordFilter => ({
  turnItemTypes: ["user_message", "error"],
  messageRoles: ["user"],
  omitSettledLeafNodes: true,
  // Commands here read only undelivered or active tasks; a dispatcher thread keeps
  // thousands of delivered ones, each carrying its full prompt.
  omitSettledSubagents: true,
  // No command reads a settled task's node or its child's provider thread.
  omitSettledSubagentRecords: true,
  // Commands act on pending forks and merge-backs only; consumed ones stay unread.
  contextTransferStatuses: ["pending"],
  ...(recent === undefined ? {} : { sinceLastCompaction: recent }),
});

// Runs in every command transaction; avoid reading thousands of finished leaf nodes.
export const readCommandProjectionRecords = (
  projectionStore: Pick<ProjectionStoreV2["Service"], "getThreadRecords">,
  threadId: ThreadId,
  recent?: ProjectionRecordFilter["sinceLastCompaction"],
): Effect.Effect<ExecutionThreadProjection, OrchestratorProjectionError> =>
  projectionStore
    .getThreadRecords(threadId, COMMAND_PROJECTION_FIELDS, commandProjectionFilter(recent))
    .pipe(
      Effect.map((records): ExecutionThreadProjection => ({
        ...records,
        checkpoints: [],
        contextHandoffs: [],
        visibleTurnItems: [],
        updatedAt: records.thread.updatedAt,
      })),
      mapProjectionError(threadId),
    );

export const loadCommandProjection = <K extends ProjectionRecordField>(
  projectionStore: Pick<ProjectionStoreV2["Service"], "getThreadRecords">,
  command: ExecutionCommand,
  fields: ReadonlyArray<K>,
  filter?: ProjectionRecordFilter,
) => {
  const threadId = commandThreadId(command);
  return projectionStore
    .getThreadRecords(threadId, fields, filter)
    .pipe(mapProjectionError(threadId));
};

export const getProjectionWithPendingCommandEvents =
  /* This helper runs for individual orchestration events; the enclosing operation owns the span. */
  Effect.fnUntraced(function* (
    projectionStore: Pick<
      ProjectionStoreV2["Service"],
      "getThreadRecords" | "previewThreadRecords"
    >,
    threadId: ThreadId,
    events: Ref.Ref<Array<ExecutionDomainEvent>>,
    recent?: ProjectionRecordFilter["sinceLastCompaction"],
  ) {
    const pending = (yield* Ref.get(events)).filter((event) => event.threadId === threadId);
    if (pending.length === 0) {
      return yield* readCommandProjectionRecords(projectionStore, threadId, recent);
    }
    return yield* projectionStore
      .previewThreadRecords(
        threadId,
        pending,
        COMMAND_PROJECTION_FIELDS,
        commandProjectionFilter(recent),
      )
      .pipe(
        Effect.map((records): ExecutionThreadProjection => ({
          ...records,
          checkpoints: [],
          contextHandoffs: [],
          visibleTurnItems: [],
          updatedAt: records.thread.updatedAt,
        })),
        mapProjectionError(threadId),
      );
  });
