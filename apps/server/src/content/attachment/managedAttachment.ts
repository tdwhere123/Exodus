import type { AssetResource } from "@exodus/contracts/content";
import type { ThreadId } from "@exodus/contracts/protocol/identity";
import { hostPreviewMimeTypeFromExtension } from "@exodus/shared/filePreview";
import { IMAGE_DIMENSIONS_HEADER_BYTES, readImageDimensions } from "@exodus/shared/imageDimensions";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { openMediaFile, readMediaFileHeader } from "../media/MediaFile.ts";
import * as ServerConfig from "../../platform/config/ServerConfig.ts";
import { resolveAttachmentRelativePath } from "./attachmentPaths.ts";
import {
  parseThreadSegmentFromAttachmentId,
  parseAttachmentFileExtension,
  resolveAttachmentPathById,
  toSafeThreadAttachmentSegment,
} from "./attachmentStore.ts";

export class AttachmentWriteError extends Schema.TaggedError<AttachmentWriteError>()(
  "AttachmentWriteError",
  { operation: Schema.Literals(["stage", "write", "promote"]), cause: Schema.Defect() },
) {}

/** Publish a replacement only after all of its bytes are staged on the same filesystem. */
export const writeManagedAttachmentText = Effect.fn("AttachmentStore.writeText")(function* (
  fs: FileSystem.FileSystem,
  path: Pick<Path.Path, "dirname" | "basename">,
  destination: string,
  content: string,
) {
  const pending = yield* fs.makeTempFileScoped({
    directory: path.dirname(destination),
    prefix: path.basename(destination) + ".",
    suffix: ".part",
  }).pipe(Effect.mapError((cause) => new AttachmentWriteError({ operation: "stage", cause })));
  // File system cancellation can stop waiting for I/O while the OS is still writing.
  yield* fs.writeFileString(pending, content).pipe(
    Effect.mapError((cause) => new AttachmentWriteError({ operation: "write", cause })),
    Effect.uninterruptible,
  );
  yield* fs.rename(pending, destination).pipe(
    Effect.mapError((cause) => new AttachmentWriteError({ operation: "promote", cause })),
    Effect.uninterruptible,
  );
}, Effect.scoped);

/** Publish binary attachment bytes atomically via a same-directory staged temporary file. */
export const writeManagedAttachmentBytes = Effect.fn("AttachmentStore.writeBytes")(function* (
  fs: FileSystem.FileSystem,
  path: Pick<Path.Path, "dirname" | "basename">,
  destination: string,
  bytes: Uint8Array,
) {
  yield* fs.makeDirectory(path.dirname(destination), { recursive: true }).pipe(
    Effect.mapError((cause) => new AttachmentWriteError({ operation: "stage", cause })),
  );
  const pending = yield* fs.makeTempFileScoped({
    directory: path.dirname(destination),
    prefix: path.basename(destination) + ".",
    suffix: ".part",
  }).pipe(Effect.mapError((cause) => new AttachmentWriteError({ operation: "stage", cause })));
  yield* fs.writeFile(pending, bytes).pipe(
    Effect.mapError((cause) => new AttachmentWriteError({ operation: "write", cause })),
    Effect.uninterruptible,
  );
  yield* fs.rename(pending, destination).pipe(
    Effect.mapError((cause) => new AttachmentWriteError({ operation: "promote", cause })),
    Effect.uninterruptible,
  );
}, Effect.scoped);

/** Copy an attachment or sidecar through a same-directory staged file so failures never leave partial targets. */
export const copyManagedAttachmentFile = Effect.fn("AttachmentStore.copyFile")(function* (
  fs: FileSystem.FileSystem,
  path: Pick<Path.Path, "dirname" | "basename">,
  source: string,
  destination: string,
) {
  const pending = yield* fs.makeTempFileScoped({
    directory: path.dirname(destination),
    prefix: path.basename(destination) + ".",
    suffix: ".part",
  }).pipe(Effect.mapError((cause) => new AttachmentWriteError({ operation: "stage", cause })));
  yield* fs.copyFile(source, pending).pipe(
    Effect.mapError((cause) => new AttachmentWriteError({ operation: "write", cause })),
    Effect.uninterruptible,
  );
  yield* fs.rename(pending, destination).pipe(
    Effect.mapError((cause) => new AttachmentWriteError({ operation: "promote", cause })),
    Effect.uninterruptible,
  );
}, Effect.scoped);

export const openManagedAttachment = Effect.fn("AttachmentAccess.openManagedAttachment")(function* (
  attachmentId: string,
) {
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const candidate = resolveAttachmentPathById({
    attachmentsDir: config.attachmentsDir,
    attachmentId,
  });
  if (!candidate) return null;
  const root = yield* fs.realPath(config.attachmentsDir).pipe(Effect.orElseSucceed(() => null));
  if (root === null) return null;
  const canonical = path.join(root, path.basename(candidate));
  const file = yield* openMediaFile(canonical).pipe(Effect.orElseSucceed(() => null));
  return file?.info.nlink === 1n ? { file, path: canonical } : null;
});

const INLINE_VIDEO = /^video\/[\w!#$&^.+-]+$/i;
// Inline documents use the server-assigned extension.
const INLINE_DOCUMENTS: Readonly<Record<string, string>> = {
  svg: "image/svg+xml",
  pdf: "application/pdf",
  html: "text/html",
  htm: "text/html",
};

export const inspectManagedAttachment = Effect.fn("AttachmentAccess.inspectManagedAttachment")(
  function* (resource: Extract<AssetResource, { _tag: "attachment" }>) {
    const attachment = yield* openManagedAttachment(resource.attachmentId);
    if (attachment === null) return null;
    const path = yield* Path.Path;
    const extension = parseAttachmentFileExtension(resource.attachmentId);
    const dimensions =
      extension === null
        ? yield* readMediaFileHeader(
            attachment.path,
            attachment.file,
            IMAGE_DIMENSIONS_HEADER_BYTES,
          ).pipe(
            Effect.map(readImageDimensions),
            Effect.orElseSucceed(() => null),
          )
        : null;
    const declaredMime = resource.mimeType?.split(";", 1)[0]?.trim() ?? "";
    const isVideo = INLINE_VIDEO.test(declaredMime);
    const extensionMime =
      extension !== null
        ? (INLINE_DOCUMENTS[extension] ?? hostPreviewMimeTypeFromExtension(`.${extension}`))
        : null;
    // Html opens in the sandboxed frame unless the caller asks for a download.
    const inlineMime =
      resource.disposition === "attachment"
        ? null
        : extensionMime === "text/html" || resource.disposition === "inline"
          ? extensionMime
          : null;
    const mimeType = inlineMime ?? (isVideo ? declaredMime : resource.mimeType);
    const download =
      resource.disposition === "attachment" ||
      (extension !== null && !isVideo && inlineMime === null);
    return {
      suggestedName: resource.fileName ?? path.basename(attachment.path),
      dimensions,
      delivery: {
        ...(download ? { download: true } : {}),
        ...(resource.fileName !== undefined ? { fileName: resource.fileName } : {}),
        ...(mimeType !== undefined ? { mimeType } : {}),
      },
    };
  },
  Effect.scoped,
);

/** @public Accept exact attachment IDs from the thread's persisted history. */
export const deleteThreadAttachments = Effect.fn("AttachmentStore.deleteThreadAttachments")(
  function* (threadId: ThreadId, attachmentIds: Iterable<string>) {
    const config = yield* ServerConfig.ServerConfig;
    const fs = yield* FileSystem.FileSystem;
    const threadSegment = toSafeThreadAttachmentSegment(threadId);
    if (threadSegment === null) return;
    const ids = new Set(
      Array.from(attachmentIds).filter(
        (id) => parseThreadSegmentFromAttachmentId(id) === threadSegment,
      ),
    );
    if (!ids.size) return;
    const entries = yield* fs.readDirectory(config.attachmentsDir).pipe(
      Effect.catchIf(
        (error) => error.reason._tag === "NotFound",
        () => Effect.succeed([]),
      ),
    );
    for (const entry of entries) {
      const id = entry.split(".", 1)[0]!;
      if (!ids.has(id)) continue;
      const candidate = resolveAttachmentRelativePath({
        attachmentsDir: config.attachmentsDir,
        relativePath: entry,
      });
      if (candidate !== null) yield* fs.remove(candidate, { force: true });
    }
  },
);

/**
 * Deletes both projection-referenced thread attachments and any crash-orphaned
 * `html_render` files on disk scoped to `threadId`'s safe thread segment.
 */
export const deleteThreadHtmlAttachments = Effect.fn("AttachmentStore.deleteThreadHtmlAttachments")(
  function* (
    threadId: ThreadId,
    referencedAttachmentIds: Iterable<string> = [],
    protectedAttachmentIds: ReadonlySet<string> = new Set(),
  ) {
    const config = yield* ServerConfig.ServerConfig;
    const fs = yield* FileSystem.FileSystem;
    const threadSegment = toSafeThreadAttachmentSegment(threadId);
    if (threadSegment === null) return { deletedCount: 0, attachmentIds: [] as const };
    const explicitIds = new Set(
      Array.from(referencedAttachmentIds).filter(
        (id) => parseThreadSegmentFromAttachmentId(id) === threadSegment,
      ),
    );
    const removedIds = new Set<string>();
    const entries = yield* fs.readDirectory(config.attachmentsDir).pipe(
      Effect.catchIf(
        (error) => error.reason._tag === "NotFound",
        () => Effect.succeed([]),
      ),
    );
    let deleted = 0;
    for (const entry of entries) {
      const dotIndex = entry.indexOf(".");
      const id = dotIndex === -1 ? entry : entry.slice(0, dotIndex);
      if (parseThreadSegmentFromAttachmentId(id) !== threadSegment) continue;
      if (protectedAttachmentIds.has(id)) continue;
      const suffix = dotIndex === -1 ? "" : entry.slice(dotIndex).toLowerCase();
      const isHtmlFile =
        parseAttachmentFileExtension(id) === "html" || suffix === ".html" || suffix === ".html.txt";
      if (!explicitIds.has(id) && !isHtmlFile) continue;
      const candidate = resolveAttachmentRelativePath({
        attachmentsDir: config.attachmentsDir,
        relativePath: entry,
      });
      if (candidate !== null) {
        removedIds.add(id);
        yield* fs.remove(candidate, { force: true });
        deleted += 1;
      }
    }
    return { deletedCount: deleted, attachmentIds: [...removedIds] };
  },
);
