// @effect-diagnostics nodeBuiltinImport:off -- Pi extensions run outside Effect; these tests inject isolated in-memory streams and child-process stubs into VM.
import type { BashOperations } from "@earendil-works/pi-coding-agent";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as NodeEvents from "node:events";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeStream from "node:stream";
import { expect } from "@effect/vitest";

import {
  EXODUS_PI_MCP_EXTENSION_PATH_ENV,
  EXODUS_PI_REQUIRE_GUARD_ENV,
  EXODUS_PI_RUNTIME_MODE_ENV,
  EXODUS_PI_TOOL_CEILING_ENV,
} from "../../../src/server/protocol/mcpExtensionSource.ts";
import { loadExtension, startSession, type ToolCallHook } from "./mcpExtension.testkit.ts";

export const EPOCH = "11111111-1111-4111-8111-111111111111";
export const OPERATION_ID = "22222222-2222-4222-8222-222222222222";
export const SCOPE_DIR = `/sys/fs/cgroup/fixture/operation-${OPERATION_ID}`;
export const NATIVE_OPERATION_SCOPE = `native-operation-${OPERATION_ID}`;
export const WORKSPACE_CWD = "/fixture";
export const WINDOWS_WORKSPACE_CWD = "C:\\fixture";
const HOME_DIR = "/fixture/home";
const WINDOWS_HOME_DIR = "C:\\fixture\\home";

type ResourceRequest = {
  readonly action: string;
  readonly operationId?: string | undefined;
  readonly epoch?: string | undefined;
  readonly cwd?: string | undefined;
  readonly pid?: number | undefined;
  readonly exitSignal?: "SIGKILL" | undefined;
  readonly operation?:
    | {
        readonly id: string;
        readonly path: string;
        readonly tool: string;
        readonly summary?: string | undefined;
      }
    | undefined;
  readonly shellTool?: "bash" | "powershell" | undefined;
  readonly shell?:
    | {
        readonly tool: "bash" | "powershell";
        readonly toolCallId: string;
        readonly command: string;
      }
    | undefined;
};

export type ResourceResponse = {
  readonly status: number;
  readonly reason?: string | undefined;
  readonly epoch?: string | undefined;
  readonly directory?: string | undefined;
  readonly operationId?: string | undefined;
  readonly native?: boolean | undefined;
};

type SpawnRecord = {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly options: {
    readonly cwd?: string | undefined;
    readonly env?: Record<string, string> | undefined;
    readonly stdio?: ReadonlyArray<string> | undefined;
    readonly signal?: AbortSignal | undefined;
    readonly killSignal?: NodeJS.Signals | undefined;
    readonly windowsHide?: boolean | undefined;
  };
};

type BashToolResult = {
  readonly isError?: boolean | undefined;
  readonly content: ReadonlyArray<{ readonly type: string; readonly text?: string | undefined }>;
  readonly structuredContent?: { readonly exit_code?: number | undefined } | undefined;
  readonly details?: {
    readonly exodusCommandLocation?: { readonly host: string; readonly cwd: string } | undefined;
  };
};

type BashToolUpdate = {
  readonly content?: ReadonlyArray<{ readonly type: string; readonly text?: string }>;
};

type BashExecute = (
  id: string,
  params: { readonly command: string; readonly timeout?: number | undefined },
  signal?: AbortSignal,
  onUpdate?: (update: BashToolUpdate) => void,
) => Promise<BashToolResult>;

type PendingTimer = { readonly delayMs: number; readonly trigger: () => void };

/** Matches transportGuardSource.ts HTTP status handling for guard.resource(). */
function guardResourceOutcome(response: ResourceResponse): ResourceResponse {
  if (response.status === 403) throw new Error("Exodus refused the bash operation.");
  if (response.status >= 500 && response.reason === undefined) {
    throw new Error(`Resource admission service failed (HTTP ${response.status}).`);
  }
  if (response.status !== 200 && response.status !== 202) {
    throw new Error(`Resource admission failed: ${response.reason ?? "unknown"}`);
  }
  return response;
}

export const DEFAULT_RESPONSES: Readonly<Record<string, ResourceResponse>> = {
  reserve: { status: 200, reason: "reserved", epoch: EPOCH, operationId: OPERATION_ID },
  launch: { status: 200, reason: "launching", epoch: EPOCH, directory: SCOPE_DIR },
  confirm: { status: 200, reason: "running", epoch: EPOCH },
  renew: { status: 200, reason: "running", epoch: EPOCH },
  finish: { status: 200, reason: "released", epoch: EPOCH },
};

function createFakeTimers(events: NodeEvents.EventEmitter) {
  const pending: PendingTimer[] = [];
  return {
    pending,
    async setTimeout(delayMs: number, _value: undefined, { signal }: { signal: AbortSignal }) {
      signal.throwIfAborted();
      const timer = Promise.withResolvers<void>();
      const entry = { delayMs, trigger: timer.resolve };
      const onAbort = () => timer.reject(signal.reason);
      signal.addEventListener("abort", onAbort, { once: true });
      pending.push(entry);
      events.emit("timer");
      try {
        await timer.promise;
      } finally {
        signal.removeEventListener("abort", onAbort);
        pending.splice(pending.indexOf(entry), 1);
      }
    },
  };
}

class FakeChildProcess extends NodeEvents.EventEmitter {
  pid: number | undefined;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  killed = false;
  readonly stdin = new NodeStream.PassThrough();
  readonly stdout = new NodeStream.PassThrough();
  readonly stderr = new NodeStream.PassThrough();
  readonly handshake: NodeStream.PassThrough;
  readonly stdio: [
    NodeStream.PassThrough,
    NodeStream.PassThrough,
    NodeStream.PassThrough,
    NodeStream.PassThrough,
  ];
  readonly stdinWrites: string[] = [];
  readonly killSignals: Array<NodeJS.Signals | undefined> = [];
  private readonly signal: AbortSignal | undefined;
  private readonly onSignalAbort: (() => void) | undefined;

  constructor(options: {
    readonly pid?: number | undefined;
    readonly signal?: AbortSignal | undefined;
    readonly killSignal?: NodeJS.Signals | undefined;
    readonly emitErrorOnAbort?: boolean | undefined;
  }) {
    super();
    this.pid = options.pid;
    this.handshake = new NodeStream.PassThrough();
    this.stdio = [this.stdin, this.stdout, this.stderr, this.handshake];
    this.stdin.on("data", (chunk: Buffer) => this.stdinWrites.push(chunk.toString("utf8")));
    this.signal = options.signal;
    if (options.signal !== undefined) {
      const onAbort = () => {
        if (this.exitCode !== null || this.signalCode !== null) return;
        this.kill(options.killSignal ?? "SIGKILL");
        if (options.emitErrorOnAbort !== false) {
          this.emit(
            "error",
            Object.assign(new Error("The operation was aborted"), {
              name: "AbortError",
              code: "ABORT_ERR",
            }),
          );
        }
      };
      this.onSignalAbort = onAbort;
      if (options.signal.aborted) onAbort();
      else options.signal.addEventListener("abort", onAbort, { once: true });
    }
  }

  kill(signal?: NodeJS.Signals): boolean {
    this.killed = true;
    this.killSignals.push(signal);
    return true;
  }

  emitExit(code: number | null, signal: NodeJS.Signals | null = null): void {
    this.exitCode = code;
    this.signalCode = signal;
    if (this.signal !== undefined && this.onSignalAbort !== undefined) {
      this.signal.removeEventListener("abort", this.onSignalAbort);
    }
    this.emit("exit", code, signal);
  }

  emitClose(
    code: number | null = this.exitCode,
    signal: NodeJS.Signals | null = this.signalCode,
  ): void {
    this.emit("close", code, signal);
  }
}

export async function loadManagedBashHarness(
  options: {
    readonly resource?: (
      request: ResourceRequest,
      signal: AbortSignal | undefined,
      child: FakeChildProcess | undefined,
    ) => Promise<ResourceResponse | undefined>;
    readonly childOptions?: {
      readonly pid?: number | undefined;
      readonly emitErrorOnAbort?: boolean | undefined;
    };
    readonly realpath?: (target: string) => Promise<string>;
  } = {},
) {
  const events = new NodeEvents.EventEmitter();
  const timers = createFakeTimers(events);
  const spawned = Promise.withResolvers<FakeChildProcess>();
  const spawnRecords: SpawnRecord[] = [];
  let currentChild: FakeChildProcess | undefined;
  const realpathCalls: string[] = [];
  const resourceCalls: Array<{
    readonly request: ResourceRequest;
    readonly signal: AbortSignal | undefined;
  }> = [];

  const noEntry = () => Object.assign(new Error("ENOENT"), { code: "ENOENT" });
  const resolveKnownPath = (target: string) => {
    if (target === WORKSPACE_CWD || target === HOME_DIR) return target;
    throw noEntry();
  };
  const fakeNodeFS = {
    constants: NodeFS.constants,
    statSync: () => undefined,
    lstatSync: () => undefined,
    readdirSync: () => [],
    existsSync: () => false,
    realpathSync: Object.assign(resolveKnownPath, { native: resolveKnownPath }),
  };

  const confirmDetails: Array<{ readonly title: string; readonly detail: string | undefined }> = [];
  const projectOperations: Array<{
    readonly id: string;
    readonly path: string;
    readonly tool: string;
    readonly summary?: string | undefined;
  }> = [];

  const { handlers, nativeTools } = await loadExtension(
    {
      HOME: HOME_DIR,
      PATH: "/usr/bin",
      OPENAI_API_KEY: "fixture",
      SAFE_VAR: "keep",
      [EXODUS_PI_REQUIRE_GUARD_ENV]: "1",
      [EXODUS_PI_RUNTIME_MODE_ENV]: "approval-required",
    },
    {
      platform: "linux",
      cwd: WORKSPACE_CWD,
      mcp: true,
      tools: [],
      projectAccess: async (operation) => {
        projectOperations.push(operation);
        return { status: 200, root: WORKSPACE_CWD };
      },
      shellModules: {
        NodeFS: fakeNodeFS,
        NodeFSP: {
          realpath: async (target: string) => {
            realpathCalls.push(target);
            events.emit("realpath");
            return options.realpath !== undefined ? options.realpath(target) : WORKSPACE_CWD;
          },
        },
        NodeOS: {
          homedir: () => HOME_DIR,
          hostname: () => "fixture-host",
          constants: NodeOS.constants,
        },
        NodePath: NodePath.posix,
        NodeTimers: timers,
        NodeChild: {
          spawn: (
            command: string,
            args: ReadonlyArray<string>,
            spawnOptions: SpawnRecord["options"],
          ) => {
            spawnRecords.push({ command, args, options: spawnOptions });
            const child = new FakeChildProcess({
              pid:
                options.childOptions && "pid" in options.childOptions
                  ? options.childOptions.pid
                  : 4242,
              emitErrorOnAbort: options.childOptions?.emitErrorOnAbort,
              signal: spawnOptions.signal,
              killSignal: spawnOptions.killSignal,
            });
            currentChild = child;
            spawned.resolve(child);
            return child;
          },
        },
      },
      resource: async (request: ResourceRequest, signal?: AbortSignal) => {
        resourceCalls.push({ request, signal });
        events.emit(request.action);
        const custom = await options.resource?.(request, signal, currentChild);
        const response = custom ?? DEFAULT_RESPONSES[request.action];
        if (response === undefined) throw new Error(`Unexpected action ${request.action}`);
        if (request.action === "finish") events.emit("finished");
        return guardResourceOutcome(response);
      },
    },
  );

  const toolCallHook = handlers.get("tool_call") as ToolCallHook;
  const bash = nativeTools.get("bash") as BashExecute | undefined;
  if (bash === undefined) throw new Error("Expected managed bash tool registration");

  const approveAndRun = async (
    toolCallId: string,
    command: string,
    signal?: AbortSignal,
  ): Promise<BashToolResult> => {
    const decision = await toolCallHook(
      { toolName: "bash", toolCallId, input: { command } },
      {
        cwd: WORKSPACE_CWD,
        ui: {
          confirm: async (title, detail) => {
            confirmDetails.push({ title, detail });
            return true;
          },
        },
      },
    );
    expect(decision).toBeUndefined();
    return bash(toolCallId, { command }, signal);
  };

  return {
    approveAndRun,
    confirmDetails,
    projectOperations,
    timers,
    spawnRecords,
    spawned: spawned.promise,
    until: (event: "timer" | "realpath" | "launch" | "confirm" | "finish" | "finished") =>
      new Promise<void>((resolve) => {
        events.once(event, resolve);
      }),
    realpathCalls,
    resourceCalls,
    actions: () => resourceCalls.map((call) => call.request.action),
  };
}

export async function loadNativeShellHarness(
  options: {
    readonly platform?: "win32" | "darwin" | "linux";
    readonly toolName?: "powershell" | "bash";
    readonly cwd?: string;
    readonly ceilingTools?: ReadonlyArray<string>;
    readonly env?: NodeJS.ProcessEnv;
    readonly spawnEnv?: NodeJS.ProcessEnv;
    readonly fakeTimers?: boolean;
    readonly localShellOperations?: {
      readonly bash?: () => BashOperations;
      readonly powershell?: () => BashOperations;
    };
    readonly mockHostFs?: { readonly hostname?: string };
    readonly resource?: (
      request: ResourceRequest,
      signal: AbortSignal | undefined,
    ) => Promise<ResourceResponse | undefined>;
  } = {},
) {
  const hostPlatform =
    HostProcess.Platform.defaultValue() === "win32"
      ? "win32"
      : HostProcess.Platform.defaultValue() === "darwin"
        ? "darwin"
        : "linux";
  const platform = options.platform ?? hostPlatform;
  const toolName = options.toolName ?? (platform === "win32" ? "powershell" : "bash");
  const pathPlatform = options.mockHostFs !== undefined ? platform : hostPlatform;
  const defaultCwd = pathPlatform === "win32" ? WINDOWS_WORKSPACE_CWD : WORKSPACE_CWD;
  const homeDir = pathPlatform === "win32" ? WINDOWS_HOME_DIR : HOME_DIR;
  const extensionPath = pathPlatform === "win32" ? "C:\\fixture\\bridge.ts" : "/fixture/bridge.ts";
  const cwd = options.cwd ?? defaultCwd;
  const events = new NodeEvents.EventEmitter();
  const timers = createFakeTimers(events);
  const spawnRecords: SpawnRecord[] = [];
  const confirmDetails: Array<{ readonly title: string; readonly detail: string | undefined }> = [];
  const projectOperations: Array<{
    readonly id: string;
    readonly path: string;
    readonly tool: string;
    readonly summary?: string | undefined;
  }> = [];
  const resourceCalls: Array<{
    readonly request: ResourceRequest;
    readonly signal: AbortSignal | undefined;
  }> = [];

  const defaultNativeResponses: Readonly<Record<string, ResourceResponse>> = {
    reserve: { status: 200, reason: "reserved", epoch: EPOCH, operationId: OPERATION_ID },
    launch: {
      status: 200,
      reason: "launching",
      epoch: EPOCH,
      directory: NATIVE_OPERATION_SCOPE,
      native: true,
    },
    confirm: { status: 200, reason: "running", epoch: EPOCH },
    renew: { status: 200, reason: "running", epoch: EPOCH },
    finish: { status: 200, reason: "released", epoch: EPOCH },
  };

  const noEntry = () => Object.assign(new Error("ENOENT"), { code: "ENOENT" });
  const normalizeKnownPath = (target: string) =>
    pathPlatform === "win32" ? target.replaceAll("/", "\\").toLowerCase() : target;
  const normalizedCwd = normalizeKnownPath(cwd);
  const normalizedHome = normalizeKnownPath(homeDir);
  const resolveKnownPath = (target: string) => {
    const normalized = normalizeKnownPath(target);
    if (normalized === normalizedCwd) return cwd;
    if (normalized === normalizedHome) return homeDir;
    throw noEntry();
  };
  const fakeNodeFS = {
    constants: NodeFS.constants,
    statSync: () => undefined,
    lstatSync: () => undefined,
    readdirSync: () => [],
    existsSync: () => false,
    realpathSync: Object.assign(resolveKnownPath, { native: resolveKnownPath }),
  };

  const session = await loadExtension(
    {
      ...options.env,
      [EXODUS_PI_MCP_EXTENSION_PATH_ENV]: extensionPath,
      [EXODUS_PI_REQUIRE_GUARD_ENV]: "1",
      [EXODUS_PI_RUNTIME_MODE_ENV]: "approval-required",
      [EXODUS_PI_TOOL_CEILING_ENV]: JSON.stringify(options.ceilingTools ?? [toolName]),
    },
    {
      platform,
      cwd,
      home: homeDir,
      installedPath: extensionPath,
      mcp: true,
      tools: [],
      projectAccess: async (operation) => {
        projectOperations.push(operation);
        return { status: 200, root: cwd };
      },
      context: () => new Response(null, { status: 204 }),
      ...(options.spawnEnv === undefined ? {} : { spawnEnv: options.spawnEnv }),
      ...(options.fakeTimers ? { timers } : {}),
      ...(options.localShellOperations === undefined
        ? {}
        : { localShellOperations: options.localShellOperations }),
      ...(options.mockHostFs === undefined
        ? {}
        : {
            shellModules: {
              NodeFS: fakeNodeFS,
              NodeFSP: { realpath: async () => cwd },
              NodeOS: {
                homedir: () => homeDir,
                hostname: () => options.mockHostFs?.hostname ?? "fixture-native-host",
                constants: NodeOS.constants,
              },
              NodePath: platform === "win32" ? NodePath.win32 : NodePath.posix,
              NodeTimers: timers,
              NodeChild: {
                spawn: (
                  command: string,
                  args: ReadonlyArray<string>,
                  spawnOptions: SpawnRecord["options"],
                ) => {
                  spawnRecords.push({ command, args, options: spawnOptions });
                  throw new Error("Unexpected direct child_process.spawn during native shell run");
                },
              },
            },
          }),
      resource: async (request: ResourceRequest, signal?: AbortSignal) => {
        resourceCalls.push({ request, signal });
        events.emit(request.action);
        const custom = await options.resource?.(request, signal);
        const response = custom ?? defaultNativeResponses[request.action];
        if (response === undefined) throw new Error(`Unexpected action ${request.action}`);
        if (request.action === "finish") events.emit("finished");
        return guardResourceOutcome(response);
      },
    },
  );
  await startSession(session);

  const toolCallHook = session.handlers.get("tool_call") as ToolCallHook;
  const execute = session.nativeTools.get(toolName) as BashExecute | undefined;
  const approveAndRun = async (
    toolCallId: string,
    commandOrParams: string | { readonly command: string; readonly timeout?: number | undefined },
    signal?: AbortSignal,
    onUpdate?: (update: BashToolUpdate) => void,
  ): Promise<BashToolResult> => {
    if (execute === undefined) throw new Error(`Expected managed ${toolName} registration`);
    const params =
      typeof commandOrParams === "string" ? { command: commandOrParams } : commandOrParams;
    const decision = await toolCallHook(
      { toolName, toolCallId, input: params },
      {
        cwd,
        ui: {
          confirm: async (title, detail) => {
            confirmDetails.push({ title, detail });
            return true;
          },
        },
      },
    );
    expect(decision).toBeUndefined();
    return execute(toolCallId, params, signal, onUpdate);
  };

  const waitForTimer = async () => {
    if (timers.pending.length > 0) return;
    await new Promise<void>((resolve) => {
      events.once("timer", resolve);
    });
  };

  return {
    platform,
    toolName,
    session,
    toolCallHook,
    execute,
    approveAndRun,
    confirmDetails,
    projectOperations,
    timers,
    waitForTimer,
    spawnRecords,
    until: (event: "timer" | "launch" | "confirm" | "finish" | "finished") =>
      new Promise<void>((resolve) => {
        events.once(event, resolve);
      }),
    resourceCalls,
    actions: () => resourceCalls.map((call) => call.request.action),
  };
}
