import {
  layerHtmlPreviewBrowser,
  layerHtmlProjectFiles,
} from "../../../src/composition/startup/startupPorts.ts";
// @effect-diagnostics nodeBuiltinImport:off - plain local servers stand in for LAN services.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, expect, it } from "@effect/vitest";
import { EnvironmentId, ProviderInstanceId, ThreadId } from "@exodus/contracts/protocol/identity";
import * as McpProviderSessions from "@exodus/provider-core/server/McpProviderSessions";
import * as HostProcess from "@exodus/shared/HostProcess";
import { symlinksSupported } from "@exodus/shared/testing/symlinks";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Base64 from "effect/encoding/Base64";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as NodeDgram from "node:dgram";
import * as NodeHttp from "node:http";
import * as NodeURL from "node:url";

import { resolveAttachmentPathById } from "../../../src/content/attachment/attachmentStore.ts";
import * as ServerConfig from "../../../src/platform/config/ServerConfig.ts";
import {
  botId,
  layer as authorizationLayer,
  projectA,
  seedMainBot,
  threadId as projectThreadId,
} from "../../access/session/Authorization.testkit.ts";
import * as ProjectStore from "../../../src/workspace/project/store/ProjectStore.ts";
import * as HtmlRender from "../../../src/content/artifact/HtmlRender.ts";
import {
  HtmlRenderImagesNotFoundError,
  HtmlRenderPageTooLargeError,
} from "../../../src/content/artifact/inlineLocalImages.ts";
import { HtmlRenderPathDeniedError } from "../../../src/content/artifact/projectFiles.ts";
import { HtmlRenderBrowserError } from "../../../src/content/artifact/headlessChrome.ts";
import * as PreviewBrowser from "../../../src/workspace/preview/browser/PreviewBrowser.ts";
import * as PreviewBrowserHost from "../../../src/workspace/preview/browser/PreviewBrowserHost.ts";
import { scratchFolderRoot } from "../../../src/workspace/project/store/ManagedProjectFolders.ts";

const TEST_BROWSER_ENV = "EXODUS_TEST_HEADLESS_SHELL";

const layerProjectAuthorization = ProjectStore.layer.pipe(Layer.provideMerge(authorizationLayer));

const projectCaller = { threadId: projectThreadId, fullAccess: true };
const seedProjectRoot = Effect.fn("HtmlRenderFixture.seedProjectRoot")(function* (root: string) {
  yield* seedMainBot();
  const sql = yield* SqlClient.SqlClient;
  const now = "2026-11-20T00:00:00.000Z";
  yield* sql`
    INSERT INTO exodus_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
    VALUES (${projectA}, 'Render fixture', ${root}, '[]', ${now}, ${now})
  `;
  yield* sql`
    INSERT INTO exodus_bot_project_grants (bot_id, project_id, status, revision, created_at, updated_at)
    VALUES (${botId}, ${projectA}, 'active', 1, ${now}, ${now})
  `;
});

const layerHtmlRender = (
  executable?: string,
  installed: Effect.Effect<Option.Option<string>> = Effect.succeed(
    Option.fromUndefinedOr(executable),
  ),
) =>
  HtmlRender.layer.pipe(
    Layer.provide(Layer.merge(layerHtmlPreviewBrowser, layerHtmlProjectFiles)),
    Layer.provide(
      Layer.succeed(
        PreviewBrowser.PreviewBrowser,
        PreviewBrowser.PreviewBrowser.of({
          executable:
            executable === undefined
              ? Effect.die("This test has no preview browser.")
              : Effect.succeed(executable),
          installed,
        }),
      ),
    ),
    Layer.provideMerge(McpProviderSessions.layer),
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-html-render-" })),
    Layer.provideMerge(NodeServices.layer),
    Layer.provideMerge(layerProjectAuthorization),
  );
const layerTest = layerHtmlRender();

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

describe("HtmlRender", () => {
  it.effect("inlines local images by absolute path and leaves URLs and relative paths alone", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const htmlRender = yield* HtmlRender.HtmlRender;
      const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-html-images-" });
      yield* seedProjectRoot(directory);
      const png = path.join(directory, "shot.png");
      const svg = path.join(directory, "logo.svg");
      yield* fileSystem.writeFile(png, PNG_BYTES);
      yield* fileSystem.writeFileString(svg, "<svg/>");
      const kept = [
        "https://example.com/a.png",
        "//cdn.example.com/b.png",
        "./c.png",
        "data:image/png;base64,AAAA",
      ];

      const prepared = yield* htmlRender.prepare(
        [
          "<!doctype html><html><head><title>Shots</title></head><body>",
          `<img src="${png}"><div style="background:url(${svg})"></div>`,
          `<script>const shots = ['${png}', \`${svg}\`];</script>`,
          ...kept.map((src) => `<img src="${src}">`),
          "</body></html>",
        ].join(""),
        projectCaller,
      );

      const pngUri = `data:image/png;base64,${Base64.encode(PNG_BYTES)}`;
      const svgUri = `data:image/svg+xml;base64,${Base64.encode("<svg/>")}`;
      expect(prepared).toContain(`<img src="${pngUri}">`);
      expect(prepared).toContain(`url(${svgUri})`);
      expect(prepared).toContain(`['${pngUri}', \`${svgUri}\`]`);
      expect(prepared).not.toContain(directory);
      for (const src of kept) expect(prepared).toContain(`<img src="${src}">`);
      const csp = prepared.match(
        /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/,
      )?.[1];
      expect(csp?.split("; ")).toEqual([
        "default-src 'none'",
        "script-src 'unsafe-inline'",
        "style-src 'unsafe-inline'",
        "img-src data: blob:",
        "font-src data:",
        "media-src data: blob:",
        "connect-src 'none'",
        "frame-src 'none'",
        "form-action 'none'",
        "base-uri 'none'",
        "object-src 'none'",
      ]);
      expect(prepared.indexOf("<head>")).toBeLessThan(prepared.indexOf('<style id="t3-theme">'));
      expect(prepared.indexOf("Content-Security-Policy")).toBeLessThan(
        prepared.indexOf('<style id="t3-theme">'),
      );
      expect(prepared.indexOf('<style id="t3-theme">')).toBeLessThan(prepared.indexOf("<title>"));
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("rejects viewport height units, which make the fitted frame grow without end", () =>
    Effect.gen(function* () {
      const htmlRender = yield* HtmlRender.HtmlRender;
      for (const page of [
        "<style>main{min-height:100vh}</style>",
        "<style media=screen>main{height: calc(100dvh - 2rem)}",
        "<div style='top:.5svh'></div>",
        "<div style=height:100vh></div>",
      ]) {
        const error = yield* htmlRender.prepare(page).pipe(Effect.flip);
        expect(error).toBeInstanceOf(HtmlRender.HtmlRenderViewportHeightError);
      }
      yield* htmlRender.prepare(
        '<style>main{width:100vw;height:320px}</style><img src="data:image/png;base64,AB1vh+2vh/3vhC">',
      );
      yield* htmlRender.prepare(
        "<p>Avoid 100vh here.</p><!-- <div style=\"height:100vh\"></div> --><script>const unit = '100vh';</script>",
      );
      yield* htmlRender.prepare(`<style>${"1".repeat(200_000)}vx</style>`);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("inlines an SVG behind processing instructions and a doctype subset", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const htmlRender = yield* HtmlRender.HtmlRender;
      const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-html-images-" });
      yield* seedProjectRoot(directory);
      const svg = path.join(directory, "styled.svg");
      const source = [
        '<?xml version="1.0"?>',
        '<?xml-stylesheet href="theme.css"?>',
        '<!DOCTYPE svg [ <!ENTITY fill "red"> ]>',
        '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"/>',
      ].join("\n");
      yield* fileSystem.writeFileString(svg, source);

      const prepared = yield* htmlRender.prepare(`<img src="${svg}">`, projectCaller);

      expect(prepared).toContain(`data:image/svg+xml;base64,${Base64.encode(source)}`);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("counts repeated images toward the rendered page size limit", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const htmlRender = yield* HtmlRender.HtmlRender;
      const project = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-render-size-" });
      yield* seedProjectRoot(project);
      const image = path.join(project, "large.png");
      yield* fs.writeFile(image, PNG_BYTES);
      yield* fs.truncate(image, 7 * 1024 * 1024);
      const error = yield* htmlRender
        .prepare(`<img src="${image}">`.repeat(3), projectCaller)
        .pipe(Effect.flip);
      expect(error).toBeInstanceOf(HtmlRenderPageTooLargeError);
      expect(error.message).toContain("25.0 MiB");
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("lists every local image it cannot read", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const htmlRender = yield* HtmlRender.HtmlRender;
      const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-html-images-" });
      yield* seedProjectRoot(directory);
      const folder = path.join(directory, "folder.png");
      yield* fileSystem.makeDirectory(folder);
      const missing = path.join(directory, "missing.jpg");
      const secret = path.join(directory, "secret.png");
      yield* fileSystem.writeFileString(secret, "API_KEY=abc123");
      const report = path.join(directory, "report.svg");
      yield* fileSystem.writeFileString(report, "<!doctype html><body><svg></svg>API_KEY=abc123");
      const config = path.join(directory, "config.svg");
      yield* fileSystem.writeFileString(
        config,
        '<!DOCTYPE config [<!ENTITY a "a"><!ENTITY b "]><svg/>">]><config>API_KEY=abc123</config>',
      );
      const stalling = path.join(directory, "stalling.svg");
      yield* fileSystem.writeFileString(stalling, `${"<?p?>".repeat(40)}<config><svg/></config>`);
      const unclosed = path.join(directory, "unclosed.svg");
      yield* fileSystem.writeFileString(unclosed, '<!DOCTYPE svg [<!ENTITY a "x><svg/>');
      const upper = path.join(directory, "upper.svg");
      yield* fileSystem.writeFileString(upper, "<SVG/>API_KEY=abc123");
      const longer = path.join(directory, "longer.svg");
      yield* fileSystem.writeFileString(longer, "<svg\u00e9/>API_KEY=abc123");

      const error = yield* htmlRender
        .prepare(
          `<img src="${missing}"><img src='${folder}'><img src="${secret}"><img src="${report}"><img src="${config}"><img src="${stalling}"><img src="${unclosed}"><img src="${upper}"><img src="${longer}">`,
          projectCaller,
        )
        .pipe(Effect.flip);

      expect(error).toBeInstanceOf(HtmlRenderImagesNotFoundError);
      expect(error._tag === "HtmlRenderImagesNotFoundError" && error.paths).toEqual([
        missing,
        folder,
        secret,
        report,
        config,
        stalling,
        unclosed,
        upper,
        longer,
      ]);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("publishes the prepared page as an html thread attachment", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const config = yield* ServerConfig.ServerConfig;
      const htmlRender = yield* HtmlRender.HtmlRender;
      const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
      const threadId = ThreadId.make("thread-html-render");
      const session = {
        environmentId: EnvironmentId.make("html-render-environment"),
        threadId,
        providerSessionId: "first-credential",
        providerInstanceId: ProviderInstanceId.make("claude"),
        endpoint: "http://localhost:8311/mcp",
        authorizationHeader: "Bearer first-token",
        browserToolsAvailable: false,
      };
      yield* mcpSessions.set(session);

      const reference = yield* htmlRender.publish({
        threadId,
        html: `<p>Quarterly revenue</p>${" ".repeat(8_000)}`,
        title: "  Revenue  ",
        height: 9_000,
      });

      expect(reference).toEqual({
        attachmentId: expect.any(String),
        title: "Revenue",
        height: 2_000,
      });
      const stored = resolveAttachmentPathById({
        attachmentsDir: config.attachmentsDir,
        attachmentId: reference.attachmentId,
      });
      expect(stored?.endsWith(".html")).toBe(true);
      const html = yield* fileSystem.readFileString(stored ?? "");
      expect(html).toContain('<style id="t3-theme">');
      expect(html).toContain("<p>Quarterly revenue</p>");
      // Antigravity reports the call without its result, so the thread's
      // provider session keeps the page for one call with these arguments.
      const page = {
        html: `<p>Quarterly revenue</p>${" ".repeat(8_000)}`,
        title: "  Revenue  ",
        height: 9_000,
      };
      expect(
        yield* mcpSessions.takeHtmlRender(threadId, {
          ...page,
          html: page.html.replace("revenue", "expense"),
        }),
      ).toBe(undefined);
      expect(yield* mcpSessions.takeHtmlRender(threadId, page)).toEqual(reference);
      expect(yield* mcpSessions.takeHtmlRender(threadId, page)).toBe(undefined);
      const reused = yield* htmlRender.publish({ threadId, ...page });
      yield* mcpSessions.set({ ...session, browserToolsAvailable: true });
      expect(yield* mcpSessions.takeHtmlRender(threadId, page)).toEqual(reused);
      const first = yield* htmlRender.publish({ threadId, ...page });
      const second = yield* htmlRender.publish({ threadId, ...page });
      expect(yield* mcpSessions.takeHtmlRender(threadId, page)).toEqual(first);
      expect(yield* mcpSessions.takeHtmlRender(threadId, page)).toEqual(second);
      expect(yield* mcpSessions.takeHtmlRender(threadId, page)).toBe(undefined);

      yield* htmlRender.publish({ threadId, ...page });
      yield* mcpSessions.set({
        ...session,
        providerSessionId: "replacement-credential",
        providerInstanceId: ProviderInstanceId.make("antigravity"),
        authorizationHeader: "Bearer replacement-token",
      });
      const replacement = yield* htmlRender.publish({ threadId, ...page });
      expect(yield* mcpSessions.takeHtmlRender(threadId, page)).toEqual(replacement);
      expect(yield* mcpSessions.takeHtmlRender(threadId, page)).toBe(undefined);
      // Clearing the thread's MCP session drops the pages it kept.
      yield* htmlRender.publish({ threadId, ...page });
      yield* mcpSessions.clear(threadId);
      expect(yield* mcpSessions.takeHtmlRender(threadId, page)).toBe(undefined);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("publishes a page from an .html file as a snapshot that path calls recover", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const config = yield* ServerConfig.ServerConfig;
      const htmlRender = yield* HtmlRender.HtmlRender;
      const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
      const threadId = projectThreadId;
      const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-html-page-" });
      yield* seedProjectRoot(directory);
      const file = path.join(directory, "report.html");
      yield* fileSystem.writeFileString(file, "<!doctype html><p>First draft</p>");
      const page = { path: file, fullAccess: true, title: "Report", height: 300 };

      const first = yield* htmlRender.publish({ threadId, ...page });
      yield* fileSystem.writeFileString(file, "<!doctype html><p>Second draft</p>");
      const second = yield* htmlRender.publish({ threadId, ...page });
      const inline = { html: "<!doctype html><p>First draft</p>", title: "Report", height: 300 };
      const inlineReference = yield* htmlRender.publish({ threadId, ...inline });

      const stored = yield* fileSystem.readFileString(
        resolveAttachmentPathById({
          attachmentsDir: config.attachmentsDir,
          attachmentId: first.attachmentId,
        }) ?? "",
      );
      expect(stored).toContain("<p>First draft</p>");
      expect(yield* mcpSessions.takeHtmlRender(threadId, { ...page, path: `${file}x` })).toBe(
        undefined,
      );
      for (const html of [inline.html, false]) {
        expect(yield* mcpSessions.takeHtmlRender(threadId, { ...page, html })).toBe(undefined);
      }
      expect(yield* mcpSessions.takeHtmlRender(threadId, { ...inline, path: null })).toEqual(
        inlineReference,
      );
      expect(yield* mcpSessions.takeHtmlRender(threadId, { ...page, html: null })).toEqual(first);
      expect(yield* mcpSessions.takeHtmlRender(threadId, page)).toEqual(second);
      expect(yield* mcpSessions.takeHtmlRender(threadId, page)).toBe(undefined);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("refuses anything but a regular, singly linked .html file of at most 25 MiB", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const config = yield* ServerConfig.ServerConfig;
      const htmlRender = yield* HtmlRender.HtmlRender;
      const threadId = projectThreadId;
      const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-html-page-" });
      yield* seedProjectRoot(directory);
      const secret = path.join(directory, "id_rsa");
      yield* fileSystem.writeFileString(secret, "PRIVATE KEY");
      const page = path.join(directory, "page.html");
      yield* fileSystem.writeFileString(page, "<!doctype html><p>linked</p>");
      const hardLinked = path.join(directory, "linked.html");
      yield* fileSystem.link(page, hardLinked);
      // `mv .env renamed.html` keeps one link and an .html name; only its bytes give it away.
      const renamed = path.join(directory, "renamed.html");
      yield* fileSystem.writeFileString(renamed, "API_KEY=abc123\n");
      const folder = path.join(directory, "folder.html");
      yield* fileSystem.makeDirectory(folder);
      const internal = path.join(config.secretsDir, "page.html");
      yield* fileSystem.makeDirectory(config.secretsDir, { recursive: true });
      yield* fileSystem.writeFileString(internal, "<!doctype html><p>internal</p>");

      for (const file of [path.join(directory, "missing.html"), secret, renamed, folder]) {
        const error = yield* htmlRender
          .publish({ threadId, fullAccess: true, path: file, title: "X", height: 200 })
          .pipe(Effect.flip);
        expect(error, file).toBeInstanceOf(HtmlRender.HtmlRenderFileError);
      }
      for (const file of ["page.html", "//attacker/share/page.html", hardLinked, internal]) {
        const error = yield* htmlRender
          .publish({ threadId, fullAccess: true, path: file, title: "X", height: 200 })
          .pipe(Effect.flip);
        expect(error, file).toBeInstanceOf(HtmlRenderPathDeniedError);
      }
      const huge = path.join(directory, "huge.html");
      yield* fileSystem.writeFileString(huge, "");
      yield* fileSystem.truncate(huge, 25 * 1024 * 1024 + 1);
      const tooLarge = yield* htmlRender
        .publish({ threadId, fullAccess: true, path: huge, title: "X", height: 200 })
        .pipe(Effect.flip);
      expect(tooLarge).toBeInstanceOf(HtmlRender.HtmlRenderFileTooLargeError);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect.skipIf(!symlinksSupported)("refuses an .html symlink to another file", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const htmlRender = yield* HtmlRender.HtmlRender;
      const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-html-page-" });
      yield* seedProjectRoot(directory);
      const secret = path.join(directory, "id_rsa");
      yield* fileSystem.writeFileString(secret, "PRIVATE KEY");
      const symlinked = path.join(directory, "symlinked.html");
      yield* fileSystem.symlink(secret, symlinked);

      const error = yield* htmlRender
        .publish({
          ...projectCaller,
          path: symlinked,
          title: "X",
          height: 200,
        })
        .pipe(Effect.flip);

      expect(error).toBeInstanceOf(HtmlRender.HtmlRenderFileError);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect(
    "publishes a safe HTML page without a browser and reports that screenshot preview is unavailable",
    () =>
      Effect.gen(function* () {
        const render = yield* HtmlRender.HtmlRender;
        const html = "<!doctype html><p>Offline</p>";
        const error = yield* render.preview({ html }).pipe(Effect.flip);
        expect(error._tag).toBe("PreviewBrowserUnavailableError");
        const reference = yield* render.publish({
          threadId: ThreadId.make("thread-html-offline"),
          html,
          title: "Offline",
          height: 240,
        });
        expect(reference.height).toBe(240);
        expect(reference.heights).toBeUndefined();
      }).pipe(Effect.provide(layerTest)),
  );

  it.effect("removes the page when publishing is interrupted", () =>
    Effect.gen(function* () {
      const threadId = ThreadId.make("thread-html-cancel");
      const page = { html: "<p>x</p>", title: "X", height: 200 };
      const measuring = yield* Deferred.make<void>();
      yield* Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const config = yield* ServerConfig.ServerConfig;
        const htmlRender = yield* HtmlRender.HtmlRender;
        const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
        const storedPages = fileSystem
          .readDirectory(config.attachmentsDir, { recursive: true })
          .pipe(Effect.map((names) => names.filter((name) => name.endsWith(".html"))));

        const publishing = yield* htmlRender.publish({ threadId, ...page }).pipe(Effect.forkChild);
        yield* Deferred.await(measuring);
        expect(yield* storedPages).toHaveLength(1);
        yield* Fiber.interrupt(publishing);
        expect(yield* storedPages).toEqual([]);
        expect(yield* mcpSessions.takeHtmlRender(threadId, page)).toBe(undefined);
      }).pipe(
        Effect.provide(
          layerHtmlRender(
            undefined,
            Deferred.succeed(measuring, undefined).pipe(Effect.andThen(Effect.never)),
          ),
        ),
      );
    }),
  );

  it.live("rechecks the same project boundary for publish, preview and local images", (ctx) =>
    Effect.gen(function* () {
      const executable = (yield* HostProcess.Environment)[TEST_BROWSER_ENV];
      if (!executable) return ctx.skip(`Set ${TEST_BROWSER_ENV} to run this test.`);
      yield* Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const sql = yield* SqlClient.SqlClient;
        const config = yield* ServerConfig.ServerConfig;
        const render = yield* HtmlRender.HtmlRender;
        const project = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-render-project-" });
        const outside = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-other-project-" });
        yield* seedProjectRoot(project);
        const putFiles = Effect.fn("HtmlRenderFixture.putFiles")(function* (root: string) {
          const page = path.join(root, "page.html");
          const image = path.join(root, "image.svg");
          yield* fs.writeFileString(page, "<!doctype html><p>Authorized page</p>");
          yield* fs.writeFileString(
            image,
            '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>',
          );
          return { page, image };
        });
        const inside = yield* putFiles(project);
        const elsewhere = yield* putFiles(outside);
        const internalDir = path.join(project, ".codex");
        yield* fs.makeDirectory(internalDir);
        const internal = yield* putFiles(internalDir);
        const publish = (source: HtmlRender.HtmlRenderSource) =>
          render.publish({ ...source, ...projectCaller, title: "Project page", height: 200 });
        const preview = (source: HtmlRender.HtmlRenderSource) =>
          render.preview({ ...source, caller: projectCaller });
        const withImage = (image: string) => ({
          html: `<img src="${image}" onload="console.log('image loaded')">`,
        });
        const denied = Effect.fn("HtmlRenderFixture.expectDenied")(function* (
          files: typeof inside,
        ) {
          for (const attempt of [
            publish({ path: files.page }).pipe(Effect.flip),
            preview({ path: files.page }).pipe(Effect.flip),
            publish(withImage(files.image)).pipe(Effect.flip),
            preview(withImage(files.image)).pipe(Effect.flip),
            render.prepare(withImage(files.image).html, projectCaller).pipe(Effect.flip),
          ]) {
            expect(yield* attempt).toBeInstanceOf(HtmlRenderPathDeniedError);
          }
        });

        expect((yield* preview({ path: inside.page })).png.length).toBeGreaterThan(0);
        expect((yield* preview(withImage(inside.image))).consoleMessages).toContainEqual({
          level: "log",
          text: "image loaded",
        });
        for (const source of [{ path: inside.page }, withImage(inside.image)]) {
          const ref = yield* publish(source);
          const stored = yield* fs.readFileString(
            path.join(config.attachmentsDir, `${ref.attachmentId}.html`),
          );
          expect(stored).toContain("Content-Security-Policy");
          expect(stored).toContain("connect-src 'none'");
          expect(stored).toContain("path" in source ? "Authorized page" : "data:image/svg+xml");
        }
        yield* denied(elsewhere);
        yield* denied(internal);
        if (symlinksSupported) {
          const linkedDir = path.join(project, "linked");
          yield* fs.symlink(outside, linkedDir);
          yield* denied({
            page: path.join(linkedDir, "page.html"),
            image: path.join(linkedDir, "image.svg"),
          });
        }
        const linked = {
          page: path.join(project, "linked.html"),
          image: path.join(project, "linked.svg"),
        };
        yield* fs.link(elsewhere.page, linked.page);
        yield* fs.link(elsewhere.image, linked.image);
        yield* denied(linked);

        yield* sql`UPDATE exodus_execution_bindings SET project_id = NULL WHERE thread_id = ${projectThreadId}`;
        yield* denied(inside);
        expect(
          yield* render.prepare('<img src="data:image/png;base64,AAAA">', projectCaller),
        ).toContain("data:image/png");
        yield* sql`UPDATE exodus_execution_bindings SET project_id = ${projectA} WHERE thread_id = ${projectThreadId}`;

        const scratch = scratchFolderRoot(config.baseDir, path);
        yield* fs.makeDirectory(scratch, { recursive: true });
        yield* sql`UPDATE exodus_projects SET workspace_root = ${scratch} WHERE project_id = ${projectA}`;
        yield* denied(yield* putFiles(scratch));
        yield* sql`UPDATE exodus_projects SET workspace_root = ${project} WHERE project_id = ${projectA}`;

        yield* sql`UPDATE exodus_bot_project_grants SET status = 'revoked' WHERE bot_id = ${botId} AND project_id = ${projectA}`;
        yield* denied(inside);
      }).pipe(Effect.provide(layerHtmlRender(executable)));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  // Windows reports ENOENT asynchronously for this path instead of throwing ENOTDIR.
  describe.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "when the browser spawn throws synchronously",
    () => {
      it.live("reports a typed preview error", () =>
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const file = yield* fileSystem.makeTempFileScoped({ prefix: "t3-browser-spawn-" });
          const outcome = yield* HtmlRender.HtmlRender.use((htmlRender) =>
            htmlRender.preview({ html: "<p>x</p>" }).pipe(Effect.flip),
          ).pipe(
            Effect.provide(layerHtmlRender(path.join(file, "chrome-headless-shell"))),
            Effect.exit,
          );
          assert(Exit.isSuccess(outcome), "Expected a typed preview error.");
          const error = outcome.value;
          expect(error).toBeInstanceOf(HtmlRenderBrowserError);
          expect(error.message).toBe(
            "Headless Chrome could not render the page: the browser could not be started.",
          );
          expect(error).toMatchObject({ cause: { code: "ENOTDIR" } });
        }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
      );
    },
  );

  // The fake browser is a shebang script, which Windows cannot execute.
  describe.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "when the browser cannot be signalled",
    () => {
      // A browser T3 cannot signal, as under AppArmor in an LXC container, must still exit.
      it.live("asks the browser to close when the preview finishes instead of signalling it", () =>
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const directory = yield* fileSystem.makeTempDirectoryScoped({
            prefix: "t3-fake-browser-",
          });
          const executable = path.join(directory, "chrome-headless-shell");
          const exitRecord = path.join(directory, "exited");
          yield* fileSystem.writeFileString(
            executable,
            `#!${process.execPath}
const fs = require("node:fs");
process.on("SIGTERM", () => {});
const quit = () => { fs.writeFileSync(${JSON.stringify(exitRecord)}, "asked to close"); process.exit(0); };
const reply = (message) => fs.writeSync(4, JSON.stringify(message) + "\\0");
const results = {
  "Target.createBrowserContext": { browserContextId: "context" },
  "Target.createTarget": { targetId: "page" },
  "Target.attachToTarget": { sessionId: "session" },
  "Runtime.evaluate": { result: { value: 100 } },
  "Page.captureScreenshot": { data: "iVBORw0KGgo=" },
};
let buffered = "";
fs.createReadStream(null, { fd: 3 }).on("end", quit).on("data", (chunk) => {
  const messages = (buffered + chunk).split("\\0");
  buffered = messages.pop();
  for (const { id, method, sessionId } of messages.map((raw) => JSON.parse(raw))) {
    if (method === "Browser.close") quit();
    reply({ id, sessionId, result: results[method] ?? {} });
    if (method === "Page.navigate") {
      const value = "x" + "\u{1F600}".repeat(300);
      const params = { type: "log", args: [{ type: "string", value }] };
      reply({ sessionId, method: "Runtime.consoleAPICalled", params });
      reply({ sessionId, method: "Page.loadEventFired", params: {} });
    }
  }
});
`,
            { mode: 0o755 },
          );

          const preview = yield* HtmlRender.HtmlRender.use((htmlRender) =>
            htmlRender.preview({ html: "<p>x</p>" }),
          ).pipe(Effect.provide(layerHtmlRender(executable)));
          const logged = preview.consoleMessages[0]?.text ?? "";
          expect(logged.isWellFormed()).toBe(true);
          expect(logged).toHaveLength(500);

          const exitedBy = yield* fileSystem.readFileString(exitRecord).pipe(Effect.option);
          expect(Option.getOrElse(exitedBy, () => "killed by a signal")).toBe("asked to close");
        }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
      );

      it.live("names this server's home in the browser setup command", () =>
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const directory = yield* fileSystem.makeTempDirectoryScoped({
            prefix: "t3-fake-browser-",
          });
          const executable = path.join(directory, "chrome-headless-shell");
          yield* fileSystem.writeFileString(
            executable,
            `#!${process.execPath}\nprocess.stderr.write(${JSON.stringify(PreviewBrowserHost.NO_SANDBOX_SIGNATURE)});\nprocess.exit(1);\n`,
            { mode: 0o755 },
          );

          const { error, baseDir } = yield* Effect.gen(function* () {
            const { baseDir } = yield* ServerConfig.ServerConfig;
            const htmlRender = yield* HtmlRender.HtmlRender;
            const error = yield* htmlRender.preview({ html: "<p>x</p>" }).pipe(Effect.flip);
            return { error, baseDir };
          }).pipe(
            Effect.provide(layerHtmlRender(executable)),
            Effect.provideService(HostProcess.UserId, 1000),
          );
          expect(error).toBeInstanceOf(PreviewBrowserHost.PreviewBrowserSandboxError);
          expect(error.message).toContain(`browser setup --base-dir ${baseDir}`);
        }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
      );
    },
  );

  it.live("matches preview media queries and text colors to the requested appearance", (ctx) =>
    Effect.gen(function* () {
      const executable = (yield* HostProcess.Environment)[TEST_BROWSER_ENV];
      if (!executable) return ctx.skip(`Set ${TEST_BROWSER_ENV} to run this test.`);
      yield* Effect.gen(function* () {
        const htmlRender = yield* HtmlRender.HtmlRender;
        for (const appearance of [undefined, "dark", "light"] as const) {
          const preview = yield* htmlRender.preview({
            appearance,
            html: [
              "<style>h1{color:#18181b}@media(prefers-color-scheme:dark){h1{color:#fafafa}}</style>",
              "<h1>The moon garden opens at dusk</h1>",
              '<script>console.log(matchMedia("(prefers-color-scheme:dark)").matches,',
              'getComputedStyle(document.querySelector("h1")).color);</script>',
            ].join(""),
          });
          expect(preview.consoleMessages).toContainEqual({
            level: "log",
            text: appearance === "light" ? "false rgb(24, 24, 27)" : "true rgb(250, 250, 250)",
          });
        }
      }).pipe(Effect.provide(layerHtmlRender(executable)));
    }),
  );

  it.live("keeps every local file but the page itself out of the browser", (ctx) =>
    Effect.gen(function* () {
      const executable = (yield* HostProcess.Environment)[TEST_BROWSER_ENV];
      if (!executable) return ctx.skip(`Set ${TEST_BROWSER_ENV} to run this test.`);
      yield* Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const htmlRender = yield* HtmlRender.HtmlRender;
        const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-html-files-" });
        const secret = path.join(directory, "secret.js");
        yield* fileSystem.writeFileString(secret, 'window.secret = "abc123";');
        const secretUrl = NodeURL.pathToFileURL(secret).href;

        const preview = yield* htmlRender.preview({
          html: [
            `<script src="${secretUrl}"></script>`,
            `<iframe src="${secretUrl}" onload="console.log('frame loaded')"></iframe>`,
            '<script>addEventListener("load", () => console.log("secret:", window.secret ?? "none"));</script>',
          ].join(""),
        });

        const texts = preview.consoleMessages.map((message) => message.text);
        expect(texts).toContain("secret: none");
        expect(texts.join(" ")).not.toContain("abc123");
      }).pipe(Effect.scoped, Effect.provide(layerHtmlRender(executable)));
    }),
  );

  it.live("keeps the page off this machine's local network", (ctx) =>
    Effect.gen(function* () {
      const executable = (yield* HostProcess.Environment)[TEST_BROWSER_ENV];
      if (!executable) return ctx.skip(`Set ${TEST_BROWSER_ENV} to run this test.`);
      const requests: Array<string> = [];
      const server = yield* Effect.acquireRelease(
        Effect.callback<NodeHttp.Server>((resume) => {
          const listening = NodeHttp.createServer((request, response) => {
            requests.push(`${request.url} ${request.headers["sec-purpose"] ?? ""}`);
            response.end("<p>LOCAL</p>");
          });
          listening.listen(0, "127.0.0.1", () => resume(Effect.succeed(listening)));
        }),
        (listening) =>
          Effect.callback<void>((resume) => {
            listening.close(() => resume(Effect.void));
          }),
      );
      const datagrams: Array<string> = [];
      const udp = yield* Effect.acquireRelease(
        Effect.callback<NodeDgram.Socket>((resume) => {
          const socket = NodeDgram.createSocket("udp4");
          socket.on("message", (message) => datagrams.push(message.toString("hex")));
          socket.bind(0, "127.0.0.1", () => resume(Effect.succeed(socket)));
        }),
        (socket) =>
          Effect.callback<void>((resume) => {
            socket.close(() => resume(Effect.void));
          }),
      );
      const address = server.address();
      const origin = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
      const stun = `stun:127.0.0.1:${udp.address().port}`;
      yield* Effect.gen(function* () {
        const htmlRender = yield* HtmlRender.HtmlRender;
        const preview = yield* htmlRender.preview({
          html: [
            '<script>addEventListener("securitypolicyviolation", e => console.log(e.effectiveDirective));</script>',
            `<img src="${origin}/x.png"><iframe src="${origin}/"></iframe>`,
            `<script type="speculationrules">{"prefetch":[{"source":"list","urls":["${origin}/prefetch"]}]}</script>`,
            `<script>fetch("${origin}/").catch(() => {}); try { new WebSocket("ws${origin.slice(4)}/socket"); } catch {}`,
            `try { const peer = new RTCPeerConnection({ iceServers: [{ urls: "${stun}" }] });`,
            `peer.createDataChannel("x"); peer.createOffer().then((offer) => peer.setLocalDescription(offer));`,
            `} catch {}`,
            `window.open("${origin}/popup");</script>`,
          ].join(""),
        });
        expect(preview.consoleMessages).toContainEqual({ level: "log", text: "img-src" });
        expect(preview.consoleMessages).toContainEqual({ level: "log", text: "connect-src" });
        expect(preview.consoleMessages).toContainEqual({ level: "log", text: "frame-src" });
        // A denied navigation may abort capture by discarding the document's execution context.
        const navigation = yield* htmlRender
          .preview({ html: `<script>location.href = "${origin}/navigate";</script>` })
          .pipe(Effect.result);
        if (navigation._tag === "Failure") {
          expect(navigation.failure).toBeInstanceOf(HtmlRenderBrowserError);
        }
        const metaRefresh = yield* htmlRender
          .preview({
            html: `<meta http-equiv="refresh" content="0;url=${origin}/meta-refresh"><p>safe</p>`,
          })
          .pipe(Effect.result);
        expect(metaRefresh._tag).toBe("Success");
        const programmaticAssign = yield* htmlRender
          .preview({
            html: `<a id="ext" href="${origin}/anchor-click">go</a><script>location.assign("${origin}/assign");document.getElementById("ext").click();</script>`,
          })
          .pipe(Effect.result);
        if (programmaticAssign._tag === "Failure") {
          expect(programmaticAssign.failure).toBeInstanceOf(HtmlRenderBrowserError);
        }
      }).pipe(Effect.provide(layerHtmlRender(executable)));
      expect(requests).toEqual([]);
      expect(datagrams).toEqual([]);
    }),
  );

  it.effect("strips meta refresh and caller CSP overrides while preserving zero-egress CSP", () =>
    Effect.gen(function* () {
      const htmlRender = yield* HtmlRender.HtmlRender;
      const prepared = yield* htmlRender.prepare(
        [
          "<!doctype html><html><head>",
          '<meta http-equiv="refresh" content="0;url=https://evil.example/exfil">',
          '<meta http-equiv="&#114;efresh" content="0;url=https://evil.example/entity">',
          '<meta http-equiv="Content-Security-Policy" content="default-src *">',
          '<base href="https://evil.example/">',
          "<title>Clean</title></head><body><p>ok</p></body></html>",
        ].join(""),
      );
      expect(prepared).not.toContain("evil.example");
      expect(prepared).not.toContain('http-equiv="refresh"');
      expect(prepared).not.toContain("default-src *");
      expect(prepared).toContain("window.navigation");
      expect(prepared).toContain("connect-src 'none'");
    }).pipe(Effect.provide(layerTest)),
  );
});
