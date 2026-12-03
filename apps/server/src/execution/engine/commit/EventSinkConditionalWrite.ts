import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2ProviderThread,
  OrchestrationV2Run,
  OrchestrationV2StoredEvent,
  OrchestrationV2Subagent,
  OrchestrationV2TurnItem,
} from "@exodus/contracts/execution";
import type {
  CommandId,
  ProviderThreadId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

import type * as EffectOutbox from "../journal/EffectOutbox.ts";
import type * as EventStore from "../journal/EventStore.ts";
import * as ProjectionStore from "../projection/ProjectionStore.ts";
import type { RunOutcome } from "../live/RunMetrics.ts";

interface ConditionalWriteDeps<NE, GE, AE, CE> {
  readonly sql: SqlClient.SqlClient;
  readonly eventStore: EventStore.EventStoreV2["Service"];
  readonly effectOutbox: EffectOutbox.EffectOutboxV2["Service"];
  readonly projectedThreadIds: (
    events: ReadonlyArray<OrchestrationV2DomainEvent>,
  ) => ReadonlyArray<ThreadId>;
  readonly commitThenPublish: <A, E, R>(
    threadIds: ReadonlyArray<ThreadId>,
    transaction: Effect.Effect<A, E, R>,
    publish: (committed: A) => Effect.Effect<void>,
  ) => Effect.Effect<A, E | CE, R>;
  readonly normalizeEvents: (
    events: ReadonlyArray<OrchestrationV2DomainEvent>,
  ) => Effect.Effect<ReadonlyArray<OrchestrationV2DomainEvent>, NE>;
  readonly guardUserInputCancellations: (
    events: ReadonlyArray<OrchestrationV2DomainEvent>,
  ) => Effect.Effect<ReadonlyArray<OrchestrationV2DomainEvent>, GE>;
  readonly applyStoredEvents: (
    storedEvents: ReadonlyArray<OrchestrationV2StoredEvent>,
  ) => Effect.Effect<ReadonlyArray<RunOutcome>, AE>;
  readonly publishStoredEvents: (
    events: ReadonlyArray<OrchestrationV2StoredEvent>,
    outcomes: ReadonlyArray<RunOutcome>,
  ) => Effect.Effect<unknown>;
}

export const appendNormalizedEvents = Effect.fn("appendNormalizedEvents")(function* <NE, GE, AE>(
  input: Pick<
    ConditionalWriteDeps<NE, GE, AE, never>,
    "normalizeEvents" | "guardUserInputCancellations" | "eventStore" | "applyStoredEvents"
  >,
  events: ReadonlyArray<OrchestrationV2DomainEvent>,
  options?: {
    readonly commandId?: CommandId | undefined;
    readonly guardPendingUserInputCancellations?: boolean | undefined;
  },
) {
  const normalized = yield* input.normalizeEvents(
    options?.guardPendingUserInputCancellations === true
      ? yield* input.guardUserInputCancellations(events)
      : events,
  );
  const storedEvents = yield* input.eventStore.append({
    ...(options?.commandId === undefined ? {} : { commandId: options.commandId }),
    events: normalized,
  });
  const outcomes = yield* input.applyStoredEvents(storedEvents);
  return { storedEvents, outcomes };
});

const writeIfRunCurrentEffect = <NE, GE, AE, CE>(input: ConditionalWriteDeps<NE, GE, AE, CE>) =>
  Effect.fn("orchestrationV2.EventSink.writeIfRunCurrent")(function* (writeInput: {
    readonly guardPendingUserInputCancellations?: boolean;
    readonly commandId?: CommandId;
    readonly threadId: ThreadId;
    readonly runId: RunId;
    readonly activeAttemptId: RunAttemptId;
    readonly expectedStatus: OrchestrationV2Run["status"];
    readonly unlessInterruptRequested?: {
      readonly requestId: OrchestrationV2TurnItem["id"];
      readonly resultId: OrchestrationV2TurnItem["id"];
    };
    readonly events: ReadonlyArray<OrchestrationV2DomainEvent>;
    readonly effects?: ReadonlyArray<EffectOutbox.PendingOrchestrationEffectV2>;
  }) {
    yield* Effect.annotateCurrentSpan({
      "orchestration_v2.command_id": writeInput.commandId ?? null,
      "orchestration_v2.event_count": writeInput.events.length,
      "orchestration_v2.run_id": writeInput.runId,
      "orchestration_v2.thread_id": writeInput.threadId,
    });

    return yield* input.commitThenPublish(
      [writeInput.threadId, ...input.projectedThreadIds(writeInput.events)],
      Effect.gen(function* () {
        const rows = yield* input.sql<{
          readonly status: string;
          readonly active_attempt_id: string | null;
        }>`
            SELECT
              status,
              json_extract(payload_json, '$.activeAttemptId') AS active_attempt_id
            FROM orchestration_v2_projection_runs
            WHERE run_id = ${writeInput.runId}
              AND thread_id = ${writeInput.threadId}
            LIMIT 1
          `;
        const current = rows[0];
        if (
          current === undefined ||
          current.status !== writeInput.expectedStatus ||
          current.active_attempt_id !== writeInput.activeAttemptId
        ) {
          return {
            committed: false as const,
            storedEvents: [] as ReadonlyArray<OrchestrationV2StoredEvent>,
          };
        }
        if (writeInput.unlessInterruptRequested !== undefined) {
          const { requestId, resultId } = writeInput.unlessInterruptRequested;
          const pending = yield* input.sql<{ readonly pending: number }>`
                SELECT EXISTS (
                  SELECT 1 FROM orchestration_v2_projection_turn_items
                  WHERE thread_id = ${writeInput.threadId} AND turn_item_id = ${requestId}
                ) AND NOT EXISTS (
                  SELECT 1 FROM orchestration_v2_projection_turn_items
                  WHERE thread_id = ${writeInput.threadId} AND turn_item_id = ${resultId}
                ) AS pending
              `;
          if (pending[0]?.pending === 1) {
            return {
              committed: false as const,
              storedEvents: [] as ReadonlyArray<OrchestrationV2StoredEvent>,
            };
          }
        }

        const { storedEvents, outcomes } = yield* appendNormalizedEvents(input, writeInput.events, {
          commandId: writeInput.commandId,
          guardPendingUserInputCancellations: writeInput.guardPendingUserInputCancellations,
        });
        yield* input.effectOutbox.enqueue(writeInput.effects ?? []);
        return { committed: true as const, storedEvents, outcomes };
      }),
      (result) =>
        Effect.gen(function* () {
          if (!result.committed) return;
          if (writeInput.effects !== undefined && writeInput.effects.length > 0) {
            yield* input.effectOutbox.notifyAvailable(writeInput.effects.length);
          }
          yield* input.publishStoredEvents(result.storedEvents, result.outcomes);
        }),
    );
  });

const writeIfProviderThreadOwnerEffect = <NE, GE, AE, CE>(
  input: ConditionalWriteDeps<NE, GE, AE, CE>,
) =>
  Effect.fn("orchestrationV2.EventSink.writeIfProviderThreadOwner")(function* (writeInput: {
    readonly guardPendingUserInputCancellations?: boolean;
    readonly commandId?: CommandId;
    readonly providerThreadId: ProviderThreadId;
    readonly runId: RunId;
    readonly activeAttemptId: RunAttemptId;
    readonly expectedLastRunOrdinal: number;
    readonly events: ReadonlyArray<OrchestrationV2DomainEvent>;
  }) {
    yield* Effect.annotateCurrentSpan({
      "orchestration_v2.command_id": writeInput.commandId ?? null,
      "orchestration_v2.event_count": writeInput.events.length,
      "orchestration_v2.provider_thread_id": writeInput.providerThreadId,
      "orchestration_v2.run_id": writeInput.runId,
      "orchestration_v2.active_attempt_id": writeInput.activeAttemptId,
      "orchestration_v2.expected_last_run_ordinal": writeInput.expectedLastRunOrdinal,
    });

    return yield* input.commitThenPublish(
      input.projectedThreadIds(writeInput.events),
      Effect.gen(function* () {
        const rows = yield* input.sql<{
          readonly active_attempt_id: string | null;
          readonly last_run_ordinal: number | null;
        }>`
            SELECT
              json_extract(r.payload_json, '$.activeAttemptId') AS active_attempt_id,
              p.last_run_ordinal
            FROM orchestration_v2_projection_provider_threads p
            JOIN orchestration_v2_projection_runs r
              ON r.run_id = ${writeInput.runId}
             AND r.thread_id = p.thread_id
            WHERE p.provider_thread_id = ${writeInput.providerThreadId}
            LIMIT 1
          `;
        const current = rows[0];
        if (
          current === undefined ||
          current.active_attempt_id !== writeInput.activeAttemptId ||
          current.last_run_ordinal !== writeInput.expectedLastRunOrdinal
        ) {
          return {
            committed: false as const,
            storedEvents: [] as ReadonlyArray<OrchestrationV2StoredEvent>,
          };
        }

        const { storedEvents, outcomes } = yield* appendNormalizedEvents(input, writeInput.events, {
          commandId: writeInput.commandId,
          guardPendingUserInputCancellations: writeInput.guardPendingUserInputCancellations,
        });
        return { committed: true as const, storedEvents, outcomes };
      }),
      (result) =>
        result.committed
          ? input.publishStoredEvents(result.storedEvents, result.outcomes)
          : Effect.void,
    );
  });

const writeIfStoredPayloadMatches = <NE, GE, AE, CE, E>(
  input: ConditionalWriteDeps<NE, GE, AE, CE>,
  readStoredPayload: Effect.Effect<ReadonlyArray<{ readonly payload_json: string }>, E>,
  expectedJson: string,
  events: ReadonlyArray<OrchestrationV2DomainEvent>,
) =>
  input.commitThenPublish(
    input.projectedThreadIds(events),
    Effect.gen(function* () {
      const rows = yield* readStoredPayload;
      if (rows[0]?.payload_json !== expectedJson) {
        return {
          committed: false as const,
          storedEvents: [] as ReadonlyArray<OrchestrationV2StoredEvent>,
        };
      }

      const { storedEvents, outcomes } = yield* appendNormalizedEvents(input, events);
      return { committed: true as const, storedEvents, outcomes };
    }),
    (result) =>
      result.committed
        ? input.publishStoredEvents(result.storedEvents, result.outcomes)
        : Effect.void,
  );

const writeIfProviderThreadUnchangedEffect = <NE, GE, AE, CE>(
  input: ConditionalWriteDeps<NE, GE, AE, CE>,
) =>
  Effect.fn("orchestrationV2.EventSink.writeIfProviderThreadUnchanged")(function* (writeInput: {
    readonly expected: OrchestrationV2ProviderThread;
    readonly events: ReadonlyArray<OrchestrationV2DomainEvent>;
  }) {
    yield* Effect.annotateCurrentSpan({
      "orchestration_v2.event_count": writeInput.events.length,
      "orchestration_v2.provider_thread_id": writeInput.expected.id,
    });
    const expectedJson = yield* ProjectionStore.encodeProviderThreadPayload(writeInput.expected);
    return yield* writeIfStoredPayloadMatches(
      input,
      input.sql<{ readonly payload_json: string }>`
          SELECT payload_json
          FROM orchestration_v2_projection_provider_threads
          WHERE provider_thread_id = ${writeInput.expected.id}
          LIMIT 1
        `,
      expectedJson,
      writeInput.events,
    );
  });

const writeIfTurnItemUnchangedEffect = <NE, GE, AE, CE>(
  input: ConditionalWriteDeps<NE, GE, AE, CE>,
) =>
  Effect.fn("orchestrationV2.EventSink.writeIfTurnItemUnchanged")(function* (writeInput: {
    readonly expected: OrchestrationV2TurnItem;
    readonly events: ReadonlyArray<OrchestrationV2DomainEvent>;
  }) {
    yield* Effect.annotateCurrentSpan({
      "orchestration_v2.event_count": writeInput.events.length,
      "orchestration_v2.turn_item_id": writeInput.expected.id,
    });
    const expectedJson = yield* ProjectionStore.encodeTurnItemPayload(writeInput.expected);
    return yield* writeIfStoredPayloadMatches(
      input,
      input.sql<{ readonly payload_json: string }>`
          SELECT payload_json
          FROM orchestration_v2_projection_turn_items
          WHERE turn_item_id = ${writeInput.expected.id}
          LIMIT 1
        `,
      expectedJson,
      writeInput.events,
    );
  });

const writeIfSubagentUnchangedEffect = <NE, GE, AE, CE>(
  input: ConditionalWriteDeps<NE, GE, AE, CE>,
) =>
  Effect.fn("orchestrationV2.EventSink.writeIfSubagentUnchanged")(function* (writeInput: {
    readonly expected: OrchestrationV2Subagent;
    readonly events: ReadonlyArray<OrchestrationV2DomainEvent>;
  }) {
    yield* Effect.annotateCurrentSpan({
      "orchestration_v2.event_count": writeInput.events.length,
      "orchestration_v2.subagent_id": writeInput.expected.id,
    });
    const expectedJson = yield* ProjectionStore.encodeSubagentPayload(writeInput.expected);
    return yield* writeIfStoredPayloadMatches(
      input,
      input.sql<{ readonly payload_json: string }>`
          SELECT payload_json
          FROM orchestration_v2_projection_subagents
          WHERE subagent_id = ${writeInput.expected.id}
          LIMIT 1
        `,
      expectedJson,
      writeInput.events,
    );
  });

export const makeEventSinkConditionalWrite = <NE, GE, AE, CE>(
  input: ConditionalWriteDeps<NE, GE, AE, CE>,
) => ({
  writeIfRunCurrentEffect: writeIfRunCurrentEffect(input),
  writeIfProviderThreadOwnerEffect: writeIfProviderThreadOwnerEffect(input),
  writeIfProviderThreadUnchangedEffect: writeIfProviderThreadUnchangedEffect(input),
  writeIfTurnItemUnchangedEffect: writeIfTurnItemUnchangedEffect(input),
  writeIfSubagentUnchangedEffect: writeIfSubagentUnchangedEffect(input),
});
