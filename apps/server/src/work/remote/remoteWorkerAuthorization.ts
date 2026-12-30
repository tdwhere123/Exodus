import type { BotId, ProjectId } from "@exodus/contracts/protocol/identity";
import type { HostGrantCoverage, WorkOrigin } from "@exodus/contracts/work";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { readWorkerOrigin } from "../attempt/workAdmission.ts";

export const readRemoteWorkerOrigin = Effect.fn("RemoteWorker.readOrigin")(function* (
  origin: WorkOrigin,
) {
  const binding = yield* readWorkerOrigin(origin).pipe(
    Effect.catchTags({
      target_invalidated: () => Effect.undefined,
      permission_denied: () => Effect.undefined,
    }),
  );
  if (origin.initiator.kind === "bot" && binding?.botId !== origin.initiator.botId) return;
  return binding;
});

interface GrantRow {
  readonly bot_id: string;
  readonly environment_id: string;
  readonly project_id: string | null;
  readonly capability_ceiling_json: string;
  readonly status: string;
  readonly revision: number;
}

export const readGrants = Effect.fn("RemoteWorker.readGrants")(function* (botId: string) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<GrantRow>`
    SELECT bot_id, environment_id, project_id, capability_ceiling_json, status, revision
    FROM exodus_bot_host_grants
    WHERE bot_id = ${botId}
  `;
  const grants: (HostGrantCoverage & { revision: number })[] = [];
  const decodeCeiling = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));
  for (const row of rows) {
    const decoded = yield* decodeCeiling(row.capability_ceiling_json).pipe(Effect.option);
    if (Option.isNone(decoded) || !Array.isArray(decoded.value)) continue;
    const ceiling = decoded.value;
    grants.push({
      revision: row.revision,
      botId: row.bot_id as BotId,
      environmentId: row.environment_id,
      projectId: row.project_id as ProjectId | null,
      capabilityCeiling: ceiling.filter(
        (item): item is "read" | "dispatch" => item === "read" || item === "dispatch",
      ),
      status: row.status === "revoked" ? "revoked" : "active",
    });
  }
  return grants;
});

export const environmentIsRegistered = Effect.fn("RemoteWorker.environmentRegistered")(function* (
  environmentId: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const [ssh] = yield* sql<{ readonly ok: number }>`
    SELECT 1 AS ok FROM exodus_ssh_managed_peers
    WHERE environment_id = ${environmentId} AND enabled = 1
  `;
  if (ssh !== undefined) return true;
  const [peer] = yield* sql<{ readonly ok: number }>`
    SELECT 1 AS ok FROM peer_environment_links WHERE environment_id = ${environmentId}
  `;
  return peer !== undefined;
});
