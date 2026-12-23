import { EnvironmentId, ProviderInstanceId, ThreadId } from "@exodus/contracts/protocol/identity";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { McpSchema, McpServer } from "effect/ai";

import * as SourceAuthorization from "../../../../../../src/access/disclosure/SourceAuthorization.ts";
import * as ThreadManagement from "../../../../../../src/execution/threads/ThreadManagementService.ts";
import { layerMemory } from "../../../../../../src/platform/sqlite/Sqlite.ts";
import * as McpInvocationContext from "../../../../../../src/protocol/command/McpInvocationContext.ts";
import * as McpHttpServer from "../../../../../../src/transport/mcp/server/McpHttpServer.ts";
import { layerSnapshot } from "../../../../../../src/transport/mcp/toolkits/environment/preview/handlers.ts";
import { PreviewSnapshotToolkit } from "../../../../../../src/transport/mcp/toolkits/environment/preview/tools.ts";
import * as PreviewAutomationBroker from "../../../../../../src/workspace/preview/session/PreviewAutomationBroker.ts";
import { liveThreadShell } from "../../../access/McpToolAccess.testkit.ts";

const mcpClient = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "mcp-test", version: "1" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "mcp-test", version: "1" },
  },
  getClient: Effect.die("unused"),
});

const endedThreadId = ThreadId.make("thread:preview-ended");
const activeThreadId = ThreadId.make("thread:preview-active");

const baseScope = {
  environmentId: EnvironmentId.make("env:preview-test"),
  capabilities: new Set(["preview"] as const),
  issuedAt: 0,
  requestNamespace: "preview-test",
  client: undefined,
} as const;

const endedScope: McpInvocationContext.McpInvocationScope = {
  ...baseScope,
  thread: {
    threadId: endedThreadId,
    providerInstanceId: ProviderInstanceId.make("codex"),
    providerSessionId: "session:preview-test",
  },
};
const activeScope: McpInvocationContext.McpInvocationScope = {
  ...baseScope,
  thread: {
    threadId: activeThreadId,
    providerInstanceId: ProviderInstanceId.make("codex"),
    providerSessionId: "session:preview-test",
  },
};

const makeServerLayer = (onInvoke: () => void) => {
  const threads = Layer.mock(ThreadManagement.ThreadManagementService)({
    getThreadShell: (threadId) =>
      Effect.succeed(
        liveThreadShell(threadId, threadId === endedThreadId ? { activeRunId: null } : {}),
      ),
  });
  const broker = Layer.mock(PreviewAutomationBroker.PreviewAutomationBroker)({
    invoke: <A>() =>
      Effect.sync(() => {
        onInvoke();
        return {
          url: "https://example.test",
          title: "Example",
          loading: false,
          visibleText: "Example",
          accessibilityTree: null,
          consoleEntries: [],
          networkEntries: [],
          actionTimeline: [],
          screenshot: { mimeType: "image/png", data: "iVBORw0KGgo=", width: 1280, height: 720 },
        } as A;
      }),
  });
  return McpHttpServer.toolkitRegistration(PreviewSnapshotToolkit, layerSnapshot).pipe(
    Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
    Layer.provide(
      SourceAuthorization.layer.pipe(Layer.provide(threads), Layer.provide(layerMemory)),
    ),
    Layer.provide(broker),
    Layer.provide(threads),
  );
};

it.effect(
  "rejects preview_snapshot({ save: true }) from ended threads while preserving read-only save: false",
  () =>
    Effect.gen(function* () {
      let brokerCalls = 0;
      const serverLayer = makeServerLayer(() => {
        brokerCalls += 1;
      });

      const callSnapshot = (
        scope: McpInvocationContext.McpInvocationScope,
        args: Record<string, unknown>,
      ) =>
        Effect.gen(function* () {
          const server = yield* McpServer.McpServer;
          return yield* server.callTool({ name: "preview_snapshot", arguments: args });
        }).pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
          Effect.provideService(McpSchema.McpServerClient, mcpClient),
          Effect.provide(serverLayer),
        );

      const denied = yield* callSnapshot(endedScope, { save: true });
      expect(denied.isError).toBe(true);
      const deniedText = denied.content[0]?.type === "text" ? denied.content[0].text : "";
      expect(deniedText).toContain("no longer owns an active thread run");
      expect(brokerCalls).toBe(0);

      // Anti-regression: ended threads may still perform read-only preview_snapshot({ save: false }).
      const readOnly = yield* callSnapshot(endedScope, { save: false });
      expect(readOnly.isError).not.toBe(true);
      expect(brokerCalls).toBe(1);

      // Active threads may still call preview_snapshot({ save: true }).
      const activeSave = yield* callSnapshot(activeScope, { save: true });
      expect(activeSave.isError).not.toBe(true);
      expect(brokerCalls).toBe(2);
    }),
);
