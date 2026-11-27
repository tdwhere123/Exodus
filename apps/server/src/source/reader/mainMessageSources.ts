// @effect-diagnostics-next-line nodeBuiltinImport:off -- Match the accepted message bytes synchronously at commit.
import * as NodeCrypto from "node:crypto";
import {
  SourceId,
  type MessageId,
  type ThreadId,
  type BotId,
} from "@exodus/contracts/protocol/identity";
import type { OrchestrationV2DomainEvent } from "@exodus/contracts/execution";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export const mainMessageSourceId = (messageId: MessageId) =>
  SourceId.make(`main-message:${messageId}`);
export const mainMessageDigest = (text: string) =>
  NodeCrypto.createHash("sha256").update(text).digest("hex");

export const publishMainUserMessage = Effect.fn("MainMessageSources.publish")(function* (input: {
  readonly botId: BotId;
  readonly threadId: ThreadId;
  readonly messageId: MessageId;
  readonly text: string;
  readonly createdAt: string;
}) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO exodus_source_refs (
      source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id, author_kind,
      revision, digest, publication_status, created_at
    ) VALUES (
      ${mainMessageSourceId(input.messageId)}, 'bot_private', ${input.botId}, 'thread_message',
      ${input.threadId}, ${input.messageId}, 'user', 1, ${mainMessageDigest(input.text)}, 'committed',
      ${input.createdAt}
    )
  `;
});

export const updateMainUserMessageSource = Effect.fn("MainMessageSources.update")(function* (
  sql: SqlClient.SqlClient,
  event: OrchestrationV2DomainEvent,
) {
  if (event.type !== "message.updated") return;
  const message = event.payload;
  if (
    message.role !== "user" ||
    message.createdBy !== "user" ||
    message.scheduledTaskId !== undefined ||
    message.senderThreadId !== undefined ||
    message.linkedSender !== undefined
  )
    return;
  const digest = mainMessageDigest(message.text);
  yield* sql`
    UPDATE exodus_source_refs
    SET digest = ${digest}, revision = revision + 1
    WHERE source_id = ${mainMessageSourceId(message.id)}
      AND native_kind = 'thread_message' AND native_scope_id = ${message.threadId}
      AND native_id = ${message.id} AND author_kind = 'user' AND deleted_at IS NULL
      AND digest <> ${digest}
  `;
});
