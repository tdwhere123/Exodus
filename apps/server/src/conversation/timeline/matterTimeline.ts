import type { TimelineWindowItem } from "@exodus/contracts/conversation";
import type { ExecutionTurnItem } from "@exodus/contracts/execution";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import type { SourceAuthorization } from "../../access/disclosure/SourceAuthorization.ts";
import {
  isVerifiedHumanPrincipal,
  type VerifiedHumanPrincipal,
} from "../../access/session/HumanPrincipal.ts";
import { encodeIdList } from "../../execution/projection/codecs.ts";
import { lookupFormalSource } from "../../source/reader/SourceReader.ts";
import { mainMessageDigest } from "../../source/reader/mainMessageSources.ts";
import {
  buildCrossBindingTimelineEntries,
  type ConversationTimelineEntriesResult,
} from "../chapter/chapterStore.ts";
import { readThreadMessageSourceRefsInTx, summarizeTurnItemPreview } from "./earlyHistorySearch.ts";

export const readMatterTimelineInTx = Effect.fn("ExodusTimelineQuery.readMatterTimeline")(
  function* (
    sql: SqlClient.SqlClient,
    timeline: ConversationTimelineEntriesResult,
    scope: {
      readonly principal: VerifiedHumanPrincipal | undefined;
      readonly authorization: SourceAuthorization["Service"] | undefined;
    },
  ) {
    if (!isVerifiedHumanPrincipal(scope.principal) || scope.authorization === undefined) {
      return yield* Effect.fail({
        _tag: "conversation_not_found",
        conversationId: timeline.conversation.conversationId,
      } as const);
    }
    const candidates = timeline.entries.filter(
      (entry) =>
        (entry.itemType === "user_message" || entry.itemType === "assistant_message") &&
        entry.itemStatus === "completed" &&
        !entry.messageStreaming &&
        entry.messageId !== null,
    );
    const encoded = encodeIdList(candidates.map((entry) => entry.turnItemId));
    const rows =
      candidates.length === 0
        ? []
        : yield* sql<{
            readonly turn_item_id: string;
            readonly text: string;
          }>`
      SELECT item.turn_item_id, json_extract(msg.payload_json, '$.text') AS text
      FROM exodus_timeline_items AS item
      JOIN exodus_messages AS msg ON msg.thread_id = item.thread_id
        AND msg.message_id = json_extract(item.payload_json, '$.messageId')
      WHERE item.turn_item_id IN (SELECT value FROM json_each(${encoded}))
        AND msg.streaming = 0
        AND msg.role = CASE item.type WHEN 'user_message' THEN 'user' ELSE 'assistant' END
        AND json_type(msg.payload_json, '$.text') = 'text'
        AND json_extract(msg.payload_json, '$.text') = json_extract(item.payload_json, '$.text')
        AND (item.type <> 'assistant_message' OR json_extract(item.payload_json, '$.streaming') = 0)
        AND (item.type <> 'user_message' OR json_extract(item.payload_json, '$.createdBy') = 'user')
    `;
    const textByItem = new Map(rows.map((row) => [row.turn_item_id, row.text]));
    const refs = yield* readThreadMessageSourceRefsInTx(
      sql,
      candidates.flatMap((entry) => (entry.messageId === null ? [] : [entry.messageId])),
    );
    const bindings = new Map(timeline.bindings.map((binding) => [binding.bindingId, binding]));
    const readable = [];
    for (const entry of candidates) {
      const text = textByItem.get(entry.turnItemId);
      const ref = refs.get(`${entry.threadId}:${entry.messageId}`);
      const binding = bindings.get(entry.bindingId);
      if (text === undefined || ref === undefined || binding === undefined) continue;
      const source = yield* lookupFormalSource(ref.sourceId).pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
      );
      if (
        source === undefined ||
        source.deletedAt !== null ||
        source.publicationStatus !== "committed" ||
        source.revision !== ref.revision ||
        source.locator.kind !== "thread_message" ||
        source.locator.threadId !== entry.threadId ||
        source.locator.messageId !== entry.messageId
      )
        continue;
      const ownerMatches =
        source.owner.kind === "bot_private"
          ? source.owner.botId === binding.botId && binding.projectId === null
          : source.owner.kind === "project" && source.owner.projectId === binding.projectId;
      const authorMatches =
        entry.itemType === "user_message"
          ? source.author.kind === "user"
          : source.author.kind === "bot" && source.author.botId === binding.botId;
      if (!ownerMatches || !authorMatches) continue;
      const access =
        scope.authorization.authorizeHumanSourceRead !== undefined
          ? yield* scope.authorization.authorizeHumanSourceRead(scope.principal, source)
          : scope.authorization.authorizePrincipalSourceRead !== undefined
            ? yield* scope.authorization.authorizePrincipalSourceRead(scope.principal, source)
            : undefined;
      if (access?.decision !== "allow" || source.digest !== mainMessageDigest(text)) continue;
      readable.push({ ...entry, rawTimestamp: entry.createdAt });
    }
    // Reuse the canonical ordering after removing unreadable rows, including timestamp drift.
    return {
      ...timeline,
      entries: buildCrossBindingTimelineEntries(
        timeline.conversation.conversationId,
        timeline.bindings,
        readable,
      ),
    };
  },
);

/** The directory carries a bounded preview; full bodies and attachments use the human SourceReader. */
export function projectMatterMessagePreview(item: ExecutionTurnItem): TimelineWindowItem["item"] {
  if (item.type !== "user_message" && item.type !== "assistant_message") {
    throw new Error("Matter timeline entries must be readable messages");
  }
  const base = {
    id: item.id,
    threadId: item.threadId,
    runId: item.runId,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: item.ordinal,
    status: item.status,
    title: null,
    startedAt: item.startedAt,
    completedAt: item.completedAt,
    updatedAt: item.updatedAt,
    messageId: item.messageId,
    text: summarizeTurnItemPreview(item),
  };
  return item.type === "user_message"
    ? {
        ...base,
        type: "user_message",
        createdBy: item.createdBy,
        creationSource: item.creationSource,
        inputIntent: item.inputIntent,
        attachments: [],
      }
    : { ...base, type: "assistant_message", streaming: false };
}
