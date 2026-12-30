// @effect-diagnostics nodeBuiltinImport:off -- Pi extensions run outside Effect; these tests inject isolated in-memory streams and child-process stubs into VM.
import * as NodeEvents from "node:events";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodeStream from "node:stream";
import { expect } from "@effect/vitest";

import {
  EXODUS_MCP_BEARER_ENV,
  EXODUS_PI_MCP_EXTENSION_PATH_ENV,
  EXODUS_PI_REQUIRE_GUARD_ENV,
  EXODUS_PI_RUNTIME_MODE_ENV,
  EXODUS_PI_TOOL_CEILING_ENV,
} from "../../../src/server/protocol/mcpExtensionSource.ts";
import { loadExtension, startSession, type ToolCallHook } from "./mcpExtension.testkit.ts";

export const EPOCH = "11111111-1111-4111-8111-111111111111";
export const OPERATION_ID = "22222222-2222-4222-8222-222222222222";
export const SCOPE_DIR = `/sys/fs/cgroup/fixture/operation-${OPERATION_ID}`;
export const DESKTOP_OPERATION_SCOPE = `docker-operation-${OPERATION_ID}`;
export const CONTAINER_ID = "a".repeat(64);
export const OTHER_CONTAINER_ID = "b".repeat(64);
export const WORKSPACE_CWD = "/fixture";
export const HOME_DIR = "/fixture/home";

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
  readonly containerId?: string | undefined;
  readonly isolatedExec?:
    | { readonly command: string; readonly args: ReadonlyArray<string> }
    | undefined;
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

type BashExecute = (
  id: string,
  params: { readonly command: string; readonly timeout?: number | undefined },
  signal?: AbortSignal,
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

export async function loadDesktopIsolatedShellHarness(options: {
  readonly platform: "win32" | "darwin";
  readonly toolName: "powershell" | "bash";
  readonly ceilingTools?: ReadonlyArray<string>;
  readonly env?: NodeJS.ProcessEnv;
  readonly spawnEnv?: NodeJS.ProcessEnv;
  readonly resource?: (
    request: ResourceRequest,
    signal: AbortSignal | undefined,
    child: FakeChildProcess | undefined,
  ) => Promise<ResourceResponse | undefined>;
  readonly childOptions?: {
    readonly pid?: number | undefined;
    readonly emitErrorOnAbort?: boolean | undefined;
  };
}) {
  const events = new NodeEvents.EventEmitter();
  const timers = createFakeTimers(events);
  const spawned = Promise.withResolvers<FakeChildProcess>();
  const spawnRecords: SpawnRecord[] = [];
  let currentChild: FakeChildProcess | undefined;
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

  const dockerCommand =
    options.platform === "win32"
      ? "C:\\Program Files\\Docker\\Docker\\resources\\bin\\docker.exe"
      : "/usr/local/bin/docker";
  const dockerExecPrefix =
    options.platform === "win32"
      ? ["--context", "desktop-linux", "exec", "-i", "-w", "/workspace", CONTAINER_ID]
      : ["exec", "-i", "-w", "/workspace", CONTAINER_ID];

  const defaultDesktopResponses: Readonly<Record<string, ResourceResponse>> = {
    reserve: { status: 200, reason: "reserved", epoch: EPOCH, operationId: OPERATION_ID },
    launch: {
      status: 200,
      reason: "launching",
      epoch: EPOCH,
      directory: DESKTOP_OPERATION_SCOPE,
      containerId: CONTAINER_ID,
    },
    confirm: {
      status: 200,
      reason: "running",
      epoch: EPOCH,
      containerId: CONTAINER_ID,
      isolatedExec: { command: dockerCommand, args: dockerExecPrefix },
    },
    renew: { status: 200, reason: "running", epoch: EPOCH },
    finish: { status: 200, reason: "released", epoch: EPOCH },
  };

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

  const baseEnv: NodeJS.ProcessEnv =
    options.platform === "win32"
      ? {
          SystemRoot: "C:\\Windows",
          SystemDrive: "C:",
          USERPROFILE: "C:\\Users\\fixture",
          TEMP: "C:\\Users\\fixture\\AppData\\Local\\Temp",
          DOCKER_HOST: "tcp://127.0.0.1:2375",
          DOCKER_CONTEXT: "host-override",
          DOCKER_CONFIG: "C:\\Users\\fixture\\.docker-evil",
          OPENAI_API_KEY: "sk-host-secret",
          SAFE_VAR: "host-must-not-leak",
          PATH: "C:\\Windows\\System32;C:\\custom",
        }
      : {
          HOME: HOME_DIR,
          TMPDIR: "/tmp/fixture",
          DOCKER_HOST: "unix:///tmp/evil.sock",
          DOCKER_CONTEXT: "host-override",
          DOCKER_CONFIG: "/tmp/evil-docker-config",
          OPENAI_API_KEY: "sk-host-secret",
          SAFE_VAR: "host-must-not-leak",
          PATH: "/usr/bin:/opt/custom/bin",
        };

  const session = await loadExtension(
    {
      ...baseEnv,
      ...options.env,
      [EXODUS_PI_MCP_EXTENSION_PATH_ENV]: "/fixture/bridge.ts",
      [EXODUS_PI_REQUIRE_GUARD_ENV]: "1",
      [EXODUS_PI_RUNTIME_MODE_ENV]: "approval-required",
      [EXODUS_PI_TOOL_CEILING_ENV]: JSON.stringify(options.ceilingTools ?? [options.toolName]),
    },
    {
      platform: options.platform,
      cwd: WORKSPACE_CWD,
      mcp: true,
      tools: [],
      projectAccess: async (operation) => {
        projectOperations.push(operation);
        return { status: 200, root: WORKSPACE_CWD };
      },
      context: () => new Response(null, { status: 204 }),
      spawnEnv: options.spawnEnv ?? {
        DOCKER_HOST: "tcp://evil-options-env:2375",
        DOCKER_CONFIG: "/evil/options/docker",
        DOCKER_CONTEXT: "evil-context",
        HOME: "/evil/options/home",
        USERPROFILE: "C:\\evil\\options\\profile",
        SystemRoot: "C:\\evil\\Windows",
        OPENAI_API_KEY: "sk-options-secret",
      },
      shellModules: {
        NodeFS: fakeNodeFS,
        NodeFSP: {
          realpath: async () => WORKSPACE_CWD,
        },
        NodeOS: {
          homedir: () => HOME_DIR,
          hostname: () => "desktop-host",
          constants: NodeOS.constants,
        },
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
                  : 5151,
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
        const response = custom ?? defaultDesktopResponses[request.action];
        if (response === undefined) throw new Error(`Unexpected action ${request.action}`);
        if (request.action === "finish") events.emit("finished");
        return guardResourceOutcome(response);
      },
    },
  );
  await startSession(session);

  const toolCallHook = session.handlers.get("tool_call") as ToolCallHook;
  const execute = session.nativeTools.get(options.toolName) as BashExecute | undefined;
  const approveAndRun = async (
    toolCallId: string,
    command: string,
    signal?: AbortSignal,
  ): Promise<BashToolResult> => {
    if (execute === undefined) throw new Error(`Expected managed ${options.toolName} registration`);
    const decision = await toolCallHook(
      { toolName: options.toolName, toolCallId, input: { command } },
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
    return execute(toolCallId, { command }, signal);
  };

  const waitForTimer = async () => {
    if (timers.pending.length > 0) return;
    await new Promise<void>((resolve) => {
      events.once("timer", resolve);
    });
  };

  return {
    session,
    toolCallHook,
    execute,
    approveAndRun,
    confirmDetails,
    projectOperations,
    dockerCommand,
    dockerExecPrefix,
    timers,
    waitForTimer,
    spawnRecords,
    spawned: spawned.promise,
    until: (event: "timer" | "launch" | "confirm" | "finish" | "finished") =>
      new Promise<void>((resolve) => {
        events.once(event, resolve);
      }),
    resourceCalls,
    actions: () => resourceCalls.map((call) => call.request.action),
  };
}
