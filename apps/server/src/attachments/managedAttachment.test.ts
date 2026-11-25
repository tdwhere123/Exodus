import * as NodeServices from "@effect/platform-node/NodeServices";
import { ThreadId } from "@exodus/contracts";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import { createAttachmentId } from "./attachmentStore.ts";
import { deleteThreadAttachments, deleteThreadHtmlAttachments } from "./managedAttachment.ts";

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
