/**
 * Compatibility records for runtime interactions and settled usage.
 */
import type {
  OrchestrationV2ProviderTurnTokenUsage,
  OrchestrationV2TurnItem,
  OrchestrationV2UserInputQuestion,
  ProviderRequestKind,
} from "@exodus/contracts/execution";
import {
  NonNegativeInt,
  PositiveInt,
  type NodeId,
  type ProviderDriverKind,
  type RuntimeRequestId,
  type TurnItemId,
} from "@exodus/contracts/protocol/identity";
import type { AgentRuntimeEvent } from "@exodus/provider-core/server/AgentRuntimeProtocol";
import * as DateTime from "effect/DateTime";

import type { BridgeTurnContext } from "./types.ts";

export function buildInteractionTurnItem(input: {
  readonly driver: ProviderDriverKind;
  readonly turn: BridgeTurnContext;
  readonly itemId: TurnItemId;
  readonly nodeId: NodeId;
  readonly ordinal: number;
  readonly requestId: RuntimeRequestId;
  readonly approvalRequestKind: ProviderRequestKind;
  readonly event: Extract<AgentRuntimeEvent, { readonly type: "interaction.requested" }>;
}): OrchestrationV2TurnItem {
  const { event, requestId } = input;
  const base = {
    id: input.itemId,
    threadId: input.turn.threadId,
    runId: input.turn.runId,
    nodeId: input.nodeId,
    providerThreadId: input.turn.providerThread.id,
    providerTurnId: input.turn.providerTurn.id,
    nativeItemRef: { driver: input.driver, nativeId: event.requestId, strength: "strong" as const },
    parentItemId: null,
    ordinal: input.ordinal,
    status: "waiting" as const,
    title: event.title,
    startedAt: event.timestamp,
    completedAt: null,
    updatedAt: event.timestamp,
  };
  if (event.kind === "confirm") {
    return {
      ...base,
      type: "approval_request",
      requestId,
      requestKind: input.approvalRequestKind,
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
  event: Extract<AgentRuntimeEvent, { readonly type: "turn.settled" }>,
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
