import type { IsoDateTime, WorkAttemptId } from "@exodus/contracts/protocol/identity";
import type { HostGrantCoverage, WorkAttempt, WorkItem } from "@exodus/contracts/work";
import {
  completionWakeOf,
  type RemoteWorkerAcceptInput,
  type RemoteLeaseView as RemoteLease,
} from "./remoteLease.ts";
import {
  applyLease,
  reserveRemoteDispatch,
  settleRemoteAttempt,
  writeDispatchUnknown,
} from "./remoteAttemptSettlement.ts";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

export type PeerCallFailure = "unreachable" | "unavailable" | "denied";

export interface RemoteWorkerPeerShape {
  readonly accept: (
    environmentId: string,
    input: RemoteWorkerAcceptInput,
  ) => Effect.Effect<RemoteLease, PeerCallFailure>;
  readonly status: (
    environmentId: string,
    receiptKey: string,
  ) => Effect.Effect<RemoteLease, PeerCallFailure>;
  readonly stop: (
    environmentId: string,
    receiptKey: string,
  ) => Effect.Effect<RemoteLease, PeerCallFailure>;
  readonly inspect: (
    environmentId: string,
    input: {
      readonly kind: "file" | "diff" | "git_status" | "preview";
      readonly projectId: string | null;
      readonly path: string | null;
      readonly port: number | null;
    },
  ) => Effect.Effect<{ readonly text: string }, PeerCallFailure>;
}

type RemoteWorkerDispatchInput = {
  readonly attempt: WorkAttempt;
  readonly workItem: WorkItem;
  readonly peer: RemoteWorkerPeerShape;
  readonly environmentId: string;
  readonly receiptKey: string;
  readonly now: IsoDateTime;
  readonly authorized: ReadonlyArray<HostGrantCoverage & { revision: number }>;
  readonly canPublish: Effect.Effect<boolean, SqlError, SqlClient.SqlClient>;
};

export const stopRemoteAttempt = Effect.fn("RemoteWorker.stopAttempt")(function* (
  input: RemoteWorkerDispatchInput,
) {
  const stopped = yield* input.peer.stop(input.environmentId, input.receiptKey).pipe(Effect.result);
  if (Result.isFailure(stopped)) {
    if (input.attempt.phase === "accepted")
      yield* writeDispatchUnknown(input.attempt.attemptId, input.now);
    return;
  }
  if (stopped.success.phase === "unknown" || stopped.success.phase === "running") {
    if (input.attempt.phase === "accepted")
      yield* writeDispatchUnknown(input.attempt.attemptId, input.now);
    return;
  }
  yield* applyLease({
    attempt: input.attempt,
    workItem: input.workItem,
    canPublish: input.canPublish,
    noticeGrants: input.authorized,
    lease: stopped.success,
    now: input.now,
  });
});

export const dispatchRemoteAttempt = Effect.fn("RemoteWorker.dispatchAttempt")(function* (input: {
  readonly attempt: WorkAttempt;
  readonly workItem: WorkItem;
  readonly peer: RemoteWorkerPeerShape;
  readonly environmentId: string;
  readonly receiptKey: string;
  readonly now: IsoDateTime;
  readonly authorized: ReadonlyArray<HostGrantCoverage & { revision: number }>;
  readonly canPublish: Effect.Effect<boolean, SqlError, SqlClient.SqlClient>;
  readonly readPrompt: (
    attemptId: WorkAttemptId,
  ) => Effect.Effect<string | null, SqlError, SqlClient.SqlClient>;
}) {
  const prompt =
    input.attempt.phase === "result_pending"
      ? null
      : yield* input.readPrompt(input.attempt.attemptId);
  const reserved =
    input.attempt.phase === "result_pending"
      ? input.attempt
      : yield* reserveRemoteDispatch(input.attempt, input.now);
  if (!reserved) return;
  const probed =
    input.attempt.phase === "result_pending"
      ? yield* input.peer.status(input.environmentId, input.receiptKey).pipe(Effect.result)
      : yield* input.peer
          .accept(input.environmentId, {
            receiptKey: input.receiptKey,
            delegatedBotId: input.workItem.responsibleBotId,
            workspaceStrategy:
              input.attempt.workspaceStrategy === "worktree" ||
              input.attempt.workspaceStrategy === "isolated_scratch"
                ? input.attempt.workspaceStrategy
                : "project_root",
            projectId: input.attempt.remoteProjectId ?? null,
            prompt: prompt ?? input.workItem.goal,
            allowedToolIds: input.attempt.remoteAllowedToolIds ?? [],
            completionWake: completionWakeOf(input.attempt.completionWake),
          })
          .pipe(Effect.result);
  if (Result.isFailure(probed)) {
    const reason =
      input.attempt.phase === "accepted"
        ? probed.failure === "unavailable"
          ? "remote_execution_unavailable"
          : probed.failure === "denied"
            ? "remote_worker_denied"
            : null
        : null;
    if (reason !== null) {
      yield* settleRemoteAttempt({
        attempt: reserved,
        canPublish: input.canPublish,
        noticeGrants: input.authorized,
        outcome: "failed",
        failureReason: reason,
        now: input.now,
      });
    }
    return;
  }
  yield* applyLease({
    attempt: reserved,
    workItem: input.workItem,
    canPublish: input.canPublish,
    noticeGrants: input.authorized,
    lease: probed.success,
    now: input.now,
  });
});
