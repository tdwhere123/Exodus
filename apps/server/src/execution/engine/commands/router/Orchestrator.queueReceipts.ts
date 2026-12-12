import { NonNegativeInt, PositiveInt, type RunId } from "@exodus/contracts/protocol/identity";
import type {
  CommandReceiptResultProof,
  OrchestrationV2DomainEvent,
  OrchestrationV2ServerCommand,
  OrchestrationV2StoredEvent,
} from "@exodus/contracts/execution";
import * as Effect from "effect/Effect";

import type { CommandReceiptV2 } from "../../journal/CommandReceiptStore.ts";
import type { ProjectionStoreV2 } from "../../projection/ProjectionStore.ts";
import { mapDispatchError, OrchestratorDispatchError } from "./errors.ts";
import type { makeQueuedRunStart } from "../queue/queuedRunStart.ts";

export function queueResultProof(
  command: OrchestrationV2ServerCommand,
  events: readonly OrchestrationV2DomainEvent[],
): CommandReceiptResultProof | undefined {
  if (
    command.type !== "queue.resume" &&
    command.type !== "queue.clear" &&
    command.type !== "queued-run.start" &&
    command.type !== "queued-run.edit" &&
    command.type !== "queued-run.cancel" &&
    command.type !== "queued-message.promote-to-steer" &&
    command.type !== "run.interrupt" &&
    !(command.type === "message.dispatch" && command.heldQueueDisposition !== undefined)
  )
    return;
  const released = events.find(
    (event) => event.type === "thread.queue-pause-updated" && event.payload.hold === null,
  );
  const pause = released?.type === "thread.queue-pause-updated" ? released : undefined;
  if (command.type === "message.dispatch" && pause === undefined) return;
  const runs = events.flatMap((event) =>
    event.type === "run.updated" || event.type === "run.created" ? [event.payload] : [],
  );
  const clear =
    command.type === "queue.clear" ||
    (command.type === "message.dispatch" &&
      command.heldQueueDisposition?.action === "clear_and_send");
  const resumedRunIds = [
    ...new Set([
      ...(pause?.resumedRunIds ?? []),
      ...runs
        .filter((run) => run.status === "queued" && run.queueHeld !== true)
        .map((run) => run.id),
    ]),
  ];
  const cancelledRunIds = runs.filter((run) => run.status === "cancelled").map((run) => run.id);
  const affectedRunIds = [
    ...new Set([
      ...(command.type === "queue.resume" ||
      command.type === "queue.clear" ||
      command.type === "message.dispatch"
        ? [...(clear ? cancelledRunIds : []), ...resumedRunIds]
        : runs.map((run) => run.id)),
      ...(command.type === "run.interrupt" ? [command.runId] : []),
    ]),
  ];
  const queueVersion = runs.reduce<number | null>(
    (version, run) =>
      run.queueRevision === undefined ? version : Math.max(version ?? 0, run.queueRevision),
    null,
  );
  return {
    schemaVersion: 1,
    commandType: command.type,
    target: { kind: "thread", threadId: command.threadId },
    outcome: clear
      ? { kind: "cleared", cancelledRunIds }
      : command.type === "queue.resume" || command.type === "message.dispatch"
        ? { kind: "resumed", resumedRunIds }
        : { kind: "accepted" },
    queueVersion: queueVersion === null ? null : NonNegativeInt.make(queueVersion),
    pauseVersion: pause === undefined ? null : PositiveInt.make(pause.payload.version),
    affectedRunIds,
  };
}

const startQueueFromProof = Effect.fn("orchestrationV2.dispatch.startQueueFromProof")(function* (
  projectionStore: Pick<ProjectionStoreV2["Service"], "getThread">,
  startNextQueuedRun: ReturnType<typeof makeQueuedRunStart>["startNextQueuedRun"],
  command: OrchestrationV2ServerCommand,
  receipt: CommandReceiptV2,
  proof: NonNullable<CommandReceiptV2["resultProof"]>,
  replayingReceipt: boolean,
) {
  if (
    proof.target.kind !== "thread" ||
    proof.target.threadId !== receipt.threadId ||
    proof.commandType !== command.type
  ) {
    return yield* new OrchestratorDispatchError({
      commandId: command.commandId,
      commandType: command.type,
      cause: "The receipt proof identifies a different command target.",
    });
  }
  if (
    (command.type === "queue.clear" ||
      (command.type === "queue.resume" &&
        (command.expectedPauseVersion !== undefined || proof.pauseVersion !== null))) &&
    (command.expectedPauseVersion === undefined ||
      proof.pauseVersion !== command.expectedPauseVersion + 1)
  ) {
    return yield* new OrchestratorDispatchError({
      commandId: command.commandId,
      commandType: command.type,
      cause: "The receipt proof identifies a different user-stop pause version.",
    });
  }
  // An accepted held send can resume only its original user choice, even
  // when the command's retained events have already been pruned.
  const held = command.type === "message.dispatch" ? command.heldQueueDisposition : undefined;
  if (
    held !== undefined &&
    (proof.pauseVersion !== held.expectedPauseVersion + 1 ||
      proof.outcome.kind !== (held.action === "clear_and_send" ? "cleared" : "resumed"))
  ) {
    return yield* new OrchestratorDispatchError({
      commandId: command.commandId,
      commandType: command.type,
      cause: "The receipt proof does not match the held queue choice and pause version.",
    });
  }
  if (
    command.type === "queue.resume" &&
    command.expectedPauseVersion !== undefined &&
    proof.outcome.kind !== "resumed"
  ) {
    return yield* new OrchestratorDispatchError({
      commandId: command.commandId,
      commandType: command.type,
      cause: "The receipt proof does not identify a resumed queue.",
    });
  }
  const outcome = proof.outcome;
  const allowedRunIds = new Set(
    command.type !== "queue.resume" && command.type !== "message.dispatch"
      ? []
      : outcome.kind === "resumed"
        ? outcome.resumedRunIds
        : outcome.kind === "cleared"
          ? proof.affectedRunIds.filter((runId) => !outcome.cancelledRunIds.includes(runId))
          : [],
  );
  // Empty replies and selected-run proofs retain their original receipt checks.
  // An actual versioned release checks the same pause in the scheduler's readiness read.
  if (proof.pauseVersion !== null && allowedRunIds.size === 0) {
    const thread = yield* projectionStore
      .getThread(receipt.threadId)
      .pipe(mapDispatchError(command));
    if (thread.queuePause?.version !== proof.pauseVersion || thread.queuePause.hold !== null)
      return;
  }
  if (command.type === "queued-run.start") {
    if (proof.outcome.kind !== "accepted" || !proof.affectedRunIds.includes(command.runId)) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause:
          "The receipt does not identify the requested run as the accepted queue start target.",
      });
    }
    yield* mapDispatchError(command)(
      startNextQueuedRun(receipt.threadId, {
        userStarted: true,
        queuedRunId: command.runId,
        replayingReceipt,
      }),
    );
  } else if (allowedRunIds.size > 0) {
    yield* mapDispatchError(command)(
      startNextQueuedRun(receipt.threadId, {
        userStarted: true,
        allowedRunIds,
        replayingReceipt,
        releasedPauseVersion: proof.pauseVersion ?? undefined,
      }),
    );
  }
});

export function makeAcceptedQueueStart({
  projectionStore,
  startNextQueuedRun,
}: {
  readonly projectionStore: Pick<ProjectionStoreV2["Service"], "getThread">;
  readonly startNextQueuedRun: ReturnType<typeof makeQueuedRunStart>["startNextQueuedRun"];
}) {
  return Effect.fn("orchestrationV2.dispatch.startAcceptedQueue")(function* (
    command: OrchestrationV2ServerCommand,
    receipt: CommandReceiptV2,
    storedEvents: ReadonlyArray<OrchestrationV2StoredEvent>,
    replayingReceipt = false,
  ) {
    const proof = receipt.resultProof;
    if (proof != null) {
      return yield* startQueueFromProof(
        projectionStore,
        startNextQueuedRun,
        command,
        receipt,
        proof,
        replayingReceipt,
      );
    }
    const accepted = storedEvents
      .filter(
        ({ sequence, event }) =>
          sequence <= receipt.resultSequence && event.threadId === receipt.threadId,
      )
      .map(({ event }) => event);
    const releasedPause = accepted.find(
      (event) => event.type === "thread.queue-pause-updated" && event.payload.hold === null,
    );
    if (releasedPause?.type === "thread.queue-pause-updated") {
      const thread = yield* projectionStore
        .getThread(receipt.threadId)
        .pipe(mapDispatchError(command));
      if (thread.queuePause?.version !== releasedPause.payload.version) return;
    }
    if (command.type === "queued-run.start") {
      const target = storedEvents.find(
        ({ event, sequence }) =>
          sequence <= receipt.resultSequence &&
          event.type === "run.updated" &&
          event.threadId === receipt.threadId &&
          event.queuedRunStartTarget === true &&
          event.payload.status === "queued" &&
          event.payload.queueHeld === false,
      );
      if (target?.event.runId !== command.runId) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause:
            "The receipt does not identify the requested run as the accepted queue start target.",
        });
      }
      yield* mapDispatchError(command)(
        startNextQueuedRun(receipt.threadId, {
          userStarted: true,
          queuedRunId: target.event.runId,
          replayingReceipt,
        }),
      );
    } else if (
      command.type === "queue.resume" ||
      (command.type === "message.dispatch" && command.heldQueueDisposition !== undefined)
    ) {
      if (command.type === "message.dispatch" && releasedPause === undefined) return;
      const allowedRunIds = new Set<RunId>(
        releasedPause?.type === "thread.queue-pause-updated"
          ? releasedPause.resumedRunIds
          : undefined,
      );
      for (const event of accepted) {
        if (
          (event.type === "run.updated" || event.type === "run.created") &&
          event.payload.status === "queued" &&
          event.payload.queueHeld !== true
        )
          allowedRunIds.add(event.payload.id);
      }
      if (allowedRunIds.size === 0) return;
      yield* mapDispatchError(command)(
        startNextQueuedRun(receipt.threadId, {
          userStarted: true,
          allowedRunIds,
          replayingReceipt,
        }),
      );
    }
  });
}
