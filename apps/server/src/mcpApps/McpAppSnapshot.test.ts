import { ThreadId } from "@t3tools/contracts";
import { MCP_APP_MIME_TYPE, MCP_APP_RESOURCE_SCHEME } from "@t3tools/shared/mcpApp";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { snapshotMcpApp } from "./McpAppSnapshot.ts";

describe("snapshotMcpApp", () => {
  it.effect("writes a sandboxed HTML attachment for an MCP app resource", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const attachmentsDir = yield* fs.makeTempDirectoryScoped({ prefix: "mcp-app-snapshot-" });
      const threadId = ThreadId.make("thread-mcp-app");
      const resourceUri = `${MCP_APP_RESOURCE_SCHEME}weather/widget`;
      const snapshot = yield* snapshotMcpApp({
        attachmentsDir,
        threadId,
        server: "weather",
        tool: "forecast",
        resourceUri,
        contents: [
          {
            uri: resourceUri,
            mimeType: MCP_APP_MIME_TYPE,
            text: "<!DOCTYPE html><html><body>forecast</body></html>",
            _meta: { ui: { prefersBorder: true, permissions: { camera: {} } } },
          },
        ],
      });
      expect(snapshot).toMatchObject({
        server: "weather",
        tool: "forecast",
        resourceUri,
        prefersBorder: true,
        permissions: { camera: {} },
      });
      expect(snapshot?.attachmentId).toBeDefined();
      const html = yield* fs.readFileString(
        path.join(attachmentsDir, `${snapshot!.attachmentId}.html`),
      );
      expect(html).toContain("forecast");
      expect(html).toContain("Content-Security-Policy");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("ignores resources that are not MCP app documents", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const attachmentsDir = yield* fs.makeTempDirectoryScoped({ prefix: "mcp-app-skip-" });
      const snapshot = yield* snapshotMcpApp({
        attachmentsDir,
        threadId: ThreadId.make("thread-mcp-app"),
        server: "weather",
        tool: "forecast",
        resourceUri: "https://example.test/widget",
        contents: [
          { uri: "https://example.test/widget", mimeType: "text/html", text: "<p>no</p>" },
        ],
      });
      expect(snapshot).toBeUndefined();
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
