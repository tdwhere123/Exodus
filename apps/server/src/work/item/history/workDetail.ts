import type { InternalFault } from "@exodus/contracts/protocol/command";
import type { WorkDetailFound, WorkDetailRequest, WorkItem } from "@exodus/contracts/work";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import {
  isVerifiedHumanPrincipal,
  type VerifiedHumanPrincipal,
} from "../../../access/session/HumanPrincipal.ts";
import { readProjectedWorkerBindingInTx } from "../../../protocol/projection/ExecutionQueueProjection.ts";
import { readWorkItemInTx, readWorkAttemptInTx, readLatestWorkDeliveryInTx } from "../workReads.ts";
import { humanVisibleWorkPredicate } from "./workHotProjection.ts";
import { projectWorkAttempt } from "../workRowCodec.ts";

// Both precise and paged human reads select a visible Work row in the same transaction.
export const readWorkDetailForVisibleItemInTx = Effect.fn("ExodusWorkStore.readVisibleDetail")(
  function* (sql: SqlClient.SqlClient, workItem: WorkItem) {
    const attempt =
      workItem.currentAttemptId === null
        ? null
        : ((yield* readWorkAttemptInTx(workItem.currentAttemptId)) ?? null);
    if (
      workItem.currentAttemptId !== null &&
      (!attempt || attempt.workItemId !== workItem.workItemId)
    )
      return yield* Effect.fail({ _tag: "internal_fault" } satisfies InternalFault);
    const latestDelivery =
      (yield* readLatestWorkDeliveryInTx(workItem.workItemId, workItem.currentAttemptId)) ?? null;
    const binding = attempt
      ? ((yield* readProjectedWorkerBindingInTx(sql, attempt.bindingId)) ?? null)
      : null;
    const workerBinding =
      binding &&
      attempt &&
      binding.kind === "ephemeral_worker" &&
      binding.threadId === attempt.childThreadId &&
      binding.botId === workItem.responsibleBotId
        ? binding
        : null;
    return {
      kind: "found",
      workItem,
      currentAttempt: attempt ? projectWorkAttempt(attempt) : null,
      latestDelivery,
      workerBinding,
    } satisfies WorkDetailFound;
  },
);

/** An exact human-selected metadata read; artifact/source contents remain behind their existing readers. */
export const readWorkDetail = Effect.fn("ExodusWorkStore.readDetail")(function* (
  input: WorkDetailRequest,
  principal: VerifiedHumanPrincipal | undefined,
) {
  if (!isVerifiedHumanPrincipal(principal)) return { kind: "denied" } as const;
  const sql = yield* SqlClient.SqlClient;
  return yield* sql
    .withTransaction(
      Effect.gen(function* () {
        const workItem = yield* readWorkItemInTx(input.workItemId);
        if (!workItem) return { kind: "not_found" } as const;
        // Archived Bots retain already-visible history. Deleted or deleting accounts cannot reopen it.
        const [visible] =
          yield* sql`SELECT 1 WHERE ${humanVisibleWorkPredicate(sql, sql`${workItem.responsibleBotId}`)}`;
        if (!visible) return { kind: "denied" } as const;
        return yield* readWorkDetailForVisibleItemInTx(sql, workItem);
      }),
    )
    .pipe(NodeSqliteClient.readOnly);
});
