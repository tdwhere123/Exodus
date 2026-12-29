import { AuthAccessWriteScope } from "@exodus/contracts/access";
import type {
  PublicFeedGrantRequest,
  PublicFeedGrantResponse,
} from "@exodus/contracts/observation";
import type { BotId } from "@exodus/contracts/protocol/identity";
import { requiresConversationBridge } from "@exodus/provider-core/server/toolCeiling";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";
import {
  isVerifiedHumanOperatePrincipal,
  type VerifiedHumanPrincipal,
} from "../session/HumanPrincipal.ts";

export const publicFeedCommand = "observation.publicFeed.follow";
export const publicFeedRequestPrefix = "follow-public-feed:";

// Read the original receipt with its frozen target. Today's subscription may have changed.
const recentReceipts = Effect.fn("PublicFeedGrant.recentReceipts")(function* (botId: BotId) {
  const sql = yield* SqlClient.SqlClient;
  type Entry = NonNullable<Extract<PublicFeedGrantResponse, { status: "ready" }>["recent"]>[number];
  return yield* sql<Entry>`
    SELECT r.receipt_id AS receiptId, r.created_at AS createdAt,
           json_extract(s.snapshot_json, '$.publicFeedRequest.feedUrl') AS feedUrl,
           json_extract(s.snapshot_json, '$.publicFeedRequest.grantRevision') AS grantRevision,
           json_extract(r.outcome_json, '$.kind') AS outcome
    FROM exodus_command_receipts r
    JOIN exodus_execution_snapshots s ON s.run_id = substr(r.request_id, ${publicFeedRequestPrefix.length + 1})
    WHERE r.command = ${publicFeedCommand}
      AND json_extract(s.snapshot_json, '$.publicFeedRequest.botId') = ${botId}
    ORDER BY r.created_at DESC, r.receipt_id DESC LIMIT 10`;
});

// The local profile owns one human and one host. Never consult remote worker grants.
export const readPublicFeedGrant = Effect.fn("PublicFeedGrant.read")(function* (botId: BotId) {
  if (requiresConversationBridge(yield* HostProcess.Platform))
    return { enabled: false, revision: 0 };
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{ enabled: number; revision: number }>`
    SELECT g.enabled,g.revision FROM exodus_bot_public_feed_grants g
    JOIN exodus_bots b ON b.bot_id=g.bot_id
    WHERE g.bot_id=${botId} AND b.lifecycle='active' AND b.deletion_barrier_at IS NULL`;
  return { enabled: row?.enabled === 1, revision: row?.revision ?? 0 };
});

const updatePublicFeedGrant = Effect.fn("PublicFeedGrant.update")(function* (
  request: Extract<PublicFeedGrantRequest, { kind: "set" }>,
) {
  const { botId } = request;
  const sql = yield* SqlClient.SqlClient;
  const now = DateTime.formatIso(yield* DateTime.now);
  const [row] = yield* sql<{ revision: number }>`
    INSERT INTO exodus_bot_public_feed_grants(bot_id,enabled,revision,updated_at)
    SELECT bot_id,${Number(request.enabled)},1,${now} FROM exodus_bots
    WHERE bot_id=${botId} AND lifecycle='active' AND deletion_barrier_at IS NULL
      AND COALESCE((SELECT revision FROM exodus_bot_public_feed_grants WHERE bot_id=${botId}),0)=${request.expectedRevision}
    ON CONFLICT(bot_id) DO UPDATE SET enabled=excluded.enabled,revision=revision+1,updated_at=excluded.updated_at
    RETURNING revision`;
  return row && { enabled: request.enabled, revision: row.revision };
});

export const managePublicFeedGrant = Effect.fn("PublicFeedGrant.manage")(function* (
  request: PublicFeedGrantRequest,
  principal: VerifiedHumanPrincipal | undefined,
): Effect.fn.Return<PublicFeedGrantResponse, SqlError, SqlClient.SqlClient> {
  if (
    !isVerifiedHumanOperatePrincipal(principal) ||
    !principal.scopes.includes(AuthAccessWriteScope)
  )
    return { status: "restricted" };
  const { botId } = request;
  const bridge = requiresConversationBridge(yield* HostProcess.Platform);
  if (bridge && (request.kind === "read" || request.enabled)) return { status: "unsupported" };
  const sql = yield* SqlClient.SqlClient;
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const grant =
        request.kind === "read"
          ? yield* readPublicFeedGrant(botId)
          : yield* updatePublicFeedGrant(request);
      if (!grant) return { status: "conflict" } as const;
      // Bridge hosts support revocation only, never a history read through the write response.
      return {
        status: "ready",
        botId,
        ...grant,
        ...(bridge ? {} : { recent: yield* recentReceipts(botId) }),
      } as const;
    }),
  );
});
