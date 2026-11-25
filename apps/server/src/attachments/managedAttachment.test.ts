import * as NodeServices from "@effect/platform-node/NodeServices";
import { ThreadId } from "@exodus/contracts";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import { createAttachmentId } from "./attachmentStore.ts";
import { deleteThreadAttachments } from "./managedAttachment.ts";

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
