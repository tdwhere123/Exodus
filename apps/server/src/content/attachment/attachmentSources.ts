// @effect-diagnostics nodeBuiltinImport:off -- Stream the attachment hash without holding the bytes in the message transaction.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";

import type { ChatAttachment } from "@exodus/contracts/content";
import { MessageId, Revision, SourceId, type ThreadId } from "@exodus/contracts/protocol/identity";
import type {
  FormalSourceStatus,
  SourceAuthor,
  SourceOwner,
  SourceRef,
} from "@exodus/contracts/source";
import { readImageDimensions } from "@exodus/shared/imageDimensions";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../../platform/config/ServerConfig.ts";
import { resolveAttachmentPath } from "./attachmentStore.ts";

const sha256File = (path: string) =>
  Effect.tryPromise({
    try: () =>
      new Promise<string>((resolve, reject) => {
        const hash = NodeCrypto.createHash("sha256");
        const stream = NodeFS.createReadStream(path);
        stream.on("data", (chunk) => {
          hash.update(chunk);
        });
        stream.on("error", reject);
        stream.on("end", () => resolve(hash.digest("hex")));
      }),
    catch: () => ({ _tag: "internal_fault" as const }),
  });

function resourceKind(mimeType: string) {
  const mime = mimeType.toLowerCase();
  if (mime.startsWith("image/")) return "image" as const;
  if (mime.startsWith("audio/")) return "audio" as const;
  if (mime.startsWith("video/")) return "video" as const;
  if (mime === "application/pdf" || mime.startsWith("text/")) return "document" as const;
  return "binary" as const;
}

const attachmentSourceId = (attachmentId: string) => SourceId.make(`attachment:${attachmentId}`);

/** Describe one managed attachment so composition can insert its formal source. */
export const describeManagedAttachment = Effect.fn("AttachmentSources.describe")(function* (input: {
  readonly attachment: ChatAttachment;
  readonly threadId: ThreadId;
  readonly parentSourceId: SourceId;
  readonly owner: SourceOwner;
  readonly author: SourceAuthor;
  readonly publicationStatus: FormalSourceStatus;
  readonly createdAt: string;
}) {
  const sql = yield* SqlClient.SqlClient;
  const sourceId = attachmentSourceId(input.attachment.id);
  const existing = yield* sql<{ readonly present: number }>`
    SELECT 1 AS present FROM exodus_source_refs WHERE source_id = ${sourceId} LIMIT 1
  `;
  if (existing.length > 0) return Option.none();
  const config = yield* ServerConfig.ServerConfig;
  const metadata = yield* readAttachmentMetadata(config.attachmentsDir, input.attachment);
  if (!metadata) return Option.none();
  return Option.some({
    sourceId,
    revision: Revision.make(1),
    owner: input.owner,
    locator: {
      kind: "thread_message" as const,
      threadId: input.threadId,
      messageId: MessageId.make(input.attachment.id),
    },
    digest: metadata.sha256,
    author: input.author,
    publicationStatus: input.publicationStatus,
    createdAt: input.createdAt,
    metadata: { ...metadata, parentSourceId: input.parentSourceId },
  } satisfies Omit<SourceRef, "deletedAt">);
});

export const readAttachmentMetadata = Effect.fn("AttachmentSources.readMetadata")(function* (
  attachmentsDir: string,
  attachment: ChatAttachment,
) {
  const path = resolveAttachmentPath({ attachmentsDir, attachment });
  if (path === null) return undefined;
  const fs = yield* FileSystem.FileSystem;
  const info = yield* fs.stat(path).pipe(
    Effect.catchIf(
      (error) => error.reason._tag === "NotFound",
      () => Effect.undefined,
    ),
  );
  if (info === undefined || info.type !== "File" || Number(info.size) !== attachment.sizeBytes)
    return undefined;
  const sha256 = yield* sha256File(path);
  const kind = resourceKind(attachment.mimeType);
  const dimensions =
    kind === "image"
      ? yield* fs.readFile(path).pipe(
          Effect.map((bytes) => readImageDimensions(bytes)),
          Effect.orElseSucceed(() => null),
        )
      : null;
  return {
    resourceKind: kind,
    mimeType: attachment.mimeType.toLowerCase(),
    byteSize: attachment.sizeBytes,
    filename: attachment.name,
    sha256,
    ...(dimensions?.width === undefined ? {} : { width: dimensions.width }),
    ...(dimensions?.height === undefined ? {} : { height: dimensions.height }),
    location: { kind: "managed_attachment" as const, attachmentId: attachment.id },
  };
});
