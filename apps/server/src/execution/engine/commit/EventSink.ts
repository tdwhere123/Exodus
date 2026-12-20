import {
  CommandId,
  ProviderThreadId,
  RunAttemptId,
  RunId,
  ThreadId,
  type ProjectId,
} from "@exodus/contracts/protocol/identity";
import {
  OrchestrationV2DomainEvent,
  OrchestrationV2StoredEvent,
  type OrchestrationV2Run,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2Subagent,
  type OrchestrationV2TurnItem,
} from "@exodus/contracts/execution";
import * as ProviderCommitBatch from "./ProviderCommitBatch.ts";
import * as ThreadViewers from "../live/ThreadViewers.ts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import {
  EventSinkTransactionParticipants,
  type CommandExecutionAssociation,
} from "./EventSinkParticipants.ts";
import { makeEventSinkConditionalWrite } from "./EventSinkConditionalWrite.ts";
import { makeEventSinkLive } from "./EventSinkLive.ts";
import { makeEventSinkProviderBatch } from "./EventSinkProviderBatch.ts";
import { EventSinkStreamError, EventSinkV2Error, EventSinkWriteError } from "./EventSinkErrors.ts";
import { makeEventSinkWrite } from "./EventSinkWrite.ts";

export { EventSinkStreamError, EventSinkV2Error, EventSinkWriteError } from "./EventSinkErrors.ts";
import type { UnsequencedProjectEvent } from "../../../platform/sqlite/OrchestrationEventStore.ts";
import { makeRunOutcomeRecorder, type RunOutcome } from "../live/RunMetrics.ts";
import * as CommandReceiptStore from "../../kernel/CommandReceiptStore.ts";
import * as EffectOutbox from "../../outbox/EffectOutbox.ts";
import * as EventStore from "../../../platform/sqlite/OrchestrationEventStore.ts";
import * as ProjectionStore from "../projection/ProjectionStore.ts";
import * as ProjectStore from "../../../workspace/project/store/ProjectStore.ts";
import { tombstoneLiveFormalSources } from "../../../source/reader/sourceStore.ts";
import * as TurnItemPositionStore from "../../kernel/TurnItemPositionStore.ts";

// Projecting `provider-thread.updated` also rewrites its app thread's row.
const projectedThreadIds = (events: ReadonlyArray<OrchestrationV2DomainEvent>) =>
  events.flatMap((event) =>
    event.type === "provider-thread.updated" && event.payload.appThreadId !== null
      ? [event.threadId, event.payload.appThreadId]
      : [event.threadId],
  );

export interface EventSinkV2Shape {
  /** Items that are not provider snapshots, such as a consumer's own control items, never batch. */
  readonly consumeProviderEvents: <A extends { readonly type: string }, E, R, E2, R2>(
    source: Stream.Stream<A, E, R>,
    process: (event: A) => Effect.Effect<void, E2, R2>,
    after: Effect.Effect<boolean, E2, R2>,
    canBatch: Effect.Effect<boolean, never, R2>,
    priority?: ProviderCommitBatch.StreamPriority,
  ) => Effect.Effect<
    void,
    E | E2 | ProviderCommitBatch.CommitBatchError | Schema.SchemaError,
    R | R2
  >;

  /** Normalize and persist an ordered group against one transaction; publish after its commit. */
  readonly withProviderBatch: <A, E, R>(
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E | EventSinkV2Error, R>;

  readonly write: (input: {
    /** Return no events if another thread owns this native session at commit time. */
    readonly unlessNativeThreadOwned?: Pick<
      OrchestrationV2ProviderThread,
      "driver" | "providerInstanceId" | "appThreadId" | "nativeThreadRef"
    >;
    readonly guardPendingRuntimeClosures?: boolean;
    readonly commandId?: CommandId;
    readonly events: ReadonlyArray<OrchestrationV2DomainEvent>;
  }) => Effect.Effect<ReadonlyArray<OrchestrationV2StoredEvent>, EventSinkV2Error>;
  readonly writeWithEffects: (input: {
    /**
     * Rebuilds each run.updated from the stored row with only its delegatedCompletion replaced.
     * The batch must not also change that run's lifecycle.
     */
    readonly updateDelegatedCompletionOnly?: boolean;
    readonly unlessNativeThreadOwned?: Pick<
      OrchestrationV2ProviderThread,
      "driver" | "providerInstanceId" | "appThreadId" | "nativeThreadRef"
    >;
    readonly guardPendingRuntimeClosures?: boolean;
    readonly commandId?: CommandId;
    readonly events: ReadonlyArray<OrchestrationV2DomainEvent>;
    readonly effects: ReadonlyArray<EffectOutbox.PendingExecutionEffect>;
  }) => Effect.Effect<ReadonlyArray<OrchestrationV2StoredEvent>, EventSinkV2Error>;
  readonly writeIfRunCurrent: (input: {
    readonly guardPendingRuntimeClosures?: boolean;
    readonly commandId?: CommandId;
    readonly threadId: ThreadId;
    readonly runId: RunId;
    readonly activeAttemptId: RunAttemptId;
    readonly expectedStatus: OrchestrationV2Run["status"];
    /** Also refuse while this run interrupt request is stored without its result. */
    readonly unlessInterruptRequested?: {
      readonly requestId: OrchestrationV2TurnItem["id"];
      readonly resultId: OrchestrationV2TurnItem["id"];
    };
    readonly events: ReadonlyArray<OrchestrationV2DomainEvent>;
    readonly effects?: ReadonlyArray<EffectOutbox.PendingExecutionEffect>;
  }) => Effect.Effect<
    {
      readonly committed: boolean;
      readonly storedEvents: ReadonlyArray<OrchestrationV2StoredEvent>;
    },
    EventSinkV2Error
  >;
  /** Commits only if the expected attempt and ordinal still own the provider thread, protecting newer attempts. */
  readonly writeIfProviderThreadOwner: (input: {
    readonly guardPendingRuntimeClosures?: boolean;
    readonly commandId?: CommandId;
    readonly providerThreadId: ProviderThreadId;
    readonly runId: RunId;
    readonly activeAttemptId: RunAttemptId;
    readonly expectedLastRunOrdinal: number;
    readonly events: ReadonlyArray<OrchestrationV2DomainEvent>;
  }) => Effect.Effect<
    {
      readonly committed: boolean;
      readonly storedEvents: ReadonlyArray<OrchestrationV2StoredEvent>;
    },
    EventSinkV2Error
  >;
  /** Commits only if the full provider row equals expected; some writers do not advance updatedAt. */
  readonly writeIfProviderThreadUnchanged: (input: {
    readonly expected: OrchestrationV2ProviderThread;
    readonly events: ReadonlyArray<OrchestrationV2DomainEvent>;
  }) => Effect.Effect<
    {
      readonly committed: boolean;
      readonly storedEvents: ReadonlyArray<OrchestrationV2StoredEvent>;
    },
    EventSinkV2Error
  >;
  /** Commits only if the stored turn item still equals expected. */
  readonly writeIfTurnItemUnchanged: (input: {
    readonly expected: OrchestrationV2TurnItem;
    readonly events: ReadonlyArray<OrchestrationV2DomainEvent>;
  }) => Effect.Effect<
    {
      readonly committed: boolean;
      readonly storedEvents: ReadonlyArray<OrchestrationV2StoredEvent>;
    },
    EventSinkV2Error
  >;
  /** Commits only if the stored subagent still equals expected. */
  readonly writeIfSubagentUnchanged: (input: {
    readonly expected: OrchestrationV2Subagent;
    readonly events: ReadonlyArray<OrchestrationV2DomainEvent>;
  }) => Effect.Effect<
    {
      readonly committed: boolean;
      readonly storedEvents: ReadonlyArray<OrchestrationV2StoredEvent>;
    },
    EventSinkV2Error
  >;
  readonly commitCommand: (input: {
    readonly resultProof?: CommandReceiptStore.ThreadCommandReceipt["resultProof"];
    readonly commandId: CommandId;
    readonly threadId: ThreadId;
    readonly commandType: string;
    readonly acceptedAt: DateTime.Utc;
    readonly events: ReadonlyArray<OrchestrationV2DomainEvent>;
    readonly effects: ReadonlyArray<EffectOutbox.PendingExecutionEffect>;
    readonly execution?: CommandExecutionAssociation;
    readonly cancelUnsettledEffects?: Omit<
      Parameters<EffectOutbox.ExecutionOutboxShape["cancelUnsettled"]>[0],
      "threadId"
    >;
    /** Like writeWithEffects' updateDelegatedCompletionOnly, for this run's run.updated only. */
    readonly updateDelegatedCompletionOnlyRunId?: RunId;
  }) => Effect.Effect<
    {
      readonly receipt: CommandReceiptStore.ThreadCommandReceipt;
      readonly storedEvents: ReadonlyArray<OrchestrationV2StoredEvent>;
      readonly committed: boolean;
      readonly cancelledEffectCount: number;
    },
    EventSinkV2Error
  >;
  readonly commitRejectedCommand: (input: {
    readonly commandId: CommandId;
    readonly threadId: ThreadId;
    readonly commandType: string;
    readonly rejectedAt: DateTime.Utc;
    readonly error: string;
  }) => Effect.Effect<CommandReceiptStore.ThreadCommandReceipt, EventSinkV2Error>;
  readonly commitProjectCommand: (input: {
    readonly commandId: CommandId;
    readonly projectId: ProjectId;
    readonly commandType: string;
    readonly acceptedAt: DateTime.Utc;
    readonly event: UnsequencedProjectEvent;
  }) => Effect.Effect<
    { readonly receipt: CommandReceiptStore.ProjectCommandReceipt; readonly committed: boolean },
    EventSinkV2Error
  >;
  readonly commitRejectedProjectCommand: (input: {
    readonly commandId: CommandId;
    readonly projectId: ProjectId;
    readonly commandType: string;
    readonly rejectedAt: DateTime.Utc;
    readonly error: string;
  }) => Effect.Effect<CommandReceiptStore.ProjectCommandReceipt, EventSinkV2Error>;
  readonly stream: (input?: {
    readonly threadId?: ThreadId;
    readonly afterSequence?: number;
    readonly eventType?: OrchestrationV2DomainEvent["type"];
    /** RPC overflow fails; workers omit this and resync from last delivered sequence. */
    readonly bounded?: boolean;
  }) => Stream.Stream<OrchestrationV2StoredEvent, EventSinkV2Error>;
  readonly latestSequence: (input?: {
    readonly threadId?: ThreadId;
  }) => Effect.Effect<number, EventSinkV2Error>;
  readonly readByCommandId: (input: {
    readonly commandId: CommandId;
  }) => Stream.Stream<OrchestrationV2StoredEvent, EventSinkV2Error>;
}

export class EventSinkV2 extends Context.Service<EventSinkV2, EventSinkV2Shape>()(
  "@exodus/server/execution/engine/commit/EventSink/EventSinkV2",
) {}

/** Subscribe at the current watermark on each run; internal tails recover overflow from the journal. */
export const liveDomainEvents = (sink: Pick<EventSinkV2Shape, "latestSequence" | "stream">) =>
  Stream.unwrap(
    Effect.gen(function* () {
      const afterSequence = yield* sink.latestSequence();
      return sink.stream({ afterSequence });
    }),
  ).pipe(Stream.map(({ event }) => event));

const layerBase: Layer.Layer<
  EventSinkV2,
  never,
  | CommandReceiptStore.CommandReceipts
  | EffectOutbox.ExecutionOutbox
  | EventStore.OrchestrationEventStore
  | ProjectionStore.ProjectionStoreV2
  | ProjectStore.ProjectStoreV2
  | SqlClient.SqlClient
  | TurnItemPositionStore.TimelinePositions
  | ThreadViewers.ThreadViewers
> = Layer.effect(
  EventSinkV2,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const participants = yield* EventSinkTransactionParticipants;
    const threadViewers = yield* ThreadViewers.ThreadViewers;
    const commandReceipts = yield* CommandReceiptStore.CommandReceipts;
    const effectOutbox = yield* EffectOutbox.ExecutionOutbox;
    const eventStore = yield* EventStore.OrchestrationEventStore;
    const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
    const projectStore = yield* ProjectStore.ProjectStoreV2;
    const turnItemPositions = yield* TurnItemPositionStore.TimelinePositions;
    const { publishLiveEvents, stream } = yield* makeEventSinkLive({ eventStore });
    const runOutcomes = makeRunOutcomeRecorder((threadId) =>
      // One payload row; unlike the shell, it still resolves a deleted child thread.
      projectionStore
        .getThread(threadId)
        .pipe(Effect.map((thread) => thread.lineage.relationshipToParent === "subagent")),
    );
    // Recorded before publication, so an interrupted publish cannot lose a committed outcome.
    const publishStoredEvents = (
      events: ReadonlyArray<OrchestrationV2StoredEvent>,
      outcomes: ReadonlyArray<RunOutcome>,
    ) =>
      (events.some(({ event }) => event.type === "run.created" || event.type === "run.updated")
        ? eventStore.notifyExodusCommitted
        : Effect.void
      ).pipe(
        Effect.andThen(runOutcomes.record(outcomes)),
        Effect.andThen(eventStore.publishCommitted(events)),
        Effect.andThen(publishLiveEvents(events)),
      );

    // The enclosing write or commit span already traces this projection bookkeeping.
    const recordProjectedSequence = Effect.fnUntraced(function* (sequence: number) {
      const now = DateTime.formatIso(yield* DateTime.now);
      yield* sql`
        INSERT INTO orchestration_v2_projection_metadata (
          projection_name,
          schema_version,
          last_sequence,
          updated_at
        )
        VALUES (
          'thread-projections',
          ${ProjectionStore.ORCHESTRATION_V2_PROJECTION_SCHEMA_VERSION},
          ${sequence},
          ${now}
        )
        ON CONFLICT(projection_name)
        DO UPDATE SET
          schema_version = excluded.schema_version,
          last_sequence = excluded.last_sequence,
          updated_at = excluded.updated_at
      `;
    });

    const { commitThenPublish, withProviderBatch, coordinator } = yield* makeEventSinkProviderBatch(
      {
        sql,
        threadViewers,
        recordProjectedSequence,
      },
    );

    const {
      guardRuntimeClosures,
      normalizeEvents,
      applyStoredEvents,
      updateDelegatedCompletionOnly,
      writeEffect,
    } = makeEventSinkWrite({
      sql,
      eventStore,
      effectOutbox,
      projectionStore,
      turnItemPositions,
      participants,
      runOutcomes,
      projectedThreadIds,
      commitThenPublish,
      recordProjectedSequence,
      publishStoredEvents,
    });

    const {
      writeIfRunCurrentEffect,
      writeIfProviderThreadOwnerEffect,
      writeIfProviderThreadUnchangedEffect,
      writeIfTurnItemUnchangedEffect,
      writeIfSubagentUnchangedEffect,
    } = makeEventSinkConditionalWrite({
      sql,
      eventStore,
      effectOutbox,
      projectedThreadIds,
      commitThenPublish,
      normalizeEvents,
      guardRuntimeClosures,
      applyStoredEvents,
      publishStoredEvents,
    });

    const insertFinalReceipt = Effect.fn("EventSink.insertFinalReceipt")(function* <
      Receipt extends
        | CommandReceiptStore.ThreadCommandReceipt
        | CommandReceiptStore.ProjectCommandReceipt,
    >(receipt: Receipt) {
      if (!(yield* commandReceipts.insertIfAbsent(receipt))) {
        // A competing connection cannot insert after BEGIN IMMEDIATE. If an
        // in-transaction participant did, roll back instead of publishing either result.
        return yield* new EventSinkWriteError({
          commandId: receipt.commandId,
          eventCount: 0,
          cause: "Command receipt appeared during its transaction.",
        });
      }
      return receipt;
    });

    // Planning does not lock the source. Recheck inside the receipt transaction:
    // once deletion commits, maintenance can remove the source's checkpoints.
    const hasMissingForkSource = Effect.fnUntraced(function* (
      events: ReadonlyArray<OrchestrationV2DomainEvent>,
    ) {
      for (const event of events) {
        if (event.type !== "thread.created" || event.payload.forkedFrom?.type !== "run") continue;
        const source = yield* sql`
          SELECT 1 FROM orchestration_v2_projection_threads
          WHERE thread_id = ${event.payload.forkedFrom.threadId} AND deleted_at IS NULL
        `;
        if (source.length === 0) return true;
      }
      return false;
    });

    const commitCommandEffect = Effect.fn("orchestrationV2.EventSink.commitCommand")(function* (
      input: Parameters<EventSinkV2Shape["commitCommand"]>[0],
    ) {
      const result = yield* commitThenPublish(
        [input.threadId, ...projectedThreadIds(input.events)],
        Effect.gen(function* () {
          const existing = yield* commandReceipts.lookupForCommit(input.commandId);
          if (existing !== undefined) {
            if (!("threadId" in existing)) {
              return yield* Effect.die(
                new Error(`Command ${input.commandId} already belongs to a project.`),
              );
            }
            const storedEvents = yield* eventStore
              .readAgentEvents({ commandId: input.commandId })
              .pipe(
                Stream.runCollect,
                Effect.map((events): ReadonlyArray<OrchestrationV2StoredEvent> =>
                  Array.from(events),
                ),
              );
            return {
              receipt: existing,
              storedEvents,
              committed: false as const,
              cancelledEffectIds: [],
            };
          }
          const receiptIdentity = {
            commandId: input.commandId,
            threadId: input.threadId,
            commandType: input.commandType,
            acceptedAt: input.acceptedAt,
          };
          if (
            input.execution !== undefined &&
            !(yield* participants.onCommandExecutionAssociate(sql, input.execution))
          ) {
            return yield* new EventSinkWriteError({
              commandId: input.commandId,
              eventCount: input.events.length,
              cause: "The frozen execution cannot be associated with this Run.",
            });
          }

          if (input.commandType === "thread.fork" && (yield* hasMissingForkSource(input.events))) {
            const receipt = yield* insertFinalReceipt({
              ...receiptIdentity,
              resultSequence: yield* eventStore.latestAgentSequence(input.threadId),
              status: "rejected",
              error: "Cannot fork a missing or deleted thread.",
              resultProof: null,
            });
            return {
              receipt,
              storedEvents: [],
              committed: false as const,
              cancelledEffectIds: [],
            };
          }

          const runId = input.updateDelegatedCompletionOnlyRunId;
          const normalized = yield* normalizeEvents(
            runId === undefined
              ? input.events
              : yield* updateDelegatedCompletionOnly(input.events, (id) => id === runId),
          );
          const storedEvents = yield* eventStore.appendAgentEvents({
            commandId: input.commandId,
            events: normalized,
          });
          // A Stop that changes nothing can still queue the stop of its delegated tasks.
          const sequence =
            storedEvents.at(-1)?.sequence ??
            (input.effects.length === 0
              ? undefined
              : yield* eventStore.latestAgentSequence(input.threadId));
          if (sequence === undefined) {
            return yield* Effect.die(
              new Error(`Command ${input.commandId} produced no orchestration events.`),
            );
          }
          const outcomes = yield* applyStoredEvents(storedEvents);
          const bindingChanges =
            input.commandType === "thread.project.adopt-folder"
              ? yield* participants.onProjectPromoted(
                  sql,
                  input.threadId,
                  input.commandId,
                  input.acceptedAt,
                )
              : [];
          if (bindingChanges.length > 0) yield* eventStore.appendExodusEvents(bindingChanges);
          yield* effectOutbox.enqueue(input.effects);
          const receipt = yield* insertFinalReceipt({
            ...receiptIdentity,
            resultSequence: sequence,
            status: "accepted",
            error: null,
            resultProof: input.resultProof ?? null,
          });
          const cancelledEffectIds =
            input.cancelUnsettledEffects === undefined
              ? []
              : yield* effectOutbox.cancelUnsettled({
                  threadId: input.threadId,
                  ...input.cancelUnsettledEffects,
                });
          return {
            receipt,
            storedEvents,
            outcomes,
            committed: true as const,
            cancelledEffectIds,
            bindingsChanged: bindingChanges.length > 0,
          };
        }),
        (result) =>
          Effect.gen(function* () {
            yield* effectOutbox.signalCancellations(result.cancelledEffectIds);
            if (result.committed && input.effects.length > 0) {
              yield* effectOutbox.notifyAvailable(input.effects.length);
            }
            if (result.committed) {
              yield* publishStoredEvents(result.storedEvents, result.outcomes);
              if (result.bindingsChanged) yield* eventStore.notifyExodusCommitted;
            }
          }),
      );
      return {
        receipt: result.receipt,
        storedEvents: result.storedEvents,
        committed: result.committed,
        cancelledEffectCount: result.cancelledEffectIds.length,
      };
    });

    const commitRejectedCommandEffect = Effect.fn(
      "orchestrationV2.EventSink.commitRejectedCommand",
    )(function* (input: Parameters<EventSinkV2Shape["commitRejectedCommand"]>[0]) {
      return yield* sql.withTransaction(
        Effect.gen(function* () {
          const sequence = yield* eventStore.latestAgentSequence(input.threadId);
          const receipt: CommandReceiptStore.ThreadCommandReceipt = {
            commandId: input.commandId,
            threadId: input.threadId,
            commandType: input.commandType,
            acceptedAt: input.rejectedAt,
            resultSequence: sequence,
            status: "rejected",
            error: input.error,
            resultProof: null,
          };
          const inserted = yield* commandReceipts.insertIfAbsent(receipt);
          if (inserted) {
            return receipt;
          }
          const existing = yield* commandReceipts.getByCommandId(input.commandId);
          return Option.getOrElse(existing, () => receipt);
        }),
      );
    });

    const existingProjectReceipt = (commandId: CommandId) =>
      commandReceipts.getProjectByCommandId(commandId).pipe(
        Effect.flatMap(
          Option.match({
            onNone: () =>
              Effect.fail(`Command ${commandId} was already used by a thread command.` as const),
            onSome: Effect.succeed,
          }),
        ),
      );

    const commitProjectCommandEffect = Effect.fn("orchestrationV2.EventSink.commitProjectCommand")(
      function* (input: Parameters<EventSinkV2Shape["commitProjectCommand"]>[0]) {
        const result = yield* commitThenPublish(
          [],
          Effect.gen(function* () {
            const existing = yield* commandReceipts.lookupForCommit(input.commandId);
            if (existing !== undefined) {
              if (!("projectId" in existing)) {
                return yield* Effect.fail(
                  `Command ${input.commandId} was already used by a thread command.` as const,
                );
              }
              return { receipt: existing, event: undefined };
            }
            const event = yield* eventStore.appendProjectEvent(input.event);
            yield* projectStore.apply(event);
            if (event.type === "project.deleted") {
              yield* tombstoneLiveFormalSources({
                deletedAt: event.payload.deletedAt,
                ownerKind: "project",
                ownerId: event.payload.projectId,
              }).pipe(Effect.provideService(SqlClient.SqlClient, sql));
            }
            const receipt = yield* insertFinalReceipt({
              commandId: input.commandId,
              projectId: input.projectId,
              commandType: input.commandType,
              acceptedAt: input.acceptedAt,
              resultSequence: event.sequence,
              status: "accepted",
              error: null,
            });
            return { receipt, event };
          }),
          (result) =>
            result.event === undefined ? Effect.void : eventStore.publishCommitted([result.event]),
        );
        return { receipt: result.receipt, committed: result.event !== undefined };
      },
    );

    const commitRejectedProjectCommandEffect = Effect.fn(
      "orchestrationV2.EventSink.commitRejectedProjectCommand",
    )(function* (input: Parameters<EventSinkV2Shape["commitRejectedProjectCommand"]>[0]) {
      return yield* sql.withTransaction(
        Effect.gen(function* () {
          const receipt: CommandReceiptStore.ProjectCommandReceipt = {
            commandId: input.commandId,
            projectId: input.projectId,
            commandType: input.commandType,
            acceptedAt: input.rejectedAt,
            resultSequence: yield* eventStore.latestApplicationSequence,
            status: "rejected",
            error: input.error,
          };
          return (yield* commandReceipts.insertIfAbsent(receipt))
            ? receipt
            : yield* existingProjectReceipt(input.commandId);
        }),
      );
    });

    const mapWriteError = (eventCount: number, commandId?: CommandId) =>
      Effect.mapError(
        (cause: unknown) =>
          new EventSinkWriteError({
            eventCount,
            ...(commandId === undefined ? {} : { commandId }),
            cause,
          }),
      );

    const mapStreamError =
      (input?: { readonly threadId?: ThreadId; readonly afterSequence?: number }) =>
      (cause: unknown) =>
        new EventSinkStreamError({
          ...(input?.threadId === undefined ? {} : { threadId: input.threadId }),
          ...(input?.afterSequence === undefined ? {} : { afterSequence: input.afterSequence }),
          cause,
        });

    return EventSinkV2.of({
      consumeProviderEvents: coordinator.consume,
      withProviderBatch,
      write: (input) =>
        writeEffect({ ...input, effects: [] }).pipe(
          mapWriteError(input.events.length, input.commandId),
        ),
      writeWithEffects: (input) =>
        writeEffect(input).pipe(mapWriteError(input.events.length, input.commandId)),
      writeIfRunCurrent: (input) =>
        writeIfRunCurrentEffect(input).pipe(mapWriteError(input.events.length, input.commandId)),
      writeIfProviderThreadOwner: (input) =>
        writeIfProviderThreadOwnerEffect(input).pipe(
          mapWriteError(input.events.length, input.commandId),
        ),
      writeIfProviderThreadUnchanged: (input) =>
        writeIfProviderThreadUnchangedEffect(input).pipe(mapWriteError(input.events.length)),
      writeIfTurnItemUnchanged: (input) =>
        writeIfTurnItemUnchangedEffect(input).pipe(mapWriteError(input.events.length)),
      writeIfSubagentUnchanged: (input) =>
        writeIfSubagentUnchangedEffect(input).pipe(mapWriteError(input.events.length)),
      commitCommand: (input) =>
        commitCommandEffect(input).pipe(mapWriteError(input.events.length, input.commandId)),
      commitRejectedCommand: (input) =>
        commitRejectedCommandEffect(input).pipe(mapWriteError(0, input.commandId)),
      commitProjectCommand: (input) =>
        commitProjectCommandEffect(input).pipe(mapWriteError(1, input.commandId)),
      commitRejectedProjectCommand: (input) =>
        commitRejectedProjectCommandEffect(input).pipe(mapWriteError(0, input.commandId)),
      stream: (input) => stream(input).pipe(Stream.mapError(mapStreamError(input))),
      latestSequence: (input) =>
        eventStore
          .latestAgentSequence(input?.threadId)
          .pipe(Effect.mapError(mapStreamError(input))),
      readByCommandId: (input) =>
        eventStore.readAgentEvents(input).pipe(Stream.mapError(mapStreamError())),
    } satisfies EventSinkV2Shape);
  }),
);

/** Share the worker's outbox instance: enqueue wakeups are in-memory. */
export const layerFromStores = layerBase;

export const layer: Layer.Layer<
  EventSinkV2,
  never,
  EventStore.OrchestrationEventStore | ProjectionStore.ProjectionStoreV2 | SqlClient.SqlClient
> = layerBase.pipe(
  Layer.provide(
    Layer.mergeAll(
      CommandReceiptStore.layer,
      EffectOutbox.layer,
      ProjectStore.layer,
      TurnItemPositionStore.layer,
      ThreadViewers.layer,
    ),
  ),
);
