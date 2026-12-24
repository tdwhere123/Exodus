import type { ProjectId, BindingId, BotId } from "@exodus/contracts/protocol/identity";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import type { CompactionId } from "@exodus/contracts/conversation";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { fingerprintRequest } from "../../protocol/command/UnifiedCommandReceiptStore.ts";

export const readSegmentProjectInTx = Effect.fn("SegmentStore.readProject")(function* (
  projectId: ProjectId,
) {
  const sql = yield* SqlClient.SqlClient;
  const [project] = yield* sql<{ readonly cwd: string; readonly name: string }>`
    SELECT workspace_root AS cwd, title AS name FROM exodus_projects
    WHERE project_id = ${projectId} AND deleted_at IS NULL
  `;
  return project;
});

export const hasRestartConfirmationInTx = Effect.fn("SegmentStore.hasRestartConfirmation")(
  function* (
    envelope: CommandEnvelope,
    botId: BotId,
    bindingId: BindingId,
    compactionId: CompactionId | null,
  ) {
    const sql = yield* SqlClient.SqlClient;
    const { requestDigest } = fingerprintRequest({
      command: "segment.restart",
      expectedVersion: "expectedVersion" in envelope ? envelope.expectedVersion : null,
      payload: { botId, mode: "with_summary" },
    });
    const [row] = yield* sql`
    SELECT 1 FROM exodus_command_receipts
    WHERE request_digest = ${requestDigest}
      AND json_extract(outcome_json, '$.value.kind') = 'restart_summary_confirmation'
      AND json_extract(outcome_json, '$.value.sourceBindingId') = ${bindingId}
      AND json_extract(outcome_json, '$.value.compactionId') IS ${compactionId}
    LIMIT 1
  `;
    return row !== undefined;
  },
);
