import type { BotId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// A human's Bot filter and a shared read link cannot grant model access.
export const personalDocumentTitle = Effect.fn("PersonalDocument.title")(function* (
  documentId: string,
  botId: BotId,
  // Only the workbench's revalidation of a staged edit supplies this exact digest.
  expectedPendingDigest: string | null = null,
) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{ title: string }>`SELECT d.title FROM exodus_workbench_documents d
 JOIN exodus_bots b ON b.bot_id=d.owner_bot_id
 WHERE d.document_id=${documentId} AND d.owner_bot_id=${botId} AND d.project_id IS NULL
 AND (d.pending_digest IS NULL OR d.pending_digest=${expectedPendingDigest})
 AND d.trash_token IS NULL AND b.lifecycle='active' AND b.deletion_barrier_at IS NULL`;
  return row?.title;
});
