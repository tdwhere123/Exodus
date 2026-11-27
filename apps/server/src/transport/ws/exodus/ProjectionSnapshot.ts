import {
  PositiveInt,
  ProviderInstanceId,
  BotId,
  PiModelSelection,
} from "@exodus/contracts/protocol/identity";
import {
  ChapterAnchorKind,
  ChapterAnchorMetadata,
  RoomMention,
} from "@exodus/contracts/conversation";
import {
  DomainProjectionSnapshot,
  type DomainProjectionStreamItem,
  type ProjectionCursor,
} from "@exodus/contracts/protocol/projection";
import { ExecutionSnapshotId, SkillId } from "@exodus/contracts/execution";
import { SourceOwner, SourceRevisionRef } from "@exodus/contracts/source";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";

import * as ProviderRegistry from "../../../execution/provider/registry/ProviderRegistry.ts";
import { evaluateBotModelReadiness } from "../../../bot/readiness/botModelReadiness.ts";
import { readForkSnapshotBatchInTx } from "../../../conversation/fork/forkStore.ts";
import { readConversationReadStatesPageInTx } from "../../../conversation/read-cursor/readCursorQuery.ts";
import {
  decodeArtifactsJson,
  readAutomationReportSnapshotPages,
  readPages,
  readProjectGrantRequestSnapshotPages,
  type SnapshotRows,
} from "./ProjectionSnapshotPages.ts";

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
type WorkItemRow = {
  readonly workItemId: string;
  readonly title: string | null;
  readonly goal: string;
  readonly completionCondition: string;
  readonly originConversationId: string | null;
  readonly originBindingId: string | null;
  readonly originMessageId: string | null;
  readonly originInitiatorKind: string;
  readonly originInitiatorBotId: string | null;
  readonly originDeliveryId: string | null;
  readonly workflowRunId: string | null;
  readonly workflowStepName: string | null;
  readonly originAudienceJson: string;
  readonly responsibleBotId: string;
  readonly projectId: string | null;
  readonly status: string;
  readonly waitingReason: string | null;
  readonly rejectionReason: string | null;
  readonly causalRootId: string | null;
  readonly causalDepth: number;
  readonly currentAttemptId: string | null;
  readonly resultSourceId: string | null;
  readonly resultSourceRevision: number | null;
  readonly artifactsJson: string;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
};
type WorkAttemptRow = {
  readonly attemptId: string;
  readonly workItemId: string;
  readonly attemptOrdinal: number;
  readonly bindingId: string;
  readonly childThreadId: string;
  readonly launchMode: string;
  readonly parentRunId: string | null;
  readonly delegatedTaskId: string | null;
  readonly runId: string | null;
  readonly executionSnapshotId: string | null;
  readonly phase: string;
  readonly terminalOutcome: string | null;
  readonly resultSourceId: string | null;
  readonly resultSourceRevision: number | null;
  readonly failureReason: string | null;
  readonly isArchivedLateResult: number;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
};
type WorkDeliveryRow = {
  readonly deliveryId: string;
  readonly workItemId: string;
  readonly attemptId: string;
  readonly targetConversationId: string;
  readonly targetBindingId: string;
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
const decodeAudienceJson = Schema.decodeUnknownEffect(Schema.fromJsonString(SourceOwner));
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

export const readSnapshotPages = Effect.fn("ExodusProjection.readSnapshotPages")(function* (
  sql: SqlClient.SqlClient,
  pageSize: number,
  providers: ReadonlyArray<import("@exodus/contracts/host").ServerProvider>,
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

const readWorkSnapshotPages = Effect.fn("ExodusProjection.readWorkPages")(function* (
  sql: SqlClient.SqlClient,
  pageSize: number,
  stage: (rows: SnapshotRows) => Effect.Effect<void, Schema.SchemaError>,
) {
  yield* readPages<WorkItemRow>(
    (after) => sql<WorkItemRow>`
      SELECT work_item_id AS workItemId, title, goal, completion_condition AS completionCondition,
             origin_conversation_id AS originConversationId, origin_binding_id AS originBindingId,
             origin_message_id AS originMessageId, origin_initiator_kind AS originInitiatorKind,
             origin_initiator_bot_id AS originInitiatorBotId, origin_delivery_id AS originDeliveryId,
             workflow_run_id AS workflowRunId, workflow_step_name AS workflowStepName,
             origin_audience_json AS originAudienceJson,
             responsible_bot_id AS responsibleBotId, project_id AS projectId, status,
             waiting_reason AS waitingReason, rejection_reason AS rejectionReason,
             causal_root_id AS causalRootId, causal_depth AS causalDepth,
             current_attempt_id AS currentAttemptId,
             result_source_id AS resultSourceId, result_source_revision AS resultSourceRevision,
             artifacts_json AS artifactsJson, version, created_at AS createdAt, updated_at AS updatedAt
      FROM exodus_work_items
      ${after === undefined ? sql`` : sql`WHERE work_item_id > ${after.workItemId}`}
      ORDER BY work_item_id LIMIT ${pageSize}
    `,
    pageSize,
    Effect.fn("ExodusProjection.stageWorkItems")(function* (rows) {
      const workItems = yield* Effect.forEach(rows, (row) =>
        Effect.all({
          audience: decodeAudienceJson(row.originAudienceJson),
          artifacts: decodeArtifactsJson(row.artifactsJson),
        }).pipe(
          Effect.map(({ audience, artifacts }) => ({
            workItemId: row.workItemId,
            title: row.title,
            goal: row.goal,
            completionCondition: row.completionCondition,
            origin: {
              conversationId: row.originConversationId,
              bindingId: row.originBindingId,
              messageId: row.originMessageId,
              initiator:
                row.originInitiatorKind === "bot"
                  ? { kind: "bot" as const, botId: row.originInitiatorBotId }
                  : row.originInitiatorKind === "automation"
                    ? { kind: "automation" as const, deliveryId: row.originDeliveryId }
                    : {
                        kind: "workflow_step" as const,
                        runId: row.workflowRunId,
                        stepName: row.workflowStepName,
                      },
              audience,
            },
            responsibleBotId: row.responsibleBotId,
            projectId: row.projectId,
            currentAttemptId: row.currentAttemptId,
            result:
              row.resultSourceId === null
                ? null
                : { sourceId: row.resultSourceId, revision: row.resultSourceRevision },
            artifacts,
            ...(row.causalRootId === null ? {} : { causalRootId: row.causalRootId }),
            ...(row.causalRootId !== null || row.causalDepth > 0
              ? { causalDepth: row.causalDepth }
              : {}),
            status: row.status,
            ...(row.status === "waiting" ? { waitingReason: row.waitingReason } : {}),
            ...(row.status === "rejected" && row.rejectionReason !== null
              ? { rejectionReason: row.rejectionReason }
              : {}),
            version: row.version,
            createdAt: row.createdAt,
            updatedAt: row.updatedAt,
          })),
        ),
      );
      return yield* stage({ workItems });
    }),
  );
  yield* readPages<WorkAttemptRow>(
    (after) => sql<WorkAttemptRow>`
      SELECT attempt_id AS attemptId, work_item_id AS workItemId, attempt_ordinal AS attemptOrdinal,
             binding_id AS bindingId, child_thread_id AS childThreadId, launch_mode AS launchMode,
             parent_run_id AS parentRunId, delegated_task_id AS delegatedTaskId, run_id AS runId,
             execution_snapshot_id AS executionSnapshotId, phase, terminal_outcome AS terminalOutcome,
             result_source_id AS resultSourceId, result_source_revision AS resultSourceRevision,
             failure_reason AS failureReason, is_archived_late_result AS isArchivedLateResult,
             version, created_at AS createdAt, updated_at AS updatedAt
      FROM exodus_work_attempts
      ${after === undefined ? sql`` : sql`WHERE attempt_id > ${after.attemptId}`}
      ORDER BY attempt_id LIMIT ${pageSize}
    `,
    pageSize,
    (rows) =>
      stage({
        workAttempts: rows.map(
          ({ resultSourceId, resultSourceRevision, isArchivedLateResult, ...row }) => ({
            ...row,
            result:
              resultSourceId === null
                ? null
                : { sourceId: resultSourceId, revision: resultSourceRevision },
            isArchivedLateResult: isArchivedLateResult === 1,
          }),
        ),
      }),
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
    (after) => sql<RoomSnapshotRow>`
      SELECT room_id AS roomId, conversation_id AS conversationId, name,
             coordinator_bot_id AS coordinatorBotId, project_id AS projectId,
             next_seq AS nextSeq, revision, created_at AS createdAt, updated_at AS updatedAt
      FROM exodus_rooms
      ${after === undefined ? sql`` : sql`WHERE room_id > ${after.roomId}`}
      ORDER BY room_id LIMIT ${pageSize}
    `,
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

const readRoomMessageAndDeliveryPages = Effect.fn(
  "ExodusProjection.readRoomMessageAndDeliveryPages",
)(function* (
  sql: SqlClient.SqlClient,
  pageSize: number,
  stage: (rows: SnapshotRows) => Effect.Effect<void, Schema.SchemaError>,
) {
  yield* readPages<RoomMessageSnapshotRow>(
    (after) => sql<RoomMessageSnapshotRow>`
      SELECT message_id AS messageId, room_id AS roomId, seq,
             author_kind AS authorKind, author_bot_id AS authorBotId,
             source_id AS sourceId, revision, publication_status AS publicationStatus,
             reply_to_message_id AS replyToMessageId, mentions_json AS mentionsJson,
             body_text AS bodyText, native_thread_id AS nativeThreadId,
             native_run_id AS nativeRunId, native_message_id AS nativeMessageId,
             created_at AS createdAt, updated_at AS updatedAt
      FROM exodus_room_messages
      ${after === undefined ? sql`` : sql`WHERE message_id > ${after.messageId}`}
      ORDER BY message_id LIMIT ${pageSize}
    `,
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
    (after) => sql<RecipientDeliverySnapshotRow>`
      SELECT delivery_id AS deliveryId, room_id AS roomId, message_id AS messageId,
             message_revision AS messageRevision, recipient_bot_id AS recipientBotId,
             binding_id AS bindingId, binding_generation AS bindingGeneration,
             command_id AS commandId, status, frozen_input_json AS frozenInputJson,
             native_thread_id AS nativeThreadId, native_run_id AS nativeRunId,
             error_code AS errorCode, error_message AS errorMessage,
             retry_count AS retryCount, version,
             created_at AS createdAt, updated_at AS updatedAt
      FROM exodus_recipient_deliveries
      ${after === undefined ? sql`` : sql`WHERE delivery_id > ${after.deliveryId}`}
      ORDER BY delivery_id LIMIT ${pageSize}
    `,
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
  emit: (item: SnapshotItem) => Effect.Effect<unknown>,
) {
  const registry = Option.getOrUndefined(
    yield* Effect.serviceOption(ProviderRegistry.ProviderRegistry),
  );
  const providers = registry === undefined ? [] : yield* registry.getProviders;
  const emptySnapshotPage = {
    cursor,
    bots: [],
    grants: [],
    conversations: [],
    bindings: [],
    currentBindings: [],
    skillConfigs: [],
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
  };
  let page = 0;
  let pending: DomainProjectionSnapshot | undefined;
  const stage = Effect.fn("ExodusProjection.stageSnapshotPage")(function* (rows: SnapshotRows) {
    const snapshot = yield* decodeProjectionSnapshot({ ...emptySnapshotPage, ...rows });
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
  yield* readRoomEntityPages(sql, pageSize, stage);
  yield* readRoomMessageAndDeliveryPages(sql, pageSize, stage);
  yield* readWorkSnapshotPages(sql, pageSize, stage);
  yield* readChapterAnchorSnapshotPages(sql, pageSize, stage);
  yield* readForkSnapshotPages(sql, pageSize, stage);
  yield* readConversationReadStateSnapshotPages(sql, pageSize, stage);
  yield* readProjectGrantRequestSnapshotPages(sql, pageSize, stage);
  yield* readAutomationReportSnapshotPages(sql, pageSize, stage);
  return {
    kind: "snapshot",
    page,
    last: true,
    snapshot: pending ?? emptySnapshotPage,
  } satisfies SnapshotItem;
});
