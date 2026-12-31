import type { TurnItemId, ProviderTurnId } from "@exodus/contracts/protocol/identity";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import type { RuntimeRunEvent } from "../../policy/runtime/providerRuntimeEvents.ts";
import type {
  DeliveredRuntimeEvent,
  IncompleteContentStatus,
} from "../../policy/messages/assistantStreaming.ts";
import { runtimeContentIdentity } from "../../provider/runtimeIdentity.ts";
import { routeProviderEvent } from "../providerEventRouting.ts";
import type { captureRunExecutionDependencies } from "./runExecutionDependencies.ts";
import type { initializeRunStream } from "./runStreamLifecycle.ts";
import type { RunExecutionServiceV2StartRootRunInput } from "./runExecutionTypes.ts";

type RunStreamRoutingParams = Pick<
  Effect.Success<ReturnType<typeof captureRunExecutionDependencies>>,
  | "scope"
  | "providerEventIngestor"
  | "idAllocator"
  | "previewAgentActivity"
  | "turnItemPositions"
  | "threadCommands"
> &
  Pick<
    Effect.Success<ReturnType<typeof initializeRunStream>>,
    | "terminalEvent"
    | "latestTurnItemOrdinal"
    | "latestProviderThread"
    | "latestRootProviderTurn"
    | "routeIdentity"
    | "eventRouting"
    | "rootRunFinalized"
    | "assistantStreaming"
    | "finalizeRootRun"
    | "trackBackgroundToolLifecycle"
    | "streamState"
  > & { readonly input: RunExecutionServiceV2StartRootRunInput };

function makeDeliveredEventIngestor({
  providerEventIngestor,
  input,
  latestRootProviderTurn,
  latestProviderThread,
  trackBackgroundToolLifecycle,
}: Pick<
  RunStreamRoutingParams,
  | "providerEventIngestor"
  | "input"
  | "latestRootProviderTurn"
  | "latestProviderThread"
  | "trackBackgroundToolLifecycle"
>) {
  // Per-event ingestion avoids adding a span for every provider snapshot.
  return Effect.fnUntraced(function* (event: DeliveredRuntimeEvent) {
    const isRootProviderThreadUpdate =
      event.type === "turn.settled" &&
      event.origin === "native" &&
      event.providerThread.id === input.providerThread.id;
    const storedEvents = yield* providerEventIngestor.ingestNormalized({
      providerSessionId: input.providerSessionId,
      providerInstanceId: input.run.providerInstanceId,
      threadId: input.run.threadId,
      runId: input.run.id,
      nodeId: input.rootNode.id,
      event,
      // A delayed tail must never land on a superseded attempt, even if its local route is still open.
      ...(event.type === "content.updated" ||
      isRootProviderThreadUpdate ||
      ((event.type === "interaction.requested" || event.type === "turn.admitted") &&
        event.threadId === input.run.threadId)
        ? {
            writeIfRunCurrent: {
              runId: input.run.id,
              activeAttemptId: input.attempt.id,
              expectedStatus: "running" as const,
            },
          }
        : {}),
    });
    for (const { event: committed } of storedEvents) {
      if (
        committed.type === "provider-turn.updated" &&
        committed.payload.runAttemptId === input.attempt.id &&
        committed.payload.providerThreadId === input.providerThread.id
      ) {
        yield* Ref.set(latestRootProviderTurn, committed.payload);
      }
      if (
        committed.type === "provider-thread.updated" &&
        committed.payload.id === input.providerThread.id
      ) {
        yield* Ref.set(latestProviderThread, committed.payload);
      }
      if (committed.type === "turn-item.updated")
        yield* trackBackgroundToolLifecycle(committed.payload);
    }
    return storedEvents.length;
  });
}

// The timer wakes the consumer so flushes remain ordered with runtime events.
const makeIdleFlushScheduler = Effect.fnUntraced(function* <E>({
  assistantStreaming,
  streamState,
  rootRunFinalized,
  routeIdentity,
  eventRouting,
  ingestDelivered,
}: Pick<
  RunStreamRoutingParams,
  "assistantStreaming" | "streamState" | "rootRunFinalized" | "routeIdentity" | "eventRouting"
> & {
  readonly ingestDelivered: (event: DeliveredRuntimeEvent) => Effect.Effect<number, E, never>;
}) {
  const idleFlushTicks = yield* Queue.dropping<{
    readonly type: "idle_flush";
    readonly at: number;
  }>(1);
  let idleFlushWake: { readonly at: number; readonly fiber: Fiber.Fiber<void> } | undefined;
  const scheduleIdleFlush = Effect.suspend(() => {
    const at = assistantStreaming.nextIdleFlushAt();
    if (
      streamState.idleFlushClosed ||
      at === null ||
      (idleFlushWake !== undefined && idleFlushWake.at <= at)
    )
      return Effect.void;
    const previous = idleFlushWake?.fiber;
    return Effect.gen(function* () {
      if (previous !== undefined) yield* Fiber.interrupt(previous);
      const now = DateTime.toEpochMillis(yield* DateTime.now);
      const fiber = yield* Effect.sleep(Duration.millis(Math.max(0, at - now))).pipe(
        Effect.andThen(Queue.offer(idleFlushTicks, { type: "idle_flush", at })),
        Effect.asVoid,
        Effect.forkDetach,
      );
      idleFlushWake = { at, fiber };
    });
  });
  const closeIdleFlush = Effect.suspend(() => {
    streamState.idleFlushClosed = true;
    const wake = idleFlushWake;
    idleFlushWake = undefined;
    return wake === undefined ? Effect.void : Fiber.interrupt(wake.fiber);
  });
  // Per-tick ingestion avoids adding a span for every idle wake.
  const flushIdleAssistantText = Effect.fnUntraced(function* (wokeAt: number) {
    // A tick means its timer slept until `wokeAt`, but the wall clock can still read up
    // to a millisecond earlier; trusting it would keep the finished wake and never re-arm.
    const now = Math.max(DateTime.toEpochMillis(yield* DateTime.now), wokeAt);
    // A wake due by now has fired; a later deadline needs a new one.
    if (idleFlushWake !== undefined && idleFlushWake.at <= now) idleFlushWake = undefined;
    if (streamState.idleFlushClosed) return;
    if (yield* Ref.get(rootRunFinalized)) return;
    for (const event of assistantStreaming.takeIdleFlushes(now)) {
      if (!routeProviderEvent(event, routeIdentity, yield* Ref.get(eventRouting))[0]) continue;
      // A failed write fails ingestion like any provider write.
      yield* ingestDelivered(event);
    }
    yield* scheduleIdleFlush;
  });
  return { idleFlushTicks, scheduleIdleFlush, closeIdleFlush, flushIdleAssistantText };
});

// Per-event path shares the run's tracing boundary; avoids a span per admitted turn.
const admitRootTurnWithOwnershipCheck = Effect.fnUntraced(function* <E>({
  scope,
  threadCommands,
  input,
  deliveredEvent,
  startedRootTurnId,
  shouldStartProviderTurn,
  streamState,
  latestProviderThread,
  ingestDelivered,
}: Pick<
  RunStreamRoutingParams,
  "scope" | "threadCommands" | "input" | "streamState" | "latestProviderThread"
> & {
  readonly deliveredEvent: DeliveredRuntimeEvent;
  readonly startedRootTurnId: ProviderTurnId;
  readonly shouldStartProviderTurn: NonNullable<
    RunExecutionServiceV2StartRootRunInput["shouldStartProviderTurn"]
  >;
  readonly ingestDelivered: (event: DeliveredRuntimeEvent) => Effect.Effect<number, E, never>;
}) {
  const [stored, ownership] = yield* threadCommands.withLock(
    input.run.threadId,
    Effect.gen(function* () {
      const count = yield* ingestDelivered(deliveredEvent);
      return [count, yield* Effect.result(shouldStartProviderTurn())] as const;
    }),
  );
  // Retry only the ownership read. Release the command lock between attempts so Stop can proceed.
  const owned =
    ownership._tag === "Success"
      ? ownership.success
      : yield* threadCommands
          .withLock(input.run.threadId, Effect.suspend(shouldStartProviderTurn))
          .pipe(Effect.retry({ schedule: Schedule.spaced("250 millis") }));
  streamState.rootTurnOwnershipChecked = true;
  if (!owned || stored === 0)
    yield* interruptLateTurn(input, startedRootTurnId, yield* Ref.get(latestProviderThread)).pipe(
      Effect.forkIn(scope),
    );
  return stored;
});

function makeStreamEventIngestor<E>({
  scope,
  idAllocator,
  turnItemPositions,
  threadCommands,
  terminalEvent,
  latestTurnItemOrdinal,
  latestProviderThread,
  eventRouting,
  assistantStreaming,
  finalizeRootRun,
  streamState,
  input,
  ingestDelivered,
  scheduleIdleFlush,
  endPreviewActivity,
}: Pick<
  RunStreamRoutingParams,
  | "scope"
  | "idAllocator"
  | "turnItemPositions"
  | "threadCommands"
  | "terminalEvent"
  | "latestTurnItemOrdinal"
  | "latestProviderThread"
  | "eventRouting"
  | "assistantStreaming"
  | "finalizeRootRun"
  | "streamState"
  | "input"
> & {
  readonly ingestDelivered: (event: DeliveredRuntimeEvent) => Effect.Effect<number, E, never>;
  readonly scheduleIdleFlush: Effect.Effect<void>;
  readonly endPreviewActivity: Effect.Effect<void>;
}) {
  // Held text writes nothing, so its item would take a position only
  // when finally written, behind every item that began after it.
  const reservedHeldTurnItemIds = new Set<TurnItemId>();
  // Per-event routing avoids allocating a span per provider delta.
  return Effect.fnUntraced(function* ({
    event,
    accepted,
    now,
  }: {
    event: RuntimeRunEvent;
    accepted: boolean;
    now: number;
  }) {
    if (!accepted) return;
    let storedEventCount = 0;
    const deliveredEvent = assistantStreaming.filter(event, now);
    const startedRootTurnId =
      event.type === "turn.admitted" && !streamState.rootTurnOwnershipChecked
        ? event.providerTurnId
        : undefined;
    const shouldStartProviderTurn = input.shouldStartProviderTurn;
    if (deliveredEvent && startedRootTurnId !== undefined && shouldStartProviderTurn) {
      storedEventCount = yield* admitRootTurnWithOwnershipCheck({
        scope,
        threadCommands,
        input,
        deliveredEvent,
        startedRootTurnId,
        shouldStartProviderTurn,
        streamState,
        latestProviderThread,
        ingestDelivered,
      });
    } else if (deliveredEvent) {
      storedEventCount = yield* ingestDelivered(deliveredEvent);
    } else {
      const held = heldContentPosition(event, idAllocator);
      if (held && !reservedHeldTurnItemIds.has(held.turnItemId)) {
        yield* turnItemPositions.allocate(held);
        reservedHeldTurnItemIds.add(held.turnItemId);
      }
    }
    const ordered = "ordinal" in event ? event : null;
    if (ordered && ordered.providerTurnId === (yield* Ref.get(eventRouting)).rootProviderTurnId) {
      yield* Ref.update(latestTurnItemOrdinal, (current) => Math.max(current, ordered.ordinal));
    }
    // A rejected native snapshot cannot authorize control or Run finalization.
    // Host settlements have no snapshot; their final write checks the active attempt.
    if (event.type === "turn.settled" && (event.origin === "host" || storedEventCount > 0)) {
      yield* Ref.set(terminalEvent, event);
      yield* finalizeRootRun(event);
      yield* endPreviewActivity;
    }
    yield* scheduleIdleFlush;
  });
}

export const makeRunStreamRouting = Effect.fnUntraced(function* (params: RunStreamRoutingParams) {
  // Ends once the root turn settles. Background commands such
  // as a dev server keep this consumer alive afterwards and must not pin preview focus.
  const endPreviewActivity = yield* params.previewAgentActivity.begin(params.input.run.threadId);
  const ingestDelivered = makeDeliveredEventIngestor(params);
  const flushContinuousTail = Effect.fnUntraced(function* (
    trigger:
      | { readonly before: RuntimeRunEvent; readonly now: number }
      | { readonly endedBy: IncompleteContentStatus; readonly now?: number },
  ) {
    if ("before" in trigger && params.assistantStreaming.nextIdleFlushAt() === null) return;
    const pending =
      "endedBy" in trigger
        ? params.assistantStreaming.endOpen(
            trigger.endedBy,
            trigger.now === undefined ? yield* DateTime.now : DateTime.makeUnsafe(trigger.now),
          )
        : params.assistantStreaming.takeBefore(trigger.before, trigger.now);
    if (pending.length === 0) return;
    const routing = yield* Ref.get(params.eventRouting);
    for (const held of pending) {
      if (routeProviderEvent(held, params.routeIdentity, routing)[0]) yield* ingestDelivered(held);
    }
  });
  // Per-event routing and lifecycle bookkeeping share the run's tracing boundary.
  const routeEvent = Effect.fnUntraced(function* (event: RuntimeRunEvent) {
    const previous = yield* Ref.get(params.eventRouting);
    const [accepted, routing] = routeProviderEvent(event, params.routeIdentity, previous);
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    // Flush against the still-open route, before an accepted settlement closes it.
    if (accepted) {
      // Failure recovery also needs this flag if writing the last text snapshot fails.
      if (event.type === "turn.settled" && event.promptDropped === true)
        params.streamState.promptDropped = true;
      const endedBy =
        event.type !== "turn.settled"
          ? undefined
          : event.outcome === "failed" || event.outcome === "cancelled"
            ? event.outcome
            : "interrupted";
      yield* flushContinuousTail(endedBy ? { endedBy, now } : { before: event, now });
    }
    if (routing !== previous) yield* Ref.set(params.eventRouting, routing);
    return { event, accepted, now };
  });
  const { idleFlushTicks, scheduleIdleFlush, closeIdleFlush, flushIdleAssistantText } =
    yield* makeIdleFlushScheduler({ ...params, ingestDelivered });
  const ingestEvent = makeStreamEventIngestor({
    ...params,
    ingestDelivered,
    scheduleIdleFlush,
    endPreviewActivity,
  });
  return {
    endPreviewActivity,
    routeEvent,
    flushContinuousTail,
    idleFlushTicks,
    closeIdleFlush,
    flushIdleAssistantText,
    ingestEvent,
  };
});

function heldContentPosition(
  event: RuntimeRunEvent,
  idAllocator: Parameters<typeof runtimeContentIdentity>[0],
) {
  if (event.type === "content.updated" && event.phase === "delta") {
    return {
      threadId: event.threadId,
      runId: event.runId,
      turnItemId: runtimeContentIdentity(idAllocator, event).itemId,
    };
  }
  return null;
}

function interruptLateTurn(
  input: RunExecutionServiceV2StartRootRunInput,
  providerTurnId: ProviderTurnId,
  providerThread: RunExecutionServiceV2StartRootRunInput["providerThread"],
) {
  return input.session.interruptTurn({ providerThread, providerTurnId }).pipe(
    Effect.catchCauseIf(
      (cause) => !Cause.hasInterruptsOnly(cause),
      (cause) =>
        Effect.logWarning("Failed to interrupt a provider turn that started after Stop", {
          runId: input.run.id,
          cause,
        }),
    ),
  );
}
