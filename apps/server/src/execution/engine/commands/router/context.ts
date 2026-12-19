import { commandThreadId } from "../../../kernel/commandScope.ts";
import type {
  OrchestrationV2Command,
  OrchestrationV2DomainEvent,
  OrchestrationV2ServerCommand,
  OrchestrationV2ThreadProjection,
  ProviderInteractionMode,
  RuntimeMode,
} from "@exodus/contracts/execution";
import type { ProjectId, RunId, ThreadId } from "@exodus/contracts/protocol/identity";
import type * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";

import { DispatchModeLimit, exceededDispatchModeLimit } from "../../policy/DispatchModeLimit.ts";
import type { PendingOrchestrationEffectV2 } from "../../journal/EffectOutbox.ts";
import {
  applyToProjection,
  emptyProjection,
  type ProjectionRecordField,
  type ProjectionRecordFilter,
  type ProjectionStoreV2,
} from "../../projection/ProjectionStore.ts";
import { type CancelUnsettledEffectsSpec, type CommandDispatchPlan } from "./dispatchPlan.ts";
import {
  mapDispatchError,
  mapProjectionError,
  type OrchestratorProjectionError,
  OrchestratorThreadAboveModeLimitError,
} from "./errors.ts";

export const DispatchTargetProject = Context.Reference<ProjectId | undefined>(
  "@exodus/server/execution/engine/commands/router/context/DispatchTargetProject",
  { defaultValue: () => undefined },
);

// Set only by the server after it selected and killed the original thread scope under lock.
export const ForceStopSettlement = Context.Reference<
  { readonly threadId: ThreadId; readonly runId: RunId } | undefined
>("@exodus/server/execution/engine/commands/router/context/ForceStopSettlement", {
  defaultValue: () => undefined,
});

export interface CommandDispatchContext {
  readonly events: Ref.Ref<Array<OrchestrationV2DomainEvent>>;
  readonly effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>;
}

/** Per-dispatch accumulator setup; the enclosing dispatch operation owns the span. */
export const createCommandDispatchContext = Effect.fnUntraced(function* () {
  const events = yield* Ref.make<Array<OrchestrationV2DomainEvent>>([]);
  const effects = yield* Ref.make<Array<PendingOrchestrationEffectV2>>([]);
  return { events, effects } satisfies CommandDispatchContext;
});

/** Collects accumulated Refs into a plan; the enclosing dispatch operation owns the span. */
export const finalizeCommandDispatchPlan = Effect.fnUntraced(function* (
  context: CommandDispatchContext,
  options?: {
    readonly cancelUnsettledEffects?: CancelUnsettledEffectsSpec | undefined;
    readonly updateDelegatedCompletionOnlyRunId?: RunId | undefined;
  },
) {
  return {
    events: yield* Ref.get(context.events),
    effects: yield* Ref.get(context.effects),
    ...(options?.cancelUnsettledEffects === undefined
      ? {}
      : { cancelUnsettledEffects: options.cancelUnsettledEffects }),
    ...(options?.updateDelegatedCompletionOnlyRunId === undefined
      ? {}
      : { updateDelegatedCompletionOnlyRunId: options.updateDelegatedCompletionOnlyRunId }),
  } satisfies CommandDispatchPlan;
});

export const makeCommandEvent =
  /* This helper runs for individual orchestration events; the enclosing operation owns the span. */
  Effect.fnUntraced(function* <Event extends OrchestrationV2DomainEvent>(
    idAllocator: IdAllocator.IdAllocatorV2["Service"],
    command: Pick<OrchestrationV2ServerCommand, "commandId" | "type">,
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
  events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  command: Pick<OrchestrationV2ServerCommand, "commandId" | "type">,
) =>
  /* This helper runs for individual orchestration events; the enclosing operation owns the span. */
  Effect.fnUntraced(function* <Event extends OrchestrationV2DomainEvent>(event: Omit<Event, "id">) {
    const withId = yield* makeCommandEvent(idAllocator, command, event);
    yield* Ref.update(events, (existing) => [...existing, withId]);
    return withId;
  });

export const nextTurnItemOrdinalForProjection = (
  projectionStore: ProjectionStoreV2["Service"],
  projection: Pick<OrchestrationV2ThreadProjection, "thread"> &
    Partial<Pick<OrchestrationV2ThreadProjection, "turnItems">>,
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

// Runs in every command transaction; avoid reading thousands of finished leaf nodes.
export const readCommandProjectionRecords = (
  projectionStore: Pick<ProjectionStoreV2["Service"], "getThreadRecords">,
  threadId: ThreadId,
  recent?: ProjectionRecordFilter["sinceLastCompaction"],
): Effect.Effect<OrchestrationV2ThreadProjection, OrchestratorProjectionError> =>
  projectionStore
    .getThreadRecords(
      threadId,
      [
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
      ],
      {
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
      },
    )
    .pipe(
      Effect.map((records): OrchestrationV2ThreadProjection => {
        return {
          ...records,
          checkpoints: [],
          plans: [],
          contextHandoffs: [],
          visibleTurnItems: [],
          updatedAt: records.thread.updatedAt,
        };
      }),
      mapProjectionError(threadId),
    );

export const loadCommandProjection = <K extends ProjectionRecordField>(
  projectionStore: Pick<ProjectionStoreV2["Service"], "getThreadRecords">,
  command: OrchestrationV2Command,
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
    projectionStore: Pick<ProjectionStoreV2["Service"], "getThreadRecords">,
    threadId: ThreadId,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    recent?: ProjectionRecordFilter["sinceLastCompaction"],
  ) {
    const pending = (yield* Ref.get(events)).filter((event) => event.threadId === threadId);
    const created = pending.find(
      (event): event is Extract<OrchestrationV2DomainEvent, { readonly type: "thread.created" }> =>
        event.type === "thread.created",
    );
    // A thread created here has no stored row: create and fork refuse used ids, delegation derives a fresh one.
    let projection: OrchestrationV2ThreadProjection;
    if (created === undefined) {
      projection = yield* readCommandProjectionRecords(projectionStore, threadId, recent);
    } else {
      projection = emptyProjection(created);
    }

    for (const event of pending) {
      if (event.type === "thread.created" && projection.thread.id === event.payload.id) {
        projection = { ...projection, thread: event.payload, updatedAt: event.occurredAt };
        continue;
      }
      projection = applyToProjection(projection, event);
    }
    return projection;
  });

export const refuseAboveDispatchModeLimit = Effect.fn(
  "orchestrationV2.dispatch.refuseAboveModeLimit",
)(function* (
  command: OrchestrationV2ServerCommand,
  threadId: ThreadId,
  modes: {
    readonly runtimeMode: RuntimeMode;
    readonly interactionMode: ProviderInteractionMode;
  },
) {
  const limit = yield* DispatchModeLimit;
  const exceeded = limit === undefined ? undefined : exceededDispatchModeLimit(limit, modes);
  if (limit === undefined || exceeded === undefined) return;
  const refusal = {
    threadId,
    mode: exceeded,
    runtimeMode: modes.runtimeMode,
    interactionMode: modes.interactionMode,
  };
  if (limit.refused !== undefined) yield* Ref.set(limit.refused, refusal);
  return yield* new OrchestratorThreadAboveModeLimitError({
    commandId: command.commandId,
    ...refusal,
  });
});
