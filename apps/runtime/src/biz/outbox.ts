import type { BizStore } from "./store.js";
import type { DeliveryDeps, OutboxRow } from "./types.js";

export type DeliverResult = {
  outcome:
    | "already-delivered"
    | "already-blocked"
    | "blocked"
    | "failed"
    | "delivered"
    | "skipped-pi"
    | "crashed-after-submit-before-mark"
    | "reconciled-delivered";
  row: OutboxRow;
  reason?: string;
  error?: string;
  submissionId?: string;
};

/**
 * Deliver one pending outbox row via injected Pi public API.
 * Passes delivery_id as requestId. Never opens Pi private tables.
 */
export async function deliverOne(
  store: BizStore,
  deliveryId: string,
  deps: DeliveryDeps,
  hooks: {
    skipPi?: boolean;
    crashAfterSubmitBeforeMark?: boolean;
    afterBizMark?: () => void;
  } = {},
): Promise<DeliverResult> {
  const row = store.getOutbox(deliveryId);
  if (!row) throw new Error(`outbox not found: ${deliveryId}`);
  if (row.status === "delivered") return { outcome: "already-delivered", row };
  if (row.status === "blocked") return { outcome: "already-blocked", row };

  const map = store.getSessionMap(row.logical_session_id);
  if (!map || map.status !== "active") {
    const updated = store.markOutbox(deliveryId, {
      status: "blocked",
      lastError: map ? `session status=${map.status}` : "missing-target-session",
    });
    return { outcome: "blocked", reason: "missing-or-inactive-session", row: updated };
  }

  if (hooks.skipPi) {
    return { outcome: "skipped-pi", row };
  }

  // Startup / retry window: if Pi already accepted this requestId, mark delivered (no re-submit claim of success without evidence).
  if (deps.findSubmissionByRequest) {
    try {
      const prior = await deps.findSubmissionByRequest(
        map.pi_conversation_id,
        row.delivery_id,
      );
      if (prior?.id) {
        const updated = store.markOutbox(deliveryId, {
          status: "delivered",
          piSubmissionId: String(prior.id),
          lastError: null,
        });
        return { outcome: "reconciled-delivered", row: updated, submissionId: String(prior.id) };
      }
    } catch {
      // Observation failure is not success; continue to submit path or leave pending via later error handling.
    }
  }

  const message = store.getMessage(row.message_id);
  const content =
    typeof (message?.payload as { text?: unknown } | undefined)?.text === "string"
      ? ((message!.payload as { text: string }).text)
      : JSON.stringify(message?.payload ?? { deliveryId });

  let conversation: Awaited<ReturnType<DeliveryDeps["getConversation"]>>;
  try {
    conversation = await deps.getConversation(map.pi_conversation_id);
  } catch (err) {
    const updated = store.markOutbox(deliveryId, {
      status: "failed",
      lastError: String((err as Error)?.message || err),
    });
    return {
      outcome: "failed",
      reason: "get-conversation",
      row: updated,
      error: String((err as Error)?.message || err),
    };
  }
  if (!conversation) {
    const updated = store.markOutbox(deliveryId, {
      status: "blocked",
      lastError: "missing-target-session: pi conversation absent",
    });
    return { outcome: "blocked", reason: "missing-target-session", row: updated };
  }

  const logicalSessionId = row.logical_session_id;
  let generationRegistered = false;
  if (deps.registerActiveGeneration && conversation.abort) {
    const abortFn = conversation.abort;
    deps.registerActiveGeneration(logicalSessionId, () => abortFn(deps.context));
    generationRegistered = true;
  }

  const clearGeneration = (): void => {
    if (!generationRegistered) return;
    generationRegistered = false;
    deps.unregisterActiveGeneration?.(logicalSessionId);
  };

  try {
    const sub = await conversation.submit(
      { type: "input", content, requestId: row.delivery_id },
      deps.context,
    );
    // Keep cancel handle until the submission settles (or stop aborts it).
    if (generationRegistered && sub && typeof sub.wait === "function") {
      void Promise.resolve(sub.wait(deps.context)).finally(clearGeneration);
    } else {
      clearGeneration();
    }
    if (hooks.crashAfterSubmitBeforeMark) {
      return {
        outcome: "crashed-after-submit-before-mark",
        row: store.getOutbox(deliveryId)!,
        submissionId: String(sub.id),
      };
    }
    const updated = store.markOutbox(deliveryId, {
      status: "delivered",
      piSubmissionId: String(sub.id),
      lastError: null,
    });
    if (hooks.afterBizMark) hooks.afterBizMark();
    return { outcome: "delivered", row: updated, submissionId: String(sub.id) };
  } catch (err) {
    clearGeneration();
    // Unknown external side effect: pause for verification — never invent success.
    const updated = store.markOutbox(deliveryId, {
      status: "blocked",
      lastError: `external-side-effect-pause: ${String((err as Error)?.message || err)}`,
    });
    return {
      outcome: "blocked",
      reason: "unknown-external-side-effect",
      row: updated,
      error: String((err as Error)?.message || err),
    };
  }
}

export async function deliverAllPending(
  store: BizStore,
  deps: DeliveryDeps,
  hooks: Parameters<typeof deliverOne>[3] = {},
): Promise<DeliverResult[]> {
  const pending = store.listPendingOutbox();
  const results: DeliverResult[] = [];
  for (const row of pending) {
    results.push(await deliverOne(store, row.delivery_id, deps, hooks));
  }
  return results;
}

export type ReconcileReport = {
  scanned: number;
  results: DeliverResult[];
  byOutcome: Record<string, number>;
};

/**
 * Startup reconciliation: scan pending outbox, align with observable Pi state, redeliver or mark.
 * Must run before treating execution as recovered. Does not depend on any view/SSE subscriber.
 */
export async function reconcilePendingOutbox(
  store: BizStore,
  deps: DeliveryDeps,
): Promise<ReconcileReport> {
  const pending = store.listPendingOutbox();
  const results: DeliverResult[] = [];
  for (const row of pending) {
    results.push(await deliverOne(store, row.delivery_id, deps));
  }
  const byOutcome: Record<string, number> = {};
  for (const r of results) {
    byOutcome[r.outcome] = (byOutcome[r.outcome] ?? 0) + 1;
  }
  return { scanned: pending.length, results, byOutcome };
}
