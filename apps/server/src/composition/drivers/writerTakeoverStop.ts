import { isTerminalRunStatus } from "../../protocol/command/rpcCommandPolicy.ts";
import { MainStopRunCommand, RoomStopMemberRunCommand } from "@exodus/contracts/conversation";
import { RequestId, RoomId } from "@exodus/contracts/protocol/identity";
import { WriterTakeoverStopError } from "@exodus/contracts/workspace";
import { normalizeProjectPathForComparison } from "@exodus/shared/path";
import * as Effect from "effect/Effect";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";

import { isVerifiedHumanOperatePrincipal } from "../../access/session/HumanPrincipal.ts";
import { ThreadManagementService } from "../../execution/engine/threads/ThreadManagementService.ts";
import {
  CommandDispatcher,
  type VerifiedHumanPrincipal,
} from "../../protocol/command/CommandDispatcher.ts";
import type { StopWriterRunTarget } from "../../workspace/files/leases/resourceWriterLease.ts";

const terminalWaitMs = 8_000;
const terminalProviderStatuses = new Set(["completed", "interrupted", "failed", "cancelled"]);

export const makeStopWriterRun = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const threads = yield* ThreadManagementService;
  const commands = yield* CommandDispatcher;
  return Effect.fn("WriterTakeover.stopRun")(
    function* (target: StopWriterRunTarget, principal: VerifiedHumanPrincipal) {
      const unavailable = new WriterTakeoverStopError({
        message: "The active writer could not be matched to this file.",
      });
      const unconfirmed = new WriterTakeoverStopError({
        message: "The writer has not confirmed that it stopped.",
      });
      if (!isVerifiedHumanOperatePrincipal(principal)) return yield* unavailable;
      // The browser supplies no thread, run, attempt, or room. The host lease is
      // the authority, with the claimed Bot revalidated against the exact binding.
      const [binding] = yield* sql<{ kind: string; cwd: string; roomId: string | null }>`
        SELECT binding.kind, binding.cwd, room.room_id AS roomId
        FROM exodus_execution_bindings AS binding
        LEFT JOIN exodus_rooms AS room ON room.conversation_id = binding.conversation_id
        WHERE binding.thread_id = ${target.threadId}
          AND binding.bot_id = ${target.botId}
          AND binding.project_id = ${target.projectId}
      `.pipe(Effect.mapError(() => unavailable));
      if (
        binding === undefined ||
        normalizeProjectPathForComparison(binding.cwd) !==
          normalizeProjectPathForComparison(target.workspaceCwd)
      )
        return yield* unavailable;

      const payload = {
        botId: target.botId,
        runId: target.runId,
        expectedVersion: target.expectedVersion,
        reason: "writer-takeover",
      } as const;
      const requestId = RequestId.make(uuidV4Unsafe());
      const receipt = yield* binding.kind === "room_member" && binding.roomId !== null
        ? commands
            .dispatch<typeof RoomStopMemberRunCommand>(
              {
                command: RoomStopMemberRunCommand,
                requestId,
                payload: { ...payload, roomId: RoomId.make(binding.roomId) },
              },
              { principal },
            )
            .pipe(Effect.mapError(() => unavailable))
        : binding.kind === "bot_main"
          ? commands
              .dispatch<typeof MainStopRunCommand>(
                { command: MainStopRunCommand, requestId, payload },
                { principal },
              )
              .pipe(Effect.mapError(() => unavailable))
          : Effect.fail(unavailable);
      if (
        receipt.outcome.kind !== "success" ||
        receipt.outcome.value.runId !== target.runId ||
        receipt.outcome.value.threadId !== target.threadId
      )
        return yield* unconfirmed;

      const settled = yield* threads
        .waitForThread({
          projectId: target.projectId,
          threadId: target.threadId,
          runId: target.runId,
          timeoutMs: terminalWaitMs,
        })
        .pipe(Effect.mapError(() => unconfirmed));
      if (
        settled.timedOut ||
        settled.run?.id !== target.runId ||
        settled.run.providerThreadId === null ||
        settled.run.activeAttemptId !== target.expectedVersion ||
        !isTerminalRunStatus(settled.run.status)
      )
        return yield* unconfirmed;

      // Check native provider acknowledgement, not merely a stop receipt or
      // a recovered/restarted run's terminal status. The queue remains held.
      const projection = yield* threads
        .getThreadRecords(target.threadId, ["attempts", "providerTurns", "providerThreads"], {
          attemptIds: [target.expectedVersion],
          providerTurnAttemptIds: [target.expectedVersion],
          providerThreadIds: [settled.run.providerThreadId],
        })
        .pipe(Effect.mapError(() => unconfirmed));
      const attempt = projection.attempts.find(({ id }) => id === target.expectedVersion);
      const turns = projection.providerTurns.filter(
        ({ runAttemptId }) => runAttemptId === target.expectedVersion,
      );
      const provider = projection.providerThreads.find(
        ({ id }) => id === attempt?.providerThreadId,
      );
      if (
        projection.thread.queuePause?.hold?.runId !== target.runId ||
        attempt?.runId !== target.runId ||
        attempt.providerThreadId !== settled.run.providerThreadId ||
        provider?.driver !== "pi" ||
        provider.providerInstanceId !== attempt.providerInstanceId ||
        !terminalProviderStatuses.has(attempt.status) ||
        turns.length === 0 ||
        turns.some(
          (turn) =>
            turn.providerThreadId !== attempt.providerThreadId ||
            !terminalProviderStatuses.has(turn.status),
        )
      )
        return yield* unconfirmed;
    },
    (effect) =>
      effect.pipe(
        Effect.timeoutOrElse({
          duration: "10 seconds",
          orElse: () =>
            Effect.fail(
              new WriterTakeoverStopError({
                message: "Timed out waiting for the writer to stop.",
              }),
            ),
        }),
      ),
  );
});
