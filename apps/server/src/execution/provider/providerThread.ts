import type { OrchestrationV2ProviderThread } from "@exodus/contracts/execution";
import type { RunId, ThreadId } from "@exodus/contracts/protocol/identity";
import type { IdAllocatorV2 } from "@exodus/provider-core/server/IdAllocator";
import type * as DateTime from "effect/DateTime";

// Admission and claim must derive the same identity until a native conversation is bound.
export function pendingProviderThread(
  allocator: IdAllocatorV2["Service"],
  input: {
    readonly driver: OrchestrationV2ProviderThread["driver"];
    readonly providerInstanceId: OrchestrationV2ProviderThread["providerInstanceId"];
    readonly threadId: ThreadId;
    readonly runId: RunId;
    readonly now: DateTime.Utc;
    readonly freshReservation?: boolean;
    readonly providerSessionId?: OrchestrationV2ProviderThread["providerSessionId"];
    readonly ordinal?: number;
    readonly forkedFrom?: OrchestrationV2ProviderThread["forkedFrom"];
  },
): OrchestrationV2ProviderThread {
  return {
    id: allocator.derive.providerThread({
      driver: input.driver,
      // A queued fresh start can no longer use the row another run has claimed.
      nativeThreadId: input.freshReservation
        ? `pending:${input.runId}:fresh`
        : `pending:${input.runId}`,
    }),
    driver: input.driver,
    providerInstanceId: input.providerInstanceId,
    providerSessionId: input.providerSessionId ?? null,
    appThreadId: input.threadId,
    ownerNodeId: null,
    nativeThreadRef: null,
    nativeConversationHeadRef: null,
    status: "not_loaded",
    firstRunOrdinal: input.ordinal ?? null,
    lastRunOrdinal: input.ordinal ?? null,
    handoffIds: [],
    forkedFrom: input.forkedFrom ?? null,
    createdAt: input.now,
    updatedAt: input.now,
  };
}
