import { projectedProjectReadable } from "./ExecutionQueueProjection.ts";
import {
  PositiveInt,
  ExecutionBindingProjection,
  ProviderInstanceId,
  BotId,
  PiModelSelection,
  type Bot,
} from "@exodus/contracts/protocol/identity";
import {
  ChapterAnchorKind,
  ChapterAnchorMetadata,
  RoomMention,
  type ConversationReadState,
  type ForkProjection,
} from "@exodus/contracts/conversation";
import {
  DomainProjectionSnapshot,
  type DomainProjectionStreamItem,
  type ProjectionCursor,
} from "@exodus/contracts/protocol/projection";
import { ExecutionSnapshotId, SkillId } from "@exodus/contracts/execution";
import { SourceRevisionRef } from "@exodus/contracts/source";
import type { BotModelReadiness, ManagedSkillPackage } from "@exodus/contracts/bot";
import type { ServerProvider } from "@exodus/contracts/host";
import type { WorkAttemptProjection, WorkItem } from "@exodus/contracts/work";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";
import { projectRoomInvitations } from "./RoomInvitationProjection.ts";

import {
  readAutomationReportSnapshotPages,
  readExecutionRunSnapshotPages,
  readPages,
  readProjectGrantRequestSnapshotPages,
  type SnapshotRows,
} from "./ProjectionSnapshotPages.ts";

// Domain owners retain decoding and policy. These reads run on demand inside the
// caller's snapshot transaction, never as preloaded pages outside that boundary.
type SnapshotPageReader<Row, Key> = (
  sql: SqlClient.SqlClient,
  after: Key | undefined,
  pageSize: number,
) => Effect.Effect<ReadonlyArray<Row>, SqlError | Schema.SchemaError>;

export interface ProjectionSnapshotReaders {
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly evaluateBotModelReadiness: (
    bot: Pick<Bot, "botId" | "defaultModel">,
    providers: ReadonlyArray<ServerProvider>,
  ) => BotModelReadiness;
  readonly readManagedSkillPackages: (
    sql: SqlClient.SqlClient,
    options: { readonly after: string | undefined; readonly limit: number },
  ) => Effect.Effect<ReadonlyArray<ManagedSkillPackage>, SqlError>;
  readonly readWorkItemPageInTx: SnapshotPageReader<WorkItem, WorkItem["workItemId"]>;
  readonly readWorkAttemptProjectionPageInTx: SnapshotPageReader<
    WorkAttemptProjection,
    WorkAttemptProjection["attemptId"]
  >;
  readonly readForkSnapshotBatchInTx: SnapshotPageReader<ForkProjection, string>;
  readonly readConversationReadStatesPageInTx: SnapshotPageReader<ConversationReadState, string>;
}

const decodeVoiceProfileJson = Schema.decodeSync(Schema.fromJsonString(Schema.Unknown));

type SnapshotItem = Extract<DomainProjectionStreamItem, { kind: "snapshot" }>;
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
  readonly voiceProfileJson: string | null;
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
  readonly delegatedWorkers: number;
  readonly automation: number;
  readonly botId: string;
  readonly skillId: string;
  readonly enabled: number;
  readonly version: number;
  readonly updatedAt: string;
};
type WorkDeliveryRow = {
  readonly deliveryId: string;
  readonly workItemId: string;
  readonly attemptId: string;
  readonly targetConversationId: string | null;
  readonly targetBindingId: string | null;
  readonly kind: string;
  readonly resultSourceId: string | null;
  readonly resultSourceRevision: number | null;
  readonly publishedAt: string;
  readonly uiDeliveredAt: string | null;
  readonly userViewedAt: string | null;
  readonly observedByRunId: string | null;
  readonly observedAt: string | null;
  readonly version: number;
};

const decodeProjectionSnapshot = Schema.decodeUnknownEffect(DomainProjectionSnapshot);
const decodeBindingProjection = Schema.decodeUnknownEffect(ExecutionBindingProjection);
const decodeAnchorMetadataJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(ChapterAnchorMetadata),
);
const decodeAnchorKind = Schema.decodeUnknownEffect(ChapterAnchorKind);
const decodeRoomMentionsJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Array(RoomMention)),
);
const decodeRoomFrozenInputJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      bindingGeneration: Schema.optionalKey(PositiveInt),
      modelSelection: PiModelSelection,
      sources: Schema.Array(SourceRevisionRef),
      executionSnapshotId: Schema.optionalKey(Schema.NullOr(ExecutionSnapshotId)),
      allowedSkillIds: Schema.optionalKey(Schema.Array(SkillId)),
    }),
  ),
);

const readBotSnapshotPages = Effect.fn("ExodusProjection.readBotPages")(function* (
  sql: SqlClient.SqlClient,
  pageSize: number,
  providers: ReadonlyArray<ServerProvider>,
  evaluateBotModelReadiness: ProjectionSnapshotReaders["evaluateBotModelReadiness"],
  stage: (rows: SnapshotRows) => Effect.Effect<void, Schema.SchemaError>,
) {
  yield* readPages<BotRow>(
    (after) => sql<BotRow>`
      SELECT bot_id AS botId, name, avatar, identity_color AS identityColor, lifecycle,
             deletion_barrier_at AS deletionBarrierAt, is_main AS isMain,
             default_provider_instance_id AS instanceId, default_model AS model, default_effort AS effort,
             voice_profile_json AS voiceProfileJson,
             version, created_at AS createdAt, updated_at AS updatedAt
      FROM exodus_bots ${after === undefined ? sql`` : sql`WHERE bot_id > ${after.botId}`}
      ORDER BY bot_id LIMIT ${pageSize}
    `,
    pageSize,
    (rows) => {
      const bots = rows.map(({ isMain, instanceId, model, effort, voiceProfileJson, ...row }) => ({
        ...row,
        isMain: isMain === 1,
        defaultModel: instanceId === null ? null : { instanceId, model, effort },
        ...(voiceProfileJson === null
          ? {}
          : { voiceProfile: decodeVoiceProfileJson(voiceProfileJson) }),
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

// Snapshot and narrow Worker deltas share the same live path projection.
const projectedBindingColumns = (sql: SqlClient.SqlClient) => sql`
  binding_id AS bindingId, conversation_id AS conversationId, bot_id AS botId, kind,
               generation, project_id AS projectId, matter_id AS matterId, thread_id AS threadId, status, version,
               CASE WHEN project_id IS NOT NULL AND status = 'valid' AND environment_id = 'local'
                    AND (kind IN ('bot_main', 'bot_fork') OR (
                      kind = 'ephemeral_worker' AND cwd NOT LIKE 'remote://%' AND ${projectedProjectReadable(sql, sql`b.bot_id`, sql`b.project_id`)}
                    ))
                    THEN cwd END AS workLocationCwd,
               invalidation_reason AS invalidationReason,
               created_at AS createdAt, updated_at AS updatedAt`;

export const readWorkerBindingDeltaInTx = Effect.fn("ExodusProjection.readWorkerBindingDelta")(
  function* (sql: SqlClient.SqlClient, expected: ExecutionBindingProjection) {
    // Ordinary worker admission/finish never changes queue visibility. Grant and dependency
    // invalidation (or an unavailable historical version) keeps the existing resync barrier.
    if (
      expected.kind !== "ephemeral_worker" ||
      (expected.status === "invalidated" && expected.invalidationReason !== "cancelled")
    )
      return undefined;
    const [row] = yield* sql<ExecutionBindingProjection & { readonly projectReadable: number }>`
    SELECT ${projectedBindingColumns(sql)},
           CASE WHEN project_id IS NULL OR ${projectedProjectReadable(sql, sql`b.bot_id`, sql`b.project_id`)} THEN 1 ELSE 0 END AS projectReadable
    FROM exodus_execution_bindings AS b
    WHERE binding_id = ${expected.bindingId} AND kind = 'ephemeral_worker'
      AND version = ${expected.version}
  `;
    if (
      row === undefined ||
      row.projectReadable !== 1 ||
      row.kind !== expected.kind ||
      row.botId !== expected.botId ||
      row.conversationId !== expected.conversationId ||
      row.projectId !== expected.projectId ||
      (expected.matterId !== undefined && row.matterId !== expected.matterId) ||
      row.threadId !== expected.threadId ||
      row.generation !== expected.generation ||
      row.status !== expected.status ||
      row.invalidationReason !== expected.invalidationReason ||
      row.createdAt !== expected.createdAt ||
      row.updatedAt !== expected.updatedAt
    )
      return undefined;
    const { projectReadable: _, ...binding } = row;
    return yield* decodeBindingProjection(binding).pipe(Effect.orElseSucceed(() => undefined));
  },
);

const readBindingAndSkillSnapshotPages = Effect.fn("ExodusProjection.readBindingAndSkillPages")(
  function* (
    sql: SqlClient.SqlClient,
    pageSize: number,
    readManagedSkillPackages: ProjectionSnapshotReaders["readManagedSkillPackages"],
    stage: (rows: SnapshotRows) => Effect.Effect<void, Schema.SchemaError>,
  ) {
    yield* readPages<BindingRow>(
      (after) => sql<BindingRow>`
        SELECT ${projectedBindingColumns(sql)}
        FROM exodus_execution_bindings AS b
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
    yield* readPages<{ readonly skillId: string }>(
      (after) => readManagedSkillPackages(sql, { after: after?.skillId, limit: pageSize }),
      pageSize,
      (managedSkills) => stage({ managedSkills }),
    );
    yield* readPages<SkillConfigRow>(
      (after) => sql<SkillConfigRow>`
        SELECT bot_id AS botId, skill_id AS skillId, enabled, delegated_workers AS delegatedWorkers, automation, version, updated_at AS updatedAt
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
          skillConfigs: rows.map(({ enabled, delegatedWorkers, automation, ...row }) => ({
            delegatedWorkers: delegatedWorkers === 1,
            automation: automation === 1,
            ...row,
            enabled: enabled === 1,
          })),
        }),
    );
  },
);

const readWorkSnapshotPages = Effect.fn("ExodusProjection.readWorkPages")(function* (
  sql: SqlClient.SqlClient,
  pageSize: number,
  readers: Pick<
    ProjectionSnapshotReaders,
    "readWorkItemPageInTx" | "readWorkAttemptProjectionPageInTx"
  >,
  stage: (rows: SnapshotRows) => Effect.Effect<void, Schema.SchemaError>,
) {
  yield* readPages<WorkItem>(
    (after) => readers.readWorkItemPageInTx(sql, after?.workItemId, pageSize),
    pageSize,
    (workItems) => stage({ workItems }),
  );
  yield* readPages<WorkAttemptProjection>(
    (after) => readers.readWorkAttemptProjectionPageInTx(sql, after?.attemptId, pageSize),
    pageSize,
    (workAttempts) => stage({ workAttempts }),
  );
  yield* readPages<WorkDeliveryRow>(
    (after) => sql<WorkDeliveryRow>`
      SELECT delivery_id AS deliveryId, work_item_id AS workItemId, attempt_id AS attemptId,
             target_conversation_id AS targetConversationId, target_binding_id AS targetBindingId,
             kind, result_source_id AS resultSourceId, result_source_revision AS resultSourceRevision,
             published_at AS publishedAt, ui_delivered_at AS uiDeliveredAt, user_viewed_at AS userViewedAt,
             observed_by_run_id AS observedByRunId, observed_at AS observedAt, version
      FROM exodus_work_deliveries
      ${after === undefined ? sql`` : sql`WHERE delivery_id > ${after.deliveryId}`}
      ORDER BY delivery_id LIMIT ${pageSize}
    `,
    pageSize,
    (rows) =>
      stage({
        workDeliveries: rows.map(({ resultSourceId, resultSourceRevision, ...row }) => ({
          ...row,
          result:
            resultSourceId === null
              ? null
              : { sourceId: resultSourceId, revision: resultSourceRevision },
        })),
      }),
  );
});

interface ChapterAnchorSnapshotRow {
  readonly anchorId: string;
  readonly conversationId: string;
  readonly bindingId: string;
  readonly threadId: string;
  readonly turnItemId: string | null;
  readonly kind: string;
  readonly title: string;
  readonly projectId: string | null;
  readonly displayOrder: number;
  readonly anchoredAt: string;
  readonly metadataJson: string;
  readonly deletedAt: string | null;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

const readChapterAnchorSnapshotPages = Effect.fn("ExodusProjection.readChapterAnchorPages")(
  function* (
    sql: SqlClient.SqlClient,
    pageSize: number,
    stage: (rows: SnapshotRows) => Effect.Effect<void, Schema.SchemaError>,
  ) {
    yield* readPages<ChapterAnchorSnapshotRow>(
      (after) => sql<ChapterAnchorSnapshotRow>`
        SELECT anchor_id AS anchorId, conversation_id AS conversationId,
               binding_id AS bindingId, thread_id AS threadId,
               turn_item_id AS turnItemId, kind, title, project_id AS projectId,
               display_order AS displayOrder, anchored_at AS anchoredAt,
               metadata_json AS metadataJson, deleted_at AS deletedAt,
               version, created_at AS createdAt, updated_at AS updatedAt
        FROM exodus_chapter_anchors
        WHERE deleted_at IS NULL
          ${after === undefined ? sql`` : sql`AND anchor_id > ${after.anchorId}`}
        ORDER BY anchor_id LIMIT ${pageSize}
      `,
      pageSize,
      Effect.fn("ExodusProjection.stageChapterAnchors")(function* (rows) {
        const chapterAnchors = yield* Effect.forEach(rows, ({ metadataJson, kind, ...row }) =>
          Effect.all({
            metadata: decodeAnchorMetadataJson(metadataJson),
            kind: decodeAnchorKind(kind),
          }).pipe(Effect.map((decoded) => ({ ...row, ...decoded }))),
        );
        yield* stage({ chapterAnchors });
      }),
    );
  },
);

interface RoomSnapshotRow {
  readonly roomId: string;
}

interface RoomMemberSnapshotRow {
  readonly roomId: string;
  readonly botId: string;
}

interface RoomMessageSnapshotRow {
  readonly messageId: string;
  readonly roomId: string;
  readonly seq: number;
  readonly authorKind: string;
  readonly authorBotId: string | null;
  readonly sourceId: string;
  readonly revision: number;
  readonly publicationStatus: string;
  readonly replyToMessageId: string | null;
  readonly mentionsJson: string;
  readonly recordOnly: number | null;
  readonly bodyText: string;
  readonly nativeThreadId: string | null;
  readonly nativeRunId: string | null;
  readonly nativeMessageId: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

interface RecipientDeliverySnapshotRow {
  readonly deliveryId: string;
  readonly roomId: string;
  readonly messageId: string;
  readonly messageRevision: number;
  readonly recipientBotId: string;
  readonly bindingId: string;
  readonly bindingGeneration: number;
  readonly commandId: string;
  readonly status: string;
  readonly frozenInputJson: string;
  readonly nativeThreadId: string | null;
  readonly nativeRunId: string | null;
  readonly errorCode: string | null;
  readonly errorMessage: string | null;
  readonly retryCount: number;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

const readForkSnapshotPages = Effect.fn("ExodusProjection.readForkPages")(function* (
  sql: SqlClient.SqlClient,
  pageSize: number,
  readForkSnapshotBatchInTx: ProjectionSnapshotReaders["readForkSnapshotBatchInTx"],
  stage: (rows: SnapshotRows) => Effect.Effect<void, Schema.SchemaError>,
) {
  let afterForkConversationId: string | undefined;
  while (true) {
    const forks = yield* readForkSnapshotBatchInTx(sql, afterForkConversationId, pageSize);
    if (forks.length === 0) return;
    yield* stage({ forks });
    if (forks.length < pageSize) return;
    afterForkConversationId = forks.at(-1)?.forkConversationId;
  }
});

const readConversationReadStateSnapshotPages = Effect.fn(
  "ExodusProjection.readConversationReadStatePages",
)(function* (
  sql: SqlClient.SqlClient,
  pageSize: number,
  readConversationReadStatesPageInTx: ProjectionSnapshotReaders["readConversationReadStatesPageInTx"],
  stage: (rows: SnapshotRows) => Effect.Effect<void, Schema.SchemaError>,
) {
  let afterConversationId: string | undefined;
  while (true) {
    const conversationReadStates = yield* readConversationReadStatesPageInTx(
      sql,
      afterConversationId,
      pageSize,
    );
    if (conversationReadStates.length === 0) return;
    yield* stage({ conversationReadStates });
    if (conversationReadStates.length < pageSize) return;
    afterConversationId = conversationReadStates.at(-1)?.conversationId;
  }
});

const readRoomEntityPages = Effect.fn("ExodusProjection.readRoomEntityPages")(function* (
  sql: SqlClient.SqlClient,
  pageSize: number,
  stage: (rows: SnapshotRows) => Effect.Effect<void, Schema.SchemaError>,
) {
  yield* readPages<RoomSnapshotRow>(
    (after) =>
      sql<RoomSnapshotRow>`
      SELECT room_id AS roomId, conversation_id AS conversationId, name,
             coordinator_bot_id AS coordinatorBotId, project_id AS projectId,
             next_seq AS nextSeq, revision, created_at AS createdAt, updated_at AS updatedAt
      FROM exodus_rooms
      ${after === undefined ? sql`` : sql`WHERE room_id > ${after.roomId}`}
      ORDER BY room_id LIMIT ${pageSize}
    `.pipe(Effect.flatMap((rows) => projectRoomInvitations(sql, rows))),
    pageSize,
    (rooms) => stage({ rooms }),
  );
  yield* readPages<RoomMemberSnapshotRow>(
    (after) => sql<RoomMemberSnapshotRow>`
      SELECT room_id AS roomId, bot_id AS botId, status, revision,
             joined_at AS joinedAt, removed_at AS removedAt, updated_at AS updatedAt
      FROM exodus_room_members
      ${
        after === undefined
          ? sql``
          : sql`WHERE (room_id, bot_id) > (${after.roomId}, ${after.botId})`
      }
      ORDER BY room_id, bot_id LIMIT ${pageSize}
    `,
    pageSize,
    (roomMembers) => stage({ roomMembers }),
  );
});

const pendingRecipientDeliveriesCte = (sql: SqlClient.SqlClient) => sql`
  pending_deliveries AS (
    SELECT d.delivery_id, d.message_id
    FROM exodus_recipient_deliveries AS d
    WHERE d.status IN ('accepted', 'dispatching', 'rejected', 'unknown')
    UNION
    SELECT d.delivery_id, d.message_id
    FROM exodus_recipient_deliveries AS d
    WHERE d.status = 'native_accepted' AND d.native_run_id IS NULL
    UNION
    SELECT d.delivery_id, d.message_id
    FROM exodus_runs AS run
    CROSS JOIN exodus_recipient_deliveries AS d
      ON d.native_run_id = run.run_id
     AND d.status = 'native_accepted'
     AND d.native_run_id IS NOT NULL
    WHERE run.status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
  )
`;

export const buildGlobalSnapshotRoomMessagesQuery = (
  sql: SqlClient.SqlClient,
  afterMessageId: string | undefined,
  pageSize: number,
) => sql<RoomMessageSnapshotRow>`
  WITH ${pendingRecipientDeliveriesCte(sql)},
  candidate_messages AS (
    SELECT latest_id AS message_id
    FROM (
      SELECT (
        SELECT latest.message_id
        FROM exodus_room_messages AS latest
        WHERE latest.room_id = r.room_id
          AND latest.publication_status = 'committed'
          AND TRIM(latest.body_text) <> ''
        ORDER BY latest.seq DESC
        LIMIT 1
      ) AS latest_id
      FROM exodus_rooms AS r
    )
    WHERE latest_id IS NOT NULL
    UNION
    SELECT m.message_id
    FROM exodus_room_messages AS m
    WHERE m.publication_status = 'publishing'
    UNION
    SELECT pd.message_id
    FROM pending_deliveries AS pd
    UNION
    SELECT child.reply_to_message_id AS message_id
    FROM pending_deliveries AS pd
    JOIN exodus_room_messages AS child
      ON child.message_id = pd.message_id
    WHERE child.reply_to_message_id IS NOT NULL
  )
  SELECT m.message_id AS messageId, m.room_id AS roomId, m.seq,
         m.author_kind AS authorKind, m.author_bot_id AS authorBotId,
         m.source_id AS sourceId, m.revision, m.publication_status AS publicationStatus,
         m.reply_to_message_id AS replyToMessageId, m.mentions_json AS mentionsJson,
         m.record_only AS recordOnly,
         m.body_text AS bodyText, m.native_thread_id AS nativeThreadId,
         m.native_run_id AS nativeRunId, m.native_message_id AS nativeMessageId,
         m.created_at AS createdAt, m.updated_at AS updatedAt
  FROM candidate_messages AS cm
  CROSS JOIN exodus_room_messages AS m ON m.message_id = cm.message_id
  ${afterMessageId === undefined ? sql`` : sql`WHERE cm.message_id > ${afterMessageId}`}
  ORDER BY m.message_id LIMIT ${pageSize}
`;

export const buildGlobalSnapshotRecipientDeliveriesQuery = (
  sql: SqlClient.SqlClient,
  afterDeliveryId: string | undefined,
  pageSize: number,
) => sql<RecipientDeliverySnapshotRow>`
  WITH ${pendingRecipientDeliveriesCte(sql)}
  SELECT d.delivery_id AS deliveryId, d.room_id AS roomId, d.message_id AS messageId,
         d.message_revision AS messageRevision, d.recipient_bot_id AS recipientBotId,
         d.binding_id AS bindingId, d.binding_generation AS bindingGeneration,
         d.command_id AS commandId, d.status, d.frozen_input_json AS frozenInputJson,
         d.native_thread_id AS nativeThreadId, d.native_run_id AS nativeRunId,
         d.error_code AS errorCode, d.error_message AS errorMessage,
         d.retry_count AS retryCount, d.version,
         d.created_at AS createdAt, d.updated_at AS updatedAt
  FROM pending_deliveries AS pd
  CROSS JOIN exodus_recipient_deliveries AS d ON d.delivery_id = pd.delivery_id
  ${afterDeliveryId === undefined ? sql`` : sql`WHERE pd.delivery_id > ${afterDeliveryId}`}
  ORDER BY d.delivery_id LIMIT ${pageSize}
`;

// Global snapshot stays bounded to room summaries (at most one latest committed non-empty
// preview per room), in-flight publishing replies, and pending/unresolved deliveries plus
// their referenced messages. Historical room messages and completed deliveries are loaded
// on demand per room and sequence via exodus.timeline.roomHistory.
const readRoomMessageAndDeliveryPages = Effect.fn(
  "ExodusProjection.readRoomMessageAndDeliveryPages",
)(function* (
  sql: SqlClient.SqlClient,
  pageSize: number,
  stage: (rows: SnapshotRows) => Effect.Effect<void, Schema.SchemaError>,
) {
  yield* readPages<RoomMessageSnapshotRow>(
    (after) => buildGlobalSnapshotRoomMessagesQuery(sql, after?.messageId, pageSize),
    pageSize,
    Effect.fn("ExodusProjection.stageRoomMessages")(function* (rows) {
      const roomMessages = yield* Effect.forEach(rows, (row) =>
        decodeRoomMentionsJson(row.mentionsJson).pipe(
          Effect.map((mentions) => ({
            messageId: row.messageId,
            roomId: row.roomId,
            seq: row.seq,
            author:
              row.authorKind === "bot"
                ? { kind: "bot" as const, botId: row.authorBotId }
                : { kind: row.authorKind },
            sourceId: row.sourceId,
            revision: row.revision,
            publicationStatus: row.publicationStatus,
            ...(row.recordOnly === null ? {} : { recordOnly: row.recordOnly === 1 }),
            replyToMessageId: row.replyToMessageId,
            mentions,
            bodyText: row.bodyText,
            nativeSource:
              row.nativeThreadId === null
                ? null
                : {
                    threadId: row.nativeThreadId,
                    runId: row.nativeRunId,
                    messageId: row.nativeMessageId,
                  },
            createdAt: row.createdAt,
            updatedAt: row.updatedAt,
          })),
        ),
      );
      return yield* stage({ roomMessages });
    }),
  );
  yield* readPages<RecipientDeliverySnapshotRow>(
    (after) => buildGlobalSnapshotRecipientDeliveriesQuery(sql, after?.deliveryId, pageSize),
    pageSize,
    Effect.fn("ExodusProjection.stageRecipientDeliveries")(function* (rows) {
      const recipientDeliveries = yield* Effect.forEach(rows, (row) =>
        decodeRoomFrozenInputJson(row.frozenInputJson).pipe(
          Effect.map((frozenInput) => ({
            deliveryId: row.deliveryId,
            roomId: row.roomId,
            messageId: row.messageId,
            messageRevision: row.messageRevision,
            recipientBotId: row.recipientBotId,
            bindingId: row.bindingId,
            frozenInput: {
              ...frozenInput,
              bindingGeneration: frozenInput.bindingGeneration ?? row.bindingGeneration,
            },
            commandId: row.commandId,
            status: row.status,
            nativeAcceptance:
              (row.status === "native_accepted" || row.status === "cancelled") &&
              row.nativeThreadId !== null
                ? { threadId: row.nativeThreadId, runId: row.nativeRunId }
                : null,
            errorCode: row.errorCode,
            errorMessage: row.errorMessage,
            retryCount: row.retryCount,
            version: row.version,
            createdAt: row.createdAt,
            updatedAt: row.updatedAt,
          })),
        ),
      );
      return yield* stage({ recipientDeliveries });
    }),
  );
});

export const readSnapshotPages = Effect.fn("ExodusProjection.readSnapshotPages")(function* (
  sql: SqlClient.SqlClient,
  cursor: ProjectionCursor,
  pageSize: number,
  readers: ProjectionSnapshotReaders,
) {
  const emptySnapshotPage = {
    cursor,
    bots: [],
    grants: [],
    conversations: [],
    bindings: [],
    currentBindings: [],
    skillConfigs: [],
    managedSkills: [],
    botReadiness: [],
    rooms: [],
    roomMembers: [],
    roomMessages: [],
    recipientDeliveries: [],
    workItems: [],
    workAttempts: [],
    workDeliveries: [],
    chapterAnchors: [],
    forks: [],
    conversationReadStates: [],
    projectGrantRequests: [],
    automationReports: [],
    executionRuns: [],
  };
  const pages: DomainProjectionSnapshot[] = [];
  const stage = Effect.fn("ExodusProjection.stageSnapshotPage")(function* (rows: SnapshotRows) {
    pages.push(yield* decodeProjectionSnapshot({ ...emptySnapshotPage, ...rows }));
  });

  yield* readBotSnapshotPages(
    sql,
    pageSize,
    readers.providers,
    readers.evaluateBotModelReadiness,
    stage,
  );
  yield* readPages<GrantRow>(
    (after) => sql<GrantRow>`
      SELECT bot_id AS botId, project_id AS projectId, status, access, revision,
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
  yield* readBindingAndSkillSnapshotPages(sql, pageSize, readers.readManagedSkillPackages, stage);
  yield* readExecutionRunSnapshotPages(sql, pageSize, Math.max(1, cursor.sequence), stage);
  yield* readRoomEntityPages(sql, pageSize, stage);
  yield* readRoomMessageAndDeliveryPages(sql, pageSize, stage);
  yield* readWorkSnapshotPages(sql, pageSize, readers, stage);
  yield* readChapterAnchorSnapshotPages(sql, pageSize, stage);
  yield* readForkSnapshotPages(sql, pageSize, readers.readForkSnapshotBatchInTx, stage);
  yield* readConversationReadStateSnapshotPages(
    sql,
    pageSize,
    readers.readConversationReadStatesPageInTx,
    stage,
  );
  yield* readProjectGrantRequestSnapshotPages(sql, pageSize, stage);
  yield* readAutomationReportSnapshotPages(sql, pageSize, stage);
  if (pages.length === 0) pages.push(emptySnapshotPage);
  return pages.map((snapshot, page): SnapshotItem => ({
    kind: "snapshot",
    page,
    last: page === pages.length - 1,
    snapshot,
  }));
});
