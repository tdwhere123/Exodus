import { allowsAutonomousWorkerInTx } from "../../workspace/location/workLocationPolicy.ts";
import type { ExecutionCallerContext } from "@exodus/contracts/access";
import {
  EventId,
  type IsoDateTime,
  type RuntimeRequestId,
} from "@exodus/contracts/protocol/identity";
import type { DomainProjectionChange } from "@exodus/contracts/protocol/projection";
import type { RemoteRunLocator, WorkAttempt, WorkItem } from "@exodus/contracts/work";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import { WorkOriginNoticeWrites } from "../../execution/kernel/BindingExecution.ts";
import { recordUsageCostInTx } from "../../execution/usage/usageBudget.ts";
import { wakeRemoteReservationSettlementInTx } from "../../execution/usage/workReservations.ts";
import {
  reviewedRemoteBudgetAtReserveInTx,
  reviewedWorkflowRemoteMayDispatchInTx,
} from "./reviewedRemoteScope.ts";
import { OrchestrationEventStore } from "../../platform/sqlite/OrchestrationEventStore.ts";
import {
  confirmedWorkerFollowUpText,
  flushRemoteWorkerNotices,
  recordConfirmedOriginObligationInTx,
} from "../attempt/originConfirmation.ts";
import { encodeRemoteRunJson } from "../item/workRowCodec.ts";
import {
  readWorkAttemptInTx,
  readWorkItemInTx,
  recordAttemptTerminalInTx,
  workAttemptChange,
} from "../item/workStore.ts";
import {
  completionWakeOf,
  locatorFromLease,
  type RemoteLeaseView as RemoteLease,
  type RemoteWorkerReturn,
} from "./remoteLease.ts";

import { recordRemoteWorkerNoticeInTx, type RemoteNoticeGrants } from "./remoteWorkerNotices.ts";
import {
  isRemoteWorkerQuestionOrigin,
  readRemoteWorkerOrigin,
} from "./remoteWorkerAuthorization.ts";
import { remoteDiffState } from "./artifacts/remoteWorkerDiff.ts";

// Publish the same redacted attempt as a reconnect snapshot. No peer call holds this transaction.
const commitReceipt = Effect.fn("RemoteWorker.commitReceipt")(function* <
  A extends { readonly changes: ReadonlyArray<DomainProjectionChange> },
  E,
>(now: IsoDateTime, write: Effect.Effect<A, E, SqlClient.SqlClient>) {
  const sql = yield* SqlClient.SqlClient;
  const events = yield* Effect.serviceOption(OrchestrationEventStore);
  const result = yield* sql.withTransaction(
    Effect.gen(function* () {
      const result = yield* write;
      if (Option.isSome(events) && result.changes.length > 0) {
        yield* events.value.appendExodusEvents(
          result.changes.map((change) => ({
            eventId: EventId.make(uuidV4Unsafe()),
            requestId: null,
            occurredAt: now,
            change,
          })),
        );
      }
      return result;
    }),
  );
  if (Option.isSome(events) && result.changes.length > 0) yield* events.value.notifyExodusCommitted;
  return result;
});

interface RemoteProgress {
  readonly attempt: WorkAttempt;
  readonly lease: RemoteLease;
  readonly environmentId: string;
  readonly now: IsoDateTime;
  readonly botQuestionAudience: boolean;
}

const writeRemoteProgress = Effect.fn("RemoteWorker.writeProgress")(function* (
  input: RemoteProgress,
  publicationGrants: RemoteNoticeGrants | null,
) {
  const { attemptId, dispatchReceiptKey } = input.attempt;
  const projected = locatorFromLease(
    input.environmentId,
    input.lease,
    dispatchReceiptKey,
    input.botQuestionAudience,
  );
  const sqlClient = yield* SqlClient.SqlClient;
  // An origin Bot may have escalated a question to the user; keep that stored audience.
  const escalated = new Set(
    (projected?.pendingInteractions ?? []).length === 0
      ? []
      : (yield* sqlClient<{ readonly return_id: string }>`
          SELECT return_id FROM exodus_remote_worker_returns
          WHERE attempt_id = ${attemptId} AND kind = 'question' AND audience = 'user'
        `).map((row) => row.return_id),
  );
  const locator =
    projected?.pendingInteractions === undefined || escalated.size === 0
      ? projected
      : {
          ...projected,
          pendingInteractions: projected.pendingInteractions.map((item) =>
            item.audience === "bot" &&
            escalated.has(remoteReturnStorageId(attemptId, item.returnId))
              ? { ...item, audience: "user" as const }
              : item,
          ),
        };
  // The lease cannot supply grant lineage or publish an artifact on a stale attempt.
  const state = locator?.runId ? remoteDiffState(locator.runId, locator.diffRef) : null;
  const remoteRun: RemoteRunLocator | null =
    publicationGrants &&
    locator &&
    state &&
    (input.lease.phase === "completed" || input.lease.phase === "failed")
      ? { ...locator, diffArtifact: { state, grants: publicationGrants } }
      : locator;
  const remoteRunJson =
    remoteRun === null ? null : yield* encodeRemoteRunJson(remoteRun).pipe(Effect.orDie);
  const sql = yield* SqlClient.SqlClient;
  const updated = yield* sql`
    UPDATE exodus_work_attempts
    SET phase = 'result_pending',
        run_id = COALESCE(run_id, ${input.lease.runId}),
        remote_run_json = ${remoteRunJson},
        version = version + 1,
        updated_at = ${input.now}
    WHERE attempt_id = ${attemptId} AND phase <> 'result_committed'
      AND (phase <> 'result_pending' OR remote_run_json IS NOT ${remoteRunJson})
    RETURNING attempt_id
  `;
  const changes: DomainProjectionChange[] = [];
  if (updated.length === 0) return { changes };
  const itemUpdated = yield* sql`
    UPDATE exodus_work_items
    SET status = 'running', waiting_reason = NULL, version = version + 1, updated_at = ${input.now}
    WHERE current_attempt_id = ${attemptId} AND status = 'open'
    RETURNING work_item_id
  `;
  // A terminal receipt publishes the final attempt in this same transaction.
  if (input.lease.phase !== "running") return { changes };
  const attempt = yield* readWorkAttemptInTx(attemptId);
  if (attempt) changes.push(workAttemptChange(attempt));
  if (itemUpdated.length > 0) {
    const value = yield* readWorkItemInTx(input.attempt.workItemId);
    if (value) changes.push({ kind: "upsert", entity: { entity: "work_item", value } });
  }
  return { changes };
});

export const writeDispatchUnknown = Effect.fn("RemoteWorker.writeUnknown")(function* (
  attemptId: string,
  now: IsoDateTime,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    UPDATE exodus_work_attempts
    SET phase = 'dispatch_unknown', version = version + 1, updated_at = ${now}
    WHERE attempt_id = ${attemptId} AND phase = 'accepted'
  `;
});

// Reserve before crossing the process boundary. Cancellation can only close a
// never-started attempt if it wins the race with this transaction.
export const reserveRemoteDispatch = Effect.fn("RemoteWorker.reserveDispatch")(function* (
  prior: WorkAttempt,
  now: IsoDateTime,
) {
  const result = yield* commitReceipt(
    now,
    Effect.gen(function* () {
      const current = yield* readWorkAttemptInTx(prior.attemptId);
      const work = yield* readWorkItemInTx(prior.workItemId);
      if (
        !current ||
        current.version !== prior.version ||
        !work ||
        !(yield* allowsAutonomousWorkerInTx(work.origin.conversationId)) ||
        work.currentAttemptId !== prior.attemptId ||
        (work.status !== "running" && work.status !== "open")
      )
        return { value: undefined, changes: [] };
      if (current.phase !== "accepted") return { value: current, changes: [] };
      if (!(yield* reviewedWorkflowRemoteMayDispatchInTx(current, work)))
        return { value: undefined, changes: [] };
      const block = yield* reviewedRemoteBudgetAtReserveInTx(current, work);
      if (block !== undefined) {
        const settled = yield* recordAttemptTerminalInTx({
          attemptId: current.attemptId,
          outcome: "failed",
          result: null,
          failureReason: block.reason,
          now,
        });
        yield* wakeRemoteReservationSettlementInTx(current.targetEnvironmentId);
        return { value: undefined, changes: settled.changes };
      }
      yield* writeDispatchUnknown(current.attemptId, now);
      const reserved = yield* readWorkAttemptInTx(current.attemptId);
      return { value: reserved, changes: reserved ? [workAttemptChange(reserved)] : [] };
    }),
  );
  return result.value;
});

const usageFacts = (usage: RemoteRunLocator["usage"] | null) => {
  if (usage === null) {
    return {
      inputTokens: null,
      outputTokens: null,
      costUnits: null,
      tokenState: "unknown" as const,
      costState: "unknown" as const,
    };
  }
  const inputTokens = usage.inputTokens;
  const outputTokens = usage.outputTokens;
  const costUnits = usage.costUnits;
  const tokenState =
    inputTokens !== null && outputTokens !== null
      ? ("known" as const)
      : inputTokens === null && outputTokens === null
        ? ("unknown" as const)
        : ("partial" as const);
  return {
    inputTokens: tokenState === "unknown" ? null : inputTokens,
    outputTokens: tokenState === "unknown" ? null : outputTokens,
    costUnits,
    tokenState,
    costState: costUnits === null ? ("unknown" as const) : ("known" as const),
  };
};

const recordRemoteUsage = Effect.fn("RemoteWorker.recordUsage")(function* (input: {
  readonly attempt: WorkAttempt;
  readonly botId: string;
  readonly environmentId: string;
  readonly now: IsoDateTime;
}) {
  const facts = usageFacts(input.attempt.remoteRun?.usage ?? null);
  const receipt = input.attempt.dispatchReceiptKey ?? input.attempt.attemptId;
  yield* recordUsageCostInTx({
    runId: `remote:${receipt}`,
    attemptId: input.attempt.attemptId,
    botId: input.botId,
    providerInstanceId: `remote:${input.environmentId}`,
    occurredAt: input.now,
    ...facts,
  });
  // A verified terminal receipt ends the open reservation even if the final
  // usage itself is unknown. Known values already wake via the ledger writer.
  if (facts.costState !== "known" && facts.tokenState !== "known")
    yield* wakeRemoteReservationSettlementInTx(input.environmentId);
});

export const remoteReturnStorageId = (
  attemptId: WorkAttempt["attemptId"],
  remoteRequestId: string,
) => `${attemptId}:${remoteRequestId}`;

export const remoteReturnNoticeId = (
  attemptId: WorkAttempt["attemptId"],
  remoteRequestId: string,
) => `remote-return:${attemptId}:${remoteRequestId}`;

const recordReturns = Effect.fn("RemoteWorker.recordReturns")(function* (
  attempt: WorkAttempt,
  work: WorkItem,
  returns: ReadonlyArray<RemoteWorkerReturn>,
  now: IsoDateTime,
) {
  const sql = yield* SqlClient.SqlClient;
  const questions: RemoteWorkerReturn[] = [];
  for (const item of returns) {
    // A remote return cannot make a security decision visible to a Bot.
    const audience =
      item.kind === "question" && work.origin.initiator.kind === "bot" ? "bot" : "user";
    const storageReturnId = remoteReturnStorageId(attempt.attemptId, item.returnId);
    const inserted = yield* sql`
      INSERT INTO exodus_remote_worker_returns (
        return_id, attempt_id, kind, audience, prompt, created_at
      ) VALUES (
        ${storageReturnId}, ${attempt.attemptId}, ${item.kind}, ${audience}, ${item.prompt}, ${now}
      )
      ON CONFLICT(return_id) DO NOTHING
      RETURNING return_id
    `;
    if (inserted.length && audience === "bot") questions.push(item);
  }
  return questions;
});

export const escalateRemoteWorkerQuestion = Effect.fn("RemoteWorker.escalateQuestion")(function* (
  attemptId: WorkAttempt["attemptId"],
  requestId: RuntimeRequestId,
  caller: ExecutionCallerContext,
) {
  const committed = yield* commitReceipt(
    DateTime.formatIso(yield* DateTime.now),
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const attempt = yield* readWorkAttemptInTx(attemptId);
      const run = attempt?.remoteRun;
      const pending = run?.pendingInteractions;
      if (
        !attempt ||
        !run ||
        !pending ||
        !pending.some(
          (item) =>
            item.returnId === requestId && item.kind === "question" && item.audience === "bot",
        ) ||
        !(yield* isRemoteWorkerQuestionOrigin(attempt, caller))
      )
        return { changes: [] };
      const next = yield* encodeRemoteRunJson({
        ...run,
        pendingInteractions: pending.map((item) =>
          item.returnId === requestId ? { ...item, audience: "user" as const } : item,
        ),
      });
      const updated = yield* sql`
        UPDATE exodus_remote_worker_returns SET audience = 'user'
        WHERE return_id = ${remoteReturnStorageId(attemptId, requestId)}
          AND attempt_id = ${attemptId} AND kind = 'question' AND audience = 'bot'
        RETURNING return_id
      `;
      if (updated.length === 0) return { changes: [] };
      yield* sql`
        UPDATE exodus_work_attempts SET remote_run_json = ${next}, version = version + 1
        WHERE attempt_id = ${attemptId}
      `;
      const stored = yield* readWorkAttemptInTx(attemptId);
      if (!stored) return yield* Effect.die("Remote attempt disappeared during escalation");
      return { changes: [workAttemptChange(stored)] };
    }),
  );
  return committed.changes.length > 0;
});

interface Settlement {
  readonly attempt: WorkAttempt;
  readonly canPublish: Effect.Effect<boolean, SqlError, SqlClient.SqlClient>;
  readonly noticeGrants: RemoteNoticeGrants;
  readonly now: IsoDateTime;
  readonly receipt?: RemoteProgress;
  readonly outcome?: "completed" | "failed" | "cancelled";
  readonly failureReason?: string;
}

export const settleRemoteAttempt = Effect.fn("RemoteWorker.settleAttempt")(function* (
  input: Settlement,
) {
  const { attempt, now, receipt, outcome } = input;
  const committed = yield* commitReceipt(
    now,
    Effect.gen(function* () {
      const current = yield* readWorkAttemptInTx(attempt.attemptId);
      const work = yield* readWorkItemInTx(attempt.workItemId);
      if (
        !current ||
        current.version !== attempt.version ||
        current.phase === "result_committed" ||
        !work
      ) {
        return { changes: [], value: null };
      }
      // A live remote run can still require its owner's response after the source Room
      // is gone. Only a valid origin may receive Bot notices or publish an artifact.
      const hostAuthorized =
        work.currentAttemptId === attempt.attemptId &&
        (work.status === "open" || work.status === "running") &&
        (yield* input.canPublish);
      const publish =
        hostAuthorized &&
        (work.origin.conversationId === null ||
          (yield* readRemoteWorkerOrigin(work.origin)) !== undefined);
      const progress = receipt
        ? yield* writeRemoteProgress(
            hostAuthorized ? receipt : { ...receipt, lease: { ...receipt.lease, returns: [] } },
            publish ? input.noticeGrants : null,
          )
        : { changes: [] };
      const questions =
        receipt && hostAuthorized && (publish || receipt.lease.phase === "running")
          ? yield* recordReturns(current, work, receipt.lease.returns, now)
          : [];
      const terminal = outcome
        ? yield* recordAttemptTerminalInTx({
            attemptId: current.attemptId,
            outcome,
            result: null,
            failureReason: input.failureReason ?? (outcome === "completed" ? null : outcome),
            now,
          })
        : null;
      const wake =
        publish &&
        completionWakeOf(current.completionWake) === "origin" &&
        work.origin.initiator.kind === "bot";
      if (terminal) {
        if (receipt) {
          yield* recordRemoteUsage({
            attempt: terminal.attempt,
            botId: work.responsibleBotId,
            environmentId: receipt.environmentId,
            now,
          });
        }
        if (wake && outcome) {
          yield* recordConfirmedOriginObligationInTx(current.attemptId);
          yield* recordRemoteWorkerNoticeInTx({
            noticeId: `worker-result:${current.attemptId}`,
            attemptId: current.attemptId,
            kind: "confirmed",
            text: confirmedWorkerFollowUpText({
              outcome,
              failureReason: terminal.attempt.failureReason,
              resultText: terminal.attempt.remoteRun?.resultText ?? null,
              cancelled: terminal.workItem.status === "cancelled",
            }),
            outcome,
            grants: input.noticeGrants,
            now,
          });
        } else {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`DELETE FROM exodus_work_origin_confirmations WHERE attempt_id = ${current.attemptId}`;
        }
      }
      if (wake) {
        for (const item of questions) {
          yield* recordRemoteWorkerNoticeInTx({
            noticeId: remoteReturnNoticeId(current.attemptId, item.returnId),
            attemptId: current.attemptId,
            kind: "question",
            text: item.prompt,
            outcome: "unknown",
            grants: input.noticeGrants,
            now,
          });
        }
      }
      return { changes: terminal?.changes ?? progress.changes, value: true };
    }),
  );
  if (!committed.value) return;
  const threads = yield* Effect.serviceOption(WorkOriginNoticeWrites);
  if (Option.isSome(threads))
    yield* flushRemoteWorkerNotices(threads.value.deliver, attempt.attemptId);
});

export const applyLease = Effect.fn("RemoteWorker.applyLease")(function* (input: {
  readonly attempt: WorkAttempt;
  readonly workItem: WorkItem;
  readonly canPublish: Settlement["canPublish"];
  readonly noticeGrants: RemoteNoticeGrants;
  readonly lease: RemoteLease;
  readonly now: IsoDateTime;
}) {
  const { attempt, lease, now, canPublish } = input;
  const environmentId = attempt.targetEnvironmentId ?? input.workItem.targetEnvironmentId ?? "";
  if (lease.receiptKey !== attempt.dispatchReceiptKey) return;
  if (lease.phase === "unknown") {
    if (attempt.phase === "accepted") yield* writeDispatchUnknown(attempt.attemptId, now);
    return;
  }
  const previous = attempt.remoteRun;
  if (
    lease.runId === null ||
    lease.threadId === null ||
    lease.bindingId === null ||
    (attempt.runId !== null && attempt.runId !== lease.runId) ||
    lease.workspaceStrategy !== (attempt.workspaceStrategy ?? "project_root") ||
    lease.remoteProjectId !== (attempt.remoteProjectId ?? null) ||
    (previous &&
      (previous.runId !== lease.runId ||
        previous.bindingId !== lease.bindingId ||
        previous.threadId !== lease.threadId))
  ) {
    return;
  }
  yield* settleRemoteAttempt({
    attempt,
    canPublish,
    noticeGrants: input.noticeGrants,
    now,
    receipt: {
      attempt,
      lease,
      environmentId,
      now,
      botQuestionAudience: input.workItem.origin.initiator.kind === "bot",
    },
    ...(lease.phase === "running" ? {} : { outcome: lease.phase }),
  });
});
