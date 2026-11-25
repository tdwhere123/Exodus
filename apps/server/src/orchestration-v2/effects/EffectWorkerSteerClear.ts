import type { ProviderAdapterV2SteerClear } from "@exodus/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";

import type { OrchestratorV2 } from "../commands/Orchestrator.ts";
import type { OrchestrationEffectV2 } from "../journal/EffectOutbox.ts";
import type { ProjectionStoreV2 } from "../projection/ProjectionStore.ts";

export const reconcileInterruptedSteers = Effect.fn("EffectWorker.reconcileInterruptedSteers")(
  function* (
    orchestrator: Pick<OrchestratorV2["Service"], "reconcileSteerClear">,
    projections: Pick<ProjectionStoreV2["Service"], "getThreadRecords">,
    effect: OrchestrationEffectV2,
    request: Extract<
      OrchestrationEffectV2["request"],
      { readonly type: "provider-turn.interrupt" }
    >,
    clear: ProviderAdapterV2SteerClear | undefined,
  ) {
    if (
      request.subagent !== undefined ||
      (clear?.status !== "cleared" && effect.attemptCount <= 1)
    ) {
      return;
    }
    const { thread, providerTurns } = yield* projections.getThreadRecords(
      effect.threadId,
      ["providerTurns"],
      { providerTurnIds: [request.providerTurnId] },
    );
    const hold = thread.queuePause?.hold;
    if (hold?.interruptCommandId !== effect.commandId || hold.steerClear.status === "reconciled") {
      return;
    }
    const attemptId = providerTurns[0]?.runAttemptId;
    if (attemptId == null) return;
    const { attempts } = yield* projections.getThreadRecords(effect.threadId, ["attempts"], {
      attemptIds: [attemptId],
    });
    // A thread stop can also interrupt provider turns belonging to earlier runs.
    if (attempts[0]?.runId !== hold.runId) return;
    const unreadMessageIds =
      hold.steerClear.status === "returning"
        ? hold.steerClear.messageIds
        : clear?.status === "cleared"
          ? clear.unreadMessageIds
          : undefined;
    if (unreadMessageIds !== undefined) {
      yield* orchestrator.reconcileSteerClear({
        threadId: effect.threadId,
        interruptCommandId: effect.commandId,
        unreadMessageIds,
      });
    }
  },
);
