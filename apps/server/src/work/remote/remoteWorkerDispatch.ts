import type { IsoDateTime, WorkAttemptId } from "@exodus/contracts/protocol/identity";
import {
  LOCAL_TARGET_ENVIRONMENT,
  hostGrantAllows,
  type AnswerWorkRuntimeRequestPayload,
  type HostGrantCoverage,
  type WorkAttempt,
  type WorkItem,
} from "@exodus/contracts/work";
import {
  RuntimeRequestActor,
  RuntimeRequestBotActor,
} from "../../execution/binding/executionDispatch.ts";
import { DispatchModeLimit } from "../../execution/kernel/commandScope.ts";
import { readWorkAttemptInTx, readWorkItemInTx } from "../item/workStore.ts";
import {
  environmentIsRegistered,
  readGrants,
  readRemoteWorkerOrigin,
} from "./remoteWorkerAuthorization.ts";
import {
  completionWakeOf,
  type RemoteWorkerAcceptInput,
  type RemoteWorkerAnswerInput,
  type RemoteWorkerAnswerResult,
  type RemoteLeaseView as RemoteLease,
} from "./remoteLease.ts";
import {
  applyLease,
  remoteReturnStorageId,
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
  readonly answer?: (
    environmentId: string,
    input: RemoteWorkerAnswerInput,
  ) => Effect.Effect<RemoteWorkerAnswerResult, PeerCallFailure>;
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
  if (stopped.success.receiptKey !== input.receiptKey) return;
  if (stopped.success.phase === "running") {
    if (input.attempt.phase === "accepted")
      yield* writeDispatchUnknown(input.attempt.attemptId, input.now);
    return;
  }
  if (stopped.success.phase === "unknown") {
    yield* settleRemoteAttempt({
      attempt: input.attempt,
      canPublish: input.canPublish,
      noticeGrants: input.authorized,
      outcome: "cancelled",
      failureReason: "cancelled",
      now: input.now,
    });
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
  // A prior dispatch may already have crossed the peer boundary. Reconcile its
  // receipt without issuing another accept after the origin lost access.
  const stale =
    input.attempt.phase !== "result_pending" &&
    input.workItem.origin.conversationId !== null &&
    !(yield* readRemoteWorkerOrigin(input.workItem.origin));
  if (stale && input.attempt.phase === "accepted") {
    yield* settleRemoteAttempt({
      attempt: reserved,
      canPublish: Effect.succeed(false),
      noticeGrants: input.authorized,
      outcome: "failed",
      failureReason: "remote_worker_denied",
      now: input.now,
    });
    return;
  }
  const probed =
    input.attempt.phase === "result_pending" || stale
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
  // A missing status alone cannot close a dispatch. Ask the receiver to stop
  // any in-flight claim for this receipt and keep reconciling if it cannot.
  if (
    stale &&
    input.attempt.phase === "dispatch_unknown" &&
    probed.success.receiptKey === input.receiptKey &&
    probed.success.phase === "unknown"
  ) {
    return yield* stopRemoteAttempt({
      ...input,
      attempt: reserved,
      canPublish: Effect.succeed(false),
    });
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

const invalidated = { _tag: "target_invalidated" } as const;
const unavailable = { _tag: "configuration_unavailable" } as const;

const validateRemoteAnswerTarget = Effect.fn("RemoteWorker.validateAnswerTarget")(function* (
  payload: AnswerWorkRuntimeRequestPayload,
) {
  const attempt = yield* readWorkAttemptInTx(payload.attemptId);
  const workItem = yield* readWorkItemInTx(payload.workItemId);
  if (
    attempt === undefined ||
    workItem === undefined ||
    attempt.workItemId !== payload.workItemId ||
    attempt.childThreadId !== payload.childThreadId ||
    workItem.currentAttemptId !== attempt.attemptId ||
    attempt.phase === "result_committed" ||
    (workItem.status !== "open" && workItem.status !== "running" && workItem.status !== "waiting")
  ) {
    return yield* Effect.fail(invalidated);
  }
  const environmentId = attempt.targetEnvironmentId ?? workItem.targetEnvironmentId;
  const receiptKey = attempt.dispatchReceiptKey;
  const runId = attempt.remoteRun?.runId ?? attempt.runId;
  if (
    environmentId === undefined ||
    environmentId === LOCAL_TARGET_ENVIRONMENT ||
    receiptKey === undefined ||
    receiptKey === null ||
    runId === null
  ) {
    return yield* Effect.fail(invalidated);
  }
  const sql = yield* SqlClient.SqlClient;
  const [binding] = yield* sql`
    SELECT 1 FROM exodus_execution_bindings
    WHERE binding_id = ${attempt.bindingId} AND bot_id = ${workItem.responsibleBotId}
      AND environment_id = ${environmentId} AND project_id IS ${attempt.remoteProjectId ?? null}
      AND kind = 'ephemeral_worker' AND status = 'valid'
  `;
  if (!binding) return yield* Effect.fail(invalidated);

  const storageReturnId = remoteReturnStorageId(attempt.attemptId, payload.runtimeRequestId);
  const [returned] = yield* sql<{
    readonly kind: "approval" | "question";
    readonly audience: "user" | "bot";
  }>`
    SELECT kind, audience FROM exodus_remote_worker_returns
    WHERE return_id = ${storageReturnId} AND attempt_id = ${attempt.attemptId}
  `;
  if (returned === undefined) return yield* Effect.fail(invalidated);
  if (
    (returned.kind === "approval" && payload.response.kind !== "approval") ||
    (returned.kind === "question" && payload.response.kind !== "user_input")
  ) {
    return yield* Effect.fail(invalidated);
  }
  const actor = yield* RuntimeRequestActor;
  const bot = yield* RuntimeRequestBotActor;
  const modeLimit = yield* DispatchModeLimit;
  const isTrustedHuman =
    actor === "user" &&
    bot === undefined &&
    modeLimit === undefined &&
    payload.answeredBy?.kind !== "bot";
  if (returned.kind === "approval") {
    if (!isTrustedHuman) return yield* Effect.fail(invalidated);
  } else {
    const isAuthorizedOriginBot =
      actor === "agent" &&
      bot !== undefined &&
      returned.audience === "bot" &&
      workItem.origin.initiator.kind === "bot" &&
      workItem.origin.initiator.botId === bot.botId &&
      (yield* readRemoteWorkerOrigin(workItem.origin)) !== undefined;
    if (!isTrustedHuman && !isAuthorizedOriginBot) return yield* Effect.fail(invalidated);
  }
  return { attempt, workItem, environmentId, receiptKey, runId };
});

export const answerRemoteAttempt = Effect.fn("RemoteWorker.answerAttempt")(function* (input: {
  readonly payload: AnswerWorkRuntimeRequestPayload;
  readonly peer: RemoteWorkerPeerShape;
  readonly now: IsoDateTime;
}) {
  const { payload, peer, now } = input;
  const { attempt, workItem, environmentId, receiptKey, runId } =
    yield* validateRemoteAnswerTarget(payload);
  const dispatchGrants = readGrants(workItem.responsibleBotId).pipe(
    Effect.map((grants) =>
      grants.filter((grant) =>
        hostGrantAllows(
          [grant],
          workItem.responsibleBotId,
          environmentId,
          attempt.remoteProjectId ?? null,
          "dispatch",
        ),
      ),
    ),
  );
  const authorized = yield* dispatchGrants;
  const registered = yield* environmentIsRegistered(environmentId);
  if (!registered || authorized.length === 0) return yield* Effect.fail(invalidated);
  if (!peer.answer) return yield* Effect.fail(unavailable);
  const answered = yield* peer
    .answer(environmentId, {
      receiptKey,
      returnId: payload.runtimeRequestId,
      runId,
      response: payload.response,
    })
    .pipe(Effect.mapError((reason) => (reason === "denied" ? invalidated : unavailable)));

  const sql = yield* SqlClient.SqlClient;
  const canPublish = Effect.gen(function* () {
    if (!registered || !(yield* environmentIsRegistered(environmentId))) return false;
    const [worker] = yield* sql`
      SELECT 1 FROM exodus_execution_bindings
      WHERE binding_id = ${attempt.bindingId} AND bot_id = ${workItem.responsibleBotId}
        AND environment_id = ${environmentId} AND project_id IS ${attempt.remoteProjectId ?? null}
        AND kind = 'ephemeral_worker' AND status = 'valid'
    `;
    if (!worker) return false;
    const current = yield* dispatchGrants;
    return current.some((grant) =>
      authorized.some(
        (prior) => prior.projectId === grant.projectId && prior.revision === grant.revision,
      ),
    );
  });
  yield* applyLease({
    attempt,
    workItem,
    canPublish,
    noticeGrants: authorized,
    lease: answered.lease,
    now,
  });
  return {
    workItemId: payload.workItemId,
    attemptId: payload.attemptId,
    childThreadId: payload.childThreadId,
    runtimeRequestId: payload.runtimeRequestId,
    alreadyResolved: answered.alreadyResolved,
  };
});
