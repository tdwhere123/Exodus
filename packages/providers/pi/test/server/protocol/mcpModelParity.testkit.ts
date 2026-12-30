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
import { expect } from "@effect/vitest";
import { vi } from "vite-plus/test";

import {
  EXODUS_MCP_BEARER_ENV,
  EXODUS_MCP_URL_ENV,
  EXODUS_PI_ALLOWED_SKILLS_ENV,
  EXODUS_PI_MCP_EXTENSION_PATH_ENV,
  EXODUS_PI_REQUIRE_GUARD_ENV,
  EXODUS_PI_REQUIRE_MCP_ENV,
  EXODUS_PI_RUNTIME_MODE_ENV,
  EXODUS_PI_TOOL_CEILING_ENV,
  PI_EXODUS_MCP_EXTENSION_FILENAME,
  PI_EXODUS_MCP_EXTENSION_SOURCE,
} from "../../../src/server/protocol/mcpExtensionSource.ts";
import {
  EMPTY_MCP_CONFIG,
  exodusServerConfig,
  PARITY_ENDPOINT,
  PARITY_HOST,
  PARITY_TOKEN,
  type ScriptedFetch,
  type TempParityDirs,
} from "./mcpClientParity.testkit.ts";

const MODEL_HOST = "model.fixture.invalid";
const MODEL_PROVIDER = "local-parity";
const MODEL_ID = "parity-model";
const TEXT_ENCODER = new TextEncoder();
const TOUCHED_ENV_KEYS = [
  EXODUS_MCP_URL_ENV,
  EXODUS_MCP_BEARER_ENV,
  EXODUS_PI_RUNTIME_MODE_ENV,
  EXODUS_PI_MCP_EXTENSION_PATH_ENV,
  EXODUS_PI_TOOL_CEILING_ENV,
  EXODUS_PI_REQUIRE_GUARD_ENV,
  EXODUS_PI_REQUIRE_MCP_ENV,
  EXODUS_PI_ALLOWED_SKILLS_ENV,
] as const;

export type ParityKind = "exodus" | "pi";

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

export function createScriptedAnthropicModel(turns: ReadonlyArray<ScriptedModelTurn>) {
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

export function modelToolNames(request: CapturedModelRequest | undefined): string[] {
  return (request?.tools ?? []).map((tool) => tool.name).sort();
}

export function findToolResult(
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

export async function withParityModelSession<T>(
  kind: ParityKind,
  options: {
    readonly dirs: TempParityDirs;
    readonly mcpFetch: ScriptedFetch;
    readonly modelFetch: ScriptedFetch;
    readonly includeToolSearch?: boolean;
    readonly toolCeiling?: ReadonlyArray<string>;
    readonly piServerConfig?: McpServerConfig;
    readonly platform?: NodeJS.Platform;
    readonly requireTransportGuard?: boolean;
    readonly sessionManager?: SessionManager;
  },
  run: (ctx: {
    readonly session: AgentSession;
    readonly events: ReadonlyArray<AgentSessionEvent>;
  }) => Promise<T>,
): Promise<T> {
  const { dirs } = options;
  const includeToolSearch = options.includeToolSearch ?? false;
  const requireGuard = options.requireTransportGuard === true;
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
  const guardHost = globalThis as typeof globalThis & { __exodusTransportGuard?: unknown };
  const hadGuard = "__exodusTransportGuard" in guardHost;
  const previousGuard = guardHost.__exodusTransportGuard;
  const extensionErrors: unknown[] = [];
  try {
    for (const key of TOUCHED_ENV_KEYS) vi.stubEnv(key, undefined);
    vi.stubEnv("PI_CODING_AGENT_DIR", dirs.agentDir);
    const bridgeSource =
      options.platform === undefined
        ? PI_EXODUS_MCP_EXTENSION_SOURCE
        : PI_EXODUS_MCP_EXTENSION_SOURCE.replaceAll(
            "process.platform",
            JSON.stringify(options.platform),
          );
    const bridgeFilename =
      options.platform === undefined
        ? PI_EXODUS_MCP_EXTENSION_FILENAME
        : `pi-exodus-mcp-extension-${options.platform}.ts`;
    const bridgePath =
      kind === "exodus" ? dirs.writeAgentFile(bridgeFilename, bridgeSource) : undefined;
    if (bridgePath !== undefined) {
      vi.stubEnv(EXODUS_MCP_URL_ENV, PARITY_ENDPOINT);
      if (requireGuard) {
        vi.stubEnv(EXODUS_PI_REQUIRE_GUARD_ENV, "1");
        vi.stubEnv(EXODUS_PI_REQUIRE_MCP_ENV, "1");
        guardHost.__exodusTransportGuard = {
          enableBridge: () => {},
          bridgeToken: () => PARITY_TOKEN,
          resource: async () => ({ status: 403, reason: "denied", epoch: "0" }),
        };
      } else {
        vi.stubEnv(EXODUS_MCP_BEARER_ENV, PARITY_TOKEN);
      }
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
      sessionManager: options.sessionManager ?? SessionManager.inMemory(dirs.cwd),
      settingsManager,
    });
    session = created.session;
    expect(created.extensionsResult.errors).toEqual([]);
    const events: AgentSessionEvent[] = [];
    const unsubscribe = session.subscribe((event) => {
      events.push(event);
    });
    try {
      await session.bindExtensions(
        requireGuard ? { onError: (error) => extensionErrors.push(error) } : {},
      );
      const outcome = await run({ session, events });
      expect(extensionErrors).toEqual([]);
      return outcome;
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
        if (hadGuard) guardHost.__exodusTransportGuard = previousGuard;
        else delete guardHost.__exodusTransportGuard;
        vi.unstubAllGlobals();
        vi.unstubAllEnvs();
      }
    }
  }
}
