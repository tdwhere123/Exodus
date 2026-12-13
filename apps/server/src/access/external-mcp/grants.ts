import type { BotId } from "@exodus/contracts/protocol/identity";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

/** Used by admission, discovery and dispatch; no credentials leave the Host. */
export const activeGrants = (sql: SqlClient.SqlClient, botId: BotId, now: string) => sql`
  FROM exodus_external_mcp_grants g
  JOIN exodus_external_mcp_servers s ON s.server_id=g.server_id
  JOIN exodus_bots b ON b.bot_id=g.bot_id
  WHERE g.bot_id=${botId} AND b.lifecycle='active'
    AND s.state='available' AND s.valid_until>${now}
`;
export const hasExternalMcpGrant = Effect.fn("ExternalMcp.hasGrant")(
  function* (sql: SqlClient.SqlClient, botId: BotId) {
    const [grant] =
      yield* sql`SELECT 1 ${activeGrants(sql, botId, DateTime.formatIso(yield* DateTime.now))} LIMIT 1`;
    return grant !== undefined;
  },
  Effect.orElseSucceed(() => false),
);
