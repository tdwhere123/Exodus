import { makeAssistantStreamingFilter } from "../../policy/messages/assistantStreaming.ts";
import type {
  OrchestrationV2ExecutionNode,
  OrchestrationV2ProviderTurn,
  OrchestrationV2Subagent,
  OrchestrationV2TurnItem,
} from "@exodus/contracts/execution";
import type {
  NodeId,
  ProviderThreadId,
  ProviderTurnId,
  ThreadId,
  TurnItemId,
} from "@exodus/contracts/protocol/identity";
import * as Cause from "effect/Cause";
import type * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import type * as ProviderAdapter from "@exodus/provider-core/server/ProviderAdapter";
import {
  type ProviderEventRoutingState,
  type ProviderEventRouteIdentity,
  backgroundCapableTurnItemTypes,
  isSettledTurnItemStatus,
  makeProviderEventRoutingState,
} from "../providerEventRouting.ts";
import {
  type ProviderTerminalEvent,
  isTerminalProviderTurnStatus,
  isSettledSubagentStatus,
  processBoundToolCallTypes,
  isOpenExecutionNodeStatus,
  isRunOwnedSubagentTerminalStatus,
  childTurnsContinue,
  emptyOpenRunOwnedSubagentProjection,
  withLinkedChildThreadId,
  cascadeTerminalizeRunOwnedSubagents,
  interruptLostToolCalls,
  trackSubagentUpdate,
} from "../childRunLifecycle.ts";
import { RunExecutionStartError, RunExecutionIngestError } from "./runExecutionTypes.ts";
import type { captureRunExecutionDependencies } from "./runExecutionDependencies.ts";
import type { makeRunTerminalEvents } from "./runTerminalEvents.ts";
import type { RunExecutionServiceV2StartRootRunInput } from "./runExecutionTypes.ts";

export const initializeRunStream = Effect.fnUntraced(function* ({
  eventSink,
  idAllocator,
  writeFinalRunEvents,
  input,
  refreshAfterTurn,
  responseStreamingMode,
}: Pick<
  Effect.Success<ReturnType<typeof captureRunExecutionDependencies>>,
  "eventSink" | "idAllocator"
> &
  Pick<ReturnType<typeof makeRunTerminalEvents>, "writeFinalRunEvents"> & {
    readonly input: RunExecutionServiceV2StartRootRunInput;
    readonly refreshAfterTurn: Effect.Effect<void>;
    readonly responseStreamingMode: Parameters<typeof makeAssistantStreamingFilter>[0];
  }) {
  const streamState = {
    rootSnapshotPendingWork: false,
    rootTurnOwnershipChecked: false,
    idleFlushClosed: false,
  };
  const terminalEvent = yield* Ref.make<ProviderTerminalEvent | null>(null);
  const latestTurnItemOrdinal = yield* Ref.make(input.providerTurnOrdinal * 100);
  const latestProviderThread = yield* Ref.make(input.providerThread);
  const latestRootProviderTurn = yield* Ref.make<OrchestrationV2ProviderTurn | null>(null);
  const routeIdentity: ProviderEventRouteIdentity = {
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
      ...(input.relatedThreadIds === undefined ? {} : { relatedThreadIds: input.relatedThreadIds }),
      ...(input.relatedProviderThreadIds === undefined
        ? {}
        : { relatedProviderThreadIds: input.relatedProviderThreadIds }),
    }),
  );
  const rootTerminalSeen = yield* Ref.make(false);
  const rootRunFinalized = yield* Ref.make(false);
  const providerThreadOwnerLost = yield* Ref.make(false);
  const pendingBackgroundProviderTurns = new Set<ProviderTurnId>();
  const activeChildProviderTurns = yield* Ref.make<ReadonlySet<ProviderTurnId>>(new Set());
  const activeChildSubagents = yield* Ref.make<ReadonlyMap<NodeId, ThreadId>>(new Map());
  const activeBackgroundTurnItems = yield* Ref.make<ReadonlySet<OrchestrationV2TurnItem["id"]>>(
    new Set(inheritedBackgroundTurnItemsById.keys()),
  );
  const openRunOwnedSubagents = yield* Ref.make(emptyOpenRunOwnedSubagentProjection());
  // Open tool calls on the root thread, to end from their stored rows if the runtime is lost.
  const openRootToolCalls = new Set<TurnItemId>();
  // The last stored root snapshot still reports background work, by flag or task roster.
  // Owned child threads whose last snapshot reported pending work, such as a queued native
  // continuation. Unlike the root's, these must hold the stream past owner loss.
  const childSnapshotPendingWork = new Set<ProviderThreadId>();
  const assistantStreaming = makeAssistantStreamingFilter(responseStreamingMode);
  // Set when ingestion ends or finalization settles the run's open items, which a later
  // streaming snapshot must not reopen.
  const workspaceHandedOff = Effect.suspend(() =>
    input.shouldFinalizeRun === undefined || input.hasWorkspaceMoved === undefined
      ? Effect.succeed(false)
      : input.hasWorkspaceMoved(),
  );
  const finalizeRootRun = Effect.fn("RunExecutionService.finalizeRootRun")(function* (
    terminal: ProviderTerminalEvent,
    abandonedProviderTurn?: OrchestrationV2ProviderTurn,
  ) {
    if (yield* Ref.get(rootRunFinalized)) {
      return;
    }
    const providerThread = yield* Ref.get(latestProviderThread);
    const openSubagents = yield* Ref.get(openRunOwnedSubagents);
    const writeTerminal = Effect.fnUntraced(
      function* (settledTerminal: ProviderTerminalEvent) {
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
            : {
                shouldFinalizeRun: input.shouldFinalizeRun,
                // Stop may commit between the ownership read and this
                // terminal write. Gate the events and checkpoint together.
                writeIfRunCurrent: {
                  activeAttemptId: input.attempt.id,
                  expectedStatus: "running" as const,
                  unlessInterruptRequested: settledTerminal !== terminal,
                },
              }),
          ...(input.hasUnpairedRunInterruptRequest === undefined
            ? {}
            : {
                hasUnpairedRunInterruptRequest: input.hasUnpairedRunInterruptRequest,
              }),
          ...(input.loadRunInterruptReason === undefined
            ? {}
            : { loadRunInterruptReason: input.loadRunInterruptReason }),
          openRunOwnedSubagents: openSubagents,
          openRunOwnedSubagentsTerminal: terminal,
          ...(abandonedProviderTurn === undefined ? {} : { abandonedProviderTurn }),
          ...(restoredHandoffs === undefined ? {} : { restoredHandoffs }),
          terminal: settledTerminal,
          failureItemPersisted: settledTerminal.status === "failed",
          refreshAfterTurn,
        });
      },
      (effect) =>
        effect.pipe(
          Effect.mapError((cause) => new RunExecutionIngestError({ runId: input.run.id, cause })),
        ),
    );
    // A workspace handoff detaches the session and stops the turn that asked
    // for it: the run completes, while its native subagents still settle
    // as interrupted. The completed write refuses in the same transaction
    // as a stored Stop request, so a racing Stop stays authoritative.
    const handedOff = terminal.status === "interrupted" && (yield* workspaceHandedOff);
    if (!handedOff || !(yield* writeTerminal({ ...terminal, status: "completed" }))) {
      yield* writeTerminal(terminal);
    }
    if (isRunOwnedSubagentTerminalStatus(terminal.status) && !childTurnsContinue(terminal)) {
      yield* Ref.set(openRunOwnedSubagents, emptyOpenRunOwnedSubagentProjection());
      streamState.idleFlushClosed = true;
    }
    yield* Ref.set(rootRunFinalized, true);
  });
  // The stored rows of the work this run still tracks as open on the given threads.
  const loadTrackedWork = Effect.fn("RunExecutionService.loadTrackedWork")(function* (
    threadIds: Iterable<ThreadId>,
  ) {
    const open = yield* Ref.get(openRunOwnedSubagents);
    const subagents = new Map<NodeId, OrchestrationV2Subagent>();
    const nodes = new Map<NodeId, OrchestrationV2ExecutionNode>();
    const turnItems = new Map<TurnItemId, OrchestrationV2TurnItem>();
    if (input.loadUnsettledWork === undefined) return { subagents, nodes, turnItems };
    const trackedItemIds = new Set<TurnItemId>([
      ...openRootToolCalls.keys(),
      ...open.childTurnItems.keys(),
      ...[...open.turnItems.values()].map((item) => item.id),
    ]);
    for (const threadId of new Set(threadIds)) {
      const stored = yield* input.loadUnsettledWork(
        threadId,
        [...open.nodes.values(), ...open.subagents.values()]
          .filter((record) => record.threadId === threadId)
          .map((record) => record.id),
      );
      for (const subagent of stored.subagents) {
        if (open.subagents.has(subagent.id) && !isSettledSubagentStatus(subagent.status)) {
          subagents.set(subagent.id, subagent);
        }
      }
      for (const node of stored.nodes) {
        if (open.nodes.has(node.id) && isOpenExecutionNodeStatus(node.status)) {
          nodes.set(node.id, node);
        }
      }
      for (const item of stored.turnItems) {
        if (trackedItemIds.has(item.id) && !isSettledTurnItemStatus(item.status)) {
          turnItems.set(item.id, item);
        }
      }
    }
    return { subagents, nodes, turnItems };
  });
  const loadLostRootToolCalls = loadTrackedWork([input.run.threadId]).pipe(
    Effect.map(({ turnItems }) =>
      [...turnItems.values()].filter((item) => openRootToolCalls.has(item.id)),
    ),
  );
  // Subagents and tool calls that outlived the root run die with the provider runtime. Stop
  // can settle them meanwhile, so each write holds only while its stored row is unchanged.
  const endWorkLostAfterRootRun = Effect.fn("RunExecutionService.endWorkLostAfterRootRun")(
    function* (completedAt: DateTime.Utc) {
      const allocateEventId = () => idAllocator.allocate.event({ threadId: input.run.threadId });
      const open = yield* Ref.get(openRunOwnedSubagents);
      const stored = yield* loadTrackedWork([
        input.run.threadId,
        ...[
          ...open.subagents.values(),
          ...open.nodes.values(),
          ...open.childTurnItems.values(),
        ].map((record) => record.threadId),
      ]);
      for (const subagent of stored.subagents.values()) {
        const subagentItemId = open.turnItems.get(subagent.id)?.id;
        const subagentItem =
          subagentItemId === undefined ? undefined : stored.turnItems.get(subagentItemId);
        const events = yield* cascadeTerminalizeRunOwnedSubagents({
          run: input.run,
          open: {
            subagents: new Map([[subagent.id, subagent]]),
            turnItems: new Map(
              subagentItem?.type === "subagent" ? [[subagent.id, subagentItem]] : [],
            ),
            childTurnItems: new Map(
              [...stored.turnItems].filter(
                ([id, item]) =>
                  open.childTurnItems.has(id) && item.threadId === subagent.childThreadId,
              ),
            ),
            nodes: new Map(
              [...stored.nodes].filter(
                ([id, node]) => id === subagent.id || node.threadId === subagent.childThreadId,
              ),
            ),
            linkedChildThreadIds: new Set(
              subagent.childThreadId === null ? [] : [subagent.childThreadId],
            ),
          },
          status: "failed",
          completedAt,
          allocateEventId,
        });
        yield* eventSink.writeIfSubagentUnchanged({ expected: subagent, events });
      }
      for (const toolCall of stored.turnItems.values()) {
        if (!openRootToolCalls.has(toolCall.id)) continue;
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
      yield* Ref.set(openRunOwnedSubagents, emptyOpenRunOwnedSubagentProjection());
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
  // Runs for every provider event, including streamed text updates; avoid a per-event span.
  const trackChildLifecycle = Effect.fnUntraced(function* (
    event: ProviderAdapter.ProviderAdapterV2Event,
    deliverable: boolean,
  ) {
    const routing = yield* Ref.get(eventRouting);
    if (event.type === "provider_turn.updated") {
      const isRoot =
        event.providerTurn.runAttemptId === input.attempt.id ||
        event.providerTurn.id === routing.rootProviderTurnId;
      if (!isRoot) {
        yield* Ref.update(activeChildProviderTurns, (current) => {
          const next = new Set(current);
          if (isTerminalProviderTurnStatus(event.providerTurn.status)) {
            next.delete(event.providerTurn.id);
          } else {
            next.add(event.providerTurn.id);
          }
          return next;
        });
      }
    }
    if (event.type === "subagent.updated") {
      yield* trackSubagentUpdate(
        event,
        input.run,
        routing,
        activeChildSubagents,
        openRunOwnedSubagents,
      );
    }
    if (event.type === "node.updated") {
      const belongsToRootSubagent =
        event.node.kind === "subagent" && event.node.runId === input.run.id;
      const belongsToOwnedChildThread =
        event.node.threadId !== input.run.threadId &&
        routing.ownedThreadIds.has(event.node.threadId);
      if (
        !belongsToRootSubagent &&
        !(
          belongsToOwnedChildThread &&
          (event.node.runId === null || event.node.runId === input.run.id)
        )
      ) {
        return;
      }
      yield* Ref.update(openRunOwnedSubagents, (current) => {
        const nodes = new Map(current.nodes);
        if (isOpenExecutionNodeStatus(event.node.status)) {
          nodes.set(event.node.id, event.node);
        } else {
          nodes.delete(event.node.id);
        }
        return { ...current, nodes };
      });
    }
    if (event.type === "turn_item.updated") {
      const belongsToRootRun = event.turnItem.runId === input.run.id;
      const belongsToOwnedChildThread =
        event.turnItem.threadId !== input.run.threadId &&
        routing.ownedThreadIds.has(event.turnItem.threadId);
      const belongsToInheritedBackgroundItem =
        event.turnItem.threadId === input.run.threadId &&
        event.turnItem.runId !== null &&
        inheritedBackgroundTurnItemsById.get(event.turnItem.id) === event.turnItem.runId;
      if (
        backgroundCapableTurnItemTypes.has(event.turnItem.type) &&
        (belongsToRootRun || belongsToOwnedChildThread || belongsToInheritedBackgroundItem)
      ) {
        yield* Ref.update(activeBackgroundTurnItems, (current) => {
          const next = new Set(current);
          if (isSettledTurnItemStatus(event.turnItem.status)) {
            next.delete(event.turnItem.id);
          } else {
            next.add(event.turnItem.id);
          }
          return next;
        });
        if (
          event.turnItem.threadId === input.run.threadId &&
          processBoundToolCallTypes.has(event.turnItem.type)
        ) {
          if (isSettledTurnItemStatus(event.turnItem.status)) {
            openRootToolCalls.delete(event.turnItem.id);
          } else {
            openRootToolCalls.add(event.turnItem.id);
          }
        }
      }
      if (
        belongsToOwnedChildThread &&
        (event.turnItem.runId === null || belongsToRootRun) &&
        deliverable
      ) {
        yield* Ref.update(openRunOwnedSubagents, (current) => {
          const childTurnItems = new Map(current.childTurnItems);
          if (isSettledTurnItemStatus(event.turnItem.status)) {
            childTurnItems.delete(event.turnItem.id);
          } else {
            childTurnItems.set(event.turnItem.id, event.turnItem);
          }
          return { ...current, childTurnItems };
        });
      }
      if (belongsToRootRun && event.turnItem.type === "subagent") {
        const subagentItem = event.turnItem;
        yield* Ref.update(openRunOwnedSubagents, (current) => {
          const withLink = withLinkedChildThreadId(current, subagentItem.childThreadId);
          const turnItems = new Map(withLink.turnItems);
          if (isSettledTurnItemStatus(subagentItem.status)) {
            turnItems.delete(subagentItem.subagentId);
          } else {
            turnItems.set(subagentItem.subagentId, subagentItem);
          }
          return { ...withLink, turnItems };
        });
      }
    }
  });
  const agentTurnsSettled = Effect.gen(function* () {
    if (!(yield* Ref.get(rootTerminalSeen))) {
      return false;
    }
    const terminal = yield* Ref.get(terminalEvent);
    if (terminal !== null && terminal.status !== "completed" && !childTurnsContinue(terminal)) {
      return true;
    }
    if (pendingBackgroundProviderTurns.size > 0) {
      return false;
    }
    const childProviderTurns = yield* Ref.get(activeChildProviderTurns);
    if (childProviderTurns.size > 0) {
      return false;
    }
    const childSubagents = yield* Ref.get(activeChildSubagents);
    return childSubagents.size === 0;
  });
  // Claude background Bash has no turn-item projection. Use only the
  // thread-scoped probe: session-wide pending work (siblings, wake
  // buffers, session subagents) must not pin this root subscription.
  const threadHasPendingBackgroundWork = Effect.gen(function* () {
    // The live probe reads adapter state, which can be ahead of the events consumed here.
    if (streamState.rootSnapshotPendingWork) {
      return true;
    }
    if (input.session.hasPendingBackgroundWorkForThread === undefined) {
      return false;
    }
    return yield* input.session
      .hasPendingBackgroundWorkForThread(yield* Ref.get(latestProviderThread))
      .pipe(Effect.catchCause(() => Effect.succeed(false)));
  });
  const shouldStopProviderEventIngestion = Effect.gen(function* () {
    if (!(yield* agentTurnsSettled)) {
      return false;
    }
    const terminal = yield* Ref.get(terminalEvent);
    if (terminal !== null && terminal.status !== "completed" && !childTurnsContinue(terminal)) {
      // A failed turn can leave background work running in a live provider process.
      return (
        terminal.status !== "failed" ||
        (yield* Ref.get(providerThreadOwnerLost)) ||
        !(yield* threadHasPendingBackgroundWork)
      );
    }
    // Newly owned items depend on adapters emitting a non-terminal event before the root
    // terminal. Owner loss (a newer run claimed lastRunOrdinal) must not close this stream
    // while these sets are non-empty: turn_item.updated writes are not ownership-gated, so
    // late completions still land.
    const backgroundItems = yield* Ref.get(activeBackgroundTurnItems);
    if (backgroundItems.size > 0 || childSnapshotPendingWork.size > 0) {
      return false;
    }
    if (yield* Ref.get(providerThreadOwnerLost)) {
      return true;
    }
    return !(yield* threadHasPendingBackgroundWork);
  });
  return {
    terminalEvent,
    latestTurnItemOrdinal,
    latestProviderThread,
    latestRootProviderTurn,
    routeIdentity,
    eventSubscription,
    eventRouting,
    rootTerminalSeen,
    rootRunFinalized,
    providerThreadOwnerLost,
    pendingBackgroundProviderTurns,
    activeChildProviderTurns,
    activeChildSubagents,
    activeBackgroundTurnItems,
    openRunOwnedSubagents,
    childSnapshotPendingWork,
    assistantStreaming,
    workspaceHandedOff,
    finalizeRootRun,
    loadLostRootToolCalls,
    endWorkLostAfterRootRun,
    trackChildLifecycle,
    agentTurnsSettled,
    shouldStopProviderEventIngestion,
    streamState,
  };
});
