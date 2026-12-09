import { TimelineBotBatchResultCard } from "@exodus/contracts/bot";
import type { ConversationId, MessageId, RequestId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import {
  encodeBatchIdList,
  MAX_ITEMS_PER_BATCH_RESULT,
  readEligibleBotBatchResultsInTx,
} from "./botBatchAuth.ts";

const MAX_RECEIPT_BYTES = 65_536;
const decodeCard = Schema.decodeUnknownOption(TimelineBotBatchResultCard);
const encoder = new TextEncoder();

interface BatchDisplayRow {
  readonly batchRequestId: RequestId;
  readonly itemKey: string;
  readonly status: string;
  readonly botId: string | null;
  readonly botName: string | null;
  readonly avatar: string | null;
  readonly failedName: string | null;
  readonly errorCode: string | null;
  readonly errorMessage: string | null;
}

function buildCard(batchRequestId: RequestId, rows: readonly BatchDisplayRow[]) {
  const items = rows.map((row) =>
    row.status === "succeeded"
      ? {
          itemKey: row.itemKey,
          name: row.botName,
          status: row.status,
          botId: row.botId,
          bot: { avatar: row.avatar },
        }
      : {
          itemKey: row.itemKey,
          name: row.failedName,
          status: row.status,
          error: { code: row.errorCode, message: row.errorMessage },
        },
  );
  const succeededCount = items.filter(({ status }) => status === "succeeded").length;
  const failedCount = items.length - succeededCount;
  const candidate = decodeCard({
    kind: "bot_batch_create_result",
    batchRequestId,
    status: failedCount === 0 ? "succeeded" : succeededCount === 0 ? "failed" : "partial_failure",
    canRetryFailed: failedCount > 0,
    succeededCount,
    failedCount,
    items,
  });
  if (
    Option.isNone(candidate) ||
    encoder.encode(JSON.stringify(candidate.value)).byteLength > MAX_RECEIPT_BYTES
  ) {
    return undefined;
  }
  return candidate.value;
}

export const readTimelineBotBatchCards = Effect.fn("ExodusBotBatch.readTimelineCards")(
  function* (input: {
    readonly conversationId: ConversationId;
    readonly messageIds: readonly MessageId[];
  }) {
    const eligible = yield* readEligibleBotBatchResultsInTx(input);
    const cards = new Map<MessageId, TimelineBotBatchResultCard[]>();
    if (eligible.length === 0) return cards;

    const sql = yield* SqlClient.SqlClient;
    const authorizedIds = Option.getOrUndefined(
      encodeBatchIdList(eligible.map(({ batchRequestId }) => batchRequestId)),
    );
    if (authorizedIds === undefined) return cards;
    // Never read a Bot model, voice, persona, or the entire stored tool payload for a timeline card.
    // A batch is projected in full or not at all. SQLite length(TEXT) is not a UTF-8 byte cap.
    const rows = yield* sql<BatchDisplayRow>`
      WITH complete_batch AS (
        SELECT batch_request_id FROM exodus_bot_batch_items
        WHERE batch_request_id IN (SELECT value FROM json_each(${authorizedIds}))
        GROUP BY batch_request_id
        HAVING COUNT(*) <= ${MAX_ITEMS_PER_BATCH_RESULT}
          AND SUM(length(CAST(item_payload_json AS BLOB))) <= ${MAX_RECEIPT_BYTES}
      )
      SELECT item.batch_request_id AS batchRequestId, item.item_key AS itemKey, item.status,
             bot.bot_id AS botId, bot.name AS botName, bot.avatar,
             CASE WHEN item.status = 'failed' THEN json_extract(item.item_payload_json, '$.name') END AS failedName,
             item.error_code AS errorCode, item.error_message AS errorMessage
      FROM complete_batch AS complete
      JOIN exodus_bot_batch_items AS item ON item.batch_request_id = complete.batch_request_id
      LEFT JOIN exodus_bots AS bot ON item.status = 'succeeded' AND bot.bot_id = item.bot_id
      ORDER BY item.item_index, item.item_key
    `;
    const rowsByBatch = new Map<RequestId, BatchDisplayRow[]>();
    for (const row of rows) {
      const entries = rowsByBatch.get(row.batchRequestId);
      if (entries === undefined) rowsByBatch.set(row.batchRequestId, [row]);
      else entries.push(row);
    }
    for (const { batchRequestId, messageId } of eligible) {
      const items = rowsByBatch.get(batchRequestId);
      if (items === undefined) continue;
      const card = buildCard(batchRequestId, items);
      if (card === undefined) continue;
      const existing = cards.get(messageId);
      if (existing === undefined) cards.set(messageId, [card]);
      else existing.push(card);
    }
    return cards;
  },
);
