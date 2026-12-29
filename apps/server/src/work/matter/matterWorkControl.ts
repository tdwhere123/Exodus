import type { ThreadId } from "@exodus/contracts/protocol/identity";
import { WorkCancelCommand, type WorkItem } from "@exodus/contracts/work";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import {
  isVerifiedHumanOperatePrincipal,
  type VerifiedHumanPrincipal,
} from "../../access/session/HumanPrincipal.ts";
import {
  readWorkAttemptByChildThreadInTx,
  readWorkAttemptInTx,
  readWorkItemInTx,
} from "../item/workStore.ts";
import { checkAssignedWorkInTx, prepareAssignedMatterWork } from "./matterWork.ts";

// The body is collected before the permission/admission transaction. The returned
// check reuses the assignment owner inside that transaction, including file identity.
export const prepareMatterWorkControl = Effect.fn("MatterWorkControl.prepare")(function* (
  workItemId: WorkItem["workItemId"],
) {
  const prepared = yield* prepareAssignedMatterWork(workItemId).pipe(
    Effect.map((value) => ({ valid: true as const, value })),
    Effect.catchTags({ target_invalidated: () => Effect.succeed({ valid: false as const }) }),
  );
  if (!prepared.valid) return Effect.succeed(false);
  return checkAssignedWorkInTx(workItemId, prepared.value).pipe(
    Effect.as(true),
    Effect.catchTags({ target_invalidated: () => Effect.succeed(false) }),
  );
});

export const prepareWorkerMatterControl = Effect.fn("MatterWorkControl.prepareWorker")(function* (
  threadId: ThreadId,
) {
  // child_thread_id is unique. Unrelated tool calls never scan the matter catalog.
  const attempt = yield* readWorkAttemptByChildThreadInTx(threadId);
  return attempt ? yield* prepareMatterWorkControl(attempt.workItemId) : Effect.succeed(true);
});

export const queryMatterWorkControl = Effect.fn("MatterWorkControl.query")(function* (
  principal: VerifiedHumanPrincipal | undefined,
  matterId: string,
) {
  if (!isVerifiedHumanOperatePrincipal(principal)) return { kind: "unavailable" } as const;
  const sql = yield* SqlClient.SqlClient;
  const [matter] = yield* sql`SELECT 1 FROM exodus_matters WHERE matter_id=${matterId}`;
  if (!matter) return { kind: "unavailable" } as const;
  const rows = yield* sql<{ workItemId: WorkItem["workItemId"] }>`
    SELECT r.work_item_id AS workItemId FROM exodus_matter_work_requests r
    JOIN exodus_work_items w ON w.work_item_id=r.work_item_id
    WHERE r.matter_id=${matterId} AND w.status IN ('open','running','waiting')
    ORDER BY w.created_at,w.work_item_id`;
  const items = [];
  for (const row of rows) {
    const check = yield* prepareMatterWorkControl(row.workItemId);
    const item = yield* sql.withTransaction(
      Effect.gen(function* () {
        const work = yield* readWorkItemInTx(row.workItemId);
        if (
          !work ||
          (work.status !== "open" && work.status !== "running" && work.status !== "waiting")
        )
          return undefined;
        const attempt =
          work.currentAttemptId === null
            ? undefined
            : yield* readWorkAttemptInTx(work.currentAttemptId);
        return {
          workItemId: work.workItemId,
          attemptId: attempt?.attemptId ?? null,
          phase: attempt?.phase ?? null,
          status: work.status,
          waitingReason: work.status === "waiting" ? work.waitingReason : null,
          control: (yield* check) ? "allowed" as const : "blocked" as const,
          stop: {
            command: WorkCancelCommand,
            payload: { workItemId: work.workItemId, expectedVersion: work.version },
          },
        };
      }),
    );
    if (item) items.push(item);
  }
  return { kind: "workControl", items } as const;
});
