import {
  CommandId,
  RunAttemptId,
  RunId,
  ThreadId,
  type ProjectId,
} from "@exodus/contracts/protocol/identity";
import {
  ExecutionDomainEvent,
  ExecutionRuntimeRequest,
  ExecutionStoredEvent,
  type ExecutionRun,
  type ExecutionProviderThread,
  type ExecutionTurnItem,
} from "@exodus/contracts/execution";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import { EventSinkTransactionParticipants } from "./EventSinkParticipants.ts";
import { OriginNoticeAdmission } from "../kernel/BindingExecution.ts";
import { makeEventSinkConditionalWrite } from "./EventSinkConditionalWrite.ts";
import { makeEventSinkLive } from "./EventSinkLive.ts";
import { makeEventSinkProviderBatch } from "./EventSinkProviderBatch.ts";
import {
  type CommandJournal,
  EventSinkStreamError,
  EventSinkV2Error,
  EventSinkWriteError,
} from "../kernel/commandJournal.ts";
import { makeEventSinkWrite } from "./EventSinkWrite.ts";

export {
  EventSinkStreamError,
  EventSinkV2Error,
  EventSinkWriteError,
} from "../kernel/commandJournal.ts";
import type { UnsequencedProjectEvent } from "../../platform/sqlite/OrchestrationEventStore.ts";
import { recordRunOutcomes, type RunOutcome } from "../../platform/observability/Metrics.ts";
import * as CommandReceiptStore from "../../protocol/command/UnifiedCommandReceiptStore.ts";
import * as EffectOutbox from "../outbox/EffectOutbox.ts";
import { recordProjectedSequence as projectionWriter } from "../../platform/sqlite/DomainEvents.ts";
import * as EventStore from "../../platform/sqlite/OrchestrationEventStore.ts";
import * as ProjectionStore from "../projection/ProjectionStore.ts";
import * as ProjectStore from "../../workspace/project/store/ProjectStore.ts";
import { tombstoneLiveFormalSources } from "../../source/reader/sourceStore.ts";
import * as TurnItemPositionStore from "../kernel/TurnItemPositionStore.ts";

export interface EventSinkV2Shape extends CommandJournal {
  /** Normalize and persist an ordered group against one transaction; publish after its commit. */
  readonly withProviderBatch: <A, E, R>(
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E | EventSinkV2Error, R>;

  readonly write: (input: {
    /** Return no events if another thread owns this native session at commit time. */
    readonly unlessNativeThreadOwned?: Pick<
      ExecutionProviderThread,
      "driver" | "providerInstanceId" | "appThreadId" | "nativeThreadRef"
    >;
    readonly runtimeActor?: "provider" | "server";
    readonly commandId?: CommandId;
    readonly events: ReadonlyArray<ExecutionDomainEvent>;
  }) => Effect.Effect<ReadonlyArray<ExecutionStoredEvent>, EventSinkV2Error>;
  readonly writeWithEffects: (input: {
    /**
     * Rebuilds each run.updated from the stored row with only its delegatedCompletion replaced.
     * The batch must not also change that run's lifecycle.
     */
    readonly updateDelegatedCompletionOnly?: boolean;
    readonly unlessNativeThreadOwned?: Pick<
      ExecutionProviderThread,
      "driver" | "providerInstanceId" | "appThreadId" | "nativeThreadRef"
    >;
    readonly runtimeActor?: "provider" | "server";
    readonly commandId?: CommandId;
    readonly events: ReadonlyArray<ExecutionDomainEvent>;
    readonly effects: ReadonlyArray<EffectOutbox.PendingExecutionEffect>;
  }) => Effect.Effect<ReadonlyArray<ExecutionStoredEvent>, EventSinkV2Error>;
  readonly writeIfRunCurrent: (input: {
    readonly runtimeActor?: "provider" | "server";
    readonly commandId?: CommandId;
    readonly threadId: ThreadId;
    readonly runId: RunId;
    readonly activeAttemptId: RunAttemptId;
    readonly expectedStatus: ExecutionRun["status"];
    /** Also refuse while this run interrupt request is stored without its result. */
    readonly unlessInterruptRequested?: {
      readonly requestId: ExecutionTurnItem["id"];
      readonly resultId: ExecutionTurnItem["id"];
    };
    readonly events: ReadonlyArray<ExecutionDomainEvent>;
    readonly effects?: ReadonlyArray<EffectOutbox.PendingExecutionEffect>;
  }) => Effect.Effect<
    {
      readonly committed: boolean;
      readonly storedEvents: ReadonlyArray<ExecutionStoredEvent>;
    },
    EventSinkV2Error
  >;
  /** Commits only if the full provider row equals expected; some writers do not advance updatedAt. */
  readonly writeIfProviderThreadUnchanged: (input: {
    readonly expected: ExecutionProviderThread;
    readonly events: ReadonlyArray<ExecutionDomainEvent>;
  }) => Effect.Effect<
    {
      readonly committed: boolean;
      readonly storedEvents: ReadonlyArray<ExecutionStoredEvent>;
    },
    EventSinkV2Error
  >;
  /** Commits only if the stored turn item still equals expected. */
  readonly writeIfTurnItemUnchanged: (input: {
    readonly expected: ExecutionTurnItem;
    readonly events: ReadonlyArray<ExecutionDomainEvent>;
  }) => Effect.Effect<
    {
      readonly committed: boolean;
      readonly storedEvents: ReadonlyArray<ExecutionStoredEvent>;
    },
    EventSinkV2Error
  >;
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
    readonly eventType?: ExecutionDomainEvent["type"];
    /** RPC overflow fails; workers omit this and resync from last delivered sequence. */
    readonly bounded?: boolean;
  }) => Stream.Stream<ExecutionStoredEvent, EventSinkV2Error>;
}

export class EventSinkV2 extends Context.Service<EventSinkV2, EventSinkV2Shape>()(
  "@exodus/server/execution/commit/EventSink/EventSinkV2",
) {}

/** Subscribe at the current watermark on each run; internal tails recover overflow from the journal. */
export const liveDomainEvents = (sink: Pick<EventSinkV2Shape, "latestSequence" | "stream">) =>
  Stream.unwrap(
    Effect.gen(function* () {
      const afterSequence = yield* sink.latestSequence();
      return sink.stream({ afterSequence });
    }),
  ).pipe(Stream.map(({ event }) => event));

const makeWriteContext = Effect.fn("EventSink.writeContext")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const participants = yield* EventSinkTransactionParticipants;
  const commandReceipts = yield* CommandReceiptStore.UnifiedCommandReceiptStore;
  const effectOutbox = yield* EffectOutbox.ExecutionOutbox;
  const eventStore = yield* EventStore.OrchestrationEventStore;
  const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
  const projectStore = yield* ProjectStore.ProjectStoreV2;
  const turnItemPositions = yield* TurnItemPositionStore.TimelinePositions;
  const { publishLiveEvents, stream } = yield* makeEventSinkLive({ eventStore });
  // Recorded before publication, so an interrupted publish cannot lose a committed outcome.
  const publishStoredEvents = (
    events: ReadonlyArray<ExecutionStoredEvent>,
    outcomes: ReadonlyArray<RunOutcome>,
  ) =>
    (events.some(({ event }) => event.type === "run.created" || event.type === "run.updated")
      ? eventStore.notifyExodusCommitted
      : Effect.void
    ).pipe(
      Effect.andThen(recordRunOutcomes(outcomes)),
      Effect.andThen(eventStore.publishCommitted(events)),
      Effect.andThen(publishLiveEvents(events)),
    );

  const recordProjectedSequence = projectionWriter(
    sql,
    ProjectionStore.EXECUTION_PROJECTION_SCHEMA_VERSION,
  );

  const { commitThenPublish, withProviderBatch } = yield* makeEventSinkProviderBatch({
    sql,
    recordProjectedSequence,
  });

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
    commitThenPublish,
    recordProjectedSequence,
    publishStoredEvents,
  });

  const {
    writeIfRunCurrentEffect,
    writeIfProviderThreadUnchangedEffect,
    writeIfTurnItemUnchangedEffect,
  } = makeEventSinkConditionalWrite({
    sql,
    eventStore,
    effectOutbox,
    commitThenPublish,
    normalizeEvents,
    guardRuntimeClosures,
    applyStoredEvents,
    publishStoredEvents,
  });
  return {
    sql,
    participants,
    commandReceipts,
    eventStore,
    effectOutbox,
    projectionStore,
    projectStore,
    commitThenPublish,
    normalizeEvents,
    updateDelegatedCompletionOnly,
    applyStoredEvents,
    publishStoredEvents,
    writeEffect,
    writeIfRunCurrentEffect,
    writeIfProviderThreadUnchangedEffect,
    writeIfTurnItemUnchangedEffect,
    stream,
    withProviderBatch,
  };
});
type EventSinkWriteContext = Effect.Success<ReturnType<typeof makeWriteContext>>;

const layerBase: Layer.Layer<
  EventSinkV2,
  never,
  | CommandReceiptStore.UnifiedCommandReceiptStore
  | EffectOutbox.ExecutionOutbox
  | EventStore.OrchestrationEventStore
  | ProjectionStore.ProjectionStoreV2
  | ProjectStore.ProjectStoreV2
  | SqlClient.SqlClient
  | TurnItemPositionStore.TimelinePositions
> = Layer.effect(
  EventSinkV2,
  Effect.gen(function* () {
    const context = yield* makeWriteContext();
    const {
      eventStore,
      stream,
      withProviderBatch,
      writeEffect,
      writeIfRunCurrentEffect,
      writeIfProviderThreadUnchangedEffect,
      writeIfTurnItemUnchangedEffect,
    } = context;
    const guards = makeReceiptGuards(context);
    const replay = makeReplayOrReject({ ...context, ...guards });
    const accepted = makeAcceptedCommand({ ...context, ...guards, ...replay });
    const threadReceipts = makeThreadReceipts({ ...context, ...guards, ...replay, ...accepted });
    const { commitCommandEffect, commitRejectedCommandEffect } = threadReceipts;
    const { commitProjectCommandEffect, commitRejectedProjectCommandEffect } = makeProjectReceipts({
      ...context,
      ...guards,
      ...replay,
      ...accepted,
      ...threadReceipts,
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
      withProviderBatch,
      write: (input) =>
        writeEffect({ ...input, effects: [] }).pipe(
          mapWriteError(input.events.length, input.commandId),
        ),
      writeWithEffects: (input) =>
        writeEffect(input).pipe(mapWriteError(input.events.length, input.commandId)),
      writeIfRunCurrent: (input) =>
        writeIfRunCurrentEffect(input).pipe(mapWriteError(input.events.length, input.commandId)),
      writeIfProviderThreadUnchanged: (input) =>
        writeIfProviderThreadUnchangedEffect(input).pipe(mapWriteError(input.events.length)),
      writeIfTurnItemUnchanged: (input) =>
        writeIfTurnItemUnchangedEffect(input).pipe(mapWriteError(input.events.length)),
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
    ),
  ),
);

const makeReceiptGuards = (deps: EventSinkWriteContext) => {
  const { sql, commandReceipts, projectionStore } = deps;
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

  // A native closure or source deletion can win after planning. Check inside
  // the receipt transaction before associating a snapshot or queuing effects.
  const commandConflict = Effect.fn("EventSink.commandConflict")(function* (
    input: Parameters<EventSinkV2Shape["commitCommand"]>[0],
  ) {
    if (input.commandType === "thread.fork") {
      for (const event of input.events) {
        if (event.type !== "thread.created" || event.payload.forkedFrom?.type !== "run") continue;
        const source = yield* sql`
            SELECT 1 FROM exodus_threads
            WHERE thread_id = ${event.payload.forkedFrom.threadId} AND deleted_at IS NULL
          `;
        if (source.length === 0) return "Cannot fork a missing or deleted thread.";
      }
    }
    if (
      input.commandType === "runtime-request.respond" ||
      input.commandType === "thread.user-input.dismiss"
    ) {
      for (const event of input.events) {
        if (event.type !== "runtime-request.updated") continue;
        const current = yield* projectionStore.getRuntimeRequest(event.threadId, event.payload.id);
        if (current?.status !== "pending" || !sameInteraction(current, event.payload))
          return "The runtime request changed before the response was committed.";
      }
    }
    return null;
  });

  return { insertFinalReceipt, commandConflict };
};

const makeReplayOrReject = (deps: EventSinkWriteContext & ReturnType<typeof makeReceiptGuards>) => {
  const { commandReceipts, eventStore, insertFinalReceipt, commandConflict } = deps;
  const replayOrReject = Effect.fn("EventSink.replayOrReject")(function* (
    input: Parameters<EventSinkV2Shape["commitCommand"]>[0],
  ) {
    const receiptIdentity = {
      commandId: input.commandId,
      threadId: input.threadId,
      commandType: input.commandType,
      acceptedAt: input.acceptedAt,
    };
    const existing = yield* commandReceipts.lookupForCommit(input.commandId);
    if (existing !== undefined) {
      if (!("threadId" in existing)) {
        return yield* Effect.die(
          new Error(`Command ${input.commandId} already belongs to a project.`),
        );
      }
      const storedEvents = yield* eventStore.readAgentEvents({ commandId: input.commandId }).pipe(
        Stream.runCollect,
        Effect.map((events): ReadonlyArray<ExecutionStoredEvent> => Array.from(events)),
      );
      return {
        receipt: existing,
        storedEvents,
        committed: false as const,
        cancelledEffectIds: [],
      };
    }
    const conflict = yield* commandConflict(input);
    if (conflict !== null) {
      const receipt = yield* insertFinalReceipt({
        ...receiptIdentity,
        resultSequence: yield* eventStore.latestAgentSequence(input.threadId),
        status: "rejected",
        error: conflict,
        resultProof: null,
      });
      return {
        receipt,
        storedEvents: [],
        committed: false as const,
        cancelledEffectIds: [],
      };
    }

    return null;
  });

  return { replayOrReject };
};

const verifyOriginNotice = Effect.fn("EventSink.verifyOriginNotice")(function* (
  input: Parameters<EventSinkV2Shape["commitCommand"]>[0],
) {
  const originNotice = yield* OriginNoticeAdmission;
  if (originNotice !== undefined && input.commandType === "message.dispatch") {
    // Host grants can change independently of the thread lock. Fence the same
    // durable notice inside the transaction that writes its Run and receipt.
    const snapshotId = yield* originNotice.prepare.pipe(
      Effect.mapError(
        (cause) =>
          new EventSinkWriteError({
            commandId: input.commandId,
            eventCount: input.events.length,
            cause,
          }),
      ),
    );
    if (
      originNotice.threadId !== input.threadId ||
      input.commandId !== `server:${originNotice.messageId}` ||
      input.execution?.snapshotId !== snapshotId
    ) {
      return yield* new EventSinkWriteError({
        commandId: input.commandId,
        eventCount: input.events.length,
        cause: "Worker notice no longer matches its frozen execution.",
      });
    }
  }
});

const makeAcceptedCommand = (
  deps: EventSinkWriteContext &
    ReturnType<typeof makeReceiptGuards> &
    ReturnType<typeof makeReplayOrReject>,
) => {
  const {
    sql,
    participants,
    eventStore,
    effectOutbox,
    normalizeEvents,
    updateDelegatedCompletionOnly,
    applyStoredEvents,
    insertFinalReceipt,
    replayOrReject,
  } = deps;
  const commitCommandInTx = Effect.fn("EventSink.commitCommandInTx")(function* (
    input: Parameters<EventSinkV2Shape["commitCommand"]>[0],
  ) {
    const prior = yield* replayOrReject(input);
    if (prior !== null) return prior;
    yield* verifyOriginNotice(input);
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
  });

  return { commitCommandInTx };
};

const makeThreadReceipts = (
  deps: EventSinkWriteContext &
    ReturnType<typeof makeReceiptGuards> &
    ReturnType<typeof makeReplayOrReject> &
    ReturnType<typeof makeAcceptedCommand>,
) => {
  const {
    sql,
    commandReceipts,
    eventStore,
    effectOutbox,
    commitThenPublish,
    publishStoredEvents,
    commitCommandInTx,
  } = deps;
  const commitCommandEffect = Effect.fn("orchestrationV2.EventSink.commitCommand")(function* (
    input: Parameters<EventSinkV2Shape["commitCommand"]>[0],
  ) {
    const result = yield* commitThenPublish(commitCommandInTx(input), (result) =>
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

  const commitRejectedCommandEffect = Effect.fn("execution.EventSink.commitRejectedCommand")(
    function* (input: Parameters<EventSinkV2Shape["commitRejectedCommand"]>[0]) {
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
    },
  );

  return { commitCommandEffect, commitRejectedCommandEffect };
};

const makeProjectReceipts = (
  deps: EventSinkWriteContext &
    ReturnType<typeof makeReceiptGuards> &
    ReturnType<typeof makeReplayOrReject> &
    ReturnType<typeof makeAcceptedCommand> &
    ReturnType<typeof makeThreadReceipts>,
) => {
  const { sql, commandReceipts, eventStore, projectStore, commitThenPublish, insertFinalReceipt } =
    deps;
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

  const commitProjectCommandEffect = Effect.fn("execution.EventSink.commitProjectCommand")(
    function* (input: Parameters<EventSinkV2Shape["commitProjectCommand"]>[0]) {
      const result = yield* commitThenPublish(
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
    "execution.EventSink.commitRejectedProjectCommand",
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

  return { commitProjectCommandEffect, commitRejectedProjectCommandEffect };
};

const sameInteraction = Schema.toEquivalence(
  ExecutionRuntimeRequest.mapFields(
    Struct.pick([
      "id",
      "nodeId",
      "providerTurnId",
      "nativeRequestRef",
      "kind",
      "responseCapability",
      "createdAt",
    ]),
  ),
);
