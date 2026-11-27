import type { ProviderAdapterV2SteerClear } from "@exodus/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";

import type { OrchestratorV2 } from "../commands/router/Orchestrator.ts";
import type { OrchestrationEffectV2 } from "../journal/EffectOutbox.ts";
import type { ProjectionStoreV2 } from "../projection/ProjectionStore.ts";

export const reconcileInterruptedSteers = Effect.fn("EffectWorker.reconcileInterruptedSteers")(
  function* (
    orchestrator: Pick<OrchestratorV2["Service"], "reconcileSteerClear">,
    projections: Pick<ProjectionStoreV2["Service"], "findThread" | "getThreadRecords">,
    effect: OrchestrationEffectV2,
    request: Extract<
      OrchestrationEffectV2["request"],
      { readonly type: "provider-turn.interrupt" }
    >,
    clear: ProviderAdapterV2SteerClear | undefined,
  ) {
    if (request.subagent !== undefined) return;
    const thread = yield* projections.findThread(effect.threadId);
    const hold = thread?.queuePause?.hold;
    if (
      hold?.interruptCommandId !== effect.commandId ||
      hold.steerClear.status === "reconciled" ||
      hold.steerClear.status === "unknown"
    ) {
      return;
    }
    const { providerTurns } = yield* projections.getThreadRecords(
      effect.threadId,
      ["providerTurns"],
      { providerTurnIds: [request.providerTurnId] },
    );
    const attemptId = providerTurns[0]?.runAttemptId;
    if (attemptId == null) return;
    const { attempts } = yield* projections.getThreadRecords(effect.threadId, ["attempts"], {
      attemptIds: [attemptId],
    });
    // A thread stop can also interrupt provider turns belonging to earlier runs.
    if (attempts[0]?.runId !== hold.runId) return;
    const outcome =
      hold.steerClear.status === "returning"
        ? { status: "cleared" as const, unreadMessageIds: hold.steerClear.messageIds }
        : (clear ?? { status: "unknown" as const });
    yield* orchestrator.reconcileSteerClear({
      threadId: effect.threadId,
      interruptCommandId: effect.commandId,
      outcome,
    });
  },
);
