import type { ProviderAdapterV2SteerClear } from "../policy/runtime/providerRuntimeTypes.ts";
import * as Effect from "effect/Effect";

import type { QueueRecoveryWrites } from "../commands/router/commandWrites.ts";
import type { ExecutionEffect } from "../../outbox/EffectOutbox.ts";
import type { ProjectionStoreV2 } from "../projection/ProjectionStore.ts";

export const reconcileInterruptedSteers = Effect.fn("EffectWorker.reconcileInterruptedSteers")(
  function* (
    queueRecovery: Pick<QueueRecoveryWrites["Service"], "reconcileSteerClear">,
    projections: Pick<ProjectionStoreV2["Service"], "findThread" | "getThreadRecords">,
    effect: ExecutionEffect,
    request: Extract<ExecutionEffect["request"], { readonly type: "provider-turn.interrupt" }>,
    clear: ProviderAdapterV2SteerClear | undefined,
  ) {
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
    yield* queueRecovery.reconcileSteerClear({
      threadId: effect.threadId,
      interruptCommandId: effect.commandId,
      outcome,
    });
  },
);
