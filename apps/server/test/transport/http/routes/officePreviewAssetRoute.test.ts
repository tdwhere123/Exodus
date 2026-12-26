// @effect-diagnostics nodeBuiltinImport:off -- tests stage executable fake soffice scripts and inspect asset responses over HTTP.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpPlatform from "@effect/platform-node/NodeHttpPlatform";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@exodus/shared/HostProcess";
import { ThreadId } from "@exodus/contracts/protocol/identity";
import { describe, expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { layerTestAdmission } from "../../../host/admission/resourceAdmission.testkit.ts";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { HttpClient, HttpClientRequest, HttpRouter } from "effect/http";

import {
  layerAssetFavicon,
  layerAssetTurnItems,
  layerAssetWorkspace,
} from "../../../../src/composition/startup/startupPorts.ts";
import { ASSET_ROUTE_PREFIX, issueAssetUrl } from "../../../../src/content/media/AssetAccess.ts";
import * as AssetSigner from "../../../../src/content/media/AssetSigner.ts";
import * as NativeAppIconResolver from "../../../../src/content/media/NativeAppIconResolver.ts";
import * as WorkspacePreviewRevisions from "../../../../src/content/media/WorkspacePreviewRevisions.ts";
import * as ServerSecretStore from "../../../../src/access/secrets/ServerSecretStore.ts";
import { ProjectionStoreV2 } from "../../../../src/execution/projection/ProjectionStore.ts";
import * as ServerConfig from "../../../../src/platform/config/ServerConfig.ts";
import { RESTRICTED_ASSET_CSP } from "../../../../src/transport/http/routes/assetResponseHeaders.ts";
import * as ServerHttp from "../../../../src/transport/http/routes/http.ts";
import * as ExodusProjectFileLoader from "../../../../src/workspace/project/store/ExodusProjectFileLoader.ts";
import * as ProjectFaviconResolver from "../../../../src/workspace/project/store/ProjectFaviconResolver.ts";
import * as RepositoryIdentityResolver from "../../../../src/workspace/project/store/RepositoryIdentityResolver.ts";
import * as WorkspacePaths from "../../../../src/workspace/files/fs/WorkspacePaths.ts";
import * as BuiltInDrivers from "../../../../src/composition/drivers/sourceControlBuiltInDrivers.ts";
import { layerReaderDatabase } from "../../../testkit/sqlite/SqliteRouting.ts";

const VALID_PDF = "%PDF-1.4\n1 0 obj << >> endobj\n%%EOF\n";

const makeAssetRouteServices = (root: string, pathEnv: string) => {
  const layerConfig = ServerConfig.layerTest(root, `${root}/server-state`);
  const layerBase = Layer.mergeAll(
    layerReaderDatabase,
    NodeHttpPlatform.layer,
    Layer.mock(ProjectionStoreV2)({
      getTurnItem: () => Effect.succeed(null),
    }),
    layerConfig,
    WorkspacePaths.layer,
    ProjectFaviconResolver.layer.pipe(
      Layer.provide(WorkspacePaths.layer),
      Layer.provide(ExodusProjectFileLoader.layer),
    ),
    NativeAppIconResolver.layer.pipe(Layer.provide(layerConfig)),
    AssetSigner.layer.pipe(
      Layer.provideMerge(ServerSecretStore.layer.pipe(Layer.provide(layerConfig))),
    ),
    WorkspacePreviewRevisions.layer,
    Layer.succeed(BuiltInDrivers.SourceControlDrivers, BuiltInDrivers.fromEntries([])),
    Layer.mock(RepositoryIdentityResolver.RepositoryIdentityResolver)({
      resolve: () => Effect.succeed(null),
    }),
    Layer.succeed(HostProcess.Environment, { PATH: pathEnv }),
  ).pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

  return Layer.mergeAll(layerAssetWorkspace, layerAssetFavicon, layerAssetTurnItems).pipe(
    Layer.provideMerge(layerBase),
  );
};

const buildAssetHttpClient = Effect.fn("OfficePreviewHttpTest.buildAssetHttpClient")(function* (
  root: string,
  pathEnv: string,
) {
  const layerAccess = makeAssetRouteServices(root, pathEnv);
  const services = yield* Layer.build(
    HttpRouter.serve(ServerHttp.layerAssetRoute, {
      disableListenLog: true,
      disableLogger: true,
    }).pipe(
      Layer.provideMerge(layerTestAdmission()),
      Layer.provideMerge(layerAccess),
      Layer.provideMerge(NodeHttpServer.layerTest),
    ),
  );
  const client = Context.get(services, HttpClient.HttpClient);
  return {
    services,
    request: (resource: string, options?: HttpClientRequest.Options) =>
      client.execute(HttpClientRequest.make(options?.method ?? "GET")(resource, options)),
  };
});

const writeFakeSoffice = Effect.fn("OfficePreviewHttpTest.writeFakeSoffice")(function* (
  binDir: string,
  countFile: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fs.makeDirectory(binDir, { recursive: true });
  yield* fs.writeFileString(
    path.join(binDir, "soffice"),
    `#!${process.execPath}
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
const outdir = args[args.indexOf("--outdir") + 1];
const source = args[args.length - 1];
const base = path.basename(source, path.extname(source));
fs.appendFileSync(${JSON.stringify(countFile)}, source + "\\n");
fs.writeFileSync(path.join(outdir, base + ".pdf"), ${JSON.stringify(VALID_PDF)});
`,
    { mode: 0o700 },
  );
});

describe.skipIf(HostProcess.Platform.defaultValue() === "win32")(
  "GET /api/assets/...?render=pdf",
  () => {
    it.effect(
      "serves PDF on 200 with restricted headers, caches on disk, and invalidates on edit",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const root = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-asset-pdf-ok-" });
          const workspaceRoot = path.join(root, "workspace");
          const binDir = path.join(root, "bin");
          const countFile = path.join(root, "runs.log");
          yield* fs.makeDirectory(workspaceRoot, { recursive: true });
          yield* writeFakeSoffice(binDir, countFile);

          const deckPath = path.join(workspaceRoot, "slides.pptx");
          yield* fs.writeFileString(deckPath, "pptx-v1");

          const { services, request } = yield* buildAssetHttpClient(root, binDir);

          const { relativeUrl } = yield* issueAssetUrl({
            resource: {
              _tag: "workspace-file",
              threadId: ThreadId.make("thread-1"),
              path: "slides.pptx",
            },
            workspaceRoot,
          }).pipe(Effect.provide(services));

          const first = yield* request(`${relativeUrl}?render=pdf`);
          expect(first.status).toBe(200);
          expect(first.headers["content-type"]).toBe("application/pdf");
          expect(first.headers["cache-control"]).toBe("private, no-store");
          expect(first.headers["x-content-type-options"]).toBe("nosniff");
          expect(first.headers["content-security-policy"]).toBe(RESTRICTED_ASSET_CSP);
          expect(yield* first.text).toBe(VALID_PDF);

          const second = yield* request(`${relativeUrl}?render=pdf`);
          expect(second.status).toBe(200);
          expect(yield* second.text).toBe(VALID_PDF);
          expect((yield* fs.readFileString(countFile)).trim().split("\n")).toHaveLength(1);

          const head = yield* request(`${relativeUrl}?render=pdf`, { method: "HEAD" });
          expect(head.status).toBe(200);
          expect(head.headers["content-type"]).toBe("application/pdf");
          expect(head.headers["content-length"]).toBe(String(Buffer.byteLength(VALID_PDF)));
          expect(yield* head.text).toBe("");

          const ranged = yield* request(`${relativeUrl}?render=pdf`, {
            headers: { range: "bytes=0-7" },
          });
          expect(ranged.status).toBe(206);
          expect(yield* ranged.text).toBe(VALID_PDF.slice(0, 8));

          // Modify file content/mtime -> invalidates cache and re-runs soffice.
          yield* fs.writeFileString(deckPath, "pptx-v2-changed");
          const third = yield* request(`${relativeUrl}?render=pdf`);
          expect(third.status).toBe(200);
          expect(yield* third.text).toBe(VALID_PDF);
          expect((yield* fs.readFileString(countFile)).trim().split("\n")).toHaveLength(2);

          // Touching mtime with unchanged size also invalidates cache.
          const stat = yield* fs.stat(deckPath);
          const currentMtimeMs =
            stat.mtime._tag === "Some" ? stat.mtime.value.getTime() : 1_700_000_000_000;
          const bumped = DateTime.toDate(DateTime.makeUnsafe(currentMtimeMs + 5_000));
          yield* fs.utimes(deckPath, bumped, bumped);
          const fourth = yield* request(`${relativeUrl}?render=pdf`);
          expect(fourth.status).toBe(200);
          expect((yield* fs.readFileString(countFile)).trim().split("\n")).toHaveLength(3);
        }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    );

    it.effect("returns 501 UNSUPPORTED_TOOL when LibreOffice is absent from PATH", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-asset-pdf-501-" });
        const workspaceRoot = path.join(root, "workspace");
        const emptyBin = path.join(root, "empty-bin");
        yield* fs.makeDirectory(workspaceRoot, { recursive: true });
        yield* fs.makeDirectory(emptyBin, { recursive: true });
        yield* fs.writeFileString(path.join(workspaceRoot, "doc.docx"), "docx-bytes");

        const { services, request } = yield* buildAssetHttpClient(root, emptyBin);

        const { relativeUrl } = yield* issueAssetUrl({
          resource: {
            _tag: "workspace-file",
            threadId: ThreadId.make("thread-1"),
            path: "doc.docx",
          },
          workspaceRoot,
        }).pipe(Effect.provide(services));

        const response = yield* request(`${relativeUrl}?render=pdf`);
        expect(response.status).toBe(501);
        const payload = yield* response.json;
        expect(payload).toMatchObject({
          code: "UNSUPPORTED_TOOL",
          tool: "libreoffice",
          detail: expect.any(String),
          hint: expect.any(String),
        });
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    );

    it.effect(
      "enforces token validation (404), extension allowlist (415), size limit (413), and download semantics",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const root = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-asset-pdf-deny-" });
          const workspaceRoot = path.join(root, "workspace");
          const binDir = path.join(root, "bin");
          const countFile = path.join(root, "runs.log");
          yield* fs.makeDirectory(workspaceRoot, { recursive: true });
          yield* writeFakeSoffice(binDir, countFile);

          const { services, request } = yield* buildAssetHttpClient(root, binDir);

          // 1. Invalid signed token -> 404.
          const invalidToken = yield* request(
            `${ASSET_ROUTE_PREFIX}/invalid.token/slides.pptx?render=pdf`,
          );
          expect(invalidToken.status).toBe(404);

          // 2. Non-Office attachment (.txt) -> 415.
          const { attachmentsDir } = yield* ServerConfig.ServerConfig.pipe(
            Effect.provide(services),
          );
          const txtAttachmentId = "thread-1-00000000-0000-4000-8000-000000000011";
          yield* fs.writeFileString(
            path.join(attachmentsDir, `${txtAttachmentId}.bin`),
            "plain text",
          );
          const txtUrl = yield* issueAssetUrl({
            resource: {
              _tag: "attachment",
              attachmentId: txtAttachmentId,
              fileName: "notes.txt",
              disposition: "inline",
            },
          }).pipe(Effect.provide(services));
          const txtResponse = yield* request(`${txtUrl.relativeUrl}?render=pdf`);
          expect(txtResponse.status).toBe(415);

          // 3. Managed .pptx attachment with .bin backing path converts cleanly via fileName.
          const pptxAttachmentId = "thread-1-00000000-0000-4000-8000-000000000012";
          yield* fs.writeFileString(
            path.join(attachmentsDir, `${pptxAttachmentId}.bin`),
            "attachment-pptx",
          );
          const pptxAttachmentUrl = yield* issueAssetUrl({
            resource: {
              _tag: "attachment",
              attachmentId: pptxAttachmentId,
              fileName: "deck.pptx",
              disposition: "inline",
            },
          }).pipe(Effect.provide(services));
          const pptxAttachmentResponse = yield* request(
            `${pptxAttachmentUrl.relativeUrl}?render=pdf`,
          );
          expect(pptxAttachmentResponse.status).toBe(200);
          expect(pptxAttachmentResponse.headers["content-type"]).toBe("application/pdf");

          // 4. Download semantics cannot be bypassed by ?render=pdf (both disposition=attachment and ?download=1).
          const dlPath = path.join(workspaceRoot, "secret.docx");
          yield* fs.writeFileString(dlPath, "raw-docx-download");
          const downloadAsset = yield* issueAssetUrl({
            resource: {
              _tag: "media-file",
              threadId: ThreadId.make("thread-1"),
              path: dlPath,
              disposition: "attachment",
            },
            workspaceRoot,
          }).pipe(Effect.provide(services));
          const dlResponse = yield* request(`${downloadAsset.relativeUrl}?render=pdf`);
          expect(dlResponse.status).toBe(200);
          expect(dlResponse.headers["content-disposition"]).toContain("attachment");
          expect(dlResponse.headers["content-type"]).toBe("application/octet-stream");
          expect(yield* dlResponse.text).toBe("raw-docx-download");

          const inlineDocxUrl = yield* issueAssetUrl({
            resource: {
              _tag: "workspace-file",
              threadId: ThreadId.make("thread-1"),
              path: "secret.docx",
            },
            workspaceRoot,
          }).pipe(Effect.provide(services));
          const downloadParamResponse = yield* request(
            `${inlineDocxUrl.relativeUrl}?render=pdf&download=1`,
          );
          expect(downloadParamResponse.status).toBe(200);
          expect(downloadParamResponse.headers["content-disposition"]).toContain("attachment");
          expect(yield* downloadParamResponse.text).toBe("raw-docx-download");

          // 5. Oversized Office file (> 50 MB) -> 413 without spawning soffice.
          const oversizedPath = path.join(workspaceRoot, "huge.pptx");
          yield* fs.writeFile(oversizedPath, new Uint8Array(0));
          yield* fs.truncate(oversizedPath, 50 * 1024 * 1024 + 1);
          const oversizedUrl = yield* issueAssetUrl({
            resource: {
              _tag: "workspace-file",
              threadId: ThreadId.make("thread-1"),
              path: "huge.pptx",
            },
            workspaceRoot,
          }).pipe(Effect.provide(services));
          const oversizedResponse = yield* request(`${oversizedUrl.relativeUrl}?render=pdf`);
          expect(oversizedResponse.status).toBe(413);
        }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    );
  },
);
