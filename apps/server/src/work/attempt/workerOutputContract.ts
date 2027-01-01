import { ToolId, type ExecutionSnapshotId } from "@exodus/contracts/execution";
import type { StartWorkerPayload, WorkItem } from "@exodus/contracts/work";
import * as Effect from "effect/Effect";
import {
  readExecutionSnapshot,
  type ExecutionSnapshotAdmission,
} from "../../execution/binding/executionSnapshots.ts";
import { outputRequestProblem } from "../../execution/policy/messages/runOutput.ts";
import { canonicalJsonDigest } from "../../protocol/command/UnifiedCommandReceiptStore.ts";
import { readWorkAttemptInTx } from "../item/workReads.ts";

const denied = { _tag: "permission_denied" } as const;
const unavailable = { _tag: "configuration_unavailable" } as const;
const invalidated = { _tag: "target_invalidated" } as const;

export const workerOutputMatchesFrozenInTx = Effect.fn("WorkerOutput.matchesFrozen")(function* (
  snapshotId: ExecutionSnapshotId,
  outputSchema: StartWorkerPayload["outputSchema"],
) {
  const snapshot = yield* readExecutionSnapshot({ snapshotId });
  return (
    snapshot !== undefined &&
    canonicalJsonDigest(snapshot.workerOutputSchema ?? null) ===
      canonicalJsonDigest(outputSchema ?? null)
  );
});

export const validateWorkerOutputAdmissionInTx = Effect.fn("WorkerOutput.validateAdmission")(
  function* (
    payload: StartWorkerPayload,
    actorKind: "workflow_step" | "retry" | "bot" | "automation",
    hasParent: boolean,
    previousWork: WorkItem | undefined,
  ) {
    if (payload.outputSchema !== undefined) {
      if (
        payload.origin.initiator.kind !== "workflow_step" ||
        (actorKind !== "workflow_step" && actorKind !== "retry") ||
        hasParent ||
        payload.externalMcp !== undefined
      )
        return yield* Effect.fail(denied);
      if (outputRequestProblem(payload.outputSchema, { text: payload.prompt }) !== null)
        return yield* Effect.fail(unavailable);
    }
    // Resuming a failed formal step keeps the original reviewed result contract.
    // An old attempt can be retried under its existing policy; neither caller nor changed code
    // may substitute a different output contract in that retry.
    if (
      previousWork?.origin.initiator.kind === "workflow_step" &&
      previousWork.currentAttemptId !== null
    ) {
      const previous = yield* readWorkAttemptInTx(previousWork.currentAttemptId);
      if (
        previous?.executionSnapshotId == null ||
        !(yield* workerOutputMatchesFrozenInTx(previous.executionSnapshotId, payload.outputSchema))
      )
        return yield* Effect.fail(invalidated);
    }
  },
);

export const workerOutputToolAllowed = (snapshot: ExecutionSnapshotAdmission) =>
  snapshot.workerOutputSchema === undefined ||
  snapshot.allowedToolIds.includes(ToolId.make("mcp__exodus__exodus_submit_output"));
