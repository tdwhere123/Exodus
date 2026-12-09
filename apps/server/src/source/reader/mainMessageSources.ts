// @effect-diagnostics-next-line nodeBuiltinImport:off -- Match the accepted message bytes synchronously at commit.
import * as NodeCrypto from "node:crypto";
import {
  Revision,
  SourceId,
  type BotId,
  type MessageId,
  type ProjectId,
  type ThreadId,
} from "@exodus/contracts/protocol/identity";
import type { OrchestrationV2DomainEvent } from "@exodus/contracts/execution";
import type { FormalSourceStatus, SourceAuthor, SourceOwner } from "@exodus/contracts/source";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { reviseFormalSource, tombstoneLiveFormalSources } from "./sourceStore.ts";

export const mainMessageSourceId = (messageId: MessageId) =>
  SourceId.make(`main-message:${messageId}`);
export const mainReplySourceId = (messageId: MessageId) => SourceId.make(`main-reply:${messageId}`);
export const mainMessageDigest = (text: string) =>
  NodeCrypto.createHash("sha256").update(text).digest("hex");

export const mainMessageOwner = (botId: BotId, projectId: ProjectId | null): SourceOwner =>
  projectId === null ? { kind: "bot_private", botId } : { kind: "project", projectId };

const interruptedRun = new Set(["interrupted", "failed", "cancelled", "rolled_back"]);

const insertThreadSource = Effect.fn("MainMessageSources.insert")(function* (input: {
  readonly sourceId: SourceId;
  readonly owner: SourceOwner;
  readonly threadId: ThreadId;
  readonly messageId: MessageId;
  readonly author: SourceAuthor;
  readonly digest: string;
  readonly publicationStatus: FormalSourceStatus;
  readonly createdAt: string;
}) {
  const sql = yield* SqlClient.SqlClient;
  const ownerId =
    input.owner.kind === "project"
      ? input.owner.projectId
      : input.owner.kind === "bot_private"
        ? input.owner.botId
        : "user";
  yield* sql`
    INSERT INTO exodus_source_refs (
      source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id, author_kind,
      author_bot_id, revision, digest, publication_status, created_at
    ) VALUES (
      ${input.sourceId}, ${input.owner.kind}, ${ownerId}, 'thread_message',
      ${input.threadId}, ${input.messageId}, ${input.author.kind === "bot" ? "bot" : input.author.kind},
      ${input.author.kind === "bot" ? input.author.botId : null},
      1, ${input.digest}, ${input.publicationStatus}, ${input.createdAt}
    )
  `;
});

export const publishMainUserMessage = Effect.fn("MainMessageSources.publish")(function* (input: {
  readonly botId: BotId;
  readonly projectId: ProjectId | null;
  readonly threadId: ThreadId;
  readonly messageId: MessageId;
  readonly text: string;
  readonly createdAt: string;
}) {
  yield* insertThreadSource({
    sourceId: mainMessageSourceId(input.messageId),
    owner: mainMessageOwner(input.botId, input.projectId),
    threadId: input.threadId,
    messageId: input.messageId,
    author: { kind: "user" },
    digest: mainMessageDigest(input.text),
    publicationStatus: "committed",
    createdAt: input.createdAt,
  });
});

const bindingOwner = Effect.fn("MainMessageSources.bindingOwner")(function* (threadId: ThreadId) {
  const sql = yield* SqlClient.SqlClient;
  const [binding] = yield* sql<{
    readonly botId: BotId;
    readonly projectId: ProjectId | null;
    readonly kind: string;
  }>`
    SELECT bot_id AS botId, project_id AS projectId, kind
    FROM exodus_execution_bindings
    WHERE thread_id = ${threadId} AND status = 'valid' AND kind IN ('bot_main', 'bot_fork')
    LIMIT 1
  `;
  return binding;
});

const runStatus = Effect.fn("MainMessageSources.runStatus")(function* (
  threadId: ThreadId,
  runId: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const [run] = yield* sql<{ readonly status: string }>`
    SELECT status FROM orchestration_v2_projection_runs
    WHERE thread_id = ${threadId} AND run_id = ${runId}
    LIMIT 1
  `;
  return run?.status;
});

const retainAssistantReply = Effect.fn("MainMessageSources.retainReply")(function* (
  message: Extract<OrchestrationV2DomainEvent, { type: "message.updated" }>["payload"],
  occurredAt: string,
) {
  if (message.role !== "assistant" || message.streaming || message.runId === null) return;
  const binding = yield* bindingOwner(message.threadId);
  if (binding === undefined) return;
  const sql = yield* SqlClient.SqlClient;
  const sourceId = mainReplySourceId(message.id);
  const publicationStatus: FormalSourceStatus = interruptedRun.has(
    (yield* runStatus(message.threadId, message.runId)) ?? "",
  )
    ? "interrupted"
    : "committed";
  const digest = mainMessageDigest(message.text);
  const [existing] = yield* sql<{
    readonly revision: number;
    readonly digest: string;
    readonly publicationStatus: string;
  }>`
    SELECT revision, digest, publication_status AS publicationStatus
    FROM exodus_source_refs
    WHERE source_id = ${sourceId} AND deleted_at IS NULL
    LIMIT 1
  `;
  if (existing === undefined) {
    yield* insertThreadSource({
      sourceId,
      owner: mainMessageOwner(binding.botId, binding.projectId),
      threadId: message.threadId,
      messageId: message.id,
      author: { kind: "bot", botId: binding.botId },
      digest,
      publicationStatus,
      createdAt: occurredAt,
    });
  } else if (existing.digest !== digest || existing.publicationStatus !== publicationStatus) {
    yield* reviseFormalSource({
      sourceId,
      revision: Revision.make(existing.revision),
      digest,
      publicationStatus,
      updatedAt: occurredAt,
    });
  }
});

/** Plans the attachment rows composition inserts after the message source commits. */
export const attachmentRetentionPlans = Effect.fn("MainMessageSources.attachmentPlans")(function* (
  event: OrchestrationV2DomainEvent,
) {
  if (event.type !== "message.updated") return [];
  const message = event.payload;
  if (message.streaming || message.attachments.length === 0) return [];
  if (message.role !== "user" && message.role !== "assistant") return [];
  if (message.role === "assistant" && message.runId === null) return [];
  const binding = yield* bindingOwner(message.threadId);
  if (binding === undefined) return [];
  const runId = message.role === "assistant" ? message.runId : null;
  const publicationStatus: FormalSourceStatus =
    runId === null
      ? "committed"
      : interruptedRun.has((yield* runStatus(message.threadId, runId)) ?? "")
        ? "interrupted"
        : "committed";
  return message.attachments.map((attachment) => ({
    attachment,
    threadId: message.threadId,
    parentSourceId:
      message.role === "assistant"
        ? mainReplySourceId(message.id)
        : mainMessageSourceId(message.id),
    owner: mainMessageOwner(binding.botId, binding.projectId),
    author:
      message.role === "assistant"
        ? { kind: "bot" as const, botId: binding.botId }
        : { kind: "user" as const },
    publicationStatus,
    createdAt: DateTime.formatIso(event.occurredAt),
  }));
});

const markRunRepliesInterrupted = Effect.fn("MainMessageSources.markInterrupted")(function* (
  event: Extract<OrchestrationV2DomainEvent, { type: "run.updated" }>,
  occurredAt: string,
) {
  if (!interruptedRun.has(event.payload.status)) return;
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{
    readonly sourceId: SourceId;
    readonly revision: number;
    readonly digest: string;
  }>`
    SELECT s.source_id AS sourceId, s.revision, s.digest
    FROM orchestration_v2_projection_messages AS m
    JOIN exodus_source_refs AS s ON s.source_id = ${"main-reply:"} || m.message_id
    WHERE m.thread_id = ${event.threadId} AND m.run_id = ${event.payload.id}
      AND m.role = 'assistant' AND s.deleted_at IS NULL AND s.publication_status <> 'interrupted'
  `;
  for (const row of rows) {
    yield* reviseFormalSource({
      sourceId: row.sourceId,
      revision: Revision.make(row.revision),
      digest: row.digest,
      publicationStatus: "interrupted",
      updatedAt: occurredAt,
    });
  }
});

export const updateMainUserMessageSource = Effect.fn("MainMessageSources.update")(function* (
  sql: SqlClient.SqlClient,
  event: OrchestrationV2DomainEvent,
) {
  const occurredAt = DateTime.formatIso(event.occurredAt);
  if (event.type === "thread.deleted") {
    yield* tombstoneLiveFormalSources({
      deletedAt: occurredAt,
      nativeKind: "thread_message",
      nativeScopeId: event.threadId,
    }).pipe(Effect.provideService(SqlClient.SqlClient, sql));
    return;
  }
  if (event.type === "run.updated") {
    yield* markRunRepliesInterrupted(event, occurredAt).pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
    );
    return;
  }
  if (event.type !== "message.updated") return;
  const message = event.payload;
  yield* retainAssistantReply(message, occurredAt).pipe(
    Effect.provideService(SqlClient.SqlClient, sql),
  );
  if (
    message.role !== "user" ||
    message.createdBy !== "user" ||
    message.scheduledTaskId !== undefined ||
    message.senderThreadId !== undefined ||
    message.linkedSender !== undefined
  ) {
    return;
  }
  const digest = mainMessageDigest(message.text);
  yield* sql`
    UPDATE exodus_source_refs
    SET digest = ${digest}, revision = revision + 1, updated_at = ${occurredAt}
    WHERE source_id = ${mainMessageSourceId(message.id)}
      AND native_kind = 'thread_message' AND native_scope_id = ${message.threadId}
      AND native_id = ${message.id} AND author_kind = 'user' AND deleted_at IS NULL
      AND digest <> ${digest}
  `;
});
