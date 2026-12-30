import { describe, expect, it } from "@effect/vitest";

import {
  createDeferred,
  createScriptedMcpServer,
  exodusServerConfig,
  PARITY_CATALOG,
  PARITY_DIRECT_TOOLS,
  PARITY_TOOL_PREFIX,
  type ScriptedToolCallOutcome,
  withTempDirs,
} from "./mcpClientParity.testkit.ts";
import {
  createScriptedAnthropicModel,
  findToolResult,
  modelToolNames,
  type ParityKind,
  withParityModelSession,
} from "./mcpModelParity.testkit.ts";

const ALL_SHORT_NAMES = PARITY_CATALOG.map((tool) => tool.name);
const ALL_FULL_NAMES = ALL_SHORT_NAMES.map((name) => `${PARITY_TOOL_PREFIX}${name}`);
const DIRECT_FULL_NAMES = PARITY_DIRECT_TOOLS.map((name) => `${PARITY_TOOL_PREFIX}${name}`);
const DEFERRED_PI_CONFIG = exodusServerConfig({
  exposure: "deferred",
  toolExposure: { exodus_hosts_list: "direct", exodus_history_search: "direct" },
});

describe("Pi 1.12 model-driven MCP tool call chain parity", () => {
  it("compares model-visible tool names across deferred discovery, dynamic direct negotiation, and ceiling", async () => {
    const runSearch = async (
      kind: ParityKind,
      directTools: ReadonlyArray<string>,
      toolCeiling?: ReadonlyArray<string>,
    ) =>
      withTempDirs(async (dirs) => {
        const mcp = createScriptedMcpServer({ directTools });
        const model = createScriptedAnthropicModel([
          {
            kind: "tool_use",
            id: "call_search_ui",
            name: "tool_search",
            argumentChunks: ['{"query":"render ui card"}'],
          },
          { kind: "text", text: "done" },
        ]);
        await withParityModelSession(
          kind,
          {
            dirs,
            mcpFetch: mcp.fetch,
            modelFetch: model.fetch,
            includeToolSearch: true,
            piServerConfig: DEFERRED_PI_CONFIG,
            ...(toolCeiling === undefined ? {} : { toolCeiling }),
          },
          async ({ session }) => {
            await session.prompt("Find the UI card tool.");
          },
        );
        // An absent follow-up must not pass the negative ceiling assertion.
        expect(model.requests).toHaveLength(2);
        expect(findToolResult(model.requests[1], "call_search_ui")).toBeDefined();
        return model.requests;
      });

    for (const kind of ["exodus", "pi"] as const) {
      const requests = await runSearch(kind, PARITY_DIRECT_TOOLS);
      expect(modelToolNames(requests[0])).toEqual(["tool_search", ...DIRECT_FULL_NAMES].sort());
      expect(modelToolNames(requests[1])).toEqual(
        ["tool_search", ...DIRECT_FULL_NAMES, `${PARITY_TOOL_PREFIX}exodus_ui`].sort(),
      );
      expect(findToolResult(requests[1], "call_search_ui")?.is_error).toBe(false);
    }

    // Exodus follows x-exodus-direct-tools and EXODUS_PI_TOOL_CEILING dynamically;
    // Pi keeps its static toolExposure and still exposes deferred tools outside the ceiling.
    const dynamicDirect = ["exodus_hosts_list", "exodus_matters"] as const;
    const ceiling = [
      "tool_search",
      ...ALL_FULL_NAMES.filter((name) => name !== `${PARITY_TOOL_PREFIX}exodus_ui`),
    ];
    const exodusRequests = await runSearch("exodus", dynamicDirect, ceiling);
    expect(modelToolNames(exodusRequests[0])).toEqual(
      ["tool_search", ...dynamicDirect.map((name) => `${PARITY_TOOL_PREFIX}${name}`)].sort(),
    );
    expect(modelToolNames(exodusRequests[1])).not.toContain(`${PARITY_TOOL_PREFIX}exodus_ui`);

    const piRequests = await runSearch("pi", dynamicDirect);
    expect(modelToolNames(piRequests[0])).toEqual(["tool_search", ...DIRECT_FULL_NAMES].sort());
    expect(modelToolNames(piRequests[1])).toContain(`${PARITY_TOOL_PREFIX}exodus_ui`);
  });

  it.each(["exodus", "pi"] as const)(
    "does not dispatch premature MCP calls on partial or truncated arguments and executes complete arguments once on %s",
    async (kind) => {
      await withTempDirs(async (dirs) => {
        const uiTool = `${PARITY_TOOL_PREFIX}exodus_ui`;
        const partialChunks = ['{"title":"Par', "tial", ' Card"}'] as const;
        const deltaGates = partialChunks.map(() => createDeferred<void>());
        const observedDeltas: string[] = [];
        const mcpCallsAtDelta: number[] = [];
        const execStartsAtDelta: number[] = [];
        const completeExecStarts: string[] = [];

        const mcp = createScriptedMcpServer({
          directTools: [...PARITY_DIRECT_TOOLS, "exodus_ui"],
          onCallTool: ({ arguments: args }): ScriptedToolCallOutcome => ({
            kind: "result",
            result: { content: [{ type: "text", text: `rendered:${String(args.title ?? "")}` }] },
          }),
        });
        const model = createScriptedAnthropicModel([
          {
            kind: "tool_use",
            id: "call_truncated",
            name: uiTool,
            argumentChunks: ['{"title":"Trun'],
            stopReason: "max_tokens",
          },
          {
            kind: "tool_use",
            id: "call_complete",
            name: uiTool,
            argumentChunks: partialChunks,
            stopReason: "tool_use",
            afterChunk: (index) => deltaGates[index]!.promise,
          },
          { kind: "text", text: "rendered" },
        ]);

        await withParityModelSession(
          kind,
          { dirs, mcpFetch: mcp.fetch, modelFetch: model.fetch },
          async ({ session }) => {
            const unsubscribe = session.subscribe((event) => {
              if (event.type === "tool_execution_start" && event.toolCallId === "call_complete") {
                completeExecStarts.push(event.toolCallId);
              }
              if (
                event.type === "message_update" &&
                event.assistantMessageEvent.type === "toolcall_delta"
              ) {
                const block =
                  event.assistantMessageEvent.partial.content[
                    event.assistantMessageEvent.contentIndex
                  ];
                if (block?.type === "toolCall" && block.id === "call_complete") {
                  observedDeltas.push(event.assistantMessageEvent.delta);
                  mcpCallsAtDelta.push(mcp.toolCalls.length);
                  execStartsAtDelta.push(completeExecStarts.length);
                  deltaGates[observedDeltas.length - 1]?.resolve();
                }
              }
            });
            try {
              await session.prompt("Render a card titled Partial Card.");
            } finally {
              unsubscribe();
            }
          },
        );

        expect(model.requests).toHaveLength(3);
        const truncatedResult = findToolResult(model.requests[1], "call_truncated");
        expect(truncatedResult?.is_error).toBe(true);
        expect(String(truncatedResult?.content ?? "")).toContain("output token limit");

        expect(observedDeltas).toEqual(partialChunks);
        expect(mcpCallsAtDelta).toEqual([0, 0, 0]);
        expect(execStartsAtDelta).toEqual([0, 0, 0]);
        expect(completeExecStarts).toEqual(["call_complete"]);

        expect(mcp.toolCalls).toEqual([
          {
            name: "exodus_ui",
            arguments: { title: "Partial Card" },
            toolCallId: kind === "exodus" ? "call_complete" : undefined,
            aborted: false,
          },
        ]);
        expect(findToolResult(model.requests[2], "call_complete")).toEqual({
          tool_use_id: "call_complete",
          content: "rendered:Partial Card",
          is_error: false,
        });
      });
    },
  );

  it.each(["exodus", "pi"] as const)(
    "returns business isError results and JSON-RPC failures to the next model turn on %s",
    async (kind) => {
      await withTempDirs(async (dirs) => {
        const mattersTool = `${PARITY_TOOL_PREFIX}exodus_matters`;
        const outcomes: ReadonlyArray<ScriptedToolCallOutcome> = [
          {
            kind: "result",
            result: {
              content: [{ type: "text", text: "Matter is not shared with this Bot." }],
              structuredContent: { code: "FORBIDDEN" },
              _meta: { traceId: "strip-me" },
              isError: true,
            },
          },
          { kind: "result", result: { content: [], isError: true } },
          { kind: "rpcError", code: -32602, message: "Invalid snapshotId" },
        ];
        const mcp = createScriptedMcpServer({
          directTools: ALL_SHORT_NAMES,
          onCallTool: ({ attempt }) =>
            outcomes[attempt - 1] ?? { kind: "rpcError", code: -32603, message: "unexpected" },
        });
        const model = createScriptedAnthropicModel([
          {
            kind: "tool_use",
            id: "call_biz_text",
            name: mattersTool,
            argumentChunks: ['{"snapshotId":"s1"}'],
          },
          {
            kind: "tool_use",
            id: "call_biz_empty",
            name: mattersTool,
            argumentChunks: ['{"snapshotId":"s2"}'],
          },
          {
            kind: "tool_use",
            id: "call_rpc_err",
            name: mattersTool,
            argumentChunks: ['{"snapshotId":"s3"}'],
          },
          { kind: "text", text: "handled" },
        ]);

        const toolEnds: Array<{
          readonly toolCallId: string;
          readonly isError: boolean;
          readonly structuredContent: unknown;
        }> = [];

        await withParityModelSession(
          kind,
          { dirs, mcpFetch: mcp.fetch, modelFetch: model.fetch },
          async ({ session, events }) => {
            await session.prompt("Inspect matters s1, s2, and s3.");
            for (const event of events) {
              if (event.type !== "tool_execution_end") continue;
              const result = event.result as { readonly structuredContent?: unknown } | undefined;
              toolEnds.push({
                toolCallId: event.toolCallId,
                isError: event.isError,
                structuredContent: result?.structuredContent,
              });
            }
          },
        );

        expect(model.requests).toHaveLength(4);
        expect(mcp.toolCalls.map((call) => call.arguments)).toEqual([
          { snapshotId: "s1" },
          { snapshotId: "s2" },
          { snapshotId: "s3" },
        ]);

        const bizTextResult = findToolResult(model.requests[1], "call_biz_text");
        expect(bizTextResult).toEqual({
          tool_use_id: "call_biz_text",
          content: "Matter is not shared with this Bot.",
          is_error: true,
        });
        expect(JSON.stringify(model.requests[1]?.messages)).not.toContain("strip-me");
        expect(JSON.stringify(model.requests[1]?.messages)).not.toContain("FORBIDDEN");

        // When content is empty and structuredContent is absent, Exodus falls back to raw MCP
        // result JSON while Pi synthesizes a text error line; both mark is_error.
        expect(findToolResult(model.requests[2], "call_biz_empty")).toEqual({
          tool_use_id: "call_biz_empty",
          content:
            kind === "exodus"
              ? '{"content":[],"isError":true}'
              : "MCP tool exodus/exodus_matters returned an error",
          is_error: true,
        });

        const rpcErrResult = findToolResult(model.requests[3], "call_rpc_err");
        expect(rpcErrResult?.is_error).toBe(true);
        expect(String(rpcErrResult?.content ?? "")).toContain("Invalid snapshotId");

        expect(toolEnds).toEqual([
          {
            toolCallId: "call_biz_text",
            isError: true,
            structuredContent: {
              content: [{ type: "text", text: "Matter is not shared with this Bot." }],
              structuredContent: { code: "FORBIDDEN" },
              isError: true,
            },
          },
          {
            toolCallId: "call_biz_empty",
            isError: true,
            structuredContent: { content: [], isError: true },
          },
          {
            toolCallId: "call_rpc_err",
            isError: true,
            structuredContent: undefined,
          },
        ]);
      });
    },
  );
});
