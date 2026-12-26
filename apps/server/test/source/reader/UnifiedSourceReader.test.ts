import * as NodeServices from "@effect/platform-node/NodeServices";
import { Revision, SourceId } from "@exodus/contracts/protocol/identity";
import { symlinksSupported } from "@exodus/shared/testing/symlinks";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../../../src/platform/config/ServerConfig.ts";
import { mainMessageDigest } from "../../../src/source/reader/mainMessageSources.ts";
import { lookupFormalSource } from "../../../src/source/reader/SourceReader.ts";
import { createFormalSource } from "../../../src/source/reader/sourceStore.ts";
import {
  openAuthorizedMediaStream,
  readUnifiedBodyPage,
} from "../../../src/source/reader/UnifiedSourceReader.ts";
import {
  grantProject,
  layer,
  mainCaller,
  projectA,
  revokeProject,
  seedMainBot,
} from "../../access/session/Authorization.testkit.ts";

const now = "2026-11-21T00:00:00.000Z";
const filesystemLayer = ServerConfig.layerTest(process.cwd(), {
  prefix: "unified-source-reader-",
}).pipe(Layer.provideMerge(NodeServices.layer));
const testLayer = layer.pipe(Layer.provideMerge(filesystemLayer));

it.effect.skipIf(!symlinksSupported)(
  "rejects project_file symlink escapes outside workspace_root while reading legitimate project files",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;

      yield* seedMainBot();
      yield* grantProject("req-usr-symlink");

      const workspaceRoot = yield* fs.makeTempDirectoryScoped({ prefix: "usr-workspace-" });
      const outsideRoot = yield* fs.makeTempDirectoryScoped({ prefix: "usr-outside-" });

      yield* sql`
        INSERT INTO exodus_projects (
          project_id, title, workspace_root, scripts_json, created_at, updated_at
        ) VALUES (${projectA}, 'Project A', ${workspaceRoot}, '[]', ${now}, ${now})
      `;

      // Legitimate regular file inside workspace_root.
      const normalId = SourceId.make("src:usr:normal-file");
      const normalText = "hello from workspace";
      yield* fs.writeFileString(path.join(workspaceRoot, "README.md"), normalText);
      yield* createFormalSource({
        sourceId: normalId,
        revision: Revision.make(1),
        owner: { kind: "project", projectId: projectA },
        locator: { kind: "project_file", projectId: projectA, path: "README.md" },
        digest: mainMessageDigest(normalText),
        author: { kind: "user" },
        publicationStatus: "committed",
        createdAt: now,
      });
      const normalSource = yield* lookupFormalSource(normalId);
      if (normalSource === undefined) return yield* Effect.die("missing normalSource");

      const normalPage = yield* readUnifiedBodyPage(normalSource, { offset: 0, limit: 100 });
      expect(normalPage).toEqual({ kind: "page", text: normalText, hasMore: false });

      // Symlink inside workspace_root pointing outside, with matching digest.
      const escapeTextId = SourceId.make("src:usr:escape-text");
      const secretText = "top-secret-outside-content";
      const outsideFile = path.join(outsideRoot, "secret.txt");
      yield* fs.writeFileString(outsideFile, secretText);
      yield* fs.symlink(outsideFile, path.join(workspaceRoot, "escape.txt"));

      yield* createFormalSource({
        sourceId: escapeTextId,
        revision: Revision.make(1),
        owner: { kind: "project", projectId: projectA },
        locator: { kind: "project_file", projectId: projectA, path: "escape.txt" },
        digest: mainMessageDigest(secretText),
        author: { kind: "user" },
        publicationStatus: "committed",
        createdAt: now,
      });
      const escapeTextSource = yield* lookupFormalSource(escapeTextId);
      if (escapeTextSource === undefined) return yield* Effect.die("missing escapeTextSource");

      expect(yield* readUnifiedBodyPage(escapeTextSource, { offset: 0, limit: 100 })).toEqual({
        kind: "not_found",
      });

      // Media symlink escape via openAuthorizedMediaStream, even with matching sha256.
      const escapeMediaId = SourceId.make("src:usr:escape-media");
      const secretBytes = Buffer.from("secret-media-bytes");
      const outsideMedia = path.join(outsideRoot, "secret.png");
      yield* fs.writeFile(outsideMedia, secretBytes);
      yield* fs.symlink(outsideMedia, path.join(workspaceRoot, "escape.png"));
      const mediaSha256 = mainMessageDigest(secretBytes.toString("utf8"));

      yield* createFormalSource({
        sourceId: escapeMediaId,
        revision: Revision.make(1),
        owner: { kind: "project", projectId: projectA },
        locator: { kind: "project_file", projectId: projectA, path: "escape.png" },
        digest: mediaSha256,
        author: { kind: "user" },
        publicationStatus: "committed",
        metadata: {
          resourceKind: "image",
          mimeType: "image/png",
          byteSize: secretBytes.byteLength,
          filename: "escape.png",
          sha256: mediaSha256,
          location: { kind: "project_relative", projectId: projectA, relativePath: "escape.png" },
        },
        createdAt: now,
      });

      expect(yield* openAuthorizedMediaStream(mainCaller, escapeMediaId, Revision.make(1))).toEqual(
        { kind: "not_found" },
      );
    }).pipe(Effect.provide(testLayer)),
);

it.effect("distinguishes empty files from absence and rejects stale or revoked media ranges", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* seedMainBot();
    yield* grantProject("media-grant");
    const root = yield* fs.makeTempDirectoryScoped();
    yield* sql`
      INSERT INTO exodus_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
      VALUES (${projectA}, 'Project', ${root}, '[]', ${now}, ${now})
    `;
    const publish = Effect.fn("UnifiedReaderTest.publish")(function* (name: string, text: string) {
      const sourceId = SourceId.make(name);
      yield* fs.writeFileString(path.join(root, name), text);
      yield* createFormalSource({
        sourceId,
        revision: Revision.make(1),
        owner: { kind: "project", projectId: projectA },
        locator: { kind: "project_file", projectId: projectA, path: name },
        author: { kind: "user" },
        digest: mainMessageDigest(text),
        publicationStatus: "committed",
        createdAt: now,
        metadata: {
          resourceKind: "text",
          mimeType: "text/plain",
          byteSize: text.length,
          location: { kind: "project_relative", projectId: projectA, relativePath: name },
        },
      });
      const source = yield* lookupFormalSource(sourceId);
      if (!source) throw new Error("missing source");
      const stream = yield* openAuthorizedMediaStream(mainCaller, sourceId, source.revision);
      if (stream.kind !== "stream") throw new Error(stream.kind);
      return { source, stream };
    });
    const empty = yield* publish("empty", "");
    const range = { offset: 0, limit: 10 };
    expect(yield* readUnifiedBodyPage(empty.source, range)).toEqual({
      kind: "page",
      text: "",
      hasMore: false,
    });
    expect(yield* empty.stream.read(0, 10)).toHaveLength(0);
    yield* fs.remove(path.join(root, "empty"));
    expect(yield* readUnifiedBodyPage(empty.source, range)).toEqual({ kind: "not_found" });
    for (const name of ["replace", "overwrite", "revoke"]) {
      const { stream } = yield* publish(name, "abcd");
      expect(new TextDecoder().decode(yield* stream.read(0, 2))).toBe("ab");
      const file = path.join(root, name);
      if (name === "replace") {
        yield* fs.writeFileString(file + ".next", "wxyz");
        yield* fs.rename(file + ".next", file);
      } else if (name === "overwrite") {
        yield* fs.writeFileString(file, "wxyz");
      } else {
        yield* revokeProject("media-revoked");
      }
      expect(yield* Effect.flip(stream.read(2, 2))).toEqual({ _tag: "internal_fault" });
    }
  }).pipe(Effect.provide(testLayer)),
);
