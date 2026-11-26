import * as NodeServices from "@effect/platform-node/NodeServices";
import { ThreadId } from "@exodus/contracts";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";

import * as ServerConfig from "../config.ts";
import { createAttachmentId } from "./attachmentStore.ts";
import {
  AttachmentWriteError,
  deleteThreadAttachments,
  deleteThreadHtmlAttachments,
  writeManagedAttachmentText,
} from "./managedAttachment.ts";

it.effect("cleans partial writes and failed promotions and preserves the published sidecar", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "attachment-write-" });
    const destination = path.join(directory, "document.pdf.txt");
    yield* fs.writeFileString(destination, "original");
    const failure = PlatformError.systemError({
      _tag: "Unknown", module: "FileSystem", method: "write", pathOrDescriptor: destination,
    });
    const failedWrite = yield* writeManagedAttachmentText({
      ...fs,
      writeFileString: (file) => fs.writeFileString(file, "partial").pipe(
        Effect.andThen(Effect.fail(failure)),
      ),
    }, path, destination, "replacement").pipe(Effect.flip);
    expect(failedWrite).toBeInstanceOf(AttachmentWriteError);
    expect(failedWrite.operation).toBe("write");
    const failedPromotion = yield* writeManagedAttachmentText({
      ...fs, rename: () => Effect.fail(failure),
    }, path, destination, "replacement").pipe(Effect.flip);
    expect(failedPromotion.operation).toBe("promote");
    expect(yield* fs.readFileString(destination)).toBe("original");
    expect(yield* fs.readDirectory(directory)).toEqual(["document.pdf.txt"]);
    yield* writeManagedAttachmentText(fs, path, destination, "replacement");
    expect(yield* fs.readFileString(destination)).toBe("replacement");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("deletes the thread's exact attachments and sidecars and tolerates retries", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const { attachmentsDir } = yield* ServerConfig.ServerConfig;
    const thread = ThreadId.make("thread:original");
    const owned = createAttachmentId(thread, "html")!;
    const orphan = createAttachmentId(thread, "pdf")!;
    const omitted = createAttachmentId(thread, "html")!;
    const other = createAttachmentId("thread:other", "html")!;
    const files = [
      `${owned}.html`,
      `${owned}.html.txt`,
      `${orphan}.pdf.txt`,
      `${omitted}.html`,
      `${other}.html`,
    ];
    for (const file of files)
      yield* fs.writeFileString(path.join(attachmentsDir, file), "attachment");
    const cleanup = deleteThreadAttachments(thread, [owned, orphan, other, "../outside"]);
    yield* cleanup;
    yield* cleanup;
    expect((yield* fs.readDirectory(attachmentsDir)).toSorted()).toEqual(
      [`${omitted}.html`, `${other}.html`].toSorted(),
    );
  }).pipe(
    Effect.provide(
      ServerConfig.layerTest(process.cwd(), { prefix: "exodus-attachment-removal-" }).pipe(
        Layer.provideMerge(NodeServices.layer),
      ),
    ),
  ),
);

it.effect(
  "deleteThreadHtmlAttachments cleans crash-orphaned HTML files for the thread while preserving other threads",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { attachmentsDir } = yield* ServerConfig.ServerConfig;
      const thread = ThreadId.make("thread:private-a");
      const orphanHtml = createAttachmentId(thread, "html")!;
      const referencedHtml = createAttachmentId(thread, "html")!;
      const otherImage = createAttachmentId(thread)!;
      const roomHtml = createAttachmentId(ThreadId.make("thread:room-shared"), "html")!;
      for (const file of [
        `${orphanHtml}.html`,
        `${orphanHtml}.html.txt`,
        `${referencedHtml}.html`,
        `${otherImage}.png`,
        `${roomHtml}.html`,
      ]) {
        yield* fs.writeFileString(path.join(attachmentsDir, file), "payload");
      }

      const deleted = yield* deleteThreadHtmlAttachments(thread, [referencedHtml]);
      expect(deleted).toBe(3);
      expect((yield* fs.readDirectory(attachmentsDir)).toSorted()).toEqual(
        [`${otherImage}.png`, `${roomHtml}.html`].toSorted(),
      );
    }).pipe(
      Effect.provide(
        ServerConfig.layerTest(process.cwd(), { prefix: "exodus-html-orphan-removal-" }).pipe(
          Layer.provideMerge(NodeServices.layer),
        ),
      ),
    ),
);
