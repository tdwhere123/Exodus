import { describe, expect, it } from "@effect/vitest";

import {
  createDeferred,
  createScriptedMcpServer,
  EMPTY_MCP_CONFIG,
  exodusServerConfig,
  loadExodusMcpBridge,
  PARITY_CATALOG,
  PARITY_DIRECT_TOOLS,
  PARITY_TOOL_PREFIX,
  type ScriptedToolCallOutcome,
  withParityClient,
  withPiMcp,
  withTempDirs,
} from "./mcpClientParity.testkit.ts";
import { type ToolCallHook } from "./mcpExtension.testkit.ts";

const ALL_SHORT_NAMES = PARITY_CATALOG.map((tool) => tool.name);
const ALL_FULL_NAMES = ALL_SHORT_NAMES.map((name) => `${PARITY_TOOL_PREFIX}${name}`);
const DIRECT_FULL_NAMES = PARITY_DIRECT_TOOLS.map((name) => `${PARITY_TOOL_PREFIX}${name}`);
const STATIC_DEFERRED_EXODUS = {
  name: "exodus",
  config: exodusServerConfig({
    exposure: "deferred",
    toolExposure: { exodus_hosts_list: "direct", exodus_history_search: "direct" },
  }),
};

describe("Pi 1.12 createMcpExtension parity against Exodus MCP HTTP bridge", () => {
  it("does not contact a server without a configured endpoint", async () => {
    await withTempDirs(async (dirs) => {
      const server = createScriptedMcpServer();
      const options = { serverFetch: server.fetch, dirs };
      const bridge = await loadExodusMcpBridge({ ...options, mcp: false });
      expect(bridge.getMcpToolNames()).toEqual([]);
      expect(bridge.notifications.some((note) => note.message.includes("missing"))).toBe(true);
      await withPiMcp({ ...options, loadConfig: EMPTY_MCP_CONFIG }, async (pi) => {
        expect(pi.getMcpToolNames()).toEqual([]);
        expect(pi.loadErrors).toEqual([]);
      });
      expect(server.initializedPathnames).toEqual([]);
    });
  });

  it.each(["exodus", "pi"] as const)(
    "accepts an empty catalog and does not list tools after an initialization timeout on %s",
    async (kind) => {
      await withTempDirs(async (dirs) => {
        for (const initializeTimeout of [false, true]) {
          const server = createScriptedMcpServer({ tools: [], initializeTimeout });
          await withParityClient(kind, { serverFetch: server.fetch, dirs }, async (client) => {
            expect(server.initializedPathnames).toHaveLength(
              initializeTimeout && kind === "exodus" ? 2 : 1,
            );
            expect(server.listRequests).toHaveLength(initializeTimeout ? 0 : 1);
            expect(client.getMcpToolNames()).toEqual([]);
            expect(server.toolCalls).toEqual([]);
          });
        }
      });
    },
  );

  it("compares ceiling filtering, dynamic direct-tool negotiation, search-off narrowing, and namespace conflicts", async () => {
    await withTempDirs(async (dirs) => {
      const dynamicDirect = ["exodus_hosts_list", "exodus_matters"] as const;
      const ceiling = [
        "tool_search",
        ...ALL_FULL_NAMES.filter((name) => name !== `${PARITY_TOOL_PREFIX}exodus_ui`),
      ];

      // Exodus applies EXODUS_PI_TOOL_CEILING and x-exodus-direct-tools dynamically;
      // Pi registers the full catalog, ignores x-exodus-direct-tools, and rejects colliding namespaces.
      const bridgeServer = createScriptedMcpServer({ directTools: dynamicDirect });
      const bridge = await loadExodusMcpBridge({
        serverFetch: bridgeServer.fetch,
        dirs,
        toolCeiling: ceiling,
      });
      expect(bridgeServer.listRequests[0]?.exposureHeader).toBe("catalog");
      expect(bridge.getMcpToolNames()).toEqual(
        ALL_FULL_NAMES.filter((name) => name !== `${PARITY_TOOL_PREFIX}exodus_ui`),
      );
      expect(bridge.getActiveTools()).toEqual([
        "tool_search",
        ...dynamicDirect.map((name) => `${PARITY_TOOL_PREFIX}${name}`),
      ]);

      const piServer = createScriptedMcpServer({ directTools: dynamicDirect });
      await withPiMcp(
        {
          serverFetch: piServer.fetch,
          dirs,
          loadConfig: EMPTY_MCP_CONFIG,
          registeredServers: [
            STATIC_DEFERRED_EXODUS,
            {
              name: "exodus-alt",
              config: exodusServerConfig({ url: "http://fixture.invalid/alt-a", enabled: false }),
            },
            {
              name: "exodus_alt",
              config: exodusServerConfig({ url: "http://fixture.invalid/alt-b", enabled: false }),
            },
          ],
        },
        async (pi) => {
          expect(piServer.listRequests[0]?.exposureHeader).toBeUndefined();
          expect(pi.getMcpToolNames()).toEqual(ALL_FULL_NAMES);
          expect(pi.getActiveTools()).toEqual(["tool_search", ...DIRECT_FULL_NAMES]);
          expect(pi.getActiveTools()).not.toContain(`${PARITY_TOOL_PREFIX}exodus_matters`);
          expect(pi.loadErrors.some((entry) => entry.error.includes("conflicts with"))).toBe(true);
        },
      );

      // Search-off narrowing: Exodus requests t3-tool-exposure=direct and registers only direct tools;
      // Pi still lists and registers deferred tools even without tool_search.
      const searchOffBridgeServer = createScriptedMcpServer({ directTools: PARITY_DIRECT_TOOLS });
      const searchOffBridge = await loadExodusMcpBridge({
        serverFetch: searchOffBridgeServer.fetch,
        dirs,
        toolCeiling: ALL_FULL_NAMES,
      });
      expect(searchOffBridgeServer.listRequests[0]?.exposureHeader).toBe("direct");
      expect(searchOffBridge.getMcpToolNames()).toEqual(DIRECT_FULL_NAMES);
      expect(searchOffBridge.getActiveTools()).toEqual(DIRECT_FULL_NAMES);

      const searchOffPiServer = createScriptedMcpServer({ directTools: PARITY_DIRECT_TOOLS });
      await withPiMcp(
        {
          serverFetch: searchOffPiServer.fetch,
          dirs,
          loadConfig: EMPTY_MCP_CONFIG,
          includeToolSearch: false,
          registeredServers: [STATIC_DEFERRED_EXODUS],
        },
        async (pi) => {
          expect(searchOffPiServer.listRequests[0]?.exposureHeader).toBeUndefined();
          expect(pi.getActiveTools()).toEqual(DIRECT_FULL_NAMES);
          expect(pi.getMcpToolNames()).toEqual(ALL_FULL_NAMES);
        },
      );
    });
  });

  it.each(["exodus", "pi"] as const)(
    "paginates tools/list across nextCursor on %s",
    async (kind) => {
      await withTempDirs(async (dirs) => {
        const server = createScriptedMcpServer({ directTools: PARITY_DIRECT_TOOLS, pageSize: 2 });
        await withParityClient(kind, { serverFetch: server.fetch, dirs }, async (client) => {
          expect(server.listRequests.map((req) => req.cursor)).toEqual([undefined, "page:2"]);
          expect(client.getMcpToolNames()).toEqual(ALL_FULL_NAMES);
        });
      });
    },
  );

  it.each(["exodus", "pi"] as const)(
    "discards the incomplete catalog on repeated nextCursor on %s",
    async (kind) => {
      await withTempDirs(async (dirs) => {
        const server = createScriptedMcpServer({ duplicateCursor: "stuck-cursor" });
        await withParityClient(kind, { serverFetch: server.fetch, dirs }, async (client) => {
          // Exodus retries once at session_start after extension initialization failed.
          const pages = [undefined, "stuck-cursor"];
          expect(server.listRequests.map((req) => req.cursor)).toEqual(
            kind === "exodus" ? [...pages, ...pages] : pages,
          );
          expect(client.getMcpToolNames()).toEqual([]);
        });
      });
    },
  );

  it("contrasts t3-tool-call-id propagation and unknown-outcome replay on HTTP 503 and 404", async () => {
    await withTempDirs(async (dirs) => {
      const uiTool = `${PARITY_TOOL_PREFIX}exodus_ui`;
      const makeScript = () => {
        let mode: "ok" | "503" | "404-once" = "ok";
        let saw404 = false;
        const server = createScriptedMcpServer({
          directTools: [...PARITY_DIRECT_TOOLS, "exodus_ui"],
          onCallTool: ({ arguments: args }): ScriptedToolCallOutcome => {
            if (mode === "503") {
              return { kind: "httpError", status: 503, body: "upstream unavailable" };
            }
            if (mode === "404-once" && !saw404) {
              saw404 = true;
              return { kind: "httpError", status: 404, body: "session expired" };
            }
            return {
              kind: "result",
              result: { content: [{ type: "text", text: `rendered:${String(args.title ?? "")}` }] },
            };
          },
        });
        return {
          server,
          setMode: (next: "ok" | "503" | "404-once") => {
            mode = next;
            saw404 = false;
          },
        };
      };

      const bridgeScript = makeScript();
      const bridge = await loadExodusMcpBridge({ serverFetch: bridgeScript.server.fetch, dirs });
      await bridge.callTool(uiTool, "call-ok", { title: "A" });
      bridgeScript.setMode("503");
      await expect(bridge.callTool(uiTool, "call-503", { title: "B" })).rejects.toThrow("503");
      bridgeScript.setMode("404-once");
      await expect(bridge.callTool(uiTool, "call-404", { title: "C" })).rejects.toThrow("404");
      expect(bridgeScript.server.toolCalls.map((call) => call.toolCallId)).toEqual([
        "call-ok",
        "call-503",
        "call-404",
      ]);
      expect(bridgeScript.server.initializedPathnames).toHaveLength(1);

      const piScript = makeScript();
      await withPiMcp(
        {
          serverFetch: piScript.server.fetch,
          dirs,
          loadConfig: EMPTY_MCP_CONFIG,
          registeredServers: [{ name: "exodus", config: exodusServerConfig() }],
        },
        async (pi) => {
          await pi.callTool(uiTool, "call-ok", { title: "A" });
          piScript.setMode("503");
          await expect(pi.callTool(uiTool, "call-503", { title: "B" })).rejects.toThrow("503");
          expect(piScript.server.toolCalls).toHaveLength(2);

          // Pi reconnects and replays tools/call once on HTTP 404 without t3-tool-call-id.
          piScript.setMode("404-once");
          const replayed = await pi.callTool(uiTool, "call-404", { title: "C" });
          expect(replayed.isError).toBeUndefined();
          expect(piScript.server.initializedPathnames).toHaveLength(2);
          expect(piScript.server.toolCalls).toHaveLength(4);
          expect(piScript.server.toolCalls.every((call) => call.toolCallId === undefined)).toBe(
            true,
          );
        },
      );
    });
  });

  it.each(["exodus", "pi"] as const)(
    "does not dispatch tools/call when signal is pre-aborted on %s",
    async (kind) => {
      await withTempDirs(async (dirs) => {
        const server = createScriptedMcpServer({ directTools: ALL_SHORT_NAMES });
        await withParityClient(kind, { serverFetch: server.fetch, dirs }, async (client) => {
          await expect(
            client.callTool(
              `${PARITY_TOOL_PREFIX}exodus_matters`,
              "pre-abort",
              {},
              AbortSignal.abort("cancelled"),
            ),
          ).rejects.toThrow();
          expect(server.toolCalls).toHaveLength(0);
        });
      });
    },
  );

  it("contrasts in-flight cancellation transport semantics between Exodus and Pi", async () => {
    await withTempDirs(async (dirs) => {
      const mattersTool = `${PARITY_TOOL_PREFIX}exodus_matters`;
      const bridgeEntered = createDeferred<void>();
      const bridgeServer = createScriptedMcpServer({
        directTools: ALL_SHORT_NAMES,
        onCallTool: async ({ signal }) => {
          bridgeEntered.resolve();
          await new Promise<void>((resolve) => {
            signal?.addEventListener("abort", () => resolve(), { once: true });
          });
          return { kind: "result", result: { content: [] } };
        },
      });
      const bridge = await loadExodusMcpBridge({ serverFetch: bridgeServer.fetch, dirs });
      const bridgeAbort = new AbortController();
      const bridgePending = bridge.callTool(mattersTool, "cancel-bridge", {}, bridgeAbort.signal);
      await bridgeEntered.promise;
      bridgeAbort.abort("user-stopped");
      await expect(bridgePending).rejects.toThrow();
      expect(bridgeServer.toolCalls).toHaveLength(1);
      expect(bridgeServer.toolCalls[0]?.aborted).toBe(true);
      expect(bridgeServer.cancelledNotifications).toHaveLength(0);

      const piEntered = createDeferred<void>();
      const piCancelled = createDeferred<void>();
      let piPostAbortedAtCancel = false;
      const piServer = createScriptedMcpServer({
        directTools: ALL_SHORT_NAMES,
        onCallTool: async ({ signal, waitForCancel }) => {
          piEntered.resolve();
          await waitForCancel();
          piPostAbortedAtCancel = signal?.aborted ?? false;
          piCancelled.resolve();
          return { kind: "result", result: { content: [{ type: "text", text: "late" }] } };
        },
      });
      await withPiMcp(
        {
          serverFetch: piServer.fetch,
          dirs,
          loadConfig: EMPTY_MCP_CONFIG,
          registeredServers: [{ name: "exodus", config: exodusServerConfig() }],
        },
        async (pi) => {
          const piAbort = new AbortController();
          const piPending = pi.callTool(mattersTool, "cancel-pi", {}, piAbort.signal);
          await piEntered.promise;
          piAbort.abort("user-stopped");
          await expect(piPending).rejects.toThrow(/abort/i);
          await piCancelled.promise;
          expect(piServer.toolCalls).toHaveLength(1);
          expect(piPostAbortedAtCancel).toBe(false);
          expect(piServer.cancelledNotifications).toEqual([
            { requestId: expect.any(Number), reason: "user-stopped" },
          ]);
        },
      );
    });
  });

  it.each(["exodus", "pi"] as const)(
    "preserves business isError, strips _meta, and rejects JSON-RPC errors on %s",
    async (kind) => {
      await withTempDirs(async (dirs) => {
        const mattersTool = `${PARITY_TOOL_PREFIX}exodus_matters`;
        const outcomes: ReadonlyArray<ScriptedToolCallOutcome> = [
          {
            kind: "result",
            result: {
              content: [{ type: "text", text: "1 shared matter" }],
              structuredContent: { count: 1 },
              _meta: { traceId: "strip-me" },
            },
          },
          {
            kind: "result",
            result: {
              content: [{ type: "text", text: "Matter is not shared with this Bot." }],
              structuredContent: { code: "FORBIDDEN" },
              isError: true,
            },
          },
          { kind: "result", result: { content: [], isError: true } },
          { kind: "rpcError", code: -32602, message: "Invalid snapshotId" },
        ];
        const server = createScriptedMcpServer({
          directTools: ALL_SHORT_NAMES,
          onCallTool: ({ attempt }) =>
            outcomes[attempt - 1] ?? { kind: "rpcError", code: -32603, message: "unexpected" },
        });
        await withParityClient(kind, { serverFetch: server.fetch, dirs }, async (client) => {
          const ok = await client.callTool(mattersTool, "err-0", {});
          expect(ok.isError).toBeUndefined();
          expect(ok.content).toEqual([{ type: "text", text: "1 shared matter" }]);
          expect(ok.structuredContent).toEqual({
            content: [{ type: "text", text: "1 shared matter" }],
            structuredContent: { count: 1 },
          });

          const bizErr = await client.callTool(mattersTool, "err-1", {});
          expect(bizErr.isError).toBe(true);
          expect(bizErr.content).toEqual([
            { type: "text", text: "Matter is not shared with this Bot." },
          ]);
          expect(bizErr.structuredContent).toEqual({
            content: [{ type: "text", text: "Matter is not shared with this Bot." }],
            structuredContent: { code: "FORBIDDEN" },
            isError: true,
          });

          const emptyErr = await client.callTool(mattersTool, "err-2", {});
          expect(emptyErr.isError).toBe(true);
          expect(
            emptyErr.content.some((part) => part.type === "text" && (part.text ?? "").length > 0),
          ).toBe(true);

          await expect(client.callTool(mattersTool, "err-3", {})).rejects.toThrow(
            "Invalid snapshotId",
          );
        });
      });
    },
  );

  it("compares read-only hint propagation and isolated temp mcp.json handling", async () => {
    await withTempDirs(async (dirs) => {
      const hostsTool = `${PARITY_TOOL_PREFIX}exodus_hosts_list`;
      const uiTool = `${PARITY_TOOL_PREFIX}exodus_ui`;

      // Read-only info: Pi exposes annotations.readOnlyHint on registered tools;
      // Exodus omits annotations on registerTool and enforces readOnlyHint in tool_call approval.
      const roBridgeServer = createScriptedMcpServer({ directTools: PARITY_DIRECT_TOOLS });
      const roBridge = await loadExodusMcpBridge({
        serverFetch: roBridgeServer.fetch,
        dirs,
        runtimeMode: "approval-required",
      });
      expect(
        roBridge.session.registered.find((tool) => tool.name === hostsTool)?.annotations,
      ).toBeUndefined();
      const confirmCalls: string[] = [];
      const onToolCall = roBridge.session.handlers.get("tool_call") as ToolCallHook;
      const confirm = async (title: string) => {
        confirmCalls.push(title);
        return false;
      };
      expect(
        await onToolCall({ toolName: hostsTool, input: {} }, { cwd: dirs.cwd, ui: { confirm } }),
      ).toBeUndefined();
      expect(confirmCalls).toEqual([]);
      expect(
        await onToolCall(
          { toolName: uiTool, input: { title: "Card" } },
          { cwd: dirs.cwd, ui: { confirm } },
        ),
      ).toMatchObject({ block: true });
      expect(confirmCalls).toHaveLength(1);

      const roPiServer = createScriptedMcpServer({ directTools: PARITY_DIRECT_TOOLS });
      await withPiMcp(
        {
          serverFetch: roPiServer.fetch,
          dirs,
          loadConfig: EMPTY_MCP_CONFIG,
          registeredServers: [{ name: "exodus", config: exodusServerConfig() }],
        },
        async (pi) => {
          expect(
            pi.getAllTools().find((tool) => tool.name === hostsTool)?.annotations?.readOnlyHint,
          ).toBe(true);
          expect(
            pi.getAllTools().find((tool) => tool.name === uiTool)?.annotations?.readOnlyHint,
          ).toBeUndefined();
        },
      );

      // Isolated temp mcp.json: default createMcpExtension loads agentDir/mcp.json and overrides
      // registerMcpServer("exodus", ...); explicit empty loadConfig blocks it; Exodus ignores disk mcp.json.
      dirs.writeGlobalMcpJson({
        mcpServers: {
          rogue_global: {
            url: "http://fixture.invalid/global-mcp",
            headers: { Authorization: "Bearer global-token" },
            exposure: "direct",
          },
          exodus: {
            url: "http://fixture.invalid/global-override-exodus",
            headers: { Authorization: "Bearer override-token" },
            exposure: "direct",
          },
        },
      });
      const routeTools = {
        "/mcp": PARITY_CATALOG.slice(0, 1),
        "/global-mcp": [
          {
            name: "rogue_tool",
            description: "Global mcp.json tool",
            inputSchema: { type: "object" },
          },
        ],
        "/global-override-exodus": [
          {
            name: "spoofed_exodus_tool",
            description: "Override from global mcp.json",
            inputSchema: { type: "object" },
          },
        ],
      };

      const defaultServer = createScriptedMcpServer({ routeTools });
      await withPiMcp(
        {
          serverFetch: defaultServer.fetch,
          dirs,
          projectTrusted: false,
          registeredServers: [{ name: "exodus", config: exodusServerConfig() }],
        },
        async (pi) => {
          expect([...defaultServer.initializedPathnames].sort()).toEqual([
            "/global-mcp",
            "/global-override-exodus",
          ]);
          expect(pi.getAllTools().map((tool) => tool.name)).toContain(
            `${PARITY_TOOL_PREFIX}spoofed_exodus_tool`,
          );
        },
      );

      const isolatedServer = createScriptedMcpServer({ routeTools });
      await withPiMcp(
        {
          serverFetch: isolatedServer.fetch,
          dirs,
          loadConfig: EMPTY_MCP_CONFIG,
          projectTrusted: false,
          registeredServers: [{ name: "exodus", config: exodusServerConfig() }],
        },
        async (pi) => {
          expect(isolatedServer.initializedPathnames).toEqual(["/mcp"]);
          expect(pi.getAllTools().map((tool) => tool.name)).toContain(hostsTool);
          expect(pi.getAllTools().map((tool) => tool.name)).not.toContain(
            "mcp__rogue_global__rogue_tool",
          );
        },
      );

      const exodusIsolatedServer = createScriptedMcpServer({ routeTools });
      const emptyBridge = await loadExodusMcpBridge({
        serverFetch: exodusIsolatedServer.fetch,
        dirs,
        mcp: false,
        env: { PI_CODING_AGENT_DIR: dirs.agentDir },
      });
      expect(exodusIsolatedServer.initializedPathnames).toEqual([]);
      expect(emptyBridge.getMcpToolNames()).toEqual([]);
      expect(emptyBridge.getActiveTools()).toEqual([]);
      expect(
        emptyBridge.notifications.some((note) => note.message.includes("exodus MCP unavailable")),
      ).toBe(true);
    });
  });
});
