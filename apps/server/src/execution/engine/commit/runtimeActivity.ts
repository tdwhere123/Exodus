import { makeProviderFailure } from "@exodus/provider-core/server/failure";
import { NonNegativeInt, PositiveInt } from "@exodus/contracts/protocol/identity";
import * as DateTime from "effect/DateTime";
import type { OrchestrationV2ProviderTurnTokenUsage } from "@exodus/contracts/execution";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2ExecutionNode,
  OrchestrationV2RuntimeRequest,
  OrchestrationV2TurnItem,
  OrchestrationV2UserInputQuestion,
  ProviderRequestKind,
} from "@exodus/contracts/execution";
import type { ProviderAdapterV2Event } from "../policy/runtime/providerRuntimeEvents.ts";

type RuntimeActivity = Extract<
  ProviderAdapterV2Event,
  {
    type:
      | "compaction.started"
      | "compaction.completed"
      | "interaction.requested"
      | "interaction.resolved";
  }
>;
type ActivityRecord = Pick<OrchestrationV2DomainEvent, "type" | "payload">;

// Commit owns compatibility records; the bridge carries native data and ownership only.
export function runtimeActivityRecords(event: RuntimeActivity): ReadonlyArray<ActivityRecord> {
  return event.type === "compaction.started" || event.type === "compaction.completed"
    ? compactionRecords(event)
    : interactionRecords(event);
}

function compactionRecords(
  event: Extract<RuntimeActivity, { type: "compaction.started" | "compaction.completed" }>,
): ReadonlyArray<ActivityRecord> {
  const status =
    event.type === "compaction.started"
      ? "running"
      : event.aborted
        ? "cancelled"
        : event.errorMessage
          ? "failed"
          : "completed";
  const completedAt = event.type === "compaction.started" ? null : event.timestamp;
  const node: OrchestrationV2ExecutionNode = {
    id: event.nodeId,
    threadId: event.threadId,
    runId: event.runId,
    parentNodeId: event.rootNodeId,
    rootNodeId: event.rootNodeId,
    kind: "system",
    status,
    countsForRun: false,
    providerThreadId: event.providerThreadId,
    providerTurnId: event.providerTurnId,
    nativeItemRef: { driver: event.driver, nativeId: event.nativeId, strength: "strong" },
    runtimeRequestId: null,
    checkpointScopeId: null,
    startedAt: event.startedAt,
    completedAt,
  };
  const summary =
    event.type === "compaction.completed" ? (event.summary ?? event.errorMessage) : undefined;
  const item: OrchestrationV2TurnItem = {
    id: event.itemId,
    threadId: event.threadId,
    runId: event.runId,
    nodeId: event.nodeId,
    providerThreadId: event.providerThreadId,
    providerTurnId: event.providerTurnId,
    nativeItemRef: node.nativeItemRef,
    parentItemId: null,
    ordinal: event.ordinal,
    status,
    title:
      status === "running"
        ? "Compacting context"
        : status === "cancelled"
          ? "Context compaction stopped"
          : status === "failed"
            ? "Context compaction failed"
            : "Context compacted",
    startedAt: event.startedAt,
    completedAt,
    updatedAt:
      event.type === "compaction.completed"
        ? (event.contextUsage?.timestamp ?? event.timestamp)
        : event.timestamp,
    type: "compaction",
    driver: event.driver,
    ...(summary ? { summary } : {}),
    ...(event.type === "compaction.completed" && event.tokensBefore !== undefined
      ? { beforeTokenCount: event.tokensBefore }
      : {}),
    ...(event.type === "compaction.completed" &&
    (event.contextUsage?.usedTokens ?? event.tokensAfter) !== undefined
      ? { afterTokenCount: event.contextUsage?.usedTokens ?? event.tokensAfter }
      : {}),
  };
  return event.type === "compaction.completed" && event.contextUsage
    ? [{ type: "turn-item.updated", payload: item }]
    : [
        { type: "node.updated", payload: node },
        { type: "turn-item.updated", payload: item },
      ];
}

function interactionRecords(
  event: Extract<RuntimeActivity, { type: "interaction.requested" | "interaction.resolved" }>,
): ReadonlyArray<ActivityRecord> {
  if (event.type === "interaction.resolved" && event.origin === "response") return [];

  const request = event.request;
  const approvalRequestKind = request.approvalKind === "file-change" ? "file-change" : "command";
  const kind = request.kind === "confirm" ? approvalRequestKind : "user_input";
  const status =
    event.type === "interaction.requested"
      ? "pending"
      : event.status === "cancelled"
        ? "cancelled"
        : event.status === "expired"
          ? "expired"
          : "resolved";
  const nodeStatus =
    status === "pending" ? "waiting" : status === "resolved" ? "completed" : "cancelled";
  const completedAt = status === "pending" ? null : event.timestamp;
  const node: OrchestrationV2ExecutionNode = {
    id: event.nodeId,
    threadId: event.threadId,
    runId: event.runId,
    parentNodeId: event.runId === null ? null : event.rootNodeId,
    rootNodeId: event.rootNodeId,
    kind: kind === "user_input" ? "user_input_request" : "approval_request",
    status: nodeStatus,
    countsForRun: false,
    providerThreadId: event.providerThreadId,
    providerTurnId: event.providerTurnId,
    nativeItemRef: { driver: event.driver, nativeId: request.requestId, strength: "strong" },
    runtimeRequestId: event.runtimeRequestId,
    checkpointScopeId: null,
    startedAt: request.timestamp,
    completedAt,
  };
  const runtimeRequest: OrchestrationV2RuntimeRequest = {
    id: event.runtimeRequestId,
    nodeId: event.nodeId,
    providerTurnId: event.providerTurnId,
    nativeRequestRef: { driver: event.driver, nativeId: request.requestId, strength: "strong" },
    kind,
    status,
    responseCapability: { type: "live", providerSessionId: event.providerSessionId },
    createdAt: request.timestamp,
    resolvedAt: completedAt,
  };
  const records: Array<ActivityRecord> = [
    { type: "runtime-request.updated", payload: runtimeRequest },
    { type: "node.updated", payload: node },
  ];
  const item = interactionTurnItem(event, approvalRequestKind, nodeStatus);
  if (item) records.push({ type: "turn-item.updated", payload: item });
  return records;
}

function interactionTurnItem(
  input: Extract<RuntimeActivity, { type: "interaction.requested" | "interaction.resolved" }>,
  approvalRequestKind: ProviderRequestKind,
  status: "waiting" | "completed" | "cancelled",
): OrchestrationV2TurnItem | undefined {
  const {
    itemId,
    runId,
    providerThreadId,
    providerTurnId,
    request: event,
    runtimeRequestId: requestId,
  } = input;
  if (itemId === null || runId === null || providerThreadId === null || providerTurnId === null)
    return;
  const base = {
    id: itemId,
    threadId: input.threadId,
    runId,
    nodeId: input.nodeId,
    providerThreadId,
    providerTurnId,
    nativeItemRef: { driver: input.driver, nativeId: event.requestId, strength: "strong" as const },
    parentItemId: null,
    ordinal: input.ordinal,
    status,
    title: event.title,
    startedAt: event.timestamp,
    completedAt: status === "waiting" ? null : input.timestamp,
    updatedAt: input.timestamp,
  };
  if (event.kind === "confirm") {
    return {
      ...base,
      type: "approval_request",
      requestId,
      requestKind: approvalRequestKind,
      prompt: event.message ?? event.title,
    };
  }
  const questions: ReadonlyArray<OrchestrationV2UserInputQuestion> = (
    event.askUserQuestions ?? [
      {
        id: event.requestId,
        header: event.title,
        question: event.message ?? event.title,
        options: (event.options ?? []).map((opt) => ({
          label: opt,
          description: opt,
          value: opt,
        })),
      },
    ]
  ).map((q) => ({
    id: q.id,
    header: q.header,
    question: q.question,
    options: q.options.map((o) => ({ label: o.label, description: o.description })),
  }));
  return { ...base, type: "user_input_request", requestId, questions };
}

export function buildSettledTokenUsage(
  event: Extract<ProviderAdapterV2Event, { readonly type: "turn.settled" }>,
): OrchestrationV2ProviderTurnTokenUsage | undefined {
  // Billing includes tool continuations and summaries. Only Pi measures the live window.
  const ctxUsage = event.contextUsage;
  const used = ctxUsage?.usedTokens;
  const inTok = event.tokenUsage?.inputTokens;
  const outTok = event.tokenUsage?.outputTokens;
  if (used === undefined) return undefined;
  return {
    usedTokens: NonNegativeInt.make(used),
    ...(ctxUsage?.maxTokens !== undefined
      ? { maxTokens: NonNegativeInt.make(ctxUsage.maxTokens) }
      : {}),
    ...(ctxUsage?.autoCompactThreshold !== undefined
      ? { autoCompactThreshold: PositiveInt.make(Math.max(1, ctxUsage.autoCompactThreshold)) }
      : {}),
    ...(ctxUsage?.promptCacheTtlMs !== undefined
      ? { promptCacheTtlMs: PositiveInt.make(Math.max(1, ctxUsage.promptCacheTtlMs)) }
      : {}),
    ...(ctxUsage?.promptCacheExpiresAt !== undefined
      ? { promptCacheExpiresAt: ctxUsage.promptCacheExpiresAt }
      : {}),
    ...(inTok !== undefined ? { inputTokens: inTok } : {}),
    ...(outTok !== undefined ? { outputTokens: outTok } : {}),
    ...(event.tokenUsage?.cachedInputTokens !== undefined
      ? { cachedInputTokens: event.tokenUsage.cachedInputTokens }
      : {}),
    ...(event.tokenUsage?.reasoningTokens !== undefined
      ? { reasoningOutputTokens: event.tokenUsage.reasoningTokens }
      : {}),
    updatedAt: DateTime.formatIso(event.timestamp),
  };
}
function runtimeFailure(event: Extract<ProviderAdapterV2Event, { readonly type: "turn.settled" }>) {
  return makeProviderFailure({
    message: event.errorMessage ?? "Turn failed",
    class: "provider_error",
  });
}

/** Run finalization consumes this control only after commit has ingested the native event. */
export function runtimeTurnTerminal(
  event: Extract<ProviderAdapterV2Event, { readonly type: "turn.settled" }>,
): Extract<ProviderAdapterV2Event, { readonly type: "turn.terminal" }> {
  const base = {
    type: "turn.terminal" as const,
    driver: event.driver,
    providerThreadId: event.providerThreadId,
    providerTurnId: event.providerTurnId,
    runOrdinal: event.runOrdinal,
    failureItemOrdinal: event.failureItemOrdinal,
    threadDisposition: "reusable" as const,
  };
  return event.outcome === "failed"
    ? { ...base, status: "failed", failure: runtimeFailure(event) }
    : { ...base, status: event.outcome, failure: null };
}
