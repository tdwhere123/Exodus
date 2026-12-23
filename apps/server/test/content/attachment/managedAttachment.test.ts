import * as NodeServices from "@effect/platform-node/NodeServices";
import { ThreadId } from "@exodus/contracts/protocol/identity";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import { layerReaderDatabase } from "../../testkit/sqlite/SqliteRouting.ts";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";

import * as ServerConfig from "../../../src/platform/config/ServerConfig.ts";
import {
  attachmentFileExtension,
  createAttachmentId,
} from "../../../src/content/attachment/attachmentStore.ts";
import {
  AttachmentWriteError,
  copyManagedAttachmentFile,
  deleteThreadAttachments,
  deleteThreadHtmlAttachments,
  inspectManagedAttachment,
  writeManagedAttachmentBytes,
  writeManagedAttachmentText,
} from "../../../src/content/attachment/managedAttachment.ts";
import { HTML_RENDER_RESPONSE_CSP } from "../../../src/content/artifact/documentPolicy.ts";
import {
  assetResponseHeaders,
  RESTRICTED_ASSET_CSP,
} from "../../../src/transport/http/routes/assetResponseHeaders.ts";

it.effect("cleans partial writes and failed promotions and preserves the published sidecar", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "attachment-write-" });
    const destination = path.join(directory, "document.pdf.txt");
    yield* fs.writeFileString(destination, "original");
    const failure = PlatformError.systemError({
      _tag: "Unknown",
      module: "FileSystem",
      method: "write",
      pathOrDescriptor: destination,
    });
    const failedWrite = yield* writeManagedAttachmentText(
      {
        ...fs,
        writeFileString: (file) =>
          fs.writeFileString(file, "partial").pipe(Effect.andThen(Effect.fail(failure))),
      },
      path,
      destination,
      "replacement",
    ).pipe(Effect.flip);
    expect(failedWrite).toBeInstanceOf(AttachmentWriteError);
    expect(failedWrite.operation).toBe("write");
    const failedPromotion = yield* writeManagedAttachmentText(
      {
        ...fs,
        rename: () => Effect.fail(failure),
      },
      path,
      destination,
      "replacement",
    ).pipe(Effect.flip);
    expect(failedPromotion.operation).toBe("promote");
    expect(yield* fs.readFileString(destination)).toBe("original");
    expect(yield* fs.readDirectory(directory)).toEqual(["document.pdf.txt"]);
    yield* writeManagedAttachmentText(fs, path, destination, "replacement");
    expect(yield* fs.readFileString(destination)).toBe("replacement");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect(
  "stages binary writes and copies without leaving partial destination files on error",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "attachment-binary-" });
      const destination = path.join(directory, "image.png");
      const source = path.join(directory, "source.png");
      yield* fs.writeFile(source, new Uint8Array([1, 2, 3, 4]));
      const failure = PlatformError.systemError({
        _tag: "Unknown",
        module: "FileSystem",
        method: "write",
        pathOrDescriptor: destination,
      });
      const failedBytes = yield* writeManagedAttachmentBytes(
        {
          ...fs,
          writeFile: (file) =>
            fs.writeFile(file, new Uint8Array([9])).pipe(Effect.andThen(Effect.fail(failure))),
        },
        path,
        destination,
        new Uint8Array([5, 6]),
      ).pipe(Effect.flip);
      expect(failedBytes).toBeInstanceOf(AttachmentWriteError);
      expect(failedBytes.operation).toBe("write");
      const failedCopy = yield* copyManagedAttachmentFile(
        {
          ...fs,
          copyFile: (_src, dst) =>
            fs.writeFile(dst, new Uint8Array([9])).pipe(Effect.andThen(Effect.fail(failure))),
        },
        path,
        source,
        destination,
      ).pipe(Effect.flip);
      expect(failedCopy).toBeInstanceOf(AttachmentWriteError);
      expect(failedCopy.operation).toBe("write");
      expect(yield* fs.readDirectory(directory)).toEqual(["source.png"]);
      yield* copyManagedAttachmentFile(fs, path, source, destination);
      expect(Array.from(yield* fs.readFile(destination))).toEqual([1, 2, 3, 4]);
      yield* writeManagedAttachmentBytes(fs, path, destination, new Uint8Array([7, 8, 9]));
      expect(Array.from(yield* fs.readFile(destination))).toEqual([7, 8, 9]);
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
        Layer.provideMerge(layerReaderDatabase),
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
      expect(deleted.deletedCount).toBe(3);
      expect((yield* fs.readDirectory(attachmentsDir)).toSorted()).toEqual(
        [`${otherImage}.png`, `${roomHtml}.html`].toSorted(),
      );
    }).pipe(
      Effect.provide(
        ServerConfig.layerTest(process.cwd(), { prefix: "exodus-html-orphan-removal-" }).pipe(
          Layer.provideMerge(NodeServices.layer),
          Layer.provideMerge(layerReaderDatabase),
        ),
      ),
    ),
);

it.effect(
  "forces user-uploaded .html/.htm attachments to download with RESTRICTED_ASSET_CSP while preserving HtmlRender allow-scripts",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { attachmentsDir } = yield* ServerConfig.ServerConfig;
      const thread = ThreadId.make("thread:html-boundary");

      // User uploads normalize .html/.htm to .bin so they cannot impersonate hardened HtmlRender artifacts.
      expect(attachmentFileExtension("phish.html")).toBe(".bin");
      expect(attachmentFileExtension("phish.HTM")).toBe(".bin");

      const uploadedId = createAttachmentId(thread, attachmentFileExtension("phish.html"))!;
      const uploadedPath = path.join(attachmentsDir, `${uploadedId}.bin`);
      yield* fs.writeFileString(
        uploadedPath,
        "<html><script>top.location='https://evil.test'</script></html>",
      );

      const uploaded = yield* inspectManagedAttachment({
        _tag: "attachment",
        attachmentId: uploadedId,
        fileName: "phish.html",
        mimeType: "text/html",
        disposition: "inline",
      });
      expect(uploaded?.delivery.download).toBe(true);
      const uploadedHeaders = assetResponseHeaders(uploadedPath, {
        ...uploaded?.delivery,
        attachment: true,
      });
      expect(uploadedHeaders["Content-Disposition"]).toBe('attachment; filename="phish.html"');
      expect(uploadedHeaders["Content-Type"]).toBe("application/octet-stream");
      expect(uploadedHeaders["Content-Security-Policy"]).toBe(RESTRICTED_ASSET_CSP);

      // Even a legacy .htm attachment on disk must not render inline with script execution.
      const legacyHtmId = createAttachmentId(thread, "htm")!;
      const legacyHtmPath = path.join(attachmentsDir, `${legacyHtmId}.htm`);
      yield* fs.writeFileString(legacyHtmPath, "<html><script>alert(1)</script></html>");
      const legacyHtm = yield* inspectManagedAttachment({
        _tag: "attachment",
        attachmentId: legacyHtmId,
        disposition: "inline",
      });
      expect(legacyHtm?.delivery.download).toBe(true);
      expect(
        assetResponseHeaders(legacyHtmPath, { ...legacyHtm?.delivery, attachment: true })[
          "Content-Security-Policy"
        ],
      ).toBe(RESTRICTED_ASSET_CSP);

      // Hardened HtmlRender artifacts keep inline text/html with HTML_RENDER_RESPONSE_CSP.
      const renderId = createAttachmentId(thread, "html")!;
      const renderPath = path.join(attachmentsDir, `${renderId}.html`);
      yield* fs.writeFileString(renderPath, "<!doctype html><p>rendered</p>");
      const render = yield* inspectManagedAttachment({
        _tag: "attachment",
        attachmentId: renderId,
        disposition: "inline",
      });
      expect(render?.delivery.download).toBeUndefined();
      expect(render?.delivery.mimeType).toBe("text/html");
      expect(
        assetResponseHeaders(renderPath, { ...render?.delivery, attachment: true })[
          "Content-Security-Policy"
        ],
      ).toBe(HTML_RENDER_RESPONSE_CSP);
    }).pipe(
      Effect.provide(
        ServerConfig.layerTest(process.cwd(), { prefix: "exodus-html-csp-boundary-" }).pipe(
          Layer.provideMerge(NodeServices.layer),
          Layer.provideMerge(layerReaderDatabase),
        ),
      ),
    ),
);
