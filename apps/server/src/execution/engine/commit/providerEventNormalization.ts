import type {
  CommandId,
  NodeId,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RawEventId,
  RunId,
  RuntimeRequestId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2ExecutionNode,
  OrchestrationV2ProviderTurn,
  OrchestrationV2Run,
  OrchestrationV2ThreadProjection,
} from "@exodus/contracts/execution";
import type * as DateTime from "effect/DateTime";
import * as DateTimeModule from "effect/DateTime";
import * as Effect from "effect/Effect";
import type { SchemaError } from "effect/Schema";
import { modelSelectionsEqual } from "@exodus/shared/model";
import type { AgentScope } from "@exodus/shared/AgentScope";
import { makeProviderFailureTurnItem } from "@exodus/provider-core/server/failure";
import type * as IdAllocator from "@exodus/provider-core/server/IdAllocator";

import { runtimeActivityRecords, buildSettledTokenUsage } from "./runtimeActivity.ts";
import { buildToolTurnItem } from "./runtimeToolItem.ts";
import type { ProviderAdapterV2Event } from "../policy/runtime/providerRuntimeEvents.ts";
import { stripUnservedToolOutputImageBytes } from "../policy/messages/toolOutputImageBytes.ts";
import { boundFileChangeForStorage } from "../history/WireProjection.ts";
import type { ProjectionStoreV2Error } from "../projection/errors.ts";
import type * as ProjectionStore from "../projection/ProjectionStore.ts";

export interface ProviderEventIngestInput {
  readonly providerSessionId: ProviderSessionId;
  readonly providerInstanceId: ProviderInstanceId;
  readonly commandId?: CommandId;
  readonly threadId: ThreadId;
  readonly runId?: RunId;
  readonly nodeId?: NodeId;
  readonly rawEventId?: RawEventId;
  readonly event: ProviderAdapterV2Event;
}

export function compactUndefined<T extends Record<string, unknown>>(record: T): T {
  return Object.fromEntries(Object.entries(record).filter(([, value]) => value !== undefined)) as T;
}

const CONVERSATION_RUN_STATUSES = new Set<OrchestrationV2Run["status"]>([
  "completed",
  "interrupted",
  "failed",
]);

export function runsOffNativeBranch(input: {
  readonly projection: Pick<OrchestrationV2ThreadProjection, "runs" | "attempts" | "providerTurns">;
  readonly providerThreadId: ProviderThreadId;
  readonly retainedNativeTurnIds: ReadonlySet<string>;
  readonly reportingRunId: RunId | undefined;
}): ReadonlyArray<OrchestrationV2Run> {
  const { attempts, providerTurns, runs } = input.projection;
  const nativeTurnId = (run: OrchestrationV2Run) => {
    const attempt = attempts.find((candidate) => candidate.id === run.activeAttemptId);
    if (attempt === undefined) return null;
    const ref = providerTurns.find(
      (turn) => turn.id === attempt.providerTurnId || turn.runAttemptId === attempt.id,
    )?.nativeTurnRef;
    return ref?.strength === "strong" ? ref.nativeId : null;
  };
  const settled = runs.flatMap((run) =>
    run.providerThreadId === input.providerThreadId &&
    run.id !== input.reportingRunId &&
    CONVERSATION_RUN_STATUSES.has(run.status)
      ? [{ run, nativeTurnId: nativeTurnId(run) }]
      : [],
  );
  const lastRetainedOrdinal = settled.reduce(
    (last, { run, nativeTurnId }) =>
      nativeTurnId !== null && input.retainedNativeTurnIds.has(nativeTurnId)
        ? Math.max(last, run.ordinal)
        : last,
    0,
  );
  return settled
    .filter(({ run, nativeTurnId }) =>
      nativeTurnId === null
        ? run.ordinal > lastRetainedOrdinal
        : !input.retainedNativeTurnIds.has(nativeTurnId),
    )
    .map(({ run }) => run);
}

export interface NormalizationDeps {
  readonly projections: ProjectionStore.ProjectionStoreV2["Service"];
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
  readonly agentScope: typeof AgentScope.Service;
  readonly makeDomainEvent: (
    input: ProviderEventIngestInput,
    payloadInput: {
      readonly type: OrchestrationV2DomainEvent["type"];
      readonly payload: OrchestrationV2DomainEvent["payload"];
      readonly threadId?: ThreadId;
      readonly runId?: RunId | null;
      readonly nodeId?: NodeId | null;
      readonly occurredAt?: DateTime.Utc;
    },
  ) => Effect.Effect<OrchestrationV2DomainEvent, IdAllocator.IdAllocatorV2Error | SchemaError>;
  readonly dismissNativeUserInputs: (
    input: ProviderEventIngestInput,
    providerTurnId: ProviderTurnId,
    threadId?: ThreadId,
    retained?: ReadonlyArray<RuntimeRequestId>,
  ) => Effect.Effect<
    ReadonlyArray<OrchestrationV2DomainEvent>,
    ProjectionStoreV2Error | IdAllocator.IdAllocatorV2Error | SchemaError
  >;
  readonly rollBackRewoundRuns: (
    input: ProviderEventIngestInput,
    rewind: {
      readonly threadId: ThreadId;
      readonly providerThreadId: ProviderThreadId;
      readonly retainedNativeTurnIds: ReadonlySet<string>;
    },
  ) => Effect.Effect<
    ReadonlyArray<OrchestrationV2DomainEvent>,
    ProjectionStoreV2Error | IdAllocator.IdAllocatorV2Error
  >;
}

const normalizeAppThreadCreated = Effect.fnUntraced(function* (
  deps: NormalizationDeps,
  input: ProviderEventIngestInput,
  event: Extract<ProviderAdapterV2Event, { readonly type: "app_thread.created" }>,
) {
  const offered = event.appThread;
  const existing = yield* deps.projections.findThread(offered.id);
  if (
    existing !== null &&
    (event.createOnly === true ||
      (existing.title === offered.title &&
        modelSelectionsEqual(existing.modelSelection, offered.modelSelection)))
  ) {
    return [];
  }
  const now = yield* DateTimeModule.now;
  return [
    yield* deps.makeDomainEvent(input, {
      type: existing === null ? "thread.created" : "thread.metadata-updated",
      threadId: offered.id,
      payload:
        existing === null
          ? offered
          : {
              ...existing,
              title: offered.title,
              modelSelection: offered.modelSelection,
              updatedAt: now,
            },
      occurredAt: now,
    }),
  ];
});

const normalizeSteerUpdated = Effect.fnUntraced(function* (
  deps: NormalizationDeps,
  input: ProviderEventIngestInput,
  event: Extract<ProviderAdapterV2Event, { readonly type: "steer.updated" }>,
) {
  const item = yield* deps.projections.getTurnItem({
    threadId: event.threadId,
    itemId: deps.idAllocator.derive.userTurnItem({ messageId: event.messageId }),
  });
  if (
    item?.type !== "user_message" ||
    item.status === event.status ||
    (item.status !== "pending" && item.status !== "completed")
  ) {
    return [];
  }
  const occurredAt = yield* DateTimeModule.now;
  return [
    yield* deps.makeDomainEvent(input, {
      type: "turn-item.updated",
      threadId: item.threadId,
      payload: {
        ...item,
        status: event.status,
        completedAt: event.status === "pending" ? null : occurredAt,
        updatedAt: occurredAt,
      },
      runId: item.runId,
      nodeId: item.nodeId,
      occurredAt,
    }),
  ];
});

const normalizeSettledFailure = Effect.fnUntraced(function* (
  deps: NormalizationDeps,
  input: ProviderEventIngestInput,
  event: Extract<ProviderAdapterV2Event, { readonly type: "turn.settled" }>,
  dismissInputs = true,
) {
  const dismissed = dismissInputs
    ? yield* deps.dismissNativeUserInputs(
        input,
        event.providerTurnId,
        undefined,
        event.retainedRuntimeRequestIds,
      )
    : [];
  if (event.outcome !== "failed") {
    return dismissed;
  }
  const occurredAt = yield* DateTimeModule.now;
  const reportedFailure = event.failure;
  const failure = (yield* deps.agentScope.oomKilled(input.threadId))
    ? { ...reportedFailure, message: "Killed: out of memory.", code: "oom_kill" }
    : reportedFailure;
  return [
    ...dismissed,
    yield* deps.makeDomainEvent(input, {
      type: "turn-item.updated",
      payload: makeProviderFailureTurnItem({
        driver: event.driver,
        threadId: input.threadId,
        runId: input.runId ?? null,
        nodeId: input.nodeId ?? null,
        providerThreadId: event.providerThreadId,
        providerTurnId: event.providerTurnId,
        itemOrdinal: event.failureItemOrdinal,
        failure,
        ...(event.retry !== undefined ? { retry: event.retry } : {}),
        ...(event.retryStartedAt !== undefined ? { retryStartedAt: event.retryStartedAt } : {}),
        occurredAt,
      }),
    }),
  ];
});

function turnIdentity(
  event: Extract<
    ProviderAdapterV2Event,
    { type: "turn.admitted" } | { type: "turn.settled"; origin: "native" }
  >,
) {
  const nativeThreadRef =
    event.type === "turn.admitted" ? event.nativeThreadRef : event.providerThread.nativeThreadRef;
  return {
    id: event.providerTurnId,
    providerThreadId: event.providerThreadId,
    nodeId: event.rootNodeId,
    runAttemptId: event.attemptId,
    nativeTurnRef: { driver: event.driver, nativeId: event.turnId, strength: "weak" as const },
    ...(nativeThreadRef ? { nativeThreadRef } : {}),
    ordinal: event.providerTurnOrdinal,
    startedAt: event.startedAt,
  };
}

const normalizeRuntimeTurnSettled = Effect.fn("ProviderEventIngestor.normalizeRuntimeTurnSettled")(
  function* (
    deps: NormalizationDeps,
    input: ProviderEventIngestInput,
    event: Extract<ProviderAdapterV2Event, { type: "turn.settled"; origin: "native" }>,
  ) {
    const { driver } = event;
    const tokenUsage = buildSettledTokenUsage(event);
    const thread = {
      ...event.providerThread,
      ...(event.nativeSessionId
        ? {
            nativeThreadRef: {
              driver,
              nativeId: event.nativeSessionId,
              strength: "strong" as const,
            },
            ...(event.nativeEntryId
              ? {
                  nativeConversationHeadRef: {
                    driver,
                    nativeId: event.nativeEntryId,
                    strength: "strong" as const,
                  },
                }
              : {}),
          }
        : {}),
      status: event.threadDisposition === "broken" ? ("error" as const) : ("idle" as const),
      updatedAt: event.timestamp,
    };
    const turn = {
      ...turnIdentity(event),
      status: event.outcome,
      ...(event.promptDropped === true ? { promptDropped: true as const } : {}),
      completedAt: event.timestamp,
      ...(event.nativeEntryId
        ? { nativeTurnRef: { driver, nativeId: event.nativeEntryId, strength: "strong" as const } }
        : {}),
      ...(event.nativeSessionId
        ? {
            nativeThreadRef: {
              driver,
              nativeId: event.nativeSessionId,
              strength: "strong" as const,
            },
          }
        : {}),
      ...(tokenUsage ? { tokenUsage } : {}),
      ...(event.tokenUsage ? { turnTokenUsage: event.tokenUsage } : {}),
    };
    return [
      yield* deps.makeDomainEvent(input, { type: "provider-thread.updated", payload: thread }),
      ...(event.retainedEntryIds === undefined
        ? []
        : yield* deps.rollBackRewoundRuns(input, {
            threadId: input.threadId,
            providerThreadId: event.providerThreadId,
            retainedNativeTurnIds: new Set(event.retainedEntryIds),
          })),
      // Preserve native branch reconciliation, interaction dismissal, then settled turn order.
      ...(yield* deps.dismissNativeUserInputs(
        input,
        event.providerTurnId,
        input.threadId,
        event.retainedRuntimeRequestIds,
      )),
      yield* deps.makeDomainEvent(input, {
        type: "provider-turn.updated",
        payload: turn,
        nodeId: turn.nodeId,
      }),
      ...(yield* normalizeSettledFailure(deps, input, event, false)),
    ];
  },
);

export function runtimeContentIdentity(
  idAllocator: IdAllocator.IdAllocatorV2["Service"],
  event: Extract<
    ProviderAdapterV2Event,
    { type: "content.delta" | "content.completed" | "content.snapshot" }
  >,
) {
  const nativeItemId = `${event.providerTurnId}:content:${event.contentIndex}`;
  const ref = { driver: event.driver, nativeItemId };
  return {
    itemId: idAllocator.derive.turnItemFromProviderItem(ref),
    nodeId: idAllocator.derive.nodeFromProviderItem(ref),
    messageId: idAllocator.derive.messageFromProviderItem(ref),
    nativeItemId,
  };
}

// Existing message/timeline readers still require these rows. One content delivery commits
// them together; the session and Run never manufacture V2 message or turn-item snapshots.
const normalizeContentSnapshot = Effect.fn("ProviderEventIngestor.normalizeContentSnapshot")(
  function* (
    deps: NormalizationDeps,
    input: ProviderEventIngestInput,
    event: Extract<ProviderAdapterV2Event, { type: "content.snapshot" }>,
  ) {
    const ids = runtimeContentIdentity(deps.idAllocator, event);
    const status = event.streaming ? ("running" as const) : ("completed" as const);
    const completedAt = event.streaming ? null : event.timestamp;
    const node = {
      id: ids.nodeId,
      threadId: event.threadId,
      runId: event.runId,
      parentNodeId: event.rootNodeId,
      rootNodeId: event.rootNodeId,
      kind: event.kind === "reasoning" ? ("reasoning" as const) : ("assistant_message" as const),
      status,
      countsForRun: false,
      providerThreadId: event.providerThreadId,
      providerTurnId: event.providerTurnId,
      nativeItemRef: {
        driver: event.driver,
        nativeId: ids.nativeItemId,
        strength: "strong" as const,
      },
      runtimeRequestId: null,
      checkpointScopeId: null,
      startedAt: event.startedAt,
      completedAt,
    };
    const events: OrchestrationV2DomainEvent[] = [];
    const append = (
      type: OrchestrationV2DomainEvent["type"],
      payload: OrchestrationV2DomainEvent["payload"],
    ) =>
      deps.makeDomainEvent(input, {
        type,
        payload,
        threadId: event.threadId,
        runId: event.runId,
        nodeId: ids.nodeId,
        occurredAt: event.timestamp,
      });
    if (!(yield* deps.projections.isNodeStored(node)))
      events.push(yield* append("node.updated", node));
    if (event.kind === "text") {
      events.push(
        yield* append("message.updated", {
          id: ids.messageId,
          threadId: event.threadId,
          runId: event.runId,
          nodeId: ids.nodeId,
          role: "assistant",
          text: event.text,
          attachments: [],
          streaming: event.streaming,
          createdBy: "agent",
          creationSource: "provider",
          createdAt: event.startedAt,
          updatedAt: event.timestamp,
        }),
      );
    }
    const base = {
      id: ids.itemId,
      threadId: event.threadId,
      runId: event.runId,
      nodeId: ids.nodeId,
      providerThreadId: event.providerThreadId,
      providerTurnId: event.providerTurnId,
      nativeItemRef: {
        driver: event.driver,
        nativeId: `${event.providerTurnId}:${event.contentIndex}`,
        strength: "strong" as const,
      },
      parentItemId: null,
      ordinal: event.ordinal,
      status,
      title: null,
      startedAt: event.startedAt,
      completedAt,
      updatedAt: event.timestamp,
      text: event.text,
      streaming: event.streaming,
    };
    events.push(
      yield* append(
        "turn-item.updated",
        event.kind === "reasoning"
          ? { ...base, type: "reasoning" }
          : { ...base, type: "assistant_message", messageId: ids.messageId },
      ),
    );
    return events;
  },
);

const normalizeRuntimeTool = Effect.fn("ProviderEventIngestor.normalizeRuntimeTool")(function* (
  deps: NormalizationDeps,
  input: ProviderEventIngestInput,
  event: Extract<ProviderAdapterV2Event, { type: "tool.started" | "tool.completed" }>,
) {
  const completed = event.type === "tool.completed";
  const status = completed
    ? event.isError
      ? event.interrupted
        ? "interrupted"
        : "failed"
      : "completed"
    : "running";
  const completedAt = completed ? event.timestamp : null;
  const node: OrchestrationV2ExecutionNode = {
    id: event.nodeId,
    threadId: event.threadId,
    runId: event.runId,
    parentNodeId: event.parentToolCallId
      ? deps.idAllocator.derive.nodeFromProviderItem({
          driver: event.driver,
          nativeItemId: event.parentToolCallId,
        })
      : event.rootNodeId,
    rootNodeId: event.rootNodeId,
    kind: "tool_call" as const,
    status,
    countsForRun: false,
    providerThreadId: event.providerThreadId,
    providerTurnId: event.providerTurnId,
    nativeItemRef: {
      driver: event.driver,
      nativeId: event.toolCallId,
      strength: "strong" as const,
    },
    runtimeRequestId: null,
    checkpointScopeId: null,
    startedAt: event.startedAt,
    completedAt,
  };
  const item = buildToolTurnItem({ ...event, status, completedAt, updatedAt: event.timestamp });
  const append = (
    type: OrchestrationV2DomainEvent["type"],
    payload: OrchestrationV2DomainEvent["payload"],
  ) =>
    deps.makeDomainEvent(input, {
      type,
      payload,
      threadId: event.threadId,
      runId: event.runId,
      nodeId: event.nodeId,
      occurredAt: event.timestamp,
    });
  return [
    yield* append("node.updated", node),
    yield* append(
      "turn-item.updated",
      boundFileChangeForStorage(stripUnservedToolOutputImageBytes(item)),
    ),
  ];
});

function normalizeRuntimeActivity(
  deps: NormalizationDeps,
  input: ProviderEventIngestInput,
  event: Parameters<typeof runtimeActivityRecords>[0],
) {
  const occurredAt =
    event.type === "compaction.completed"
      ? (event.contextUsage?.timestamp ?? event.timestamp)
      : event.timestamp;
  return Effect.forEach(runtimeActivityRecords(event), (record) =>
    deps.makeDomainEvent(input, {
      ...record,
      threadId: event.threadId,
      runId: event.runId,
      nodeId: event.nodeId,
      occurredAt,
    }),
  );
}

export const normalizeProviderEvent = Effect.fnUntraced(function* (
  deps: NormalizationDeps,
  input: ProviderEventIngestInput,
) {
  const { event } = input;
  switch (event.type) {
    case "turn.started":
      // Admission already persisted Stop ownership. A delayed ACK cannot reopen the turn.
      return [];
    case "turn.admitted": {
      const providerTurn: OrchestrationV2ProviderTurn = {
        ...turnIdentity(event),
        status: "running",
        completedAt: null,
      };
      return [
        yield* deps.makeDomainEvent(input, {
          type: "provider-turn.updated",
          threadId: event.threadId,
          runId: event.runId,
          nodeId: event.rootNodeId,
          occurredAt: event.timestamp,
          payload: providerTurn,
        }),
      ];
    }
    case "compaction.started":
    case "compaction.completed":
    case "interaction.requested":
    case "interaction.resolved":
      return yield* normalizeRuntimeActivity(deps, input, event);
    case "tool.started":
    case "tool.completed":
      return yield* normalizeRuntimeTool(deps, input, event);
    case "content.snapshot":
      return yield* normalizeContentSnapshot(deps, input, event);
    case "content.delta":
    case "content.completed":
      return yield* Effect.die(
        new Error("Runtime content must pass through its Run before commit"),
      );
    case "app_thread.created":
      return yield* normalizeAppThreadCreated(deps, input, event);
    case "provider_session.updated":
      return [
        yield* deps.makeDomainEvent(input, {
          type: "provider-session.updated",
          payload: event.providerSession,
        }),
      ];
    case "node.updated":
      // Adapters send an unchanged node again with each text delta. Compare with the stored node.
      if (yield* deps.projections.isNodeStored(event.node)) return [];
      return [
        yield* deps.makeDomainEvent(input, {
          type: "node.updated",
          threadId: event.node.threadId,
          payload: event.node,
          runId: event.node.runId,
          nodeId: event.node.id,
        }),
      ];
    case "subagent.updated":
      return [
        yield* deps.makeDomainEvent(input, {
          type: "subagent.updated",
          threadId: event.subagent.threadId,
          payload: event.subagent,
          runId: event.subagent.runId,
          nodeId: event.subagent.id,
        }),
      ];
    case "message.updated":
      return [
        yield* deps.makeDomainEvent(input, {
          type: "message.updated",
          threadId: event.message.threadId,
          payload: event.message,
          runId: event.message.runId,
          nodeId: event.message.nodeId,
        }),
      ];
    case "turn_item.updated":
      return [
        yield* deps.makeDomainEvent(input, {
          type: "turn-item.updated",
          threadId: event.turnItem.threadId,
          payload: boundFileChangeForStorage(stripUnservedToolOutputImageBytes(event.turnItem)),
          runId: event.turnItem.runId,
          nodeId: event.turnItem.nodeId,
        }),
      ];
    case "steer.updated":
      return yield* normalizeSteerUpdated(deps, input, event);
    case "turn.settled":
      return event.origin === "native"
        ? yield* normalizeRuntimeTurnSettled(deps, input, event)
        : yield* normalizeSettledFailure(deps, input, event);
  }
});
