import { ProjectId } from "@t3tools/contracts";
import {
  BotProjectGrant,
  ExecutionBindingProjection,
  type BotId,
  type CommandEnvelope,
  type DomainProjectionChange,
} from "@t3tools/contracts/exodus";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import {
  BotProjectGrantPayload,
  GrantBotProjectCommand,
  RevokeBotProjectCommand,
} from "../../../../../packages/contracts/src/exodus/authorization.ts";

import { CommandAdmission } from "../admission/CommandAdmission.ts";
import { requireActiveBot, requireExpectedVersion } from "../admission/CommandPreconditions.ts";

export { GrantBotProjectCommand, RevokeBotProjectCommand };

type GrantWrite = Parameters<CommandAdmission["Service"]["admit"]>[1];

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

const readPayload = Effect.fn("ExodusProjectGrants.readPayload")(function* (
  payload: CommandEnvelope["payload"],
) {
  const decoded = yield* decodePayload(payload).pipe(
    Effect.mapError(() => ({ _tag: "configuration_unavailable" as const })),
  );
  if (decoded.actor.kind !== "user") {
    return yield* Effect.fail({ _tag: "permission_denied" as const });
  }
  return decoded;
});

const readGrant = Effect.fn("ExodusProjectGrants.read")(function* (
  botId: BotId,
  projectId: ProjectId,
) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql`
    SELECT bot_id AS botId, project_id AS projectId, status, revision,
           created_at AS createdAt, updated_at AS updatedAt
    FROM exodus_bot_project_grants
    WHERE bot_id = ${botId} AND project_id = ${projectId}
  `;
  return row === undefined ? undefined : yield* decodeGrant(row).pipe(Effect.orDie);
});

const insertGrant = Effect.fn("ExodusProjectGrants.insert")(function* (
  botId: BotId,
  projectId: ProjectId,
  now: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql`
    INSERT INTO exodus_bot_project_grants (
      bot_id, project_id, status, revision, created_at, updated_at
    ) VALUES (${botId}, ${projectId}, 'active', 1, ${now}, ${now})
    RETURNING bot_id AS botId, project_id AS projectId, status, revision,
              created_at AS createdAt, updated_at AS updatedAt
  `;
  return yield* decodeGrant(row).pipe(Effect.orDie);
});

const updateGrantStatus = Effect.fn("ExodusProjectGrants.updateStatus")(function* (
  botId: BotId,
  projectId: ProjectId,
  status: "active" | "revoked",
  now: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql`
    UPDATE exodus_bot_project_grants
    SET status = ${status}, revision = revision + 1, updated_at = ${now}
    WHERE bot_id = ${botId} AND project_id = ${projectId}
    RETURNING bot_id AS botId, project_id AS projectId, status, revision,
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
    WHERE bot_id = ${botId} AND project_id = ${projectId} AND status = 'valid'
    RETURNING binding_id AS bindingId, conversation_id AS conversationId, bot_id AS botId,
              kind, generation, project_id AS projectId, thread_id AS threadId, status, version,
              created_at AS createdAt, updated_at AS updatedAt
  `;
  return yield* Effect.forEach(rows, (row) =>
    decodeBinding(row).pipe(Effect.map(bindingChange), Effect.orDie),
  );
});

const grantBotProject = Effect.fn("ExodusProjectGrants.grant")(function* (
  envelope: CommandEnvelope,
) {
  const payload = yield* readPayload(envelope.payload);
  yield* requireActiveBot(payload.botId, null);
  const existing = yield* readGrant(payload.botId, payload.projectId);
  if (existing === undefined) {
    if (envelope.expectedVersion !== null) {
      return yield* Effect.fail({ _tag: "target_invalidated" as const });
    }
    const grant = yield* insertGrant(
      payload.botId,
      payload.projectId,
      DateTime.formatIso(yield* DateTime.now),
    );
    return { value: grant, changes: [grantChange(grant)], effects: [] };
  }
  yield* requireExpectedVersion(envelope.expectedVersion, existing.revision);
  if (existing.status === "active") {
    return { value: existing, changes: [], effects: [] };
  }
  const grant = yield* updateGrantStatus(
    payload.botId,
    payload.projectId,
    "active",
    DateTime.formatIso(yield* DateTime.now),
  );
  return { value: grant, changes: [grantChange(grant)], effects: [] };
}) as (envelope: CommandEnvelope) => GrantWrite;

const revokeBotProject = Effect.fn("ExodusProjectGrants.revoke")(function* (
  envelope: CommandEnvelope,
) {
  const payload = yield* readPayload(envelope.payload);
  yield* requireActiveBot(payload.botId, null);
  const existing = yield* readGrant(payload.botId, payload.projectId);
  if (existing === undefined) {
    return yield* Effect.fail({ _tag: "target_invalidated" as const });
  }
  yield* requireExpectedVersion(envelope.expectedVersion, existing.revision);
  const now = DateTime.formatIso(yield* DateTime.now);
  const grant =
    existing.status === "revoked"
      ? existing
      : yield* updateGrantStatus(payload.botId, payload.projectId, "revoked", now);
  const bindings = yield* invalidateGrantedBindings(payload.botId, payload.projectId, now);
  return {
    value: grant,
    changes: existing.status === "revoked" ? bindings : [grantChange(grant), ...bindings],
    effects: [],
  };
}) as (envelope: CommandEnvelope) => GrantWrite;

export const projectGrantCommandHandlers: ReadonlyMap<
  string,
  (envelope: CommandEnvelope) => GrantWrite
> = new Map([
  [GrantBotProjectCommand, grantBotProject],
  [RevokeBotProjectCommand, revokeBotProject],
]);
