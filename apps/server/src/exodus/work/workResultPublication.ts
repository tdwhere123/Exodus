import type { MessageId, RunId, ThreadId } from "@exodus/contracts";
import { Revision, SourceId, type WorkItem } from "@exodus/contracts/exodus";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { mainMessageDigest } from "../sources/mainMessageSources.ts";
import { createFormalSource } from "../sources/sourceStore.ts";

// Call inside the transaction that settles the Attempt. Projection upserts retain the
// row's original insertion order across streaming updates and wall-clock changes.
export const publishCompletedWorkResultInTx = Effect.fn("WorkResultPublication.publish")(function* (
  threadId: ThreadId,
  workItem: WorkItem,
  runId: RunId,
  now: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const [message] = yield* sql<{ id: MessageId; text: string }>`
      SELECT message_id AS id, json_extract(payload_json, '$.text') AS text
      FROM orchestration_v2_projection_messages
      WHERE run_id = ${runId} AND thread_id = ${threadId} AND role = 'assistant'
        AND streaming = 0 AND length(trim(json_extract(payload_json, '$.text'))) > 0
      ORDER BY rowid DESC LIMIT 1
    `;
  if (message === undefined) return null;
  const sourceId = SourceId.make(`worker-result:${message.id}`);
  const revision = Revision.make(1);
  yield* createFormalSource({
    sourceId,
    revision,
    digest: mainMessageDigest(message.text),
    owner: { kind: "restricted_work", workItemId: workItem.workItemId },
    locator: { kind: "thread_message", threadId, messageId: message.id },
    author: { kind: "bot", botId: workItem.responsibleBotId },
    publicationStatus: "committed",
    createdAt: now,
  });
  return { sourceId, revision };
});
