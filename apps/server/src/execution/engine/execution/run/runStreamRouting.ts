import type { TurnItemId } from "@exodus/contracts/protocol/identity";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import type { ProviderAdapterV2Event } from "../../policy/runtime/providerRuntimeEvents.ts";
import {
  runtimeFailureTerminal,
  runtimeContentIdentity,
} from "../../commit/providerEventNormalization.ts";
import { streamedThreadId, routeProviderEvent } from "../providerEventRouting.ts";
import { detachChildProjection, isTerminalProviderTurnStatus } from "../childRunLifecycle.ts";
import type { captureRunExecutionDependencies } from "./runExecutionDependencies.ts";
import type { initializeRunStream } from "./runStreamLifecycle.ts";
import type { RunExecutionServiceV2StartRootRunInput } from "./runExecutionTypes.ts";

export const makeRunStreamRouting = Effect.fnUntraced(function* ({
  scope,
  providerEventIngestor,
  idAllocator,
  previewAgentActivity,
  turnItemPositions,
  threadCommands,
  terminalEvent,
  latestTurnItemOrdinal,
  latestProviderThread,
  latestRootProviderTurn,
  routeIdentity,
  eventRouting,
  rootRunFinalized,
  providerThreadOwnerLost,
  pendingBackgroundProviderTurns,
  activeChildProviderTurns,
  activeChildSubagents,
  activeBackgroundTurnItems,
  openRunOwnedSubagents,
  childSnapshotPendingWork,
  assistantStreaming,
  finalizeRootRun,
  trackChildLifecycle,
  streamState,
  input,
}: Pick<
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
    | "providerThreadOwnerLost"
    | "pendingBackgroundProviderTurns"
    | "activeChildProviderTurns"
    | "activeChildSubagents"
    | "activeBackgroundTurnItems"
    | "openRunOwnedSubagents"
    | "childSnapshotPendingWork"
    | "assistantStreaming"
    | "finalizeRootRun"
    | "trackChildLifecycle"
    | "streamState"
  > & { readonly input: RunExecutionServiceV2StartRootRunInput }) {
  // Held text writes nothing, so its item would take a position only
  // when finally written, behind every item that began after it.
  const reservedHeldTurnItemIds = new Set<TurnItemId>();
  // Ends once the root turn and the children it drives settle. Background commands such
  // as a dev server keep this consumer alive afterwards and must not pin preview focus.
  const endPreviewActivity = yield* previewAgentActivity.begin(input.run.threadId);
  // Per-event routing and lifecycle bookkeeping share the run's tracing boundary.
  const routeEvent = Effect.fnUntraced(function* (event: ProviderAdapterV2Event) {
    const previous = yield* Ref.get(eventRouting);
    const [accepted, routing] = routeProviderEvent(event, routeIdentity, previous);
    yield* Ref.set(eventRouting, routing);
    if (
      event.type === "subagent.updated" &&
      event.subagent.childThreadId !== null &&
      previous.ownedThreadIds.has(event.subagent.childThreadId) &&
      !routing.ownedThreadIds.has(event.subagent.childThreadId)
    ) {
      const moved = event.subagent;
      const detached = yield* Ref.modify(openRunOwnedSubagents, (current) =>
        detachChildProjection(current, moved),
      );
      yield* Ref.update(
        activeChildSubagents,
        (current) =>
          new Map(
            [...current].filter(
              ([id, threadId]) => !detached.subagentIds.has(id) && threadId !== moved.childThreadId,
            ),
          ),
      );
      yield* Ref.update(
        activeChildProviderTurns,
        (current) => new Set([...current].filter((id) => routing.ownedProviderTurns.has(id))),
      );
      for (const id of pendingBackgroundProviderTurns) {
        if (!routing.ownedProviderTurns.has(id)) {
          pendingBackgroundProviderTurns.delete(id);
        }
      }
      // Routing now rejects the moved thread's snapshots, so none would clear its entry.
      for (const id of childSnapshotPendingWork) {
        if (!routing.ownedProviderThreadIds.has(id)) childSnapshotPendingWork.delete(id);
      }
      yield* Ref.update(
        activeBackgroundTurnItems,
        (current) => new Set([...current].filter((id) => !detached.itemIds.has(id))),
      );
    }
    return { event, accepted };
  });
  // Per-event ingestion avoids adding a span for every provider snapshot.
  const ingestDelivered = Effect.fnUntraced(function* (
    event: ProviderAdapterV2Event,
    deliveredEvent: ProviderAdapterV2Event,
  ) {
    const rootTerminalAlreadySeen = (yield* Ref.get(terminalEvent)) !== null;
    const isRootProviderThreadUpdate =
      event.type === "provider_thread.updated" &&
      event.providerThread.id === input.providerThread.id;
    const storedEvents = yield* providerEventIngestor.ingestNormalized({
      providerSessionId: input.providerSessionId,
      providerInstanceId: input.run.providerInstanceId,
      threadId: input.run.threadId,
      runId: input.run.id,
      nodeId: input.rootNode.id,
      event: deliveredEvent,
      ...(isRootProviderThreadUpdate
        ? rootTerminalAlreadySeen
          ? {
              writeIfProviderThreadOwner: {
                providerThreadId: input.providerThread.id,
                runId: input.run.id,
                activeAttemptId: input.attempt.id,
                expectedLastRunOrdinal: input.run.ordinal,
              },
            }
          : {
              writeIfRunCurrent: {
                runId: input.run.id,
                activeAttemptId: input.attempt.id,
                expectedStatus: "running" as const,
              },
            }
        : {}),
    });
    if (isRootProviderThreadUpdate && rootTerminalAlreadySeen && storedEvents.length === 0) {
      yield* Ref.set(providerThreadOwnerLost, true);
    }
    if (deliveredEvent.type === "content.snapshot") {
      // Track only committed compatibility rows, including child content first shown by idle flush.
      for (const stored of storedEvents) {
        const committed = stored.event;
        if (committed.type === "node.updated")
          yield* trackChildLifecycle(
            { type: "node.updated", driver: deliveredEvent.driver, node: committed.payload },
            true,
          );
        if (committed.type === "turn-item.updated")
          yield* trackChildLifecycle(
            {
              type: "turn_item.updated",
              driver: deliveredEvent.driver,
              turnItem: committed.payload,
            },
            true,
          );
      }
    }
    return storedEvents.length;
  });
  // The timer only wakes ingestion. The flush runs as an ingestion step outside any provider
  // batch, so it stays ordered with routing and snapshots, and a write has committed when
  // it returns.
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
    const rootSettled = yield* Ref.get(rootRunFinalized);
    for (const event of assistantStreaming.takeIdleFlushes(now)) {
      // Settling the root run closed its messages; only children may still stream.
      if (rootSettled && streamedThreadId(event) === input.run.threadId) continue;
      // The held text's child may have been handed to another run since it arrived.
      if (!routeProviderEvent(event, routeIdentity, yield* Ref.get(eventRouting))[0]) continue;
      // A failed write fails ingestion like any provider write.
      yield* ingestDelivered(event, event);
      yield* trackChildLifecycle(event, true);
    }
    yield* scheduleIdleFlush;
  });
  const ingestEvent = Effect.fnUntraced(function* ({
    event,
    accepted,
  }: {
    event: ProviderAdapterV2Event;
    accepted: boolean;
  }) {
    if (!accepted) return;
    if (
      event.type === "provider_turn.updated" &&
      event.providerTurn.runAttemptId === input.attempt.id &&
      event.providerTurn.providerThreadId === input.providerThread.id
    ) {
      yield* Ref.set(latestRootProviderTurn, event.providerTurn);
    }
    let storedEventCount = 0;
    const deliveredEvent = assistantStreaming.filter(
      event,
      DateTime.toEpochMillis(yield* DateTime.now),
    );
    const startedRootTurn =
      event.type === "provider_turn.updated" &&
      event.providerTurn.runAttemptId === input.attempt.id &&
      event.providerTurn.providerThreadId === input.providerThread.id &&
      !isTerminalProviderTurnStatus(event.providerTurn.status) &&
      !streamState.rootTurnOwnershipChecked
        ? event.providerTurn
        : undefined;
    const shouldStartProviderTurn = input.shouldStartProviderTurn;
    if (deliveredEvent && startedRootTurn !== undefined && shouldStartProviderTurn) {
      const [stored, ownership] = yield* threadCommands.withLock(
        input.run.threadId,
        Effect.gen(function* () {
          const count = yield* ingestDelivered(event, deliveredEvent);
          return [count, yield* Effect.result(shouldStartProviderTurn())] as const;
        }),
      );
      storedEventCount = stored;
      // Retry only the ownership read. Release the command lock between attempts so Stop can proceed.
      const owned =
        ownership._tag === "Success"
          ? ownership.success
          : yield* threadCommands
              .withLock(input.run.threadId, Effect.suspend(shouldStartProviderTurn))
              .pipe(Effect.retry({ schedule: Schedule.spaced("250 millis") }));
      streamState.rootTurnOwnershipChecked = true;
      if (!owned) {
        yield* Ref.get(latestProviderThread).pipe(
          Effect.flatMap((providerThread) =>
            input.session.interruptTurn({
              providerThread,
              providerTurnId: startedRootTurn.id,
            }),
          ),
          Effect.catchCauseIf(
            (cause) => !Cause.hasInterruptsOnly(cause),
            (cause) =>
              Effect.logWarning(
                "orchestration V2 failed to interrupt a provider turn that started after Stop",
                { runId: input.run.id, cause },
              ),
          ),
          Effect.forkIn(scope),
        );
      }
    } else if (deliveredEvent) {
      storedEventCount = yield* ingestDelivered(event, deliveredEvent);
    } else {
      const held = heldContentPosition(event, idAllocator);
      if (held && !reservedHeldTurnItemIds.has(held.turnItemId)) {
        yield* turnItemPositions.allocate(held);
        reservedHeldTurnItemIds.add(held.turnItemId);
      }
    }
    if (event.type === "provider_thread.updated") {
      if (event.providerThread.id === input.providerThread.id && storedEventCount > 0) {
        yield* Ref.set(latestProviderThread, event.providerThread);
        streamState.rootSnapshotPendingWork =
          event.pendingBackgroundWork === true ||
          (event.providerThread.pendingBackgroundTasks?.length ?? 0) > 0;
      } else if (event.providerThread.id !== input.providerThread.id) {
        if (event.pendingBackgroundWork === true) {
          childSnapshotPendingWork.add(event.providerThread.id);
        } else if (event.pendingBackgroundWork === false) {
          childSnapshotPendingWork.delete(event.providerThread.id);
        }
      }
    }
    const ordered =
      event.type === "turn_item.updated"
        ? event.turnItem
        : event.type === "content.delta" || event.type === "content.completed"
          ? event
          : null;
    if (ordered && ordered.providerTurnId === (yield* Ref.get(eventRouting)).rootProviderTurnId) {
      yield* Ref.update(latestTurnItemOrdinal, (current) => Math.max(current, ordered.ordinal));
    }
    if (event.type === "turn.terminal" || event.type === "turn.settled") {
      const terminal = event.type === "turn.settled" ? runtimeFailureTerminal(event) : event;
      yield* Ref.set(terminalEvent, terminal);
      yield* finalizeRootRun(terminal);
    }
    if (event.type === "background_work.updated") {
      if (event.pending) {
        pendingBackgroundProviderTurns.add(event.providerTurnId);
      } else {
        pendingBackgroundProviderTurns.delete(event.providerTurnId);
      }
    }
    yield* trackChildLifecycle(event, deliveredEvent !== null);
    yield* scheduleIdleFlush;
  });
  return {
    endPreviewActivity,
    routeEvent,
    idleFlushTicks,
    closeIdleFlush,
    flushIdleAssistantText,
    ingestEvent,
  };
});

function heldContentPosition(
  event: ProviderAdapterV2Event,
  idAllocator: Parameters<typeof runtimeContentIdentity>[0],
) {
  if (event.type === "content.delta") {
    return {
      threadId: event.threadId,
      runId: event.runId,
      turnItemId: runtimeContentIdentity(idAllocator, event).itemId,
    };
  }
  if (
    event.type === "turn_item.updated" &&
    (event.turnItem.type === "assistant_message" || event.turnItem.type === "reasoning") &&
    event.turnItem.streaming
  ) {
    const { threadId, runId, id: turnItemId } = event.turnItem;
    return { threadId, runId, turnItemId };
  }
  return null;
}
