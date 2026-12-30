import type { WorkAttemptId, IsoDateTime } from "@exodus/contracts/protocol/identity";
import { hostGrantAllows, type WorkAttemptTerminalOutcome } from "@exodus/contracts/work";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { readWorkerOrigin } from "../attempt/workAdmission.ts";
import { staleRoomWorkOrigin } from "../../access/disclosure/roomSourceAuthorization.ts";
import { readWorkAttemptInTx, readWorkItemInTx } from "../item/workStore.ts";
import { completionWakeOf } from "./remoteLease.ts";
import { environmentIsRegistered, readGrants } from "./remoteWorkerAuthorization.ts";

const NoticeGrants = Schema.Array(
  Schema.Struct({ projectId: Schema.NullOr(Schema.String), revision: Schema.Number }),
);
const encodeNoticeGrants = Schema.encodeEffect(Schema.fromJsonString(NoticeGrants));
const decodeNoticeGrants = Schema.decodeEffect(Schema.fromJsonString(NoticeGrants));
export type RemoteNoticeGrants = typeof NoticeGrants.Type;
export interface RemoteWorkerNotice {
  readonly notice_id: string;
  readonly attempt_id: WorkAttemptId;
  readonly kind: "question" | "confirmed";
  readonly text: string;
  readonly outcome: WorkAttemptTerminalOutcome;
  readonly grants_json: string;
}

// These fences cannot recover for this notice's identity. Keep its unsent row for
// inspection without holding the reconciler's polling loop open forever.
export const readPendingRemoteWorkerNotices = Effect.fn("RemoteWorker.readPendingNotices")(
  function* (attemptId?: WorkAttemptId) {
    const sql = yield* SqlClient.SqlClient;
    return yield* sql<RemoteWorkerNotice>`
      SELECT notice.notice_id, notice.attempt_id, notice.kind, notice.text, notice.outcome, notice.grants_json
      FROM exodus_remote_worker_notices notice
      JOIN exodus_work_attempts attempt ON attempt.attempt_id = notice.attempt_id
      JOIN exodus_work_items work ON work.work_item_id = attempt.work_item_id
      JOIN exodus_execution_bindings worker ON worker.binding_id = attempt.binding_id
      JOIN exodus_execution_bindings origin ON origin.binding_id = work.origin_binding_id
      WHERE notice.delivered_at IS NULL
        AND (${attemptId ?? null} IS NULL OR notice.attempt_id = ${attemptId ?? null})
        AND work.current_attempt_id = attempt.attempt_id
        AND work.status NOT IN ('cancelled', 'rejected')
        AND attempt.completion_wake = 'origin'
        AND worker.status = 'valid' AND origin.status = 'valid'
        AND NOT EXISTS (${staleRoomWorkOrigin(sql, sql`origin.binding_id`)})
        AND (notice.kind <> 'confirmed' OR NOT EXISTS (
          SELECT 1 FROM exodus_work_origin_notice_receipts receipt
          WHERE receipt.attempt_id = notice.attempt_id
        ))
        AND EXISTS (
          SELECT 1 FROM exodus_bot_host_grants grant_row, json_each(notice.grants_json) frozen
          WHERE grant_row.bot_id = work.responsible_bot_id
            AND grant_row.environment_id = attempt.target_environment_id
            AND grant_row.project_id IS json_extract(frozen.value, '$.projectId')
            AND grant_row.revision = json_extract(frozen.value, '$.revision')
            AND grant_row.status = 'active'
        )
      ORDER BY notice.created_at, CASE notice.kind WHEN 'question' THEN 0 ELSE 1 END, notice.notice_id
    `;
  },
);

// Frozen alongside the peer receipt; a replay never changes a command's body or grant lineage.
export const recordRemoteWorkerNoticeInTx = Effect.fn("RemoteWorker.recordNotice")(
  function* (input: {
    readonly noticeId: string;
    readonly attemptId: WorkAttemptId;
    readonly kind: RemoteWorkerNotice["kind"];
    readonly text: string;
    readonly outcome: WorkAttemptTerminalOutcome;
    readonly grants: RemoteNoticeGrants;
    readonly now: IsoDateTime;
  }) {
    const sql = yield* SqlClient.SqlClient;
    const grants = yield* encodeNoticeGrants(input.grants).pipe(Effect.orDie);
    yield* sql`
    INSERT INTO exodus_remote_worker_notices
      (notice_id, attempt_id, kind, text, outcome, grants_json, created_at)
    VALUES (${input.noticeId}, ${input.attemptId}, ${input.kind}, ${input.text},
      ${input.outcome}, ${grants}, ${input.now})
    ON CONFLICT (notice_id) DO NOTHING
  `;
  },
);

export const readRemoteNoticeOrigin = Effect.fn("RemoteWorker.readNoticeOrigin")(function* (
  notice: RemoteWorkerNotice,
) {
  const attempt = yield* readWorkAttemptInTx(notice.attempt_id);
  if (!attempt) return;
  const work = yield* readWorkItemInTx(attempt.workItemId);
  if (
    !work ||
    work.currentAttemptId !== attempt.attemptId ||
    work.origin.initiator.kind !== "bot" ||
    completionWakeOf(attempt.completionWake) !== "origin"
  )
    return;
  if (work.status === "cancelled" || work.status === "rejected") return;
  const environmentId = attempt.targetEnvironmentId ?? work.targetEnvironmentId;
  if (!environmentId || !(yield* environmentIsRegistered(environmentId))) return;
  const sql = yield* SqlClient.SqlClient;
  const [binding] = yield* sql`
    SELECT 1 FROM exodus_execution_bindings
    WHERE binding_id = ${attempt.bindingId} AND bot_id = ${work.responsibleBotId}
      AND environment_id = ${environmentId} AND project_id IS ${attempt.remoteProjectId ?? null}
      AND kind = 'ephemeral_worker' AND status = 'valid'
  `;
  if (!binding) return;
  const frozen = yield* decodeNoticeGrants(notice.grants_json);
  const grants = yield* readGrants(work.responsibleBotId);
  if (
    !grants.some(
      (grant) =>
        frozen.some(
          (prior) => prior.projectId === grant.projectId && prior.revision === grant.revision,
        ) &&
        hostGrantAllows(
          [grant],
          work.responsibleBotId,
          environmentId,
          attempt.remoteProjectId ?? null,
          "dispatch",
        ),
    )
  )
    return;
  const origin = yield* readWorkerOrigin(work.origin).pipe(
    Effect.catchTags({
      target_invalidated: () => Effect.undefined,
      permission_denied: () => Effect.undefined,
    }),
  );
  if (origin?.botId === work.origin.initiator.botId) return origin;
});
