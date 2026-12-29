import {
  BotProjectGrant,
  ExecutionBindingProjection,
  type ProjectId,
  type BotId,
} from "@exodus/contracts/protocol/identity";
import {
  BotProjectGrantPayload,
  GrantBotProjectCommand,
  RevokeBotProjectCommand,
} from "@exodus/contracts/access";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import type { DomainProjectionChange } from "@exodus/contracts/protocol/projection";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type { Fragment } from "effect/sql/Statement";

import type { PureCommandWrite } from "../../protocol/command/rpcCommandPolicy.ts";
import {
  requireActiveBot,
  requireExpectedVersion,
} from "../../protocol/command/CommandPreconditions.ts";

export type ProjectGrantCommandTag = typeof GrantBotProjectCommand | typeof RevokeBotProjectCommand;

const decodePayload = Schema.decodeUnknownEffect(BotProjectGrantPayload);
const decodeGrant = Schema.decodeUnknownEffect(BotProjectGrant);
const decodeBinding = Schema.decodeUnknownEffect(ExecutionBindingProjection);

const grantChange = (value: BotProjectGrant): DomainProjectionChange => ({
  kind: "upsert",
  entity: { entity: "grant", value },
});

const bindingChange = (value: ExecutionBindingProjection): DomainProjectionChange => ({
  kind: "upsert",
  entity: { entity: "binding", value },
});

const decodeProjectGrantPayload = Effect.fn("ExodusProjectGrants.decodePayload")(function* (
  payload: unknown,
) {
  return yield* decodePayload(payload).pipe(
    Effect.mapError(() => ({ _tag: "configuration_unavailable" as const })),
  );
});

// A registered local project is readable until an explicit grant overrides it.
// Keep the absence of a stored revision observable for compare-and-set writes.
const defaultRead = (sql: SqlClient.SqlClient, botId: Fragment, projectId: Fragment) => sql`
  EXISTS (SELECT 1 FROM exodus_projects AS registered
    WHERE registered.project_id = ${projectId} AND registered.deleted_at IS NULL
      AND registered.project_id NOT LIKE 'exodus-isolated-worker:%')
  AND NOT EXISTS (SELECT 1 FROM exodus_bot_project_grants AS override
    WHERE override.bot_id = ${botId} AND override.project_id = ${projectId})`;

export const readStoredGrant = Effect.fn("ExodusProjectGrants.read")(function* (
  botId: BotId,
  projectId: ProjectId,
) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql`
    SELECT bot_id AS botId, project_id AS projectId, status, access, revision,
           created_at AS createdAt, updated_at AS updatedAt
    FROM exodus_bot_project_grants
    WHERE bot_id = ${botId} AND project_id = ${projectId}
  `;
  return row === undefined ? undefined : yield* decodeGrant(row).pipe(Effect.orDie);
});

export const readGrant = Effect.fn("ExodusProjectGrants.effective")(function* (
  botId: BotId,
  projectId: ProjectId,
) {
  const sql = yield* SqlClient.SqlClient;
  const stored = yield* readStoredGrant(botId, projectId);
  if (stored) return stored;
  const [row] = yield* sql`SELECT ${botId} AS botId, project_id AS projectId,
      'active' AS status, 'read' AS access, 1 AS revision, created_at AS createdAt, updated_at AS updatedAt
    FROM exodus_projects WHERE project_id = ${projectId}
      AND ${defaultRead(sql, sql`${botId}`, sql`${projectId}`)}`;
  return row === undefined ? undefined : yield* decodeGrant(row).pipe(Effect.orDie);
});

const insertGrant = Effect.fn("ExodusProjectGrants.insert")(function* (
  botId: BotId,
  projectId: ProjectId,
  now: string,
  access: "read" | "work",
) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql`
    INSERT INTO exodus_bot_project_grants (
      bot_id, project_id, status, access, revision, created_at, updated_at
    ) VALUES (${botId}, ${projectId}, 'active', ${access}, 1, ${now}, ${now})
    RETURNING bot_id AS botId, project_id AS projectId, status, access, revision,
              created_at AS createdAt, updated_at AS updatedAt
  `;
  return yield* decodeGrant(row).pipe(Effect.orDie);
});

const updateGrantStatus = Effect.fn("ExodusProjectGrants.updateStatus")(function* (
  botId: BotId,
  projectId: ProjectId,
  status: "active" | "revoked",
  now: string,
  access: "read" | "work",
) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql`
    UPDATE exodus_bot_project_grants
    SET status = ${status}, access = ${access}, revision = revision + 1, updated_at = ${now}
    WHERE bot_id = ${botId} AND project_id = ${projectId}
    RETURNING bot_id AS botId, project_id AS projectId, status, access, revision,
              created_at AS createdAt, updated_at AS updatedAt
  `;
  return yield* decodeGrant(row).pipe(Effect.orDie);
});

const invalidateGrantedBindings = Effect.fn("ExodusProjectGrants.invalidateBindings")(function* (
  botId: BotId,
  projectId: ProjectId,
  now: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql`
    UPDATE exodus_execution_bindings
    SET status = 'invalidated', invalidation_reason = 'grant_revoked',
        version = version + 1, updated_at = ${now}
    WHERE bot_id = ${botId} AND status = 'valid'
      AND (project_id = ${projectId} OR binding_id IN (
        SELECT binding_id FROM exodus_binding_source_dependencies WHERE project_id = ${projectId}
      ))
    RETURNING binding_id AS bindingId, conversation_id AS conversationId, bot_id AS botId,
              kind, generation, project_id AS projectId, matter_id AS matterId, thread_id AS threadId, status, version,
              invalidation_reason AS invalidationReason,
              created_at AS createdAt, updated_at AS updatedAt
  `;
  return yield* Effect.forEach(rows, (row) =>
    decodeBinding(row).pipe(Effect.map(bindingChange), Effect.orDie),
  );
});

export const grantBotProject = Effect.fn("ExodusProjectGrants.grant")(function* (
  envelope: CommandEnvelope<typeof GrantBotProjectCommand>,
) {
  const payload = yield* decodeProjectGrantPayload(envelope.payload);
  yield* requireActiveBot(payload.botId, null);
  const existing = yield* readStoredGrant(payload.botId, payload.projectId);
  if (existing === undefined) {
    if (envelope.expectedVersion !== null) {
      return yield* Effect.fail({ _tag: "target_invalidated" as const });
    }
    const grant = yield* insertGrant(
      payload.botId,
      payload.projectId,
      DateTime.formatIso(yield* DateTime.now),
      payload.access ?? "read",
    );
    return { value: grant, changes: [grantChange(grant)], effects: [] as const };
  }
  yield* requireExpectedVersion(envelope.expectedVersion, existing.revision);
  const access =
    payload.access ?? (existing.status === "active" ? existing.access : undefined) ?? "read";
  if (existing.status === "active" && existing.access === access) {
    return { value: existing, changes: [] as const, effects: [] as const };
  }
  if (envelope.expectedVersion === null && payload.access !== undefined) {
    return yield* Effect.fail({ _tag: "target_invalidated" as const });
  }
  const now = DateTime.formatIso(yield* DateTime.now);
  const grant = yield* updateGrantStatus(payload.botId, payload.projectId, "active", now, access);
  return { value: grant, changes: [grantChange(grant)], effects: [] as const };
});

const revokeBotProject = Effect.fn("ExodusProjectGrants.revoke")(function* (
  envelope: CommandEnvelope<typeof RevokeBotProjectCommand>,
) {
  const payload = yield* decodeProjectGrantPayload(envelope.payload);
  yield* requireActiveBot(payload.botId, null);
  let existing = yield* readStoredGrant(payload.botId, payload.projectId);
  if (
    existing === undefined &&
    envelope.expectedVersion === null &&
    (yield* readGrant(payload.botId, payload.projectId))?.status === "active"
  ) {
    existing = yield* insertGrant(
      payload.botId,
      payload.projectId,
      DateTime.formatIso(yield* DateTime.now),
      "read",
    );
  } else if (envelope.expectedVersion === null)
    return yield* Effect.fail({ _tag: "target_invalidated" } as const);
  if (existing === undefined) {
    return yield* Effect.fail({ _tag: "target_invalidated" as const });
  }
  yield* requireExpectedVersion(envelope.expectedVersion, existing.revision);
  const now = DateTime.formatIso(yield* DateTime.now);
  const grant =
    existing.status === "revoked"
      ? existing
      : yield* updateGrantStatus(payload.botId, payload.projectId, "revoked", now, "read");
  const bindings = yield* invalidateGrantedBindings(payload.botId, payload.projectId, now);
  return {
    value: grant,
    changes: existing.status === "revoked" ? bindings : [grantChange(grant), ...bindings],
    effects: [] as const,
  };
});

// Keep grant decisions correlated with the caller's statement/transaction. Bot,
// project and binding lifecycle checks remain with their respective owners.
export const projectGrantRevision = (
  sql: SqlClient.SqlClient,
  botId: Fragment,
  projectId: Fragment,
  action: "read" | "work",
  expectedRevision?: Fragment,
) => sql`(SELECT grant_row.revision FROM exodus_bot_project_grants AS grant_row
  WHERE grant_row.bot_id = ${botId} AND grant_row.project_id = ${projectId}
    AND grant_row.status = 'active'
    ${action === "work" ? sql`AND grant_row.access = 'work'` : sql``}
    ${expectedRevision === undefined ? sql`` : sql`AND grant_row.revision = ${expectedRevision}`}
    ${
      action === "read"
        ? sql`UNION ALL SELECT 1 WHERE ${defaultRead(sql, botId, projectId)}
      ${expectedRevision === undefined ? sql`` : sql`AND ${expectedRevision} = 1`}`
        : sql``
    }
)`;

export const projectGrantAllows = (
  sql: SqlClient.SqlClient,
  botId: Fragment,
  projectId: Fragment,
  action: "read" | "work",
  expectedRevision?: Fragment,
) => sql`(${projectGrantRevision(sql, botId, projectId, action, expectedRevision)} IS NOT NULL)`;

// Missing and explicitly revoked grants have different restart/result semantics.
export const projectGrantExists = (
  sql: SqlClient.SqlClient,
  botId: Fragment,
  projectId: Fragment,
  status: BotProjectGrant["status"],
) =>
  status === "active"
    ? projectGrantAllows(sql, botId, projectId, "read")
    : sql`EXISTS (
  SELECT 1 FROM exodus_bot_project_grants AS grant_row
  WHERE grant_row.bot_id = ${botId} AND grant_row.project_id = ${projectId}
    AND grant_row.status = ${status}
)`;

export const readRevokedProjectGrantsInTx = Effect.fn("ExodusProjectGrants.readRevoked")(function* (
  sql: SqlClient.SqlClient,
) {
  return yield* sql<{ botId: BotId; projectId: ProjectId }>`
      SELECT bot_id AS botId, project_id AS projectId FROM exodus_bot_project_grants
      WHERE status = 'revoked'
    `;
});

export const readGrantFactsInTx = Effect.fn("ExodusProjectGrants.readFacts")(function* (
  botId: BotId,
  projectId: ProjectId,
) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<Pick<BotProjectGrant, "revision" | "status">>`
    SELECT revision, status
    FROM exodus_bot_project_grants
    WHERE bot_id = ${botId} AND project_id = ${projectId}
    UNION ALL SELECT 1, 'active' WHERE ${defaultRead(sql, sql`${botId}`, sql`${projectId}`)}
  `;
  return row;
});

// Result reconciliation may predate a persisted grant. Only explicit revocation
// defeats that historical result; this is never a new execution authorization.
export const hasNoRevokedProjectGrantInTx = Effect.fn("ExodusProjectGrants.hasNoRevocation")(
  function* (botId: BotId, projectId: ProjectId) {
    return (yield* readGrantFactsInTx(botId, projectId))?.status !== "revoked";
  },
);

// Active grants admit reads and read-only Workers. Mutating operations must use
// the "work" action instead of inferring work permission from this result.
export const hasActiveProjectGrantInTx = Effect.fn("ExodusProjectGrants.hasActive")(function* (
  botId: BotId,
  projectId: ProjectId,
  action: "read" | "work" = "read",
) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{ allowed: number }>`
    SELECT ${projectGrantAllows(sql, sql`${botId}`, sql`${projectId}`, action)} AS allowed
  `;
  return row?.allowed === 1;
});

export const readActiveProjectIdsInTx = Effect.fn("ExodusProjectGrants.readActiveProjectIds")(
  function* (sql: SqlClient.SqlClient, botId: BotId) {
    return yield* sql<{ projectId: ProjectId }>`
      SELECT project_id AS projectId FROM exodus_bot_project_grants
      WHERE bot_id = ${botId} AND status = 'active'
      UNION ALL SELECT p.project_id AS projectId FROM exodus_projects AS p
      WHERE ${defaultRead(sql, sql`${botId}`, sql`p.project_id`)}
    `;
  },
);

export function buildProjectGrantCommandWrite<K extends ProjectGrantCommandTag>(
  envelope: CommandEnvelope<K>,
): PureCommandWrite<K>;
export function buildProjectGrantCommandWrite(
  envelope: CommandEnvelope<ProjectGrantCommandTag>,
): PureCommandWrite<ProjectGrantCommandTag> {
  switch (envelope.command) {
    case GrantBotProjectCommand:
      return grantBotProject(envelope);
    case RevokeBotProjectCommand:
      return revokeBotProject(envelope);
  }
}
