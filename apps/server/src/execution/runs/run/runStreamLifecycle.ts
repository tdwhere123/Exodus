import { makeAssistantStreamingFilter } from "../../policy/messages/assistantStreaming.ts";
import type { ExecutionProviderTurn, ExecutionTurnItem } from "@exodus/contracts/execution";
import type { TurnItemId } from "@exodus/contracts/protocol/identity";
import * as Cause from "effect/Cause";
import type * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import { processBoundToolCallTypes } from "../../policy/runtime/providerRuntimeEvents.ts";
import {
  type ProviderEventRoutingState,
  type ProviderEventRouteIdentity,
  isSettledTurnItemStatus,
  makeProviderEventRoutingState,
} from "../providerEventRouting.ts";
import { type ProviderSettledEvent, interruptLostToolCalls } from "./runSettlement.ts";
import { RunExecutionStartError, RunExecutionIngestError } from "./runExecutionTypes.ts";
import type { captureRunExecutionDependencies } from "./runExecutionDependencies.ts";
import type { makeRunTerminalEvents } from "./runTerminalEvents.ts";
import type { RunExecutionServiceV2StartRootRunInput } from "./runExecutionTypes.ts";

type RunStreamLifecycleParams = Pick<
  Effect.Success<ReturnType<typeof captureRunExecutionDependencies>>,
  "eventSink" | "idAllocator"
> &
  Pick<ReturnType<typeof makeRunTerminalEvents>, "writeFinalRunEvents"> & {
    readonly input: RunExecutionServiceV2StartRootRunInput;
    readonly refreshAfterTurn: Effect.Effect<void>;
    readonly responseStreamingMode: Parameters<typeof makeAssistantStreamingFilter>[0];
  };

function makeFinalizeRootRun<E1>({
  input,
  refreshAfterTurn,
  writeFinalRunEvents,
  rootRunFinalized,
  latestProviderThread,
  workspaceHandedOff,
  streamState,
}: {
  readonly input: RunExecutionServiceV2StartRootRunInput;
  readonly refreshAfterTurn: Effect.Effect<void>;
  readonly writeFinalRunEvents: RunStreamLifecycleParams["writeFinalRunEvents"];
  readonly rootRunFinalized: Ref.Ref<boolean>;
  readonly latestProviderThread: Ref.Ref<RunExecutionServiceV2StartRootRunInput["providerThread"]>;
  readonly workspaceHandedOff: Effect.Effect<boolean, E1>;
  readonly streamState: { idleFlushClosed: boolean };
}) {
  return Effect.fn("RunExecutionService.finalizeRootRun")(function* (
    terminal: ProviderSettledEvent,
    abandonedProviderTurn?: ExecutionProviderTurn,
  ) {
    if (yield* Ref.get(rootRunFinalized)) {
      return;
    }
    const providerThread = yield* Ref.get(latestProviderThread);
    // Runs inside RunExecutionService.finalizeRootRun's span.
    const writeTerminal = Effect.fnUntraced(
      function* (settledTerminal: ProviderSettledEvent) {
        const restoredHandoffs =
          settledTerminal.promptDropped === true && input.loadDroppedInlineHandoffs !== undefined
            ? yield* input.loadDroppedInlineHandoffs()
            : undefined;
        return yield* writeFinalRunEvents({
          run: input.run,
          rootNode: input.rootNode,
          checkpointScope: input.checkpointScope,
          providerThread,
          attempt: input.attempt,
          ...(input.shouldFinalizeRun === undefined
            ? {}
            : { shouldFinalizeRun: input.shouldFinalizeRun }),
          // Stop may commit between the ownership read and this terminal write.
          unlessInterruptRequested: settledTerminal !== terminal,
          ...(input.hasUnpairedRunInterruptRequest === undefined
            ? {}
            : { hasUnpairedRunInterruptRequest: input.hasUnpairedRunInterruptRequest }),
          ...(input.loadRunInterruptReason === undefined
            ? {}
            : { loadRunInterruptReason: input.loadRunInterruptReason }),
          ...(abandonedProviderTurn === undefined ? {} : { abandonedProviderTurn }),
          ...(restoredHandoffs === undefined ? {} : { restoredHandoffs }),
          terminal: settledTerminal,
          failureItemPersisted: settledTerminal.outcome === "failed",
          refreshAfterTurn,
        });
      },
      (effect) =>
        effect.pipe(
          Effect.mapError((cause) => new RunExecutionIngestError({ runId: input.run.id, cause })),
        ),
    );
    // A workspace handoff detaches the session and stops the turn that asked
    // for it: the run completes. The completed write refuses in the same transaction
    // as a stored Stop request, so a racing Stop stays authoritative.
    const handedOff = terminal.outcome === "interrupted" && (yield* workspaceHandedOff);
    if (!handedOff || !(yield* writeTerminal({ ...terminal, outcome: "completed" }))) {
      yield* writeTerminal(terminal);
    }
    if (terminal.outcome !== "completed") {
      streamState.idleFlushClosed = true;
    }
    yield* Ref.set(rootRunFinalized, true);
  });
}

function makeEndWorkLostAfterRootRun<E>({
  eventSink,
  idAllocator,
  input,
  loadLostRootToolCalls,
  openRootToolCalls,
}: {
  readonly eventSink: RunStreamLifecycleParams["eventSink"];
  readonly idAllocator: RunStreamLifecycleParams["idAllocator"];
  readonly input: RunExecutionServiceV2StartRootRunInput;
  readonly loadLostRootToolCalls: Effect.Effect<ReadonlyArray<ExecutionTurnItem>, E>;
  readonly openRootToolCalls: Set<TurnItemId>;
}) {
  // Stop can settle a tool meanwhile; write only while its stored row is unchanged.
  return Effect.fn("RunExecutionService.endWorkLostAfterRootRun")(
    function* (completedAt: DateTime.Utc) {
      const allocateEventId = () => idAllocator.allocate.event({ threadId: input.run.threadId });
      for (const toolCall of yield* loadLostRootToolCalls) {
        yield* eventSink.writeIfTurnItemUnchanged({
          expected: toolCall,
          events: yield* interruptLostToolCalls({
            run: input.run,
            toolCalls: [toolCall],
            completedAt,
            allocateEventId,
          }),
        });
      }
      openRootToolCalls.clear();
    },
    (effect) =>
      effect.pipe(
        Effect.catchCauseIf(
          (cause) => !Cause.hasInterruptsOnly(cause),
          (cause) =>
            Effect.logWarning(
              "orchestration V2 failed to end work lost with the provider runtime",
              { runId: input.run.id, cause },
            ),
        ),
      ),
  );
}

function makeBackgroundToolTracker({
  input,
  inheritedBackgroundTurnItemsById,
  activeBackgroundTurnItems,
  openRootToolCalls,
}: {
  readonly input: RunExecutionServiceV2StartRootRunInput;
  readonly inheritedBackgroundTurnItemsById: ReadonlyMap<
    ExecutionTurnItem["id"],
    ExecutionTurnItem["runId"]
  >;
  readonly activeBackgroundTurnItems: Ref.Ref<ReadonlySet<ExecutionTurnItem["id"]>>;
  readonly openRootToolCalls: Set<TurnItemId>;
}) {
  // Root tool calls may continue producing updates after the turn settles; avoid per-event spans.
  const trackBackgroundToolLifecycle = Effect.fnUntraced(function* (item: ExecutionTurnItem) {
    if (item.threadId !== input.run.threadId) return;
    const belongsToRootRun = item.runId === input.run.id;
    const belongsToInheritedBackgroundItem =
      item.runId !== null && inheritedBackgroundTurnItemsById.get(item.id) === item.runId;
    if (
      !processBoundToolCallTypes.includes(item.type) ||
      (!belongsToRootRun && !belongsToInheritedBackgroundItem)
    )
      return;
    yield* Ref.update(activeBackgroundTurnItems, (current) => {
      const next = new Set(current);
      if (isSettledTurnItemStatus(item.status)) next.delete(item.id);
      else next.add(item.id);
      return next;
    });
    if (isSettledTurnItemStatus(item.status)) openRootToolCalls.delete(item.id);
    else openRootToolCalls.add(item.id);
  });
  const loadLostRootToolCalls = Effect.gen(function* () {
    if (input.loadUnsettledWork === undefined) return [];
    const stored = yield* input.loadUnsettledWork(input.run.threadId);
    return stored.turnItems.filter(
      (item) => openRootToolCalls.has(item.id) && !isSettledTurnItemStatus(item.status),
    );
  });
  return { trackBackgroundToolLifecycle, loadLostRootToolCalls };
}

function makeShouldStopProviderEventIngestion({
  input,
  terminalEvent,
  latestProviderThread,
  activeBackgroundTurnItems,
}: {
  readonly input: RunExecutionServiceV2StartRootRunInput;
  readonly terminalEvent: Ref.Ref<ProviderSettledEvent | null>;
  readonly latestProviderThread: Ref.Ref<RunExecutionServiceV2StartRootRunInput["providerThread"]>;
  readonly activeBackgroundTurnItems: Ref.Ref<ReadonlySet<ExecutionTurnItem["id"]>>;
}) {
  // Only work on this thread may keep its subscription alive.
  const threadHasPendingBackgroundWork = Effect.gen(function* () {
    if (input.session.hasPendingBackgroundWorkForThread === undefined) {
      return false;
    }
    return yield* input.session
      .hasPendingBackgroundWorkForThread(yield* Ref.get(latestProviderThread))
      .pipe(Effect.catchCause(() => Effect.succeed(false)));
  });
  return Effect.gen(function* () {
    const terminal = yield* Ref.get(terminalEvent);
    if (terminal === null) return false;
    if (terminal.outcome !== "completed") {
      // A failed turn can leave background work running in a live provider process.
      return terminal.outcome !== "failed" || !(yield* threadHasPendingBackgroundWork);
    }
    // Background output can outlive root settlement. Drain already owned items.
    const backgroundItems = yield* Ref.get(activeBackgroundTurnItems);
    if (backgroundItems.size > 0) {
      return false;
    }
    return !(yield* threadHasPendingBackgroundWork);
  });
}

const loadInitialRoutingState = Effect.fnUntraced(function* (
  input: RunExecutionServiceV2StartRootRunInput,
) {
  const routeIdentity: ProviderEventRouteIdentity = {
    rootNodeId: input.rootNode.id,
    threadId: input.run.threadId,
    runId: input.run.id,
    attemptId: input.attempt.id,
    providerThreadId: input.providerThread.id,
  };
  const eventSubscription =
    input.session.subscribeEvents === undefined
      ? { events: input.session.events, close: Effect.void }
      : yield* input.session.subscribeEvents;
  const inheritedBackgroundTurnItems = yield* (
    input.loadInheritedBackgroundTurnItems?.() ?? Effect.succeed([])
  ).pipe(
    Effect.onError(() => eventSubscription.close),
    Effect.mapError(
      (cause) =>
        new RunExecutionStartError({
          commandId: input.commandId,
          runId: input.run.id,
          cause,
        }),
    ),
  );
  const inheritedBackgroundTurnItemsById = new Map(
    inheritedBackgroundTurnItems.map((item) => [item.id, item.runId]),
  );
  const eventRouting = yield* Ref.make<ProviderEventRoutingState>(
    makeProviderEventRoutingState({
      identity: routeIdentity,
      inheritedBackgroundTurnItems,
      providerTurnId: input.attempt.providerTurnId,
    }),
  );
  return {
    routeIdentity,
    eventSubscription,
    inheritedBackgroundTurnItemsById,
    eventRouting,
  };
});

export const initializeRunStream = Effect.fnUntraced(function* ({
  eventSink,
  idAllocator,
  writeFinalRunEvents,
  input,
  refreshAfterTurn,
  responseStreamingMode,
}: RunStreamLifecycleParams) {
  const streamState = {
    rootTurnOwnershipChecked: false,
    promptDropped: false,
    idleFlushClosed: false,
  };
  const terminalEvent = yield* Ref.make<ProviderSettledEvent | null>(null);
  const latestTurnItemOrdinal = yield* Ref.make(input.providerTurnOrdinal * 100);
  const latestProviderThread = yield* Ref.make(input.providerThread);
  const latestRootProviderTurn = yield* Ref.make<ExecutionProviderTurn | null>(null);
  const { routeIdentity, eventSubscription, inheritedBackgroundTurnItemsById, eventRouting } =
    yield* loadInitialRoutingState(input);
  const rootRunFinalized = yield* Ref.make(false);
  const activeBackgroundTurnItems = yield* Ref.make<ReadonlySet<ExecutionTurnItem["id"]>>(
    new Set(inheritedBackgroundTurnItemsById.keys()),
  );
  // Open tool calls on the root thread, to end from their stored rows if the runtime is lost.
  const openRootToolCalls = new Set<TurnItemId>();
  const assistantStreaming = makeAssistantStreamingFilter(responseStreamingMode);
  // Set when ingestion ends or finalization settles the run's open items, which a later
  // streaming snapshot must not reopen.
  const workspaceHandedOff = Effect.suspend(() =>
    input.shouldFinalizeRun === undefined || input.hasWorkspaceMoved === undefined
      ? Effect.succeed(false)
      : input.hasWorkspaceMoved(),
  );
  const finalizeRootRun = makeFinalizeRootRun({
    input,
    refreshAfterTurn,
    writeFinalRunEvents,
    rootRunFinalized,
    latestProviderThread,
    workspaceHandedOff,
    streamState,
  });
  const { trackBackgroundToolLifecycle, loadLostRootToolCalls } = makeBackgroundToolTracker({
    input,
    inheritedBackgroundTurnItemsById,
    activeBackgroundTurnItems,
    openRootToolCalls,
  });
  const endWorkLostAfterRootRun = makeEndWorkLostAfterRootRun({
    eventSink,
    idAllocator,
    input,
    loadLostRootToolCalls,
    openRootToolCalls,
  });
  const shouldStopProviderEventIngestion = makeShouldStopProviderEventIngestion({
    input,
    terminalEvent,
    latestProviderThread,
    activeBackgroundTurnItems,
  });
  return {
    terminalEvent,
    latestTurnItemOrdinal,
    latestProviderThread,
    latestRootProviderTurn,
    routeIdentity,
    eventSubscription,
    eventRouting,
    rootRunFinalized,
    assistantStreaming,
    workspaceHandedOff,
    finalizeRootRun,
    loadLostRootToolCalls,
    endWorkLostAfterRootRun,
    trackBackgroundToolLifecycle,
    shouldStopProviderEventIngestion,
    streamState,
  };
});
