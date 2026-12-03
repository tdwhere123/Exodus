import { CommandId, type RunId } from "@exodus/contracts/protocol/identity";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2ProviderTurn,
  OrchestrationV2ServerCommand,
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
} from "@exodus/contracts/execution";
import type * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";

import type { PendingOrchestrationEffectV2 } from "../../journal/EffectOutbox.ts";
import type { ProjectionStoreV2 } from "../../projection/ProjectionStore.ts";
import * as RunExecutionService from "../../execution/RunExecutionService.ts";
import { emitCommandEvent } from "../router/context.ts";
import { mapDispatchError } from "../router/errors.ts";

type SettleInterruptedCommand = Extract<
  OrchestrationV2ServerCommand,
  { readonly type: "run.interrupt" | "thread.background-work.settle" }
>;

type SettleInterruptedProjection = Pick<
  OrchestrationV2ThreadProjection,
  | "runs"
  | "attempts"
  | "nodes"
  | "subagents"
  | "runtimeRequests"
  | "messages"
  | "turnItems"
  | "providerThreads"
>;

const runInterruptReason = Effect.fnUntraced(function* (
  projectionStore: Pick<ProjectionStoreV2["Service"], "getThreadRecords">,
  command: SettleInterruptedCommand,
  events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  runId: RunId,
) {
  const isRequest = (
    item: OrchestrationV2TurnItem,
  ): item is Extract<OrchestrationV2TurnItem, { readonly type: "run_interrupt_request" }> =>
    item.runId === runId && item.type === "run_interrupt_request";
  const pending = (yield* Ref.get(events))
    .flatMap((event) => (event.type === "turn-item.updated" ? [event.payload] : []))
    .findLast(isRequest);
  if (pending !== undefined) return pending.message;
  const { turnItems } = yield* projectionStore
    .getThreadRecords(command.threadId, ["turnItems"], {
      turnItemTypes: ["run_interrupt_request"],
      turnItemRunIds: [runId],
    })
    .pipe(mapDispatchError(command));
  return turnItems.find(isRequest)?.message;
});

const interruptOpenTurnRecords = Effect.fnUntraced(function* (input: {
  readonly emitEvent: ReturnType<typeof emitCommandEvent>;
  readonly commandThreadId: SettleInterruptedCommand["threadId"];
  readonly projection: SettleInterruptedProjection;
  readonly providerTurn: OrchestrationV2ProviderTurn;
  readonly run: SettleInterruptedProjection["runs"][number];
  readonly attempt: SettleInterruptedProjection["attempts"][number];
  readonly rootNode: SettleInterruptedProjection["nodes"][number];
  readonly now: DateTime.Utc;
}) {
  const base = {
    threadId: input.commandThreadId,
    runId: input.run.id,
    nodeId: input.rootNode.id,
    providerInstanceId: input.run.providerInstanceId,
    occurredAt: input.now,
  };
  if (input.providerTurn.status === "running") {
    yield* input.emitEvent({
      ...base,
      type: "provider-turn.updated",
      payload: {
        ...input.providerTurn,
        status: "interrupted",
        completedAt: input.now,
      },
    });
  }
  // An attempt that already ended keeps its status; only its run was left running.
  if (input.attempt.status === "running") {
    yield* input.emitEvent({
      ...base,
      type: "run-attempt.updated",
      payload: {
        ...input.attempt,
        status: "interrupted",
        completedAt: input.now,
      },
    });
  }
  const providerThread = input.projection.providerThreads.find(
    (candidate) => candidate.id === input.providerTurn.providerThreadId,
  );
  if (providerThread?.status === "active" && providerThread.lastRunOrdinal === input.run.ordinal) {
    yield* input.emitEvent({
      ...base,
      type: "provider-thread.updated",
      payload: { ...providerThread, status: "idle", updatedAt: input.now },
    });
  }
  for (const message of input.projection.messages) {
    if (message.runId !== input.run.id || !message.streaming) continue;
    yield* input.emitEvent({
      ...base,
      ...(message.nodeId === null ? {} : { nodeId: message.nodeId }),
      type: "message.updated",
      payload: { ...message, streaming: false, updatedAt: input.now },
    });
  }
  return { base, providerThread };
});

const cascadeInterruptedRunOwned = Effect.fnUntraced(function* (input: {
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
  readonly projectionStore: Pick<ProjectionStoreV2["Service"], "getThreadRecords">;
  readonly emitEvent: ReturnType<typeof emitCommandEvent>;
  readonly command: SettleInterruptedCommand;
  readonly events: Ref.Ref<Array<OrchestrationV2DomainEvent>>;
  readonly projection: SettleInterruptedProjection;
  readonly run: SettleInterruptedProjection["runs"][number];
  readonly now: DateTime.Utc;
}) {
  const delegatedNodeIds = new Set(
    input.projection.subagents
      .filter((subagent) => subagent.origin === "app_owned")
      .map((subagent) => subagent.id),
  );
  // Callers load only tool and message items; the request cards close with the requests below.
  const requestCards = yield* input.projectionStore
    .getThreadRecords(input.run.threadId, ["turnItems"], {
      turnItemTypes: ["approval_request", "user_input_request"],
      turnItemRunIds: [input.run.id],
      turnItemStatuses: ["waiting"],
    })
    .pipe(mapDispatchError(input.command));
  const cascaded = yield* RunExecutionService.cascadeTerminalizeRunOwnedSubagents({
    run: input.run,
    status: "interrupted",
    completedAt: input.now,
    allocateEventId: () =>
      input.idAllocator.allocate.event({
        threadId: input.command.threadId,
        commandId: input.command.commandId,
      }),
    open: {
      subagents: new Map(
        input.projection.subagents
          .filter((task) => task.runId === input.run.id && task.origin !== "app_owned")
          .map((task) => [task.id, task]),
      ),
      nodes: new Map(
        input.projection.nodes
          .filter((node) => node.runId === input.run.id && !delegatedNodeIds.has(node.id))
          .map((node) => [node.id, node]),
      ),
      turnItems: new Map(),
      childTurnItems: new Map(
        [
          ...input.projection.turnItems.filter(
            (item) =>
              item.runId === input.run.id &&
              (item.type === "assistant_message" || item.type === "reasoning"),
          ),
          ...requestCards.turnItems,
        ].map((item) => [item.id, item]),
      ),
      linkedChildThreadIds: new Set([input.run.threadId]),
    },
  }).pipe(mapDispatchError(input.command));
  yield* Ref.update(input.events, (events) => [...events, ...cascaded]);
  for (const request of input.projection.runtimeRequests) {
    if (
      request.status !== "pending" ||
      !input.projection.nodes.some(
        (node) => node.id === request.nodeId && node.runId === input.run.id,
      )
    )
      continue;
    yield* input.emitEvent({
      threadId: input.command.threadId,
      runId: input.run.id,
      nodeId: request.nodeId,
      providerInstanceId: input.run.providerInstanceId,
      occurredAt: input.now,
      type: "runtime-request.updated",
      payload: {
        ...request,
        status: "cancelled",
        resolvedAt: input.now,
        responseCapability: { type: "not_resumable", reason: "The run was interrupted." },
      },
    });
  }
});

export const makeSettleInterruptedRun = ({
  idAllocator,
  projectionStore,
}: {
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
  readonly projectionStore: Pick<ProjectionStoreV2["Service"], "getThreadRecords">;
}) =>
  // A successful Stop may have no terminal event to ingest: the session or
  // native turn already died, or its final write failed when storage filled.
  Effect.fn("Orchestrator.settleInterruptedRun")(function* (input: {
    readonly command: SettleInterruptedCommand;
    readonly projection: SettleInterruptedProjection;
    readonly providerTurn: OrchestrationV2ProviderTurn;
    readonly events: Ref.Ref<Array<OrchestrationV2DomainEvent>>;
    readonly effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>;
    readonly now: DateTime.Utc;
  }) {
    const attempt = input.projection.attempts.find(
      (candidate) => candidate.id === input.providerTurn.runAttemptId,
    );
    const run = input.projection.runs.find((candidate) => candidate.id === attempt?.runId);
    const rootNode = input.projection.nodes.find((candidate) => candidate.id === run?.rootNodeId);
    if (
      attempt === undefined ||
      run === undefined ||
      rootNode === undefined ||
      run.activeAttemptId !== attempt.id ||
      run.status !== "running" ||
      attempt.status === "pending"
    )
      return;
    const emitEvent = emitCommandEvent(idAllocator, input.events, input.command);
    const { providerThread } = yield* interruptOpenTurnRecords({
      emitEvent,
      commandThreadId: input.command.threadId,
      projection: input.projection,
      providerTurn: input.providerTurn,
      run,
      attempt,
      rootNode,
      now: input.now,
    });
    yield* cascadeInterruptedRunOwned({
      idAllocator,
      projectionStore,
      emitEvent,
      command: input.command,
      events: input.events,
      projection: input.projection,
      run,
      now: input.now,
    });
    if (providerThread !== undefined) {
      yield* emitEvent({
        threadId: input.command.threadId,
        runId: run.id,
        nodeId: rootNode.id,
        providerInstanceId: run.providerInstanceId,
        occurredAt: input.now,
        type: "turn-item.updated",
        payload: RunExecutionService.makeInterruptResultTurnItem({
          idAllocator,
          run,
          rootNode,
          providerThread,
          reason:
            (input.command.type === "thread.background-work.settle"
              ? input.command.reason
              : undefined) ??
            (yield* runInterruptReason(projectionStore, input.command, input.events, run.id)),
          completedAt: input.now,
        }),
      });
    }
    const { delegatedCompletion: _delegatedCompletion, ...runWithoutDelegatedCompletion } = run;
    yield* emitEvent({
      threadId: input.command.threadId,
      runId: run.id,
      nodeId: rootNode.id,
      providerInstanceId: run.providerInstanceId,
      occurredAt: input.now,
      type: "run.updated",
      payload: {
        ...runWithoutDelegatedCompletion,
        status: "interrupted",
        completedAt: input.now,
      },
    });
    const scopeId = rootNode.checkpointScopeId;
    if (scopeId !== null) {
      yield* Ref.update(input.effects, (effects) => [
        ...effects,
        {
          id: `effect:checkpoint.capture:${run.id}`,
          commandId: CommandId.make(`command:effect:checkpoint.capture:${run.id}`),
          threadId: input.command.threadId,
          request: {
            type: "checkpoint.capture",
            runId: run.id,
            scopeId,
          },
        } satisfies PendingOrchestrationEffectV2,
      ]);
    }
  });
