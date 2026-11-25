import { ProviderInstanceId } from "@exodus/contracts";
import {
  BotId,
  DomainProjectionSnapshot,
  type DomainProjectionStreamItem,
  type ProjectionCursor,
} from "@exodus/contracts/exodus";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import * as ProviderRegistry from "../../provider/registry/ProviderRegistry.ts";
import { evaluateBotModelReadiness } from "../bots/botModelReadiness.ts";

type SnapshotItem = Extract<DomainProjectionStreamItem, { kind: "snapshot" }>;
type SnapshotRows = Partial<
  Record<Exclude<keyof DomainProjectionSnapshot, "cursor">, ReadonlyArray<unknown>>
>;
type BotRow = {
  readonly botId: string;
  readonly name: string;
  readonly avatar: string | null;
  readonly identityColor: string;
  readonly lifecycle: string;
  readonly deletionBarrierAt: string | null;
  readonly isMain: number;
  readonly instanceId: string | null;
  readonly model: string | null;
  readonly effort: string | null;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
};
type GrantRow = { readonly botId: string; readonly projectId: string };
type ConversationRow = { readonly conversationId: string };
type BindingRow = { readonly bindingId: string };
type CurrentBindingRow = BindingRow & {
  readonly kind: string;
  readonly conversationId: string;
  readonly roomId: string | null;
  readonly botId: string;
  readonly scopeProjectId: string | null;
};
type SkillConfigRow = {
  readonly botId: string;
  readonly skillId: string;
  readonly enabled: number;
  readonly version: number;
  readonly updatedAt: string;
};

const decodeSnapshot = Schema.decodeUnknownEffect(DomainProjectionSnapshot);

const readPages = Effect.fn("ExodusProjection.readSnapshotTable")(function* <Row>(
  read: (after: Row | undefined) => Effect.Effect<ReadonlyArray<Row>, SqlError>,
  pageSize: number,
  emit: (rows: ReadonlyArray<Row>) => Effect.Effect<unknown, Schema.SchemaError>,
) {
  let after: Row | undefined;
  while (true) {
    const rows = yield* read(after);
    if (rows.length === 0) return;
    yield* emit(rows);
    if (rows.length < pageSize) return;
    after = rows.at(-1);
  }
});

const readBotSnapshotPages = Effect.fn("ExodusProjection.readBotPages")(function* (
  sql: SqlClient.SqlClient,
  pageSize: number,
  providers: ReadonlyArray<import("@exodus/contracts").ServerProvider>,
  stage: (rows: SnapshotRows) => Effect.Effect<void, Schema.SchemaError>,
) {
  yield* readPages<BotRow>(
    (after) => sql<BotRow>`
      SELECT bot_id AS botId, name, avatar, identity_color AS identityColor, lifecycle,
             deletion_barrier_at AS deletionBarrierAt, is_main AS isMain,
             default_provider_instance_id AS instanceId, default_model AS model, default_effort AS effort,
             version, created_at AS createdAt, updated_at AS updatedAt
      FROM exodus_bots ${after === undefined ? sql`` : sql`WHERE bot_id > ${after.botId}`}
      ORDER BY bot_id LIMIT ${pageSize}
    `,
    pageSize,
    (rows) => {
      const bots = rows.map(({ isMain, instanceId, model, effort, ...row }) => ({
        ...row,
        isMain: isMain === 1,
        defaultModel: instanceId === null ? null : { instanceId, model, effort },
      }));
      const botReadiness = rows.map((row) =>
        evaluateBotModelReadiness(
          {
            botId: BotId.make(row.botId),
            defaultModel:
              row.instanceId === null
                ? null
                : {
                    instanceId: ProviderInstanceId.make(row.instanceId),
                    model: row.model!,
                    effort: row.effort,
                  },
          },
          providers,
        ),
      );
      return stage({ bots, botReadiness });
    },
  );
});

const readBindingAndSkillSnapshotPages = Effect.fn("ExodusProjection.readBindingAndSkillPages")(
  function* (
    sql: SqlClient.SqlClient,
    pageSize: number,
    stage: (rows: SnapshotRows) => Effect.Effect<void, Schema.SchemaError>,
  ) {
    yield* readPages<BindingRow>(
      (after) => sql<BindingRow>`
        SELECT binding_id AS bindingId, conversation_id AS conversationId, bot_id AS botId, kind,
               generation, project_id AS projectId, thread_id AS threadId, status, version,
               invalidation_reason AS invalidationReason,
               created_at AS createdAt, updated_at AS updatedAt
        FROM exodus_execution_bindings
        ${after === undefined ? sql`` : sql`WHERE binding_id > ${after.bindingId}`}
        ORDER BY binding_id LIMIT ${pageSize}
      `,
      pageSize,
      (bindings) => stage({ bindings }),
    );
    yield* readPages<CurrentBindingRow>(
      (after) => sql<CurrentBindingRow>`
        SELECT b.binding_kind AS kind, b.conversation_id AS conversationId, c.room_id AS roomId,
               b.bot_id AS botId, b.scope_project_id AS scopeProjectId, b.binding_id AS bindingId,
               b.version, b.updated_at AS updatedAt
        FROM exodus_current_bindings AS b
        JOIN exodus_conversations AS c ON c.conversation_id = b.conversation_id
        ${after === undefined ? sql`` : sql`WHERE b.binding_id > ${after.bindingId}`}
        ORDER BY b.binding_id LIMIT ${pageSize}
      `,
      pageSize,
      (rows) =>
        stage({
          currentBindings: rows.map(
            ({ kind, conversationId, roomId, botId, scopeProjectId, ...row }) => ({
              ...row,
              scope:
                kind === "room_member"
                  ? { kind, roomId, botId, scopeProjectId }
                  : { kind: "conversation", conversationId },
            }),
          ),
        }),
    );
    yield* readPages<SkillConfigRow>(
      (after) => sql<SkillConfigRow>`
        SELECT bot_id AS botId, skill_id AS skillId, enabled, version, updated_at AS updatedAt
        FROM exodus_bot_skill_configs
        ${
          after === undefined
            ? sql``
            : sql`WHERE (bot_id, skill_id) > (${after.botId}, ${after.skillId})`
        }
        ORDER BY bot_id, skill_id LIMIT ${pageSize}
      `,
      pageSize,
      (rows) =>
        stage({
          skillConfigs: rows.map(({ enabled, ...row }) => ({
            ...row,
            enabled: enabled === 1,
          })),
        }),
    );
  },
);

export const readSnapshotPages = Effect.fn("ExodusProjection.readSnapshotPages")(function* (
  sql: SqlClient.SqlClient,
  cursor: ProjectionCursor,
  pageSize: number,
  emit: (item: SnapshotItem) => Effect.Effect<unknown>,
) {
  const registry = Option.getOrUndefined(
    yield* Effect.serviceOption(ProviderRegistry.ProviderRegistry),
  );
  const providers = registry === undefined ? [] : yield* registry.getProviders;
  const empty = {
    cursor,
    bots: [],
    grants: [],
    conversations: [],
    bindings: [],
    currentBindings: [],
    skillConfigs: [],
    botReadiness: [],
  };
  let page = 0;
  let pending: DomainProjectionSnapshot | undefined;
  const stage = Effect.fn("ExodusProjection.stageSnapshotPage")(function* (rows: SnapshotRows) {
    const snapshot = yield* decodeSnapshot({ ...empty, ...rows });
    if (pending !== undefined) {
      yield* emit({ kind: "snapshot", page: page++, last: false, snapshot: pending });
    }
    pending = snapshot;
  });

  yield* readBotSnapshotPages(sql, pageSize, providers, stage);
  yield* readPages<GrantRow>(
    (after) => sql<GrantRow>`
      SELECT bot_id AS botId, project_id AS projectId, status, revision,
             created_at AS createdAt, updated_at AS updatedAt
      FROM exodus_bot_project_grants
      ${after === undefined ? sql`` : sql`WHERE (bot_id, project_id) > (${after.botId}, ${after.projectId})`}
      ORDER BY bot_id, project_id LIMIT ${pageSize}
    `,
    pageSize,
    (grants) => stage({ grants }),
  );
  yield* readPages<ConversationRow>(
    (after) => sql<ConversationRow>`
      SELECT conversation_id AS conversationId, kind, bot_id AS botId, room_id AS roomId,
             version, created_at AS createdAt, updated_at AS updatedAt
      FROM exodus_conversations
      ${after === undefined ? sql`` : sql`WHERE conversation_id > ${after.conversationId}`}
      ORDER BY conversation_id LIMIT ${pageSize}
    `,
    pageSize,
    (conversations) => stage({ conversations }),
  );
  yield* readBindingAndSkillSnapshotPages(sql, pageSize, stage);
  return { kind: "snapshot", page, last: true, snapshot: pending ?? empty } satisfies SnapshotItem;
});
