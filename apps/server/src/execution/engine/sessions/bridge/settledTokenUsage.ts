/**
 * Settled usage for the provider turn snapshot.
 */
import type { OrchestrationV2ProviderTurnTokenUsage } from "@exodus/contracts/execution";
import { NonNegativeInt, PositiveInt } from "@exodus/contracts/protocol/identity";
import type { AgentRuntimeEvent } from "@exodus/provider-core/server/AgentRuntimeProtocol";
import * as DateTime from "effect/DateTime";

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
