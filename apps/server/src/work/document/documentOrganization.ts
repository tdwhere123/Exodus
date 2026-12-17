import type { BotId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { personalDocumentTitle } from "../../access/disclosure/personalDocument.ts";
import { validDocumentName } from "../../platform/filesystem/documentPath.ts";

// A folder is a catalog label. File paths, revision pins and shares never move.
export const organizeDocuments = Effect.fn("Workbench.organize")(function* (
  owner: BotId,
  input: { documentId: string | null; folder: string | null },
) {
  const sql = yield* SqlClient.SqlClient;
  if (input.documentId !== null) {
    if (
      (input.folder !== null && !validDocumentName(input.folder)) ||
      !(yield* personalDocumentTitle(input.documentId, owner))
    )
      return null;
    yield* sql`UPDATE exodus_workbench_documents SET folder=${input.folder} WHERE document_id=${input.documentId} AND owner_bot_id=${owner}`;
  } else if (input.folder !== null) return null;
  return yield* sql<{ documentId: string; title: string; folder: string | null }>`
    SELECT document_id AS documentId,title,folder FROM exodus_workbench_documents d
    JOIN exodus_bots b ON b.bot_id=d.owner_bot_id
    WHERE owner_bot_id=${owner} AND project_id IS NULL AND pending_digest IS NULL AND trash_token IS NULL
      AND b.lifecycle='active' AND b.deletion_barrier_at IS NULL ORDER BY title`;
});
