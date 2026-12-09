import {
  BotHostGrant,
  ExecutionHostRequestError,
  type BotHostGrantListInput,
  type BotHostGrantRevoke,
  type BotHostGrantWrite,
} from "@exodus/contracts/host/execution-hosts";
import type { BotId, EnvironmentId, ProjectId } from "@exodus/contracts/protocol/identity";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

type StoredGrant = BotHostGrant;

const encodeCeiling = (ceiling: ReadonlyArray<string>) => JSON.stringify(ceiling);

const dieSql = <A, R>(effect: Effect.Effect<A, ExecutionHostRequestError | SqlError, R>) =>
  effect.pipe(Effect.catchTags({ SqlError: (cause) => Effect.die(cause) }));

const decodeGrant = Schema.decodeUnknownEffect(BotHostGrant);

interface GrantRow {
  readonly bot_id: string;
  readonly environment_id: string;
  readonly project_id: string | null;
  readonly capability_ceiling_json: string;
  readonly status: string;
  readonly revision: number;
  readonly revoked_at: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

const toGrant = (row: GrantRow) =>
  decodeGrant({
    botId: row.bot_id,
    environmentId: row.environment_id,
    projectId: row.project_id,
    capabilityCeiling: JSON.parse(row.capability_ceiling_json),
    status: row.status,
    revision: row.revision,
    revokedAt: row.revoked_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }).pipe(Effect.orDie);

const conflict = (message: string) =>
  new ExecutionHostRequestError({ code: "grant_conflict", message });

export class BotHostGrants extends Context.Service<
  BotHostGrants,
  {
    readonly list: (
      input: BotHostGrantListInput,
    ) => Effect.Effect<{ readonly grants: ReadonlyArray<StoredGrant> }, ExecutionHostRequestError>;
    readonly grant: (
      input: BotHostGrantWrite,
    ) => Effect.Effect<StoredGrant, ExecutionHostRequestError>;
    readonly revoke: (
      input: BotHostGrantRevoke,
    ) => Effect.Effect<StoredGrant, ExecutionHostRequestError>;
  }
>()("@exodus/server/access/project-grants/BotHostGrants") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const readRow = (botId: BotId, environmentId: EnvironmentId, projectId: ProjectId | null) => {
    const projectKey = projectId ?? "";
    return sql<GrantRow>`
      SELECT bot_id, environment_id, project_id, capability_ceiling_json, status, revision,
                 revoked_at, created_at, updated_at
      FROM exodus_bot_host_grants
      WHERE bot_id = ${botId}
        AND environment_id = ${environmentId}
        AND project_key = ${projectKey}
    `.pipe(Effect.map((rows) => rows[0]));
  };

  const requireActiveBot = (botId: BotId) =>
    sql<{ readonly bot_id: string }>`
      SELECT bot_id FROM exodus_bots
      WHERE bot_id = ${botId} AND lifecycle = 'active' AND deletion_barrier_at IS NULL
    `.pipe(
      Effect.flatMap((rows) =>
        rows[0] === undefined
          ? Effect.fail(
              new ExecutionHostRequestError({
                code: "invalid_target",
                message: "That Bot is not active.",
              }),
            )
          : Effect.void,
      ),
    );

  const grant = Effect.fn("BotHostGrants.grant")(function* (input: BotHostGrantWrite) {
    if (input.environmentId === "local") {
      return yield* new ExecutionHostRequestError({
        code: "invalid_target",
        message: "Local project access stays on the project grant.",
      });
    }
    const now = DateTime.formatIso(yield* DateTime.now);
    const ceiling = encodeCeiling(input.capabilityCeiling);
    const projectKey = input.projectId ?? "";
    return yield* dieSql(
      sql.withTransaction(
        Effect.gen(function* () {
          yield* requireActiveBot(input.botId);
          const existing = yield* readRow(input.botId, input.environmentId, input.projectId);
          if (existing === undefined) {
            if (input.expectedRevision !== null) {
              return yield* conflict("That host grant does not exist yet.");
            }
            const [row] = yield* sql<GrantRow>`
            INSERT INTO exodus_bot_host_grants (
              bot_id, environment_id, project_id, project_key, capability_ceiling_json,
              status, revision, revoked_at, created_at, updated_at
            ) VALUES (
              ${input.botId}, ${input.environmentId}, ${input.projectId}, ${projectKey}, ${ceiling},
              'active', 1, NULL, ${now}, ${now}
            )
            RETURNING bot_id, environment_id, project_id, capability_ceiling_json, status, revision,
                 revoked_at, created_at, updated_at
          `;
            if (row === undefined) return yield* conflict("The host grant could not be saved.");
            return yield* toGrant(row);
          }
          if (input.expectedRevision === null || existing.revision !== input.expectedRevision) {
            return yield* conflict("The host grant changed. Refresh it and try again.");
          }
          const [row] = yield* sql<GrantRow>`
          UPDATE exodus_bot_host_grants
          SET capability_ceiling_json = ${ceiling},
              status = 'active',
              revision = revision + 1,
              revoked_at = NULL,
              updated_at = ${now}
          WHERE bot_id = ${input.botId}
            AND environment_id = ${input.environmentId}
            AND project_key = ${projectKey}
            AND revision = ${input.expectedRevision}
          RETURNING bot_id, environment_id, project_id, capability_ceiling_json, status, revision,
                 revoked_at, created_at, updated_at
        `;
          if (row === undefined)
            return yield* conflict("The host grant changed. Refresh it and try again.");
          return yield* toGrant(row);
        }),
      ),
    );
  });

  const revoke = Effect.fn("BotHostGrants.revoke")(function* (input: BotHostGrantRevoke) {
    if (input.expectedRevision === null) {
      return yield* conflict("Revoking a host grant needs the revision you read.");
    }
    const now = DateTime.formatIso(yield* DateTime.now);
    const projectKey = input.projectId ?? "";
    return yield* dieSql(
      sql.withTransaction(
        Effect.gen(function* () {
          yield* requireActiveBot(input.botId);
          const [row] = yield* sql<GrantRow>`
          UPDATE exodus_bot_host_grants
          SET status = 'revoked',
              revision = revision + 1,
              revoked_at = ${now},
              updated_at = ${now}
          WHERE bot_id = ${input.botId}
            AND environment_id = ${input.environmentId}
            AND project_key = ${projectKey}
            AND revision = ${input.expectedRevision}
            AND status = 'active'
          RETURNING bot_id, environment_id, project_id, capability_ceiling_json, status, revision,
                 revoked_at, created_at, updated_at
        `;
          if (row !== undefined) return yield* toGrant(row);
          const existing = yield* readRow(input.botId, input.environmentId, input.projectId);
          if (existing === undefined) {
            return yield* new ExecutionHostRequestError({
              code: "not_found",
              message: "That host grant does not exist.",
            });
          }
          if (existing.status === "revoked" && existing.revision === input.expectedRevision) {
            return yield* toGrant(existing);
          }
          return yield* conflict("The host grant changed. Refresh it and try again.");
        }),
      ),
    );
  });

  const list = Effect.fn("BotHostGrants.list")(function* (input: BotHostGrantListInput) {
    return yield* dieSql(
      Effect.gen(function* () {
        const rows =
          input.botId === undefined
            ? yield* sql<GrantRow>`
                SELECT bot_id, environment_id, project_id, capability_ceiling_json, status, revision,
                     revoked_at, created_at, updated_at
                FROM exodus_bot_host_grants
                ORDER BY bot_id ASC, environment_id ASC, project_key ASC
              `
            : yield* sql<GrantRow>`
                SELECT bot_id, environment_id, project_id, capability_ceiling_json, status, revision,
                     revoked_at, created_at, updated_at
                FROM exodus_bot_host_grants
                WHERE bot_id = ${input.botId}
                ORDER BY environment_id ASC, project_key ASC
              `;
        return { grants: yield* Effect.forEach(rows, toGrant) };
      }),
    );
  });

  return BotHostGrants.of({ grant, revoke, list });
});

export const layer = Layer.effect(BotHostGrants, make);
