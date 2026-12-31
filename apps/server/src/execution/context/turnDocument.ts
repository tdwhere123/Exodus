// @effect-diagnostics nodeBuiltinImport:off -- verify the immutable receipt on its opened bytes.
import * as NodeCrypto from "node:crypto";
import type { RunId, ThreadId, BindingId } from "@exodus/contracts/protocol/identity";
import { SourceId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import * as ServerConfig from "../../platform/config/ServerConfig.ts";
import { SourceAuthorization } from "../../access/disclosure/SourceAuthorization.ts";
import { lookupFormalSource } from "../../source/reader/SourceReader.ts";
import { openMediaFile, readMediaFileHeader } from "../../content/media/MediaFile.ts";
import {
  parseAttachmentFileExtension,
  resolveAttachmentPathById,
} from "../../content/attachment/attachmentStore.ts";
import { canReadThreadAsset } from "../../content/attachment/threadAssetAuthorization.ts";
import type { DocumentPageQuery } from "../../content/attachment/documentPage.ts";
import { DocumentText } from "../../content/attachment/DocumentText.ts";

interface CurrentTurn {
  readonly threadId: ThreadId;
  readonly bindingId: BindingId;
  readonly bindingGeneration: number;
  readonly runId: RunId;
}
export const readTurnDocumentPage = Effect.fn("TurnDocument.readPage")(function* (
  turn: CurrentTurn,
  id: string,
  query: DocumentPageQuery,
) {
  const extension = parseAttachmentFileExtension(id);
  if (!extension || !/^(xlsx|docx|pptx|odt|ods|odp|rtf|epub|ipynb)$/.test(extension)) return;
  const config = Option.getOrUndefined(yield* Effect.serviceOption(ServerConfig.ServerConfig));
  const documents = Option.getOrUndefined(yield* Effect.serviceOption(DocumentText));
  if (!config || !documents) return;
  const sql = yield* SqlClient.SqlClient;
  const auth = yield* SourceAuthorization;
  const receipt = Effect.gen(function* () {
    const viewer = yield* auth.readLiveCallerByThread(turn.threadId);
    if (
      !viewer ||
      viewer.bindingId !== turn.bindingId ||
      viewer.generation !== turn.bindingGeneration ||
      (viewer.kind !== "bot_main" && viewer.kind !== "bot_fork")
    )
      return;
    const [origin] = yield* sql<{ readonly present: number }>`
      SELECT 1 AS present FROM exodus_runs run
      JOIN exodus_messages msg ON msg.thread_id = run.thread_id AND msg.run_id = run.run_id
        AND msg.message_id = json_extract(run.payload_json, '$.userMessageId') AND msg.role = 'user'
      JOIN json_each(msg.payload_json, '$.attachments') attached
      WHERE run.thread_id = ${turn.threadId} AND run.run_id = ${turn.runId}
        AND json_extract(attached.value, '$.id') = ${id} LIMIT 1
    `;
    if (
      !origin ||
      !(yield* canReadThreadAsset({
        attachmentId: id,
        viewerBindingId: viewer.bindingId,
        viewerBotId: viewer.botId,
      }))
    )
      return;
    const source = yield* lookupFormalSource(SourceId.make("attachment:" + id));
    if (
      !source ||
      source.author.kind !== "user" ||
      source.metadata?.location?.kind !== "managed_attachment" ||
      source.metadata.location.attachmentId !== id ||
      source.deletedAt !== null ||
      source.publicationStatus !== "committed" ||
      source.locator.kind !== "thread_message" ||
      source.locator.threadId !== turn.threadId
    )
      return;
    if ((yield* auth.authorizeSourceRead(viewer, source)).decision !== "allow") return;
    return source.digest;
  });
  const digest = yield* receipt;
  if (!digest) return;
  const path = resolveAttachmentPathById({
    attachmentsDir: config.attachmentsDir,
    attachmentId: id,
  });
  if (!path) return;
  const bytes = yield* Effect.scoped(
    Effect.gen(function* () {
      const file = yield* openMediaFile(path);
      if (!file || file.info.size > 16n * 1024n * 1024n) return;
      const data = yield* readMediaFileHeader(path, file, Number(file.info.size));
      if (NodeCrypto.createHash("sha256").update(data).digest("hex") !== digest) return;
      return data;
    }),
  );
  if (!bytes) return;
  const page = yield* documents.readPage(bytes, "." + extension, query);
  // Never report parser details when the receipt has been revoked.
  return (yield* receipt) === digest ? { page } : undefined;
});
