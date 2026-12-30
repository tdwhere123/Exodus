// @effect-diagnostics nodeBuiltinImport:off -- Parity harness isolates temp agent directories and runs Pi extensions outside Effect.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import {
  createMcpExtension,
  createToolSearchExtension,
  DefaultResourceLoader,
  ExtensionRunner,
  SessionManager,
  SettingsManager,
  type ExtensionFactory,
  type McpExtensionOptions,
  type McpServerConfig,
  ModelRegistry,
  ModelRuntime,
  type RegisteredTool,
  type ToolInfo,
} from "@earendil-works/pi-coding-agent";
import { vi } from "vite-plus/test";

import {
  EXODUS_PI_MCP_EXTENSION_PATH_ENV,
  EXODUS_PI_RUNTIME_MODE_ENV,
  EXODUS_PI_TOOL_CEILING_ENV,
} from "../../../src/server/protocol/mcpExtensionSource.ts";
import { loadExtension, startSession } from "./mcpExtension.testkit.ts";

export const PARITY_HOST = "fixture.invalid";
export const PARITY_ENDPOINT = `http://${PARITY_HOST}/mcp`;
export const PARITY_TOKEN = "fixture-token";
const BRIDGE_EXTENSION_PATH = "/fixture/bridge.ts";

export const PARITY_TOOL_PREFIX = "mcp__exodus__";
export const PARITY_DIRECT_TOOLS = ["exodus_hosts_list", "exodus_history_search"] as const;
export const EMPTY_MCP_CONFIG: NonNullable<McpExtensionOptions["loadConfig"]> = () => ({
  servers: [],
  errors: [],
});

interface CatalogTool {
  readonly name: string;
  readonly description: string;
  readonly annotations?: { readonly readOnlyHint?: boolean };
  readonly inputSchema: Record<string, unknown>;
}

export const PARITY_CATALOG: ReadonlyArray<CatalogTool> = [
  {
    name: "exodus_hosts_list",
    description: "List execution hosts this Bot may use.",
    annotations: { readOnlyHint: true },
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "exodus_history_search",
    description: "Search visible conversation history.",
    annotations: { readOnlyHint: true },
    inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
  },
  {
    name: "exodus_matters",
    description: "List and read shared matters.",
    inputSchema: { type: "object", properties: { snapshotId: { type: "string" } } },
  },
  {
    name: "exodus_ui",
    description: "Render a structured UI card.",
    inputSchema: { type: "object", properties: { title: { type: "string" } }, required: ["title"] },
  },
];

interface ParityToolResult {
  readonly content: ReadonlyArray<{ readonly type: string; readonly text?: string }>;
  readonly structuredContent?: unknown;
  readonly isError?: boolean;
}

export type ScriptedToolCallOutcome =
  | { readonly kind: "result"; readonly result: Record<string, unknown> }
  | { readonly kind: "rpcError"; readonly code: number; readonly message: string }
  | { readonly kind: "httpError"; readonly status: number; readonly body: string };

export type ScriptedFetch = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export interface TempParityDirs {
  readonly agentDir: string;
  readonly cwd: string;
  readonly agentPath: (name: string) => string;
  readonly writeAgentFile: (name: string, content: string) => string;
  readonly writeGlobalMcpJson: (config: unknown) => void;
  readonly dispose: () => void;
}

export function createDeferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

type McpHttpServerConfig = Extract<McpServerConfig, { url: string }>;

export function exodusServerConfig(
  overrides: Partial<McpHttpServerConfig> = {},
): McpHttpServerConfig {
  return {
    url: PARITY_ENDPOINT,
    headers: { Authorization: `Bearer ${PARITY_TOKEN}` },
    exposure: "direct",
    ...overrides,
  };
}

function createTempParityDirs(): TempParityDirs {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "exodus-mcp-parity-"));
  const agentDir = NodePath.join(root, "agent");
  const cwd = NodePath.join(root, "workspace");
  NodeFS.mkdirSync(agentDir, { recursive: true });
  NodeFS.mkdirSync(cwd, { recursive: true });
  const agentPath = (name: string) => NodePath.join(agentDir, name);
  const writeAgentFile = (name: string, content: string) => {
    const file = agentPath(name);
    NodeFS.writeFileSync(file, content);
    return file;
  };
  return {
    agentDir,
    cwd,
    agentPath,
    writeAgentFile,
    writeGlobalMcpJson: (config) => writeAgentFile("mcp.json", JSON.stringify(config, null, 2)),
    dispose: () => NodeFS.rmSync(root, { recursive: true, force: true }),
  };
}

export async function withTempDirs<T>(run: (dirs: TempParityDirs) => Promise<T>): Promise<T> {
  const dirs = createTempParityDirs();
  try {
    return await run(dirs);
  } finally {
    dirs.dispose();
  }
}

function jsonResponse(body: unknown, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json", ...extraHeaders },
  });
}

export function createScriptedMcpServer(
  options: {
    readonly tools?: ReadonlyArray<CatalogTool>;
    readonly directTools?: ReadonlyArray<string>;
    readonly pageSize?: number;
    readonly duplicateCursor?: string;
    readonly initializeTimeout?: boolean;
    readonly routeTools?: Readonly<Record<string, ReadonlyArray<CatalogTool>>>;
    readonly onCallTool?: (ctx: {
      readonly name: string;
      readonly arguments: Record<string, unknown>;
      readonly attempt: number;
      readonly signal: AbortSignal | undefined;
      readonly waitForCancel: () => Promise<{
        readonly requestId: unknown;
        readonly reason: unknown;
      }>;
    }) => Promise<ScriptedToolCallOutcome> | ScriptedToolCallOutcome;
  } = {},
) {
  const defaultTools = options.tools ?? PARITY_CATALOG;
  const directTools = options.directTools;
  const listRequests: Array<{
    readonly pathname: string;
    readonly cursor: string | undefined;
    readonly exposureHeader: string | undefined;
  }> = [];
  const toolCalls: Array<{
    readonly name: string;
    readonly arguments: Record<string, unknown>;
    readonly toolCallId: string | undefined;
    aborted: boolean;
  }> = [];
  const cancelledNotifications: Array<{ readonly requestId: unknown; readonly reason: unknown }> =
    [];
  const initializedPathnames: string[] = [];
  const cancelWaiters = new Map<
    string,
    ReturnType<typeof createDeferred<{ readonly requestId: unknown; readonly reason: unknown }>>
  >();
  let sessions = 0;

  const waitForCancel = (id: number | string) => {
    const key = String(id);
    let waiter = cancelWaiters.get(key);
    if (waiter === undefined) {
      waiter = createDeferred();
      cancelWaiters.set(key, waiter);
    }
    return waiter.promise;
  };

  const fetch: ScriptedFetch = async (input, init) => {
    const url =
      typeof input === "string"
        ? new URL(input)
        : input instanceof URL
          ? input
          : new URL(input.url);
    if (url.hostname !== PARITY_HOST) {
      throw new Error(`External network fetch blocked in MCP parity test: ${url.href}`);
    }
    const signal = init?.signal ?? undefined;
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    const method = (init?.method ?? "GET").toUpperCase();
    if (method === "GET") return new Response(null, { status: 405 });
    if (method === "DELETE") return new Response(null, { status: 204 });

    const headers: Record<string, string> = {};
    if (init?.headers !== undefined) {
      new Headers(init.headers).forEach((value, key) => {
        headers[key.toLowerCase()] = value;
      });
    }
    const payload = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as {
      readonly id?: number | string;
      readonly method: string;
      readonly params?: Record<string, unknown>;
    };

    if (payload.method === "initialize") {
      sessions += 1;
      initializedPathnames.push(url.pathname);
      if (options.initializeTimeout)
        throw new DOMException("MCP connection timed out", "TimeoutError");
      return jsonResponse(
        {
          jsonrpc: "2.0",
          id: payload.id,
          result: {
            protocolVersion: "2025-06-18",
            capabilities: { tools: {} },
            serverInfo: { name: "exodus-parity-fixture", version: "1.0.0" },
          },
        },
        { "mcp-session-id": `parity-session-${sessions}` },
      );
    }
    if (payload.method === "notifications/initialized") return new Response(null, { status: 202 });
    if (payload.method === "notifications/cancelled") {
      const entry = { requestId: payload.params?.requestId, reason: payload.params?.reason };
      cancelledNotifications.push(entry);
      const key = String(entry.requestId);
      cancelWaiters.get(key)?.resolve(entry);
      cancelWaiters.delete(key);
      return new Response(null, { status: 202 });
    }
    if (payload.method === "tools/list") {
      const cursor = typeof payload.params?.cursor === "string" ? payload.params.cursor : undefined;
      const exposureHeader = headers["t3-tool-exposure"];
      listRequests.push({ pathname: url.pathname, cursor, exposureHeader });
      const catalog = options.routeTools?.[url.pathname] ?? defaultTools;
      const visible =
        exposureHeader === "direct" && directTools !== undefined
          ? catalog.filter((tool) => directTools.includes(tool.name))
          : catalog;
      const offset = cursor === undefined ? 0 : Number(cursor.replace("page:", ""));
      const tools =
        options.duplicateCursor !== undefined
          ? visible.slice(0, 1)
          : options.pageSize !== undefined
            ? visible.slice(offset, offset + options.pageSize)
            : visible;
      // Bound the script even if a client regresses and loops on the duplicate.
      if (options.duplicateCursor !== undefined && listRequests.length > 4) {
        throw new Error("Unexpected catalog request after repeated cursor.");
      }
      const nextCursor =
        options.duplicateCursor ??
        (options.pageSize !== undefined && offset + options.pageSize < visible.length
          ? `page:${offset + options.pageSize}`
          : undefined);
      return jsonResponse(
        {
          jsonrpc: "2.0",
          id: payload.id,
          result: { tools, ...(nextCursor === undefined ? {} : { nextCursor }) },
        },
        directTools === undefined ? undefined : { "x-exodus-direct-tools": directTools.join(",") },
      );
    }
    if (payload.method === "tools/call") {
      const name = typeof payload.params?.name === "string" ? payload.params.name : "";
      const args =
        typeof payload.params?.arguments === "object" && payload.params.arguments !== null
          ? (payload.params.arguments as Record<string, unknown>)
          : {};
      const record = {
        name,
        arguments: args,
        toolCallId: headers["t3-tool-call-id"],
        aborted: false,
      };
      toolCalls.push(record);
      const onAbort = () => {
        record.aborted = true;
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      const outcome =
        options.onCallTool === undefined
          ? ({
              kind: "result",
              result: {
                content: [{ type: "text", text: `ok:${name}` }],
                structuredContent: { ok: true, tool: name },
              },
            } satisfies ScriptedToolCallOutcome)
          : await options.onCallTool({
              name,
              arguments: args,
              attempt: toolCalls.length,
              signal,
              waitForCancel: () => waitForCancel(payload.id ?? 0),
            });
      signal?.removeEventListener("abort", onAbort);
      if (signal?.aborted) {
        record.aborted = true;
        throw new DOMException("Aborted", "AbortError");
      }
      if (outcome.kind === "httpError") {
        return new Response(outcome.body, {
          status: outcome.status,
          headers: { "content-type": "text/plain" },
        });
      }
      if (outcome.kind === "rpcError") {
        return jsonResponse({
          jsonrpc: "2.0",
          id: payload.id,
          error: { code: outcome.code, message: outcome.message },
        });
      }
      return jsonResponse({ jsonrpc: "2.0", id: payload.id, result: outcome.result });
    }
    return jsonResponse({ jsonrpc: "2.0", id: payload.id, result: {} });
  };

  return { fetch, listRequests, toolCalls, cancelledNotifications, initializedPathnames };
}

const toToolInfo = ({ definition, sourceInfo }: RegisteredTool): ToolInfo => ({
  ...definition,
  exposure: definition.exposure ?? "direct",
  sourceInfo,
});

interface PiMcpHarness {
  readonly loadErrors: ReadonlyArray<{ readonly error: string }>;
  readonly getAllTools: () => ToolInfo[];
  readonly getMcpToolNames: () => string[];
  readonly getActiveTools: () => string[];
  readonly callTool: (
    name: string,
    toolCallId: string,
    params: Record<string, unknown>,
    signal?: AbortSignal,
  ) => Promise<ParityToolResult>;
}

export async function withPiMcp<T>(
  options: {
    readonly serverFetch: ScriptedFetch;
    readonly dirs?: TempParityDirs;
    readonly loadConfig?: McpExtensionOptions["loadConfig"];
    readonly includeToolSearch?: boolean;
    readonly projectTrusted?: boolean;
    readonly registeredServers?: ReadonlyArray<{
      readonly name: string;
      readonly config: McpServerConfig;
    }>;
  },
  run: (pi: PiMcpHarness) => Promise<T>,
): Promise<T> {
  const dirs = options.dirs ?? createTempParityDirs();
  const ownsDirs = options.dirs === undefined;
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
  const restoreEnv = () => {
    vi.unstubAllGlobals();
    if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
    if (ownsDirs) dirs.dispose();
  };

  process.env.PI_CODING_AGENT_DIR = dirs.agentDir;
  vi.stubGlobal("fetch", options.serverFetch);

  let models: ModelRuntime | undefined;
  try {
    const settingsManager = SettingsManager.inMemory(
      {},
      { projectTrusted: options.projectTrusted ?? false },
    );
    const registrars: ExtensionFactory[] = (options.registeredServers ?? []).map(
      ({ name, config }) =>
        (pi) => {
          pi.registerMcpServer(name, config);
        },
    );
    const loader = new DefaultResourceLoader({
      cwd: dirs.cwd,
      agentDir: dirs.agentDir,
      settingsManager,
      noExtensions: true,
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
      extensionFactories: [
        createMcpExtension({
          ...(options.loadConfig === undefined ? {} : { loadConfig: options.loadConfig }),
          logPath: NodePath.join(dirs.agentDir, "mcp.log"),
        }),
        ...(options.includeToolSearch === false ? [] : [createToolSearchExtension()]),
        ...registrars,
      ],
    });
    await loader.reload();
    models = await ModelRuntime.create({
      authPath: NodePath.join(dirs.agentDir, "auth.json"),
      modelsPath: null,
      modelsStorePath: NodePath.join(dirs.agentDir, "models-store.json"),
      allowModelNetwork: false,
      refreshOnCreate: false,
    });

    const loaded = loader.getExtensions();
    const runner = new ExtensionRunner(
      loaded.extensions,
      loaded.runtime,
      dirs.cwd,
      SessionManager.inMemory(dirs.cwd),
      new ModelRegistry(models),
    );
    const active: string[] = [];
    const autoActivated = new Set<string>();
    const syncTools = () => {
      const byName = new Map(
        runner.getAllRegisteredTools().map((entry) => [entry.definition.name, entry.definition]),
      );
      for (let i = active.length - 1; i >= 0; i -= 1) {
        const name = active[i];
        const def = name === undefined ? undefined : byName.get(name);
        if (def === undefined || def.exposure === "hidden") active.splice(i, 1);
      }
      for (const [name, def] of byName) {
        const exposure = def.exposure ?? "direct";
        const activates =
          (exposure === "direct" || exposure === "model-only") && def.defaultActive !== false;
        if (activates && !autoActivated.has(name)) {
          autoActivated.add(name);
          if (!active.includes(name)) active.push(name);
        } else if (!activates) {
          autoActivated.delete(name);
        }
      }
    };

    const noop = () => {};
    runner.bindCore(
      {
        sendMessage: noop,
        sendUserMessage: noop,
        appendEntry: noop,
        appendUsage: noop,
        setSessionName: noop,
        getSessionName: () => undefined,
        setLabel: noop,
        getActiveTools: () => [...active],
        getAllTools: () => runner.getAllRegisteredTools().map(toToolInfo),
        getSettings: () => settingsManager.getSettings(),
        setActiveTools: (names) => {
          const byName = new Map(
            runner
              .getAllRegisteredTools()
              .map((entry) => [entry.definition.name, entry.definition]),
          );
          active.splice(
            0,
            active.length,
            ...names.filter((name) => {
              const def = byName.get(name);
              return def !== undefined && def.exposure !== "hidden";
            }),
          );
        },
        refreshTools: syncTools,
        getCommands: () => [],
        setModel: async () => false,
        getThinkingLevel: () => "off",
        setThinkingLevel: noop,
      },
      {
        getModel: () => undefined,
        getScopedModels: () => [],
        isIdle: () => true,
        isProjectTrusted: () => options.projectTrusted ?? false,
        getSignal: () => undefined,
        abort: noop,
        hasPendingMessages: () => false,
        shutdown: noop,
        getContextUsage: () => undefined,
        compact: noop,
        getSystemPrompt: () => "",
      },
    );
    syncTools();

    try {
      await runner.emit({ type: "session_start", reason: "startup" });
      await runner.emitBeforeAgentStart(
        { messageType: "user", prompt: "parity check" },
        { cwd: dirs.cwd },
      );
      await Promise.allSettled(
        [...loaded.runtime.pendingNamespaces.values()].map((entry) => entry.ready),
      );
      await new Promise<void>((resolve) => setImmediate(resolve));
      return await run({
        loadErrors: loaded.errors,
        getAllTools: () => runner.getAllRegisteredTools().map(toToolInfo),
        getMcpToolNames: () =>
          runner
            .getAllRegisteredTools()
            .map((entry) => entry.definition.name)
            .filter((name) => name.startsWith(PARITY_TOOL_PREFIX)),
        getActiveTools: () => [...active],
        async callTool(name, toolCallId, params, signal) {
          const tool = runner.getToolDefinition(name);
          if (tool === undefined) throw new Error(`Pi tool not registered: ${name}`);
          return (await tool.execute(
            toolCallId,
            params,
            signal,
            undefined,
            runner.createToolContext(toolCallId, signal),
          )) as ParityToolResult;
        },
      });
    } finally {
      await runner.emit({ type: "session_shutdown", reason: "quit" });
    }
  } finally {
    try {
      await models?.dispose();
    } finally {
      restoreEnv();
    }
  }
}

export async function loadExodusMcpBridge(options: {
  readonly serverFetch: ScriptedFetch;
  readonly dirs?: TempParityDirs;
  readonly mcp?: boolean;
  readonly toolCeiling?: ReadonlyArray<string>;
  readonly runtimeMode?: "approval-required" | "auto-accept-edits" | "auto" | "full-access";
  readonly env?: NodeJS.ProcessEnv;
}) {
  const notifications: Array<{ readonly message: string; readonly severity: string }> = [];
  const session = await loadExtension(
    {
      [EXODUS_PI_MCP_EXTENSION_PATH_ENV]: BRIDGE_EXTENSION_PATH,
      ...(options.toolCeiling === undefined
        ? {}
        : { [EXODUS_PI_TOOL_CEILING_ENV]: JSON.stringify(options.toolCeiling) }),
      ...(options.runtimeMode === undefined
        ? {}
        : { [EXODUS_PI_RUNTIME_MODE_ENV]: options.runtimeMode }),
      ...options.env,
    },
    {
      platform: "linux",
      mcp: options.mcp ?? true,
      argv: ["node", "pi", "--no-extensions"],
      installedPath: BRIDGE_EXTENSION_PATH,
      fetch: options.serverFetch,
      ...(options.dirs === undefined ? {} : { cwd: options.dirs.cwd, home: options.dirs.agentDir }),
    },
  );
  await startSession(session, (message, severity) => notifications.push({ message, severity }));
  return {
    session,
    notifications,
    getMcpToolNames: () =>
      session.registered
        .map((tool) => tool.name)
        .filter((name) => name.startsWith(PARITY_TOOL_PREFIX)),
    getActiveTools: () => [...session.active],
    async callTool(
      name: string,
      toolCallId: string,
      params: Record<string, unknown>,
      signal?: AbortSignal,
    ): Promise<ParityToolResult> {
      const execute = session.nativeTools.get(name);
      if (execute === undefined) throw new Error(`Exodus tool not registered: ${name}`);
      return (await execute(toolCallId, params, signal)) as ParityToolResult;
    },
  };
}

export async function withParityClient<T>(
  kind: "exodus" | "pi",
  options: { readonly serverFetch: ScriptedFetch; readonly dirs: TempParityDirs },
  run: (client: {
    readonly getMcpToolNames: () => string[];
    readonly callTool: (
      name: string,
      toolCallId: string,
      params: Record<string, unknown>,
      signal?: AbortSignal,
    ) => Promise<ParityToolResult>;
  }) => Promise<T>,
): Promise<T> {
  if (kind === "exodus") return run(await loadExodusMcpBridge(options));
  return withPiMcp(
    {
      ...options,
      loadConfig: EMPTY_MCP_CONFIG,
      registeredServers: [{ name: "exodus", config: exodusServerConfig() }],
    },
    run,
  );
}
