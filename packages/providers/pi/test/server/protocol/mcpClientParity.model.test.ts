import {
  createAgentSession,
  createMcpExtension,
  createToolSearchExtension,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  type AgentSession,
  type AgentSessionEvent,
  type McpServerConfig,
} from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";

import {
  EXODUS_MCP_BEARER_ENV,
  EXODUS_MCP_URL_ENV,
  EXODUS_PI_MCP_EXTENSION_PATH_ENV,
  EXODUS_PI_RUNTIME_MODE_ENV,
  EXODUS_PI_TOOL_CEILING_ENV,
  PI_EXODUS_MCP_EXTENSION_FILENAME,
  PI_EXODUS_MCP_EXTENSION_SOURCE,
} from "../../../src/server/protocol/mcpExtensionSource.ts";
import {
  createDeferred,
  createScriptedMcpServer,
  EMPTY_MCP_CONFIG,
  exodusServerConfig,
  PARITY_CATALOG,
  PARITY_DIRECT_TOOLS,
  PARITY_ENDPOINT,
  PARITY_HOST,
  PARITY_TOKEN,
  PARITY_TOOL_PREFIX,
  type ScriptedFetch,
  type ScriptedToolCallOutcome,
  type TempParityDirs,
  withTempDirs,
} from "./mcpClientParity.testkit.ts";

const MODEL_HOST = "model.fixture.invalid";
const MODEL_PROVIDER = "local-parity";
const MODEL_ID = "parity-model";
const ALL_SHORT_NAMES = PARITY_CATALOG.map((tool) => tool.name);
const ALL_FULL_NAMES = ALL_SHORT_NAMES.map((name) => `${PARITY_TOOL_PREFIX}${name}`);
const DIRECT_FULL_NAMES = PARITY_DIRECT_TOOLS.map((name) => `${PARITY_TOOL_PREFIX}${name}`);
const DEFERRED_PI_CONFIG = exodusServerConfig({
  exposure: "deferred",
  toolExposure: { exodus_hosts_list: "direct", exodus_history_search: "direct" },
});
const TEXT_ENCODER = new TextEncoder();
const TOUCHED_ENV_KEYS = [
  EXODUS_MCP_URL_ENV,
  EXODUS_MCP_BEARER_ENV,
  EXODUS_PI_RUNTIME_MODE_ENV,
  EXODUS_PI_MCP_EXTENSION_PATH_ENV,
  EXODUS_PI_TOOL_CEILING_ENV,
] as const;

type ParityKind = "exodus" | "pi";

type ScriptedModelTurn =
  | { readonly kind: "text"; readonly text: string }
  | {
      readonly kind: "tool_use";
      readonly id: string;
      readonly name: string;
      readonly argumentChunks: ReadonlyArray<string>;
      readonly stopReason?: "tool_use" | "max_tokens";
      readonly afterChunk?: (index: number) => Promise<void>;
    };

interface CapturedModelRequest {
  readonly tools: ReadonlyArray<{ readonly name: string }>;
  readonly messages: ReadonlyArray<{
    readonly role: string;
    readonly content: string | ReadonlyArray<Record<string, unknown>>;
  }>;
}

interface CapturedToolResult {
  readonly tool_use_id: string;
  readonly content: unknown;
  readonly is_error?: boolean;
}

interface SseStep {
  readonly bytes: Uint8Array;
  readonly afterEnqueue?: () => Promise<void>;
}

const sseStep = (
  event: string,
  data: Record<string, unknown>,
  afterEnqueue?: (() => Promise<void>) | undefined,
): SseStep => ({
  bytes: TEXT_ENCODER.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`),
  ...(afterEnqueue === undefined ? {} : { afterEnqueue }),
});

function createScriptedAnthropicModel(turns: ReadonlyArray<ScriptedModelTurn>) {
  const requests: CapturedModelRequest[] = [];

  const fetch: ScriptedFetch = async (input, init) => {
    const url =
      typeof input === "string"
        ? new URL(input)
        : input instanceof URL
          ? input
          : new URL(input.url);
    if (url.hostname !== MODEL_HOST || url.pathname !== "/v1/messages") {
      throw new Error(`Unexpected model request in MCP model parity test: ${url.href}`);
    }
    const rawBody =
      typeof init?.body === "string"
        ? init.body
        : init?.body instanceof Uint8Array
          ? new TextDecoder().decode(init.body)
          : input instanceof Request
            ? await input.clone().text()
            : "{}";
    const parsed = JSON.parse(rawBody) as {
      readonly model?: string;
      readonly tools?: ReadonlyArray<{ readonly name: string }>;
      readonly messages?: CapturedModelRequest["messages"];
    };
    requests.push({ tools: parsed.tools ?? [], messages: parsed.messages ?? [] });

    const turnNumber = requests.length;
    const turn = turns[turnNumber - 1];
    if (turn === undefined) throw new Error(`No scripted model reply for turn ${turnNumber}.`);

    const steps: SseStep[] = [
      sseStep("message_start", {
        type: "message_start",
        message: {
          id: `msg_parity_${turnNumber}`,
          type: "message",
          role: "assistant",
          model: parsed.model ?? MODEL_ID,
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 10, output_tokens: 1 },
        },
      }),
    ];
    if (turn.kind === "text") {
      steps.push(
        sseStep("content_block_start", {
          type: "content_block_start",
          index: 0,
          content_block: { type: "text", text: "" },
        }),
        sseStep("content_block_delta", {
          type: "content_block_delta",
          index: 0,
          delta: { type: "text_delta", text: turn.text },
        }),
      );
    } else {
      steps.push(
        sseStep("content_block_start", {
          type: "content_block_start",
          index: 0,
          content_block: { type: "tool_use", id: turn.id, name: turn.name, input: {} },
        }),
      );
      for (const [index, chunk] of turn.argumentChunks.entries()) {
        const afterChunk = turn.afterChunk;
        steps.push(
          sseStep(
            "content_block_delta",
            {
              type: "content_block_delta",
              index: 0,
              delta: { type: "input_json_delta", partial_json: chunk },
            },
            afterChunk === undefined ? undefined : () => afterChunk(index),
          ),
        );
      }
    }
    steps.push(
      sseStep("content_block_stop", { type: "content_block_stop", index: 0 }),
      sseStep("message_delta", {
        type: "message_delta",
        delta: {
          stop_reason: turn.kind === "text" ? "end_turn" : (turn.stopReason ?? "tool_use"),
          stop_sequence: null,
        },
        usage: { output_tokens: 5 },
      }),
      sseStep("message_stop", { type: "message_stop" }),
    );

    const signal = init?.signal ?? undefined;
    const body = new ReadableStream<Uint8Array>({
      async start(controller) {
        for (const step of steps) {
          signal?.throwIfAborted();
          controller.enqueue(step.bytes);
          await step.afterEnqueue?.();
        }
        controller.close();
      },
    });
    return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
  };

  return { fetch, requests };
}

function modelToolNames(request: CapturedModelRequest | undefined): string[] {
  return (request?.tools ?? []).map((tool) => tool.name).sort();
}

function findToolResult(
  request: CapturedModelRequest | undefined,
  toolUseId: string,
): CapturedToolResult | undefined {
  if (request === undefined) return undefined;
  for (const message of request.messages) {
    if (message.role !== "user" || !Array.isArray(message.content)) continue;
    for (const block of message.content) {
      if (block.type === "tool_result" && block.tool_use_id === toolUseId) {
        return {
          tool_use_id: String(block.tool_use_id),
          content: block.content,
          ...(typeof block.is_error === "boolean" ? { is_error: block.is_error } : {}),
        };
      }
    }
  }
  return undefined;
}

async function withParityModelSession<T>(
  kind: ParityKind,
  options: {
    readonly dirs: TempParityDirs;
    readonly mcpFetch: ScriptedFetch;
    readonly modelFetch: ScriptedFetch;
    readonly includeToolSearch?: boolean;
    readonly toolCeiling?: ReadonlyArray<string>;
    readonly piServerConfig?: McpServerConfig;
  },
  run: (ctx: {
    readonly session: AgentSession;
    readonly events: ReadonlyArray<AgentSessionEvent>;
  }) => Promise<T>,
): Promise<T> {
  const { dirs } = options;
  const includeToolSearch = options.includeToolSearch ?? false;
  const combinedFetch: ScriptedFetch = (input, init) => {
    const url =
      typeof input === "string"
        ? new URL(input)
        : input instanceof URL
          ? input
          : new URL(input.url);
    if (url.hostname === PARITY_HOST) return options.mcpFetch(input, init);
    if (url.hostname === MODEL_HOST) return options.modelFetch(input, init);
    throw new Error(`External network fetch blocked in MCP model parity test: ${url.href}`);
  };

  let session: AgentSession | undefined;
  let modelRuntime: ModelRuntime | undefined;
  try {
    for (const key of TOUCHED_ENV_KEYS) vi.stubEnv(key, undefined);
    vi.stubEnv("PI_CODING_AGENT_DIR", dirs.agentDir);
    const bridgePath =
      kind === "exodus"
        ? dirs.writeAgentFile(PI_EXODUS_MCP_EXTENSION_FILENAME, PI_EXODUS_MCP_EXTENSION_SOURCE)
        : undefined;
    if (bridgePath !== undefined) {
      vi.stubEnv(EXODUS_MCP_URL_ENV, PARITY_ENDPOINT);
      vi.stubEnv(EXODUS_MCP_BEARER_ENV, PARITY_TOKEN);
      vi.stubEnv(EXODUS_PI_RUNTIME_MODE_ENV, "full-access");
      vi.stubEnv(EXODUS_PI_MCP_EXTENSION_PATH_ENV, bridgePath);
      if (options.toolCeiling !== undefined) {
        vi.stubEnv(EXODUS_PI_TOOL_CEILING_ENV, JSON.stringify(options.toolCeiling));
      }
    }

    const modelsPath = dirs.writeAgentFile(
      "models.json",
      JSON.stringify({
        providers: {
          [MODEL_PROVIDER]: {
            baseUrl: `http://${MODEL_HOST}`,
            apiKey: "fixture-only",
            api: "anthropic-messages",
            models: [{ id: MODEL_ID, contextWindow: 32_768 }],
          },
        },
      }),
    );
    vi.stubGlobal("fetch", combinedFetch);

    const settingsManager = SettingsManager.inMemory({}, { projectTrusted: false });
    const loader = new DefaultResourceLoader({
      cwd: dirs.cwd,
      agentDir: dirs.agentDir,
      settingsManager,
      noExtensions: true,
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
      ...(kind === "exodus" && bridgePath !== undefined
        ? {
            additionalExtensionPaths: [
              bridgePath,
              ...(includeToolSearch ? ["builtin:tool-search"] : []),
            ],
            extensionFactories: includeToolSearch
              ? [
                  {
                    name: "tool-search",
                    factory: createToolSearchExtension(),
                    replaceable: true,
                    builtin: true,
                  },
                ]
              : [],
          }
        : {
            extensionFactories: [
              createMcpExtension({
                loadConfig: EMPTY_MCP_CONFIG,
                logPath: dirs.agentPath("mcp.log"),
              }),
              ...(includeToolSearch ? [createToolSearchExtension()] : []),
              (pi) => {
                pi.registerMcpServer("exodus", options.piServerConfig ?? exodusServerConfig());
              },
            ],
          }),
    });
    await loader.reload();

    modelRuntime = await ModelRuntime.create({
      authPath: dirs.agentPath("auth.json"),
      modelsPath,
      modelsStorePath: dirs.agentPath("models-store.json"),
      allowModelNetwork: false,
      refreshOnCreate: false,
    });
    const model = modelRuntime.getModel(MODEL_PROVIDER, MODEL_ID);
    if (model === undefined) {
      throw new Error(`Parity model ${MODEL_PROVIDER}/${MODEL_ID} not loaded.`);
    }

    const created = await createAgentSession({
      cwd: dirs.cwd,
      agentDir: dirs.agentDir,
      modelRuntime,
      model,
      thinkingLevel: "off",
      noTools: "builtin",
      resourceLoader: loader,
      sessionManager: SessionManager.inMemory(dirs.cwd),
      settingsManager,
    });
    session = created.session;
    expect(created.extensionsResult.errors).toEqual([]);
    const events: AgentSessionEvent[] = [];
    const unsubscribe = session.subscribe((event) => {
      events.push(event);
    });
    try {
      await session.bindExtensions({});
      return await run({ session, events });
    } finally {
      unsubscribe();
    }
  } finally {
    try {
      if (session !== undefined) {
        try {
          await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
        } finally {
          session.dispose();
        }
      }
    } finally {
      try {
        await modelRuntime?.dispose();
      } finally {
        vi.unstubAllGlobals();
        vi.unstubAllEnvs();
      }
    }
  }
}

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
