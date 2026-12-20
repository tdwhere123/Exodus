import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2Run,
  OrchestrationV2ProviderThread,
  OrchestrationV2StoredEvent,
} from "@exodus/contracts/execution";
import type {
  CommandId,
  NodeId,
  RunId,
  RuntimeRequestId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

import { appendNormalizedEvents } from "./EventSinkConditionalWrite.ts";
import { CurrentProviderBatch } from "./EventSinkProviderBatch.ts";
import type * as EffectOutbox from "../../outbox/EffectOutbox.ts";
import type * as EventStore from "../../../platform/sqlite/OrchestrationEventStore.ts";
import type * as TurnItemPositionStore from "../../kernel/TurnItemPositionStore.ts";
import * as DateTime from "effect/DateTime";
import { normalizeModelMetricLabel } from "../../../platform/observability/Attributes.ts";
import { metricAttributes, type RunOutcome } from "../../../platform/observability/Metrics.ts";
import { isTerminalRunStatus } from "../../../protocol/command/rpcCommandPolicy.ts";
import type * as ProjectionStore from "../projection/ProjectionStore.ts";

type EventSinkWriteInput<CE, PE> = {
  readonly sql: SqlClient.SqlClient;
  readonly eventStore: EventStore.OrchestrationEventStore["Service"];
  readonly effectOutbox: EffectOutbox.ExecutionOutbox["Service"];
  readonly projectionStore: ProjectionStore.ProjectionStoreV2["Service"];
  readonly turnItemPositions: TurnItemPositionStore.TimelinePositions["Service"];
  readonly participants: {
    readonly onEventApplied: (
      sql: SqlClient.SqlClient,
      event: OrchestrationV2DomainEvent,
    ) => Effect.Effect<void, PE>;
  };
  readonly projectedThreadIds: (
    events: ReadonlyArray<OrchestrationV2DomainEvent>,
  ) => ReadonlyArray<ThreadId>;
  readonly commitThenPublish: <A, E, R>(
    threadIds: ReadonlyArray<ThreadId>,
    transaction: Effect.Effect<A, E, R>,
    publish: (committed: A) => Effect.Effect<void>,
  ) => Effect.Effect<A, E | CE, R>;
  readonly recordProjectedSequence: (sequence: number) => Effect.Effect<unknown, SqlError.SqlError>;
  readonly publishStoredEvents: (
    events: ReadonlyArray<OrchestrationV2StoredEvent>,
    outcomes: ReadonlyArray<RunOutcome>,
  ) => Effect.Effect<unknown>;
};

type WriteRequest = {
  readonly updateDelegatedCompletionOnly?: boolean;
  readonly unlessNativeThreadOwned?: Pick<
    OrchestrationV2ProviderThread,
    "driver" | "providerInstanceId" | "appThreadId" | "nativeThreadRef"
  >;
  readonly guardPendingRuntimeClosures?: boolean;
  readonly commandId?: CommandId;
  readonly events: ReadonlyArray<OrchestrationV2DomainEvent>;
  readonly effects: ReadonlyArray<EffectOutbox.PendingExecutionEffect>;
};

const guardRuntimeClosures = (projectionStore: ProjectionStore.ProjectionStoreV2["Service"]) =>
  /* This helper runs for individual orchestration events; the enclosing operation owns the span. */
  Effect.fnUntraced(function* (events: ReadonlyArray<OrchestrationV2DomainEvent>) {
    const staleRequests = new Set<RuntimeRequestId>();
    const staleNodes = new Set<NodeId>();
    for (const event of events) {
      if (
        event.type !== "runtime-request.updated" ||
        (event.payload.status !== "cancelled" && event.payload.status !== "expired")
      )
        continue;
      const current = yield* projectionStore.getRuntimeRequest(event.threadId, event.payload.id);
      if (
        current?.status !== "pending" ||
        current.kind !== event.payload.kind ||
        current.nodeId !== event.payload.nodeId ||
        current.providerTurnId !== event.payload.providerTurnId ||
        current.responseCapability.type === "message"
      ) {
        staleRequests.add(event.payload.id);
        staleNodes.add(event.payload.nodeId);
      }
    }
    return events.filter((event) => {
      switch (event.type) {
        case "runtime-request.updated":
          return (
            (event.payload.status !== "cancelled" && event.payload.status !== "expired") ||
            !staleRequests.has(event.payload.id)
          );
        case "node.updated":
          return event.payload.status !== "cancelled" || !staleNodes.has(event.payload.id);
        case "turn-item.updated":
          return (
            (event.payload.type !== "user_input_request" &&
              event.payload.type !== "approval_request") ||
            event.payload.status !== "cancelled" ||
            !staleRequests.has(event.payload.requestId)
          );
        default:
          return true;
      }
    });
  });

const normalizeEvents =
  (turnItemPositions: TurnItemPositionStore.TimelinePositions["Service"]) =>
  (events: ReadonlyArray<OrchestrationV2DomainEvent>) => {
    const runOrdinals = new Map(
      events.flatMap((event) =>
        event.type === "run.created" || event.type === "run.updated"
          ? [[event.payload.id, event.payload.ordinal] as const]
          : [],
      ),
    );
    return Effect.forEach(
      events,
      (event) =>
        event.type === "turn-item.updated"
          ? turnItemPositions
              .normalize(
                event.payload,
                event.payload.runId === null ? undefined : runOrdinals.get(event.payload.runId),
              )
              .pipe(Effect.map((payload): OrchestrationV2DomainEvent => ({ ...event, payload })))
          : Effect.succeed(event),
      { concurrency: 1 },
    );
  };

const applyStoredEvents = <PE>(input: {
  readonly sql: SqlClient.SqlClient;
  readonly projectionStore: ProjectionStore.ProjectionStoreV2["Service"];
  readonly participants: EventSinkWriteInput<never, PE>["participants"];
  readonly recordProjectedSequence: EventSinkWriteInput<never, PE>["recordProjectedSequence"];
}) =>
  /* This helper runs for individual orchestration events; the enclosing operation owns the span. */
  Effect.fnUntraced(function* (storedEvents: ReadonlyArray<OrchestrationV2StoredEvent>) {
    const outcomes: RunOutcome[] = [];
    for (const { event } of storedEvents) {
      if (event.type === "run.updated") {
        const outcome = yield* prepareRunOutcome(input.projectionStore, event.payload);
        if (outcome !== undefined) outcomes.push(outcome);
      }
      yield* input.projectionStore.apply(event);
      yield* input.participants.onEventApplied(input.sql, event);
    }
    const sequence = storedEvents.at(-1)?.sequence;
    if (sequence !== undefined) {
      const batch = yield* CurrentProviderBatch;
      if (batch !== undefined) batch.projectedSequence = sequence;
      else yield* input.recordProjectedSequence(sequence);
    }
    return outcomes;
  });

const updateDelegatedCompletionOnly = (
  projectionStore: ProjectionStore.ProjectionStoreV2["Service"],
) =>
  Effect.fnUntraced(function* (
    events: ReadonlyArray<OrchestrationV2DomainEvent>,
    includesRun: (runId: RunId) => boolean,
  ) {
    return yield* Effect.forEach(events, (event) =>
      Effect.gen(function* () {
        if (event.type !== "run.updated" || !includesRun(event.payload.id)) return event;
        const { runs } = yield* projectionStore.getThreadRecords(event.threadId, ["runs"], {
          runIds: [event.payload.id],
        });
        const current = runs[0];
        return current === undefined
          ? event
          : {
              ...event,
              payload: { ...current, delegatedCompletion: event.payload.delegatedCompletion },
            };
      }),
    );
  });

const writeEvents = <CE, PE>(
  input: EventSinkWriteInput<CE, PE>,
  helpers: {
    readonly guardRuntimeClosures: ReturnType<typeof guardRuntimeClosures>;
    readonly normalizeEvents: ReturnType<typeof normalizeEvents>;
    readonly applyStoredEvents: ReturnType<typeof applyStoredEvents<PE>>;
    readonly updateDelegatedCompletionOnly: ReturnType<typeof updateDelegatedCompletionOnly>;
  },
) =>
  Effect.fn("orchestrationV2.EventSink.write")(function* (writeInput: WriteRequest) {
    yield* Effect.annotateCurrentSpan({
      "orchestration_v2.command_id": writeInput.commandId ?? null,
      "orchestration_v2.event_count": writeInput.events.length,
      "orchestration_v2.thread_id": writeInput.events[0]?.threadId ?? null,
    });

    const batch = yield* CurrentProviderBatch;
    const { committed } = yield* input.commitThenPublish(
      input.projectedThreadIds(writeInput.events),
      Effect.gen(function* () {
        if (batch !== undefined) batch.eventCount += writeInput.events.length;
        // Check ownership in the same transaction that claims the native session.
        const imported = writeInput.unlessNativeThreadOwned;
        if (imported?.nativeThreadRef != null) {
          const owners = yield* input.sql`
            SELECT provider_thread_id
            FROM orchestration_v2_projection_provider_threads
            WHERE driver = ${imported.driver}
              AND provider_instance_id = ${imported.providerInstanceId}
              AND thread_id IS NOT ${imported.appThreadId}
              AND json_extract(payload_json, '$.nativeThreadRef.nativeId') = ${imported.nativeThreadRef.nativeId}
            LIMIT 1
          `;
          if (owners.length > 0) return { committed: [], outcomes: [] };
        }
        // Checkpoint capture can finish after a cohort writer reads its parent run.
        // Merge in this transaction so the event log and projection keep that completion.
        const events = writeInput.updateDelegatedCompletionOnly
          ? yield* helpers.updateDelegatedCompletionOnly(writeInput.events, () => true)
          : writeInput.events;
        const { storedEvents: committedEvents, outcomes } = yield* appendNormalizedEvents(
          {
            normalizeEvents: helpers.normalizeEvents,
            guardRuntimeClosures: helpers.guardRuntimeClosures,
            eventStore: input.eventStore,
            applyStoredEvents: helpers.applyStoredEvents,
          },
          events,
          {
            commandId: writeInput.commandId,
            guardPendingRuntimeClosures: writeInput.guardPendingRuntimeClosures,
          },
        );
        yield* input.effectOutbox.enqueue(writeInput.effects);
        return { committed: committedEvents, outcomes };
      }).pipe(Effect.withTracerEnabled(false)),
      ({ committed: committedEvents, outcomes }) =>
        Effect.gen(function* () {
          if (writeInput.effects.length > 0) {
            yield* input.effectOutbox.notifyAvailable(writeInput.effects.length);
          }
          yield* input.publishStoredEvents(committedEvents, outcomes);
        }),
    );
    return committed;
  });

export const makeEventSinkWrite = <CE, PE>(input: EventSinkWriteInput<CE, PE>) => {
  const helpers = {
    guardRuntimeClosures: guardRuntimeClosures(input.projectionStore),
    normalizeEvents: normalizeEvents(input.turnItemPositions),
    applyStoredEvents: applyStoredEvents(input),
    updateDelegatedCompletionOnly: updateDelegatedCompletionOnly(input.projectionStore),
  };
  return {
    ...helpers,
    writeEffect: writeEvents(input, helpers),
  };
};

// The enclosing EventSink span covers both per-batch metric operations.
// Read the pre-image on the writer connection before applying each event, including
// earlier updates in the same transaction. Failed reads must never block a commit.
const prepareRunOutcome = Effect.fnUntraced(function* (
  store: Pick<ProjectionStore.ProjectionStoreV2["Service"], "getRun" | "getThread">,
  run: OrchestrationV2Run,
) {
  if (!isTerminalRunStatus(run.status) || run.status === "rolled_back") return;
  const previous = yield* store
    .getRun(run.threadId, run.id)
    .pipe(Effect.orElseSucceed(() => undefined));
  if (previous === undefined || isTerminalRunStatus(previous.status)) return;

  const delegated =
    run.delegatedTaskId !== undefined ||
    (yield* store.getThread(run.threadId).pipe(
      Effect.map((thread) => thread.lineage.relationshipToParent === "subagent"),
      Effect.orElseSucceed(() => false),
    ));
  return {
    attributes: metricAttributes({
      provider: run.providerInstanceId,
      modelFamily: normalizeModelMetricLabel(run.modelSelection.model),
      outcome: run.status,
      delegated,
    }),
    queueWait:
      run.startedAt === null ? undefined : DateTime.distance(run.requestedAt, run.startedAt),
    duration:
      run.startedAt === null || run.completedAt === null
        ? undefined
        : DateTime.distance(run.startedAt, run.completedAt),
  };
});
