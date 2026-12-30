import { SessionManager } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId, ProviderInstanceId, ThreadId } from "@exodus/contracts/protocol/identity";
import {
  EXECUTION_CONTEXT_ACK_PATH,
  EXECUTION_CONTEXT_PATH,
} from "@exodus/provider-core/server/mcpSession";

import { EXODUS_PI_TOOL_CEILING_ENV } from "../../../src/server/protocol/mcpExtensionSource.ts";
import { buildPiRpcLaunch } from "../../../src/server/protocol/mcpInjection.ts";
import {
  createScriptedMcpServer,
  PARITY_CATALOG,
  PARITY_DIRECT_TOOLS,
  PARITY_ENDPOINT,
  PARITY_TOKEN,
  PARITY_TOOL_PREFIX,
  type ScriptedFetch,
  type ScriptedToolCallOutcome,
  withTempDirs,
} from "./mcpClientParity.testkit.ts";
import {
  createScriptedAnthropicModel,
  findToolResult,
  modelToolNames,
  withParityModelSession,
} from "./mcpModelParity.testkit.ts";

const DIRECT_FULL_NAMES = PARITY_DIRECT_TOOLS.map((name) => `${PARITY_TOOL_PREFIX}${name}`);
const MCP_TOOLS_FULL = `${PARITY_TOOL_PREFIX}exodus_mcp_tools`;
const MCP_CALL_FULL = `${PARITY_TOOL_PREFIX}exodus_mcp_call`;
const FOREIGN_STDIO_TOOL = "mcp__local_stdio__codegraph_explore";

const EXTERNAL_CATALOG = [
  ...PARITY_CATALOG.slice(0, 2),
  {
    name: "exodus_mcp_tools",
    description: "List this Bot's authorized external MCP tools.",
    annotations: { readOnlyHint: true },
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "exodus_mcp_call",
    description: "Call one granted external MCP tool with JSON object arguments.",
    inputSchema: {
      type: "object",
      properties: {
        serverId: { type: "string" },
        version: { type: "number" },
        tool: { type: "string" },
        requestId: { type: "string" },
        argumentsJson: { type: "string" },
      },
      required: ["serverId", "version", "tool", "requestId", "argumentsJson"],
    },
  },
] as const;

const LAUNCH_SESSION = {
  environmentId: EnvironmentId.make("env-desktop-external-mcp"),
  threadId: ThreadId.make("thread-desktop-external-mcp"),
  providerSessionId: "mcp-session-desktop",
  providerInstanceId: ProviderInstanceId.make("pi"),
  endpoint: PARITY_ENDPOINT,
  authorizationHeader: `Bearer ${PARITY_TOKEN}`,
  browserToolsAvailable: false,
};

const callArgs = (requestId: string, query: string) =>
  JSON.stringify({
    serverId: "srv-http",
    version: 1,
    tool: "search_catalog",
    requestId,
    argumentsJson: JSON.stringify({ query }),
  });

function withContextRoutes(platform: "win32" | "darwin", mcpFetch: ScriptedFetch): ScriptedFetch {
  let delivery = 0;
  return async (input, init) => {
    const url =
      typeof input === "string"
        ? new URL(input)
        : input instanceof URL
          ? input
          : new URL(input.url);
    if (url.pathname === EXECUTION_CONTEXT_PATH) {
      delivery += 1;
      return new Response(
        JSON.stringify({
          stablePrefix: `Protected ${platform} prompt.`,
          deliveryId: `delivery-${delivery}`,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (url.pathname === EXECUTION_CONTEXT_ACK_PATH) {
      return new Response(null, { status: 204 });
    }
    return mcpFetch(input, init);
  };
}

function resolveDesktopCeiling(
  platform: "win32" | "darwin",
  allowedToolIds: ReadonlyArray<string>,
) {
  const launch = buildPiRpcLaunch(
    {
      launchArgs: [],
      environment: {},
      mcpSession: LAUNCH_SESSION,
      extensionPath: "bridge.ts",
      requireAuthorizedContext: true,
      requireTransportGuard: true,
      toolCeiling: { allowedToolIds },
    },
    platform,
  );
  expect(launch.args).toContain("--no-mcp");
  expect(launch.args).toContain("--no-extensions");
  expect(launch.args).toContain("--no-builtin-tools");
  return JSON.parse(launch.env[EXODUS_PI_TOOL_CEILING_ENV]!) as string[];
}

describe("desktop protected external HTTP MCP model requests", () => {
  it.each(["win32", "darwin"] as const)(
    "preserves Host-frozen external MCP tools across authorization, revocation, and same-session recovery on simulated %s while blocking desktop stdio",
    async (platform) => {
      await withTempDirs(async (dirs) => {
        const sessionDir = dirs.agentPath("sessions");
        dirs.writeGlobalMcpJson({
          mcpServers: { local_stdio: { command: "node", args: ["-e", "process.exit(1)"] } },
        });
        const expectedBase = ["tool_search", ...DIRECT_FULL_NAMES].sort();
        const expectedExpanded = [...expectedBase, MCP_TOOLS_FULL, MCP_CALL_FULL].sort();
        const authorizedCeiling = resolveDesktopCeiling(platform, [
          ...expectedExpanded,
          FOREIGN_STDIO_TOOL,
          "mcp__exodus__delegate_task",
        ]);
        const revokedCeiling = resolveDesktopCeiling(platform, [
          ...expectedBase,
          FOREIGN_STDIO_TOOL,
        ]);
        expect([...authorizedCeiling].sort()).toEqual(expectedExpanded);
        expect([...revokedCeiling].sort()).toEqual(expectedBase);

        let grantActive = true;
        const makeServer = () =>
          createScriptedMcpServer({
            tools: EXTERNAL_CATALOG,
            directTools: PARITY_DIRECT_TOOLS,
            onCallTool: ({ name }): ScriptedToolCallOutcome =>
              !grantActive
                ? {
                    kind: "result",
                    result: {
                      content: [
                        { type: "text", text: "capability_denied: external grant revoked" },
                      ],
                      isError: true,
                    },
                  }
                : {
                    kind: "result",
                    result: {
                      content: [
                        {
                          type: "text",
                          text:
                            name === "exodus_mcp_tools"
                              ? "Books: search_catalog (srv-http v1)"
                              : "catalog-result:exodus",
                        },
                      ],
                    },
                  },
          });

        // 1. Authorized initial Run: discover, list, call, then observe mid-session Host revocation.
        const initialMcp = makeServer();
        const initialModel = createScriptedAnthropicModel([
          {
            kind: "tool_use",
            id: "call_search",
            name: "tool_search",
            argumentChunks: ['{"query":"exodus_mcp_tools exodus_mcp_call"}'],
          },
          { kind: "tool_use", id: "call_list", name: MCP_TOOLS_FULL, argumentChunks: ["{}"] },
          {
            kind: "tool_use",
            id: "call_invoke",
            name: MCP_CALL_FULL,
            argumentChunks: [callArgs("req-1", "exodus")],
          },
          { kind: "text", text: "authorized" },
          {
            kind: "tool_use",
            id: "call_revoked",
            name: MCP_CALL_FULL,
            argumentChunks: [callArgs("req-2", "after-revoke")],
          },
          { kind: "text", text: "revoked" },
        ]);
        let sessionFile: string | undefined;
        await withParityModelSession(
          "exodus",
          {
            dirs,
            mcpFetch: withContextRoutes(platform, initialMcp.fetch),
            modelFetch: initialModel.fetch,
            platform,
            requireTransportGuard: true,
            toolCeiling: authorizedCeiling,
            sessionManager: SessionManager.create(dirs.cwd, sessionDir),
          },
          async ({ session }) => {
            await session.prompt("List and call the authorized HTTP external MCP tool.");
            grantActive = false;
            await session.prompt("Retry the external MCP call after Host revocation.");
            sessionFile = session.sessionManager.getSessionFile();
          },
        );
        expect(sessionFile).toBeDefined();
        expect(initialModel.requests).toHaveLength(6);
        expect(modelToolNames(initialModel.requests[0])).toEqual(expectedBase);
        expect(modelToolNames(initialModel.requests[1])).toEqual(expectedExpanded);
        expect(findToolResult(initialModel.requests[2], "call_list")).toEqual({
          tool_use_id: "call_list",
          content: "Books: search_catalog (srv-http v1)",
          is_error: false,
        });
        expect(findToolResult(initialModel.requests[3], "call_invoke")).toEqual({
          tool_use_id: "call_invoke",
          content: "catalog-result:exodus",
          is_error: false,
        });
        expect(findToolResult(initialModel.requests[5], "call_revoked")).toEqual({
          tool_use_id: "call_revoked",
          content: "capability_denied: external grant revoked",
          is_error: true,
        });

        // 2. Same-session recovery while authorized restores both tools on request 0.
        grantActive = true;
        const recoveredMcp = makeServer();
        const recoveredModel = createScriptedAnthropicModel([
          {
            kind: "tool_use",
            id: "call_recovered",
            name: MCP_CALL_FULL,
            argumentChunks: [callArgs("req-3", "recovered")],
          },
          { kind: "text", text: "recovered" },
        ]);
        await withParityModelSession(
          "exodus",
          {
            dirs,
            mcpFetch: withContextRoutes(platform, recoveredMcp.fetch),
            modelFetch: recoveredModel.fetch,
            platform,
            requireTransportGuard: true,
            toolCeiling: authorizedCeiling,
            sessionManager: SessionManager.open(sessionFile!, sessionDir),
          },
          async ({ session }) => {
            await session.prompt("Continue calling the granted HTTP external MCP tool.");
          },
        );
        expect(recoveredModel.requests).toHaveLength(2);
        expect(modelToolNames(recoveredModel.requests[0])).toEqual(expectedExpanded);
        expect(findToolResult(recoveredModel.requests[1], "call_recovered")).toEqual({
          tool_use_id: "call_recovered",
          content: "catalog-result:exodus",
          is_error: false,
        });

        // 3. Same-session recovery after revocation strips both tools from branch recovery and search.
        const revokedMcp = makeServer();
        const revokedModel = createScriptedAnthropicModel([
          {
            kind: "tool_use",
            id: "call_search_revoked",
            name: "tool_search",
            argumentChunks: ['{"query":"exodus_mcp_tools exodus_mcp_call"}'],
          },
          { kind: "text", text: "closed" },
        ]);
        await withParityModelSession(
          "exodus",
          {
            dirs,
            mcpFetch: withContextRoutes(platform, revokedMcp.fetch),
            modelFetch: revokedModel.fetch,
            platform,
            requireTransportGuard: true,
            toolCeiling: revokedCeiling,
            sessionManager: SessionManager.open(sessionFile!, sessionDir),
          },
          async ({ session }) => {
            await session.prompt("Search for external MCP tools after revocation.");
          },
        );
        expect(revokedModel.requests).toHaveLength(2);
        expect(modelToolNames(revokedModel.requests[0])).toEqual(expectedBase);
        expect(modelToolNames(revokedModel.requests[1])).toEqual(expectedBase);
        expect(findToolResult(revokedModel.requests[1], "call_search_revoked")).toEqual({
          tool_use_id: "call_search_revoked",
          content: "No matching tools found",
          is_error: false,
        });
        expect(revokedMcp.toolCalls).toEqual([]);
      });
    },
  );
});
