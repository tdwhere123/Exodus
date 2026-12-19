import { EventId, type WorkAttemptId } from "@exodus/contracts/protocol/identity";
import { readAttemptDispatchInTx } from "../item/attemptDispatch.ts";
import type { DomainProjectionChange } from "@exodus/contracts/protocol/projection";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";

import { OrchestrationEventStore } from "../../platform/sqlite/OrchestrationEventStore.ts";
import { settleAttemptInTx } from "./attemptSettlement.ts";
import {
  markAttemptDispatchUnknownInTx,
  readWorkAttemptInTx,
  recordAttemptTerminalInTx,
  settleUnstartedCancellationInTx,
  workAttemptChange,
} from "../item/workStore.ts";
import { recordTerminalOriginObligationsInTx } from "../item/workTerminalOriginObligation.ts";
import { blockedEffectReason } from "../../execution/recovery/startupBarriers.ts";
import {
  recordConfirmedOriginObligationInTx,
  recordUnconfirmedOriginObligationInTx,
} from "./originConfirmation.ts";

const reconcileAttempt = Effect.fn("WorkStartupRecovery.reconcileAttempt")(function* (
  attemptId: WorkAttemptId,
  now: string,
  workCancelled: boolean,
) {
  const attempt = yield* readWorkAttemptInTx(attemptId);
  if (attempt === undefined || attempt.phase === "result_committed") return [];
  const settled = yield* settleAttemptInTx(attempt, now);
  if (settled.confirmed) return settled.changes;
  const dispatch = yield* readAttemptDispatchInTx(attempt);
  if (workCancelled) {
    const cancelled = yield* settleUnstartedCancellationInTx(attemptId, now);
    if (cancelled !== null) return [workAttemptChange(cancelled)];
  }

  if (dispatch?.rejected) {
    if (attempt.phase === "dispatch_unknown") {
      yield* recordConfirmedOriginObligationInTx(attemptId);
    }
    return (yield* recordAttemptTerminalInTx({
      attemptId,
      outcome: "failed",
      result: null,
      now,
      failureReason: dispatch.error ?? blockedEffectReason,
    })).changes;
  }
  if (dispatch?.uncertain && attempt.phase !== "result_pending") {
    const marked = yield* markAttemptDispatchUnknownInTx({ attemptId, now, wait: true });
    yield* recordUnconfirmedOriginObligationInTx(attemptId);
    return marked.changes;
  }
  return [];
});

export const reconcileWorkOnStartup = Effect.fn("WorkStartupRecovery.reconcile")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const events = yield* OrchestrationEventStore;
  const rows = yield* sql<{
    attemptId: WorkAttemptId;
    workStatus: string;
  }>`
    SELECT attempt.attempt_id AS attemptId, work.status AS workStatus
    FROM exodus_work_attempts attempt
    JOIN exodus_work_items work ON work.work_item_id = attempt.work_item_id
    WHERE attempt.phase <> 'result_committed'
    ORDER BY attempt.work_item_id, attempt.attempt_ordinal
  `;
  let attemptsChanged = 0;
  for (const row of rows) {
    const changed = yield* sql.withTransaction(
      Effect.gen(function* () {
        const now = DateTime.formatIso(yield* DateTime.now);
        const changes: ReadonlyArray<DomainProjectionChange> = yield* reconcileAttempt(
          row.attemptId,
          now,
          row.workStatus === "cancelled",
        );
        if (changes.length === 0) return false;
        yield* events.appendExodusEvents(
          changes.map((change) => ({
            eventId: EventId.make(uuidV4Unsafe()),
            requestId: null,
            occurredAt: now,
            change,
          })),
        );
        return true;
      }),
    );
    if (changed) {
      attemptsChanged++;
      yield* events.notifyExodusCommitted;
    }
  }
  yield* recordTerminalOriginObligationsInTx("repair-on-startup");
  return { attemptsExamined: rows.length, attemptsChanged };
});
