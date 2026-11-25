import type { ThreadId } from "@exodus/contracts";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import {
  parseThreadSegmentFromAttachmentId,
  toSafeThreadAttachmentSegment,
} from "./attachmentStore.ts";

export const canReadThreadAsset = Effect.fn("AttachmentAccess.canReadThreadAsset")(function* (
  owner: { readonly threadId: ThreadId } | { readonly attachmentId: string },
) {
  const sql = yield* SqlClient.SqlClient;
  const segment =
    "attachmentId" in owner ? parseThreadSegmentFromAttachmentId(owner.attachmentId) : undefined;
  if (segment === null) return false;
  const rows = yield* sql<{ threadId: string; allowed: 0 | 1 }>`
    SELECT binding.thread_id AS threadId,
           CASE WHEN binding.status = 'valid'
             AND bot.lifecycle = 'active'
             AND (binding.kind <> 'room_member' OR member.status = 'active')
             AND (binding.project_id IS NULL OR project_grant.status = 'active')
           THEN 1 ELSE 0 END AS allowed
    FROM exodus_execution_bindings AS binding
    LEFT JOIN exodus_bots AS bot ON bot.bot_id = binding.bot_id
    LEFT JOIN exodus_rooms AS room ON room.conversation_id = binding.conversation_id
    LEFT JOIN exodus_room_members AS member
      ON member.room_id = room.room_id AND member.bot_id = binding.bot_id
    LEFT JOIN exodus_bot_project_grants AS project_grant
      ON project_grant.project_id = binding.project_id AND project_grant.bot_id = binding.bot_id
    ${"threadId" in owner ? sql`WHERE binding.thread_id = ${owner.threadId}` : sql``}
  `.pipe(NodeSqliteClient.readOnly);
  // Older attachment IDs contain a lossy thread segment. Every matching binding
  // must agree on current access, including bindings retained after revocation.
  return rows.every(
    ({ threadId, allowed }) =>
      (segment !== undefined && toSafeThreadAttachmentSegment(threadId) !== segment) ||
      allowed === 1,
  );
});
