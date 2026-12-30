// @effect-diagnostics nodeBuiltinImport:off -- Pi extensions run outside Effect; these tests exercise their native filesystem boundary.
import { assert } from "@effect/vitest";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeModule from "node:module";
import * as NodeTimersPromises from "node:timers/promises";
import * as NodeVM from "node:vm";
import * as NodeURL from "node:url";
import {
  type BashOperations,
  createBashToolDefinition,
  createEditToolDefinition,
  createFindToolDefinition,
  createGrepToolDefinition,
  createLocalBashOperations,
  createLocalPowerShellOperations,
  createLsToolDefinition,
  createPowerShellToolDefinition,
  createReadToolDefinition,
  createWriteToolDefinition,
  detectSupportedImageMimeTypeFromFile,
} from "@earendil-works/pi-coding-agent";
import * as HostProcess from "@exodus/shared/HostProcess";

import {
  PI_EXODUS_MCP_EXTENSION_SOURCE,
  EXODUS_MCP_BEARER_ENV,
  EXODUS_MCP_URL_ENV,
} from "../../../src/server/protocol/mcpExtensionSource.ts";

type CommandHandler = (args: string) => Promise<void>;

export type AgentStartHook = (
  event: {
    systemPrompt: string;
    systemPromptOptions?: {
      customPrompt?: string;
      forceSystemPrompt?: string;
      sections?: Record<string, string> | null;
    };
  },
  ctx: {
    isProjectTrusted?: () => boolean;
    ui: { notify: (message: string, severity: string) => void };
  },
) => Promise<{ systemPrompt: string } | undefined>;

export type ToolCallHook = (
  event: { toolName: string; toolCallId?: string; input: object },
  ctx: { cwd?: string; ui: { confirm: (title: string, detail?: string) => Promise<boolean> } },
) => Promise<{ block: true; reason: string } | undefined>;

type NativeToolExecute = (
  id: string,
  params: object,
  signal?: AbortSignal,
  onUpdate?: (update: {
    readonly content?: ReadonlyArray<{ readonly type: string; readonly text?: string }>;
  }) => void,
) => Promise<unknown>;

export async function loadExtension(
  env: NodeJS.ProcessEnv = {},
  options: {
    projectAccess?: (operation: {
      id: string;
      path: string;
      tool: string;
      requestId?: string;
    }) => Promise<unknown>;
    platform?: NodeJS.Platform;
    argv?: ReadonlyArray<string>;
    mcp?: boolean;
    tools?: ReadonlyArray<string>;
    directTools?: ReadonlyArray<string>;
    toolMetadata?: Readonly<
      Record<
        string,
        {
          readonly description?: string;
          readonly annotations?: { readonly readOnlyHint?: boolean };
        }
      >
    >;
    listHeaders?: Array<Record<string, string>>;
    listTools?: (headers: Record<string, string>) => Response | undefined;
    fetch?: (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
    installedPath?: string;
    searchExecute?: NativeToolExecute;
    callTool?: (name: string, args: object) => object;
    cwd?: string;
    home?: string;
    context?: (route: string, body: string | undefined) => Response;
    onEnableBridge?: (token: string) => void;
    onStderr?: (chunk: string) => void;
    onExit?: (code: number) => never;
    spawnEnv?: NodeJS.ProcessEnv;
    timers?: {
      setTimeout: (
        delay: number,
        value: undefined,
        options: { signal: AbortSignal },
      ) => Promise<unknown>;
    };
    localShellOperations?: {
      readonly bash?: () => BashOperations;
      readonly powershell?: () => BashOperations;
    };
    shellModules?: {
      NodeChild: {
        spawn: (
          command: string,
          args: readonly string[],
          options: {
            cwd: string;
            env: Record<string, string>;
            stdio?: readonly string[];
            signal: AbortSignal;
            killSignal: NodeJS.Signals;
            windowsHide?: boolean;
          },
        ) => object;
      };
      NodeTimers: {
        setTimeout: (
          delay: number,
          value: undefined,
          options: { signal: AbortSignal },
        ) => Promise<unknown>;
      };
      NodeFS: { constants: typeof NodeFS.constants };
      NodeFSP: { realpath: (path: string) => Promise<string> };
      NodeOS: {
        homedir: () => string;
        hostname: () => string;
        constants: typeof import("node:os").constants;
      };
      NodePath?: typeof NodePath;
    };
    resource?: (
      request: { action: string; tool?: string; path?: string; cwd?: string },
      signal?: AbortSignal,
    ) => Promise<unknown>;
  } = {},
) {
  const active: string[] = [];
  const handlers = new Map<string, unknown>();
  const commands = new Map<string, CommandHandler>();
  const registered: Array<{
    name: string;
    exposure?: string;
    annotations?: { readonly readOnlyHint?: boolean };
    sourceInfo: { path: string };
  }> = [];
  const nativeTools = new Map<string, NativeToolExecute>();
  const source = NodeModule.stripTypeScriptTypes(
    PI_EXODUS_MCP_EXTENSION_SOURCE.replace(/^import .*;$/gm, "").replace(
      "export default async function",
      "async function",
    ),
  );
  const processEnv = options.mcp
    ? {
        [EXODUS_MCP_URL_ENV]: "http://fixture.invalid/mcp",
        [EXODUS_MCP_BEARER_ENV]: "fixture-token",
        ...env,
      }
    : env;
  await NodeVM.runInNewContext(`${source}\nexodusMcpExtension(pi)`, {
    // Pi classifies aborts and timeouts with instanceof Error in the calling realm.
    Error,
    Buffer,
    process: {
      env: processEnv,
      platform: options.platform ?? HostProcess.Platform.defaultValue(),
      ...(options.argv === undefined ? {} : { argv: options.argv }),
      cwd: () => options.cwd ?? "/fixture",
      pid: process.pid,
      getBuiltinModule: process.getBuiltinModule,
      ...(options.onStderr === undefined ? {} : { stderr: { write: options.onStderr } }),
      ...(options.onExit === undefined ? {} : { exit: options.onExit }),
    },
    createEditToolDefinition,
    createFindToolDefinition: options.searchExecute
      ? () => ({ name: "find", execute: options.searchExecute })
      : createFindToolDefinition,
    createGrepToolDefinition: options.searchExecute
      ? () => ({ name: "grep", execute: options.searchExecute })
      : createGrepToolDefinition,
    createLsToolDefinition,
    createReadToolDefinition,
    createWriteToolDefinition,
    detectSupportedImageMimeTypeFromFile,
    // Pi builds its spawn context outside the VM. Keep the fixture's env at that boundary.
    createBashToolDefinition:
      options.shellModules !== undefined || options.spawnEnv !== undefined
        ? (cwd: string, config: Parameters<typeof createBashToolDefinition>[1]) =>
            createBashToolDefinition(cwd, {
              ...config,
              spawnHook: (ctx) => ({ ...ctx, env: options.spawnEnv ?? processEnv }),
            })
        : createBashToolDefinition,
    createPowerShellToolDefinition:
      options.shellModules !== undefined || options.spawnEnv !== undefined
        ? (cwd: string, config: Parameters<typeof createPowerShellToolDefinition>[1]) =>
            createPowerShellToolDefinition(cwd, {
              ...config,
              spawnHook: (ctx) => ({ ...ctx, env: options.spawnEnv ?? processEnv }),
            })
        : createPowerShellToolDefinition,
    createLocalBashOperations: options.localShellOperations?.bash ?? createLocalBashOperations,
    createLocalPowerShellOperations:
      options.localShellOperations?.powershell ?? createLocalPowerShellOperations,
    AbortController,
    AbortSignal,
    NodeTimers: options.timers ?? NodeTimersPromises,
    URL,
    ...(options.context === undefined && options.resource === undefined
      ? {}
      : {
          __exodusTransportGuard: {
            bridgeToken: () => "fixture-token",
            enableBridge: (token: string) => options.onEnableBridge?.(token),
            resource: (
              request: { action: string; operation: { id: string; path: string; tool: string } },
              signal?: AbortSignal,
            ) =>
              request.action === "project"
                ? (options.projectAccess?.(request.operation) ?? {
                    status: 200,
                    root: options.cwd ?? "/fixture",
                  })
                : options.resource?.(request, signal),
          },
        }),
    NodeCrypto,
    NodeFS,
    NodeFSP:
      options.platform === "win32"
        ? {
            ...NodeFSP,
            // POSIX accepts directory handles that Windows cannot open through fs.open.
            async open(...args: Parameters<typeof NodeFSP.open>) {
              if (NodeFS.statSync(args[0], { throwIfNoEntry: false })?.isDirectory()) {
                throw Object.assign(new Error("Cannot open a directory on Windows"), {
                  code: "EPERM",
                });
              }
              return NodeFSP.open(...args);
            },
          }
        : NodeFSP,
    NodeOS: { ...NodeOS, homedir: () => options.home ?? "/fixture/home" },
    NodePath,
    ...options.shellModules,
    fileURLToPath: NodeURL.fileURLToPath,
    Type: { Unsafe: (schema: unknown) => schema, Object: () => ({ type: "object" }) },
    stripFrontmatter: (content: string) => content,
    fetch:
      options.fetch ??
      (async (
        url: string | URL,
        transport: { body: string; headers: Record<string, string>; signal?: AbortSignal },
      ) => {
        transport.signal?.throwIfAborted();
        const route = new URL(url).pathname;
        if (route !== "/mcp" && options.context !== undefined)
          return options.context(route, transport.body);
        const request = JSON.parse(transport.body) as {
          id: number;
          method: string;
          params?: { name?: string; arguments?: object };
        };
        if (request.method === "tools/list") {
          options.listHeaders?.push(transport.headers);
          const override = options.listTools?.(transport.headers);
          if (override !== undefined) return override;
        }
        const listedTools =
          options.tools
            ?.filter(
              (name) =>
                options.directTools === undefined ||
                transport.headers["t3-tool-exposure"] !== "direct" ||
                options.directTools.includes(name),
            )
            .map((name) => {
              const meta = options.toolMetadata?.[name];
              return {
                name,
                ...(meta?.description === undefined ? {} : { description: meta.description }),
                ...(meta?.annotations === undefined ? {} : { annotations: meta.annotations }),
              };
            }) ?? [];
        const result =
          request.method === "tools/list"
            ? { tools: listedTools }
            : request.method === "tools/call"
              ? (options.callTool?.(request.params?.name ?? "", request.params?.arguments ?? {}) ??
                {})
              : {};
        return new Response(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }), {
          headers: {
            "content-type": "application/json",
            ...(request.method === "tools/list" && options.directTools !== undefined
              ? { "x-exodus-direct-tools": options.directTools.join(",") }
              : {}),
          },
        });
      }),
    pi: {
      on: (name: string, handler: unknown) => handlers.set(name, handler),
      registerCommand: (name: string, options: { handler: CommandHandler }) =>
        commands.set(name, options.handler),
      registerMcpServer: () => undefined,
      registerTool: (tool: {
        name: string;
        exposure?: string;
        annotations?: { readonly readOnlyHint?: boolean };
        execute?: NativeToolExecute;
      }) => {
        const entry = {
          name: tool.name,
          ...(tool.exposure === undefined ? {} : { exposure: tool.exposure }),
          ...(tool.annotations === undefined ? {} : { annotations: tool.annotations }),
          sourceInfo: { path: options.installedPath ?? "/fixture/bridge.ts" },
        };
        const index = registered.findIndex((current) => current.name === tool.name);
        if (index === -1) registered.push(entry);
        else registered[index] = entry;
        if (tool.execute !== undefined) nativeTools.set(tool.name, tool.execute);
      },
      getActiveTools: () => active,
      setActiveTools: (names: string[]) => active.splice(0, active.length, ...names),
      getAllTools: () => registered,
    },
  });
  return { handlers, commands, nativeTools, active, registered };
}

export const startSession = async (
  session: Awaited<ReturnType<typeof loadExtension>>,
  notify: (message: string, severity: string) => void = (message) => assert.fail(message),
) => {
  const hook = session.handlers.get("session_start") as (
    event: object,
    ctx: { model: object; ui: { notify: (message: string, severity: string) => void } },
  ) => Promise<void>;
  await hook({}, { model: {}, ui: { notify } });
};
