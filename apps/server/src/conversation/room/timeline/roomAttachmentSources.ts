import { ChatAttachment, ChatAttachmentId } from "@exodus/contracts/content";
import type { RoomMessage } from "@exodus/contracts/conversation";
import { Revision, SourceId } from "@exodus/contracts/protocol/identity";
import { SourceResourceMetadata } from "@exodus/contracts/source";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { readAttachmentMetadata } from "../../../content/attachment/attachmentSources.ts";
import {
  parseThreadSegmentFromAttachmentId,
  parseAttachmentFileExtension,
  createAttachmentId,
  toSafeThreadAttachmentSegment,
  planAttachmentClaim,
  resolveAttachmentPath,
  createDeterministicAttachmentId,
  PENDING_ATTACHMENT_THREAD_SEGMENT,
} from "../../../content/attachment/attachmentStore.ts";
import { copyManagedAttachmentFile } from "../../../content/attachment/managedAttachment.ts";
import { ServerConfig } from "../../../platform/config/ServerConfig.ts";
import { createFormalSource, roomAttachmentKey } from "../../../source/reader/sourceStore.ts";

export interface RoomAttachment {
  readonly attachmentId: string;
  readonly metadata: SourceResourceMetadata & { readonly sha256: string };
}

type Parent = Pick<RoomMessage, "messageId" | "sourceId" | "author" | "roomId" | "createdAt">;

export const registerRoomAttachments = Effect.fn("RoomSources.registerAttachments")(function* (
  parent: Parent,
  attachments: ReadonlyArray<RoomAttachment>,
) {
  for (const { attachmentId, metadata } of attachments) {
    yield* createFormalSource({
      sourceId: SourceId.make(roomAttachmentKey(parent.messageId, attachmentId)),
      owner: { kind: "room", roomId: parent.roomId },
      locator: {
        kind: "room_message",
        roomId: parent.roomId,
        messageId: parent.messageId,
        attachmentId,
      },
      author: parent.author,
      revision: Revision.make(1),
      digest: metadata.sha256,
      publicationStatus: "committed",
      createdAt: parent.createdAt,
      metadata: { ...metadata, parentSourceId: parent.sourceId },
    });
  }
});

export const decodeRoomAttachments = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Array(ChatAttachment)),
);

const invalid = { _tag: "target_invalidated" } as const;
const isResourceMetadata = Schema.is(SourceResourceMetadata);

// Each delivery claims its own copy later. Preserve one independent Room copy
// now, before a pending-upload sweep or a member's thread deletion can remove it.
const stageRoomUpload = Effect.fn("RoomSources.stageUpload")(function* (
  attachmentsDir: string,
  roomId: string,
  attachment: ChatAttachment,
  staged: Map<string, string>,
) {
  const claim = planAttachmentClaim({
    attachmentsDir,
    threadId: `room-${roomId}`,
    attachmentId: attachment.id,
  });
  if (!claim.ok || resolveAttachmentPath({ attachmentsDir, attachment }) !== claim.currentPath) {
    return yield* Effect.fail(invalid);
  }
  const file = yield* copyRoomUpload(
    attachmentsDir,
    { id: claim.finalId, staged },
    attachment,
    attachment,
    null,
  );
  if (!file) return yield* Effect.fail(invalid);
  return file;
});

export const prepareRoomUploads = Effect.fn("RoomSources.prepareUploads")(function* (
  roomId: string,
  attachments: ReadonlyArray<ChatAttachment>,
  staged: Map<string, string>,
) {
  if (!attachments.length) return [];
  const { attachmentsDir } = yield* ServerConfig;
  const unique = new Map(attachments.map((attachment) => [attachment.id, attachment]));
  if (unique.size !== attachments.length) return yield* Effect.fail(invalid);
  return yield* Effect.forEach(attachments, (attachment) =>
    stageRoomUpload(attachmentsDir, roomId, attachment, staged),
  ).pipe(Effect.mapError(() => invalid));
});

// A replay can win after preparation. Only remove files proven unused.
export const releaseUnusedRoomUploads = Effect.fn("RoomSources.releaseUploads")(function* (
  staged: ReadonlyMap<string, string>,
) {
  if (!staged.size) return;
  const sql = yield* SqlClient.SqlClient;
  const fs = yield* FileSystem.FileSystem;
  for (const [id, path] of staged) {
    const retained = yield* Effect.result(sql`
      SELECT 1 FROM exodus_source_refs
      WHERE owner_kind = 'room' AND json_extract(metadata_json, '$.location.kind') = 'managed_attachment'
        AND json_extract(metadata_json, '$.location.attachmentId') = ${id} LIMIT 1
    `);
    if (retained._tag === "Success" && !retained.success.length) {
      yield* fs.remove(path, { force: true }).pipe(Effect.ignore);
    }
  }
});

// Recovery reads the durable native message, never partial streaming arguments.
export const readRoomNativeAttachments = Effect.fn("RoomSources.readNativeAttachments")(function* (
  attachmentsDir: string | undefined,
  roomId: string,
  threadId: string,
  json: string,
  staged: Map<string, string>,
) {
  const attachments = yield* decodeRoomAttachments(json);
  if (!attachments.length) return [];
  if (!attachmentsDir) return yield* Effect.die("Room attachment storage unavailable");
  const files = new Map<string, RoomAttachment>();
  for (const attachment of attachments) {
    if (files.has(attachment.id)) continue;
    const id = createAttachmentId(
      `room-${roomId}`,
      parseAttachmentFileExtension(attachment.id) ?? undefined,
    );
    if (!id) continue;
    const copy = yield* copyRoomUpload(
      attachmentsDir,
      { id, staged },
      attachment,
      attachment,
      threadId,
    );
    if (copy) files.set(attachment.id, copy);
  }
  return Array.from(files.values());
});

// An upgrade can restart after promoting files but before committing its ledger.
// Reuse the same Room path for a given original, regardless of the surviving claim.
export const copyRoomUpload = Effect.fn("RoomSources.copyUpload")(function* (
  attachmentsDir: string,
  target: Pick<Parent, "roomId" | "messageId"> | { id: string; staged: Map<string, string> },
  upload: ChatAttachment,
  source: ChatAttachment,
  threadId: string | null,
) {
  const segment =
    threadId === null ? PENDING_ATTACHMENT_THREAD_SEGMENT : toSafeThreadAttachmentSegment(threadId);
  if (!segment || parseThreadSegmentFromAttachmentId(source.id) !== segment) return undefined;
  const sourcePath = resolveAttachmentPath({ attachmentsDir, attachment: source });
  if (!sourcePath) return undefined;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const actual = yield* fs.realPath(sourcePath).pipe(
    Effect.catchIf(
      (error) => error.reason._tag === "NotFound",
      () => Effect.undefined,
    ),
  );
  if (
    !actual ||
    actual !== path.join(yield* fs.realPath(attachmentsDir), path.basename(sourcePath))
  )
    return undefined;
  let id: string;
  if ("staged" in target) {
    id = target.id;
  } else {
    const key = roomAttachmentKey(target.messageId, upload.id);
    const base = createDeterministicAttachmentId(`room-${target.roomId}`, key);
    if (!base) return undefined;
    const extension = parseAttachmentFileExtension(upload.id);
    id = extension ? `${base}-${extension}` : base;
  }
  const copy = { ...upload, id: ChatAttachmentId.make(id) };
  const destination = resolveAttachmentPath({ attachmentsDir, attachment: copy });
  if (!destination) return undefined;
  const info = yield* fs.stat(sourcePath);
  if (info.type !== "File" || Number(info.size) !== upload.sizeBytes) return undefined;
  yield* copyManagedAttachmentFile(fs, path, sourcePath, destination).pipe(
    Effect.tap(() =>
      Effect.sync(() => {
        if ("staged" in target) target.staged.set(copy.id, destination);
      }),
    ),
    Effect.uninterruptible,
  );
  const metadata = yield* readAttachmentMetadata(attachmentsDir, copy);
  if (!metadata || !isResourceMetadata(metadata)) return undefined;
  return { attachmentId: upload.id, metadata };
});
