import type { ThreadId } from "@exodus/contracts";
import type { BindingId, BotId } from "@exodus/contracts/exodus";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import {
  parseThreadSegmentFromAttachmentId,
  toSafeThreadAttachmentSegment,
} from "./attachmentStore.ts";

export type ThreadAssetOwner = (
  | { readonly threadId: ThreadId }
  | { readonly attachmentId: string }
) & {
  readonly viewerBindingId?: BindingId;
  readonly viewerBotId?: BotId;
};

/** Extract defined viewer binding/bot scope fields for signed asset tokens and ownership checks. */
export function toThreadAssetViewer(viewer: {
  readonly viewerBindingId?: BindingId;
  readonly viewerBotId?: BotId;
}) {
  return {
    ...(viewer.viewerBindingId !== undefined ? { viewerBindingId: viewer.viewerBindingId } : {}),
    ...(viewer.viewerBotId !== undefined ? { viewerBotId: viewer.viewerBotId } : {}),
  };
}

/** Build a ThreadAssetOwner with optional viewer binding/bot claims from a resource or token claim. */
export function toThreadAssetOwner(
  target: {
    readonly kind?: string;
    readonly _tag?: string;
    readonly attachmentId?: string;
    readonly threadId?: ThreadId;
    readonly viewerBindingId?: BindingId;
    readonly viewerBotId?: BotId;
  },
  viewer?: {
    readonly viewerBindingId?: BindingId;
    readonly viewerBotId?: BotId;
  },
): ThreadAssetOwner | undefined {
  const scope = toThreadAssetViewer(viewer ?? target);
  if ((target._tag ?? target.kind) === "attachment" && sourceAttachment(target) !== undefined) {
    return { attachmentId: target.attachmentId!, ...scope };
  }
  return target.threadId !== undefined ? { threadId: target.threadId, ...scope } : undefined;
}

function sourceAttachment(target: { readonly attachmentId?: string }): string | undefined {
  return target.attachmentId;
}

interface BindingAuthRow {
  readonly threadId: string;
  readonly conversationId: string;
  readonly botId: string;
  readonly kind: string;
  readonly roomId: string | null;
  readonly memberStatus: string | null;
  readonly allowed: 0 | 1;
}

const isViewerAuthorizedForOwner = Effect.fn("AttachmentAccess.isViewerAuthorizedForOwner")(
  function* (
    ownerRow: BindingAuthRow,
    viewerBindingId: BindingId | undefined,
    viewerBotId: BotId | undefined,
  ) {
    const sql = yield* SqlClient.SqlClient;
    const isRoom = ownerRow.kind === "room_member" || ownerRow.roomId !== null;

    if (viewerBindingId !== undefined) {
      const [viewerRow] = yield* sql<BindingAuthRow>`
        SELECT binding.thread_id AS threadId,
               binding.conversation_id AS conversationId,
               binding.bot_id AS botId,
               binding.kind AS kind,
               room.room_id AS roomId,
               member.status AS memberStatus,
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
        WHERE binding.binding_id = ${viewerBindingId}
        LIMIT 1
      `.pipe(NodeSqliteClient.readOnly);
      if (viewerRow === undefined || viewerRow.allowed !== 1) return false;
      if (viewerRow.conversationId !== ownerRow.conversationId) return false;
      if (viewerBotId !== undefined && viewerRow.botId !== viewerBotId) return false;
      if (isRoom) {
        return (
          viewerRow.kind === "room_member" &&
          viewerRow.roomId === ownerRow.roomId &&
          viewerRow.memberStatus === "active"
        );
      }
      return viewerRow.botId === ownerRow.botId;
    }

    if (viewerBotId === undefined) return true;
    if (!isRoom) {
      return viewerBotId === ownerRow.botId;
    }
    const [memberState] = yield* sql<{
      readonly lifecycle: string;
      readonly memberStatus: string | null;
    }>`
      SELECT bot.lifecycle AS lifecycle,
             member.status AS memberStatus
      FROM exodus_bots AS bot
      LEFT JOIN exodus_room_members AS member
        ON member.room_id = ${ownerRow.roomId} AND member.bot_id = bot.bot_id
      WHERE bot.bot_id = ${viewerBotId}
      LIMIT 1
    `.pipe(NodeSqliteClient.readOnly);
    if (
      memberState === undefined ||
      memberState.lifecycle !== "active" ||
      memberState.memberStatus !== "active"
    ) {
      return false;
    }

    const [latestBinding] = yield* sql<{ readonly allowed: 0 | 1 }>`
      SELECT CASE WHEN binding.status = 'valid'
               AND (binding.project_id IS NULL OR project_grant.status = 'active')
             THEN 1 ELSE 0 END AS allowed
      FROM exodus_execution_bindings AS binding
      LEFT JOIN exodus_bot_project_grants AS project_grant
        ON project_grant.project_id = binding.project_id AND project_grant.bot_id = binding.bot_id
      WHERE binding.conversation_id = ${ownerRow.conversationId}
        AND binding.bot_id = ${viewerBotId}
      ORDER BY binding.generation DESC
      LIMIT 1
    `.pipe(NodeSqliteClient.readOnly);
    return latestBinding === undefined || latestBinding.allowed === 1;
  },
);

export const canReadThreadAsset = Effect.fn("AttachmentAccess.canReadThreadAsset")(function* (
  owner: ThreadAssetOwner,
) {
  const sql = yield* SqlClient.SqlClient;
  const segment =
    "attachmentId" in owner ? parseThreadSegmentFromAttachmentId(owner.attachmentId) : undefined;
  if (segment === null) return false;
  const rows = yield* sql<BindingAuthRow>`
    SELECT binding.thread_id AS threadId,
           binding.conversation_id AS conversationId,
           binding.bot_id AS botId,
           binding.kind AS kind,
           room.room_id AS roomId,
           member.status AS memberStatus,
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
  const matchingOwners =
    segment === undefined
      ? rows
      : rows.filter(({ threadId }) => toSafeThreadAttachmentSegment(threadId) === segment);

  const hasBoundViewer = owner.viewerBindingId !== undefined || owner.viewerBotId !== undefined;
  if (matchingOwners.length === 0) {
    return !hasBoundViewer;
  }
  if (!matchingOwners.every(({ allowed }) => allowed === 1)) {
    return false;
  }
  if (!hasBoundViewer) {
    return true;
  }
  for (const ownerRow of matchingOwners) {
    if (!(yield* isViewerAuthorizedForOwner(ownerRow, owner.viewerBindingId, owner.viewerBotId))) {
      return false;
    }
  }
  return true;
});
