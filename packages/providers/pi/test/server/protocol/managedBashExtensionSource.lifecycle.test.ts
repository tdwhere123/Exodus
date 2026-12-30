// @effect-diagnostics nodeBuiltinImport:off -- Pi extensions run outside Effect; these tests inject isolated in-memory streams and child-process stubs into VM.
import * as NodeEvents from "node:events";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodeStream from "node:stream";
import { describe, expect, it } from "@effect/vitest";

import {
  EXODUS_MCP_BEARER_ENV,
  EXODUS_PI_MCP_EXTENSION_PATH_ENV,
  EXODUS_PI_REQUIRE_GUARD_ENV,
  EXODUS_PI_RUNTIME_MODE_ENV,
  EXODUS_PI_TOOL_CEILING_ENV,
} from "../../../src/server/protocol/mcpExtensionSource.ts";
import { loadExtension, startSession, type ToolCallHook } from "./mcpExtension.testkit.ts";

const EPOCH = "11111111-1111-4111-8111-111111111111";
const OPERATION_ID = "22222222-2222-4222-8222-222222222222";
const SCOPE_DIR = `/sys/fs/cgroup/fixture/operation-${OPERATION_ID}`;
const DESKTOP_OPERATION_SCOPE = `docker-operation-${OPERATION_ID}`;
const CONTAINER_ID = "a".repeat(64);
const OTHER_CONTAINER_ID = "b".repeat(64);
const WORKSPACE_CWD = "/fixture";
const HOME_DIR = "/fixture/home";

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

type ResourceResponse = {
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

const DEFAULT_RESPONSES: Readonly<Record<string, ResourceResponse>> = {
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

async function loadManagedBashHarness(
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

describe("managedBashExtensionSource execution lifecycle", () => {
  it("completes startup handshake, renews while running, drains on finish, and reads post-exit output before resolving", async () => {
    const confirmGate = Promise.withResolvers<ResourceResponse>();
    const finishGate = Promise.withResolvers<ResourceResponse>();
    let resolved = false;
    const harness = await loadManagedBashHarness({
      resource: async (request) => {
        if (request.action === "confirm") return confirmGate.promise;
        if (request.action === "finish") return finishGate.promise;
        return undefined;
      },
    });

    const execution = harness.approveAndRun("call-handshake", "printf ok").then((res) => {
      resolved = true;
      return res;
    });

    const child = await harness.spawned;
    expect(harness.confirmDetails[0]).toEqual({
      title: "Allow bash?",
      detail: JSON.stringify({ command: "printf ok" }, null, 2),
    });
    expect(harness.projectOperations[0]?.summary).toBe(
      JSON.stringify({ command: "printf ok" }, null, 2),
    );
    const spawn = harness.spawnRecords[0]!;
    expect(spawn.command).toBe("/bin/sh");
    expect(spawn.args.slice(0, 5)).toEqual([
      "-c",
      expect.stringContaining("cgroup.procs"),
      "exodus-bash",
      SCOPE_DIR,
      "printf ok",
    ]);
    expect(spawn.options.env?.SAFE_VAR).toBe("keep");
    expect(spawn.options.env?.OPENAI_API_KEY).toBeUndefined();
    expect(spawn.options.env?.[EXODUS_MCP_BEARER_ENV]).toBeUndefined();
    expect(harness.actions()).toEqual(["reserve", "launch"]);
    expect(child.stdinWrites).toEqual([]);

    // Emit fd 3 readiness byte; confirm carries exact PID while stdin remains gated.
    child.handshake.end("R");
    await harness.until("confirm");
    expect(harness.actions()).toEqual(["reserve", "launch", "confirm"]);
    expect(harness.resourceCalls[2]!.request).toMatchObject({
      action: "confirm",
      operationId: OPERATION_ID,
      epoch: EPOCH,
      pid: 4242,
      cwd: WORKSPACE_CWD,
      shell: { tool: "bash", toolCallId: "call-handshake", command: "printf ok" },
    });
    expect(child.stdinWrites).toEqual([]);
    expect(harness.realpathCalls).toEqual([]);

    // Confirm succeeds -> /proc/<pid>/cwd observed, "go\n" sent, renew timer armed.
    confirmGate.resolve(DEFAULT_RESPONSES.confirm!);
    await harness.until("timer");
    expect(harness.realpathCalls).toEqual(["/proc/4242/cwd"]);
    expect(child.stdinWrites).toEqual(["go\n"]);
    expect(harness.timers.pending.map((timer) => timer.delayMs)).toEqual([5000]);

    harness.timers.pending[0]!.trigger();
    await harness.until("timer");
    expect(harness.actions()).toEqual(["reserve", "launch", "confirm", "renew"]);
    expect(harness.timers.pending.map((timer) => timer.delayMs)).toEqual([5000]);

    // Normal exit stops heartbeat and sends finish before reading remaining pipe bytes.
    child.stdout.write(Buffer.from("before-exit\n"));
    child.emitExit(0, null);
    await harness.until("finish");
    expect(harness.timers.pending).toEqual([]);
    expect(harness.actions()).toEqual(["reserve", "launch", "confirm", "renew", "finish"]);
    const finishCall = harness.resourceCalls[4]!;
    expect(finishCall.signal).toBeUndefined();
    expect(finishCall.request.shell).toBeUndefined();
    expect(finishCall.request.exitSignal).toBeUndefined();
    expect(resolved).toBe(false);

    // After verified finish, execution still waits for post-exit chunks until close.
    finishGate.resolve(DEFAULT_RESPONSES.finish!);
    await harness.until("finished");
    expect(resolved).toBe(false);

    child.stdout.write(Buffer.from("after-exit\n"));
    child.stderr.write(Buffer.from("stderr-tail\n"));
    child.emitClose(0, null);

    const result = await execution;
    const output = result.content.map((part) => part.text ?? "").join("");
    expect(output).toContain("before-exit\n");
    expect(output).toContain("after-exit\n");
    expect(output).toContain("stderr-tail\n");
    expect(result.structuredContent).toMatchObject({ exit_code: 0 });
    expect(result.details?.exodusCommandLocation).toEqual({
      host: "fixture-host",
      cwd: WORKSPACE_CWD,
    });
  });

  it("rejects invalid handshake bytes, premature fd3 EOF, and spawn errors without confirm or hanging on close", async () => {
    for (const scenario of ["invalid-byte", "fd3-eof", "spawn-enoent"] as const) {
      const harness = await loadManagedBashHarness({
        childOptions: { pid: scenario === "spawn-enoent" ? undefined : 4242 },
        resource: async (request, _signal, child) => {
          if (request.action === "finish" && scenario !== "spawn-enoent") {
            child!.emitClose(125, null);
          }
          return undefined;
        },
      });

      const execution = harness.approveAndRun(`call-${scenario}`, "echo bad");
      const child = await harness.spawned;

      if (scenario === "invalid-byte") {
        child.handshake.end("X");
        await expect(execution).rejects.toThrow("Invalid scope handshake");
        expect(child.killSignals).toContain("SIGKILL");
      } else if (scenario === "fd3-eof") {
        child.handshake.end();
        await expect(execution).rejects.toThrow("Bash scope bootstrap exited");
      } else {
        // Node does not guarantee close when spawn fails with ENOENT (pid === undefined).
        child.emit("error", Object.assign(new Error("spawn /bin/sh ENOENT"), { code: "ENOENT" }));
        await expect(execution).rejects.toThrow("ENOENT");
      }

      expect(child.stdinWrites).toEqual([]);
      expect(child.stdin.destroyed).toBe(true);
      expect(harness.actions()).toEqual(["reserve", "launch", "finish"]);
    }
  });

  it("cancels before confirmation during handshake or launch without calling confirm, sending go, or reporting unexplained SIGKILL", async () => {
    const handshakeAbort = new AbortController();
    const harness = await loadManagedBashHarness({
      childOptions: { emitErrorOnAbort: false },
      resource: async (request, _signal, child) => {
        if (request.action === "finish") {
          child!.emitExit(null, "SIGKILL");
          child!.emitClose(null, "SIGKILL");
        }
        return undefined;
      },
    });

    const pendingHandshake = harness.approveAndRun(
      "call-cancel-handshake",
      "sleep 10",
      handshakeAbort.signal,
    );
    const child = await harness.spawned;

    handshakeAbort.abort();
    await expect(pendingHandshake).rejects.toThrow("aborted");
    expect(child.stdinWrites).toEqual([]);
    expect(child.stdin.destroyed).toBe(true);
    expect(child.killSignals).toEqual(["SIGKILL"]);
    expect(harness.actions()).toEqual(["reserve", "launch", "finish"]);
    expect(harness.resourceCalls[2]!.request.exitSignal).toBeUndefined();

    // Abort while launch is in flight: never spawns child, still finishes lease.
    const launchAbort = new AbortController();
    const launchGate = Promise.withResolvers<ResourceResponse>();
    const preSpawn = await loadManagedBashHarness({
      resource: async (request) => (request.action === "launch" ? launchGate.promise : undefined),
    });

    const pendingLaunch = preSpawn.approveAndRun(
      "call-cancel-launch",
      "echo never",
      launchAbort.signal,
    );
    await preSpawn.until("launch");
    launchAbort.abort();
    launchGate.resolve(DEFAULT_RESPONSES.launch!);
    await expect(pendingLaunch).rejects.toThrow("aborted");
    expect(preSpawn.spawnRecords).toHaveLength(0);
    expect(preSpawn.actions()).toEqual(["reserve", "launch", "finish"]);
  });

  it("keeps the gate closed when the input pipe fails during confirmation", async () => {
    const harness = await loadManagedBashHarness({
      resource: async (request, _signal, child) => {
        if (request.action === "confirm") child!.stdin.emit("error", new Error("broken pipe"));
        if (request.action === "finish") child!.emitClose();
        return undefined;
      },
    });
    const execution = harness.approveAndRun("call-broken-gate", "echo never");
    const child = await harness.spawned;
    child.handshake.end("R");
    await expect(execution).rejects.toThrow("broken pipe");
    expect(child.stdinWrites).toEqual([]);
    expect(harness.actions()).toEqual(["reserve", "launch", "confirm", "finish"]);
  });

  it("preserves confirmation rejection errors under simulated guard responses and never sends go", async () => {
    // 409 membership_unverified already drains and removes the op in PhysicalResourceAdmission,
    // so the follow-up finish returns 409 stale_operation. The original rejection must survive.
    for (const scenario of [
      {
        name: "membership-unverified-then-stale-finish",
        confirm: { status: 409, reason: "membership_unverified", epoch: EPOCH },
        finish: { status: 409, reason: "stale_operation", epoch: EPOCH },
        expectedError: "Resource admission failed: membership_unverified",
        closeOnFinish: false,
      },
      {
        name: "revoked-403-then-finish-200",
        confirm: { status: 403 },
        finish: DEFAULT_RESPONSES.finish!,
        expectedError: "Exodus refused the bash operation.",
        closeOnFinish: true,
      },
      {
        name: "unexpected-202-confirm",
        confirm: { status: 202, reason: "pending", epoch: EPOCH },
        finish: DEFAULT_RESPONSES.finish!,
        expectedError: "Resource admission failed: pending",
        closeOnFinish: true,
      },
    ] as const) {
      const harness = await loadManagedBashHarness({
        resource: async (request, _signal, child) => {
          if (request.action === "confirm") return scenario.confirm;
          if (request.action === "finish") {
            if (scenario.closeOnFinish) child!.emitClose(null, "SIGKILL");
            return scenario.finish;
          }
          return undefined;
        },
      });

      const execution = harness.approveAndRun(`call-${scenario.name}`, "echo denied");
      const child = await harness.spawned;
      child.handshake.end("R");

      await expect(execution).rejects.toThrow(scenario.expectedError);
      expect(child.stdinWrites).toEqual([]);
      expect(child.stdin.destroyed).toBe(true);
      expect(child.killSignals).toContain("SIGKILL");
      expect(harness.realpathCalls).toEqual([]);
      expect(harness.actions()).toEqual(["reserve", "launch", "confirm", "finish"]);
    }
  });

  it("never sends go to an aborted or already-revoked process after confirm resolves", async () => {
    // Case 1: caller aborts while confirm is in flight and confirm still resolves 200.
    const abortController = new AbortController();
    const abortConfirmGate = Promise.withResolvers<ResourceResponse>();
    const abortHarness = await loadManagedBashHarness({
      childOptions: { emitErrorOnAbort: false },
      resource: async (request, _signal, child) => {
        if (request.action === "confirm") return abortConfirmGate.promise;
        if (request.action === "finish") child!.emitClose(null, "SIGKILL");
        return undefined;
      },
    });
    const abortRun = abortHarness.approveAndRun(
      "call-abort-confirm-race",
      "echo never",
      abortController.signal,
    );
    const abortChild = await abortHarness.spawned;
    abortChild.handshake.end("R");
    await abortHarness.until("confirm");
    abortController.abort();
    abortConfirmGate.resolve(DEFAULT_RESPONSES.confirm!);
    await expect(abortRun).rejects.toThrow("aborted");
    expect(abortChild.stdinWrites).toEqual([]);
    expect(abortChild.stdin.destroyed).toBe(true);
    expect(abortHarness.realpathCalls).toEqual([]);

    // Case 2: child is externally SIGKILLed during confirm (signal is not aborted).
    const killedConfirmGate = Promise.withResolvers<ResourceResponse>();
    const killedHarness = await loadManagedBashHarness({
      childOptions: { pid: 5150 },
      resource: async (request, _signal, child) => {
        if (request.action === "confirm") return killedConfirmGate.promise;
        if (request.action === "finish") child!.emitClose(null, "SIGKILL");
        return undefined;
      },
    });
    const killedRun = killedHarness.approveAndRun("call-revoked-during-confirm", "echo never");
    const killedChild = await killedHarness.spawned;
    killedChild.handshake.end("R");
    await killedHarness.until("confirm");
    killedChild.emitExit(null, "SIGKILL");
    killedConfirmGate.resolve(DEFAULT_RESPONSES.confirm!);
    await expect(killedRun).rejects.toThrow("Bash scope bootstrap exited");
    expect(killedChild.stdinWrites).toEqual([]);
    expect(killedHarness.realpathCalls).toEqual([]);
    expect(killedHarness.timers.pending).toEqual([]);
    expect(killedHarness.resourceCalls[3]!.request).toMatchObject({
      action: "finish",
      exitSignal: "SIGKILL",
    });

    // Case 3: child exits during /proc/<pid>/cwd observation after confirm returned 200.
    const realpathGate = Promise.withResolvers<string>();
    const realpathHarness = await loadManagedBashHarness({
      childOptions: { pid: 6262 },
      realpath: () => realpathGate.promise,
      resource: async (request, _signal, child) => {
        if (request.action === "finish") child!.emitClose(125, null);
        return undefined;
      },
    });
    const realpathRun = realpathHarness.approveAndRun("call-revoked-during-realpath", "echo never");
    const realpathChild = await realpathHarness.spawned;
    realpathChild.handshake.end("R");
    await realpathHarness.until("realpath");
    expect(realpathHarness.realpathCalls).toEqual(["/proc/6262/cwd"]);
    realpathChild.emitExit(125, null);
    realpathGate.resolve(WORKSPACE_CWD);
    await expect(realpathRun).rejects.toThrow("Bash scope bootstrap exited");
    expect(realpathChild.stdinWrites).toEqual([]);
    expect(realpathHarness.timers.pending).toEqual([]);
  });

  it("surfaces cleanup_unknown finish failure after normal exit without hanging, preserves renew revocation errors, and reports external SIGKILL", async () => {
    // Case 1: normal exit 0 followed by 409 cleanup_unknown (descendant holds stdout -> no close).
    const cleanupHarness = await loadManagedBashHarness({
      childOptions: { pid: 7001 },
      resource: async (request) =>
        request.action === "finish"
          ? { status: 409, reason: "cleanup_unknown", epoch: EPOCH }
          : undefined,
    });
    const cleanupRun = cleanupHarness.approveAndRun("call-cleanup-fail", "echo partial");
    const cleanupChild = await cleanupHarness.spawned;
    cleanupChild.handshake.end("R");
    await cleanupHarness.until("timer");
    expect(cleanupChild.stdinWrites).toEqual(["go\n"]);
    cleanupChild.stdout.write(Buffer.from("partial\n"));
    cleanupChild.emitExit(0, null);
    await expect(cleanupRun).rejects.toThrow("Resource admission failed: cleanup_unknown");
    expect(() => cleanupChild.stdout.write(Buffer.from("late\n"))).not.toThrow();

    // Case 2: renew fails with 403 revocation and finish returns 409 stale_operation -> renew error wins.
    const renewHarness = await loadManagedBashHarness({
      childOptions: { pid: 7002 },
      resource: async (request) => {
        if (request.action === "renew") return { status: 403 };
        if (request.action === "finish") {
          return { status: 409, reason: "stale_operation", epoch: EPOCH };
        }
        return undefined;
      },
    });
    const renewRun = renewHarness.approveAndRun("call-renew-fail", "sleep 60");
    const renewChild = await renewHarness.spawned;
    renewChild.handshake.end("R");
    await renewHarness.until("timer");
    expect(renewHarness.timers.pending.map((timer) => timer.delayMs)).toEqual([5000]);
    renewHarness.timers.pending[0]!.trigger();
    await expect(renewRun).rejects.toThrow("Exodus refused the bash operation.");
    expect(renewChild.killSignals).toContain("SIGKILL");

    // Case 3: external SIGKILL during active run forwards exitSignal: "SIGKILL" to finish.
    const sigkillHarness = await loadManagedBashHarness({
      childOptions: { pid: 7003 },
      resource: async (request, _signal, child) => {
        if (request.action === "finish") {
          child!.emitClose(null, "SIGKILL");
          return { status: 200, reason: "confirmed_oom", epoch: EPOCH };
        }
        return undefined;
      },
    });
    const sigkillRun = sigkillHarness.approveAndRun("call-external-sigkill", "yes");
    const sigkillChild = await sigkillHarness.spawned;
    sigkillChild.handshake.end("R");
    await sigkillHarness.until("timer");
    sigkillChild.emitExit(null, "SIGKILL");
    const sigkillResult = await sigkillRun;
    expect(sigkillResult.isError).toBe(true);
    expect(sigkillResult.structuredContent).toMatchObject({ exit_code: 137 });
    expect(sigkillHarness.resourceCalls[3]!.request).toMatchObject({
      action: "finish",
      exitSignal: "SIGKILL",
    });
  });
});

async function loadDesktopIsolatedShellHarness(options: {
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

describe("desktop isolated container shell execution lifecycle", () => {
  it.each([
    {
      platform: "win32" as const,
      toolName: "powershell" as const,
      otherTool: "bash" as const,
      command: "Write-Output 'win-ok'",
      expectedInterpreterArgs: [
        "pwsh",
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "Write-Output 'win-ok'",
      ],
      expectedEnv: {
        SystemRoot: "C:\\Windows",
        SystemDrive: "C:",
        USERPROFILE: "C:\\Users\\fixture",
        TEMP: "C:\\Users\\fixture\\AppData\\Local\\Temp",
      },
    },
    {
      platform: "darwin" as const,
      toolName: "bash" as const,
      otherTool: "powershell" as const,
      command: "printf 'mac-ok'",
      expectedInterpreterArgs: ["/bin/bash", "-c", "printf 'mac-ok'"],
      expectedEnv: {
        HOME: HOME_DIR,
        TMPDIR: "/tmp/fixture",
      },
    },
  ])(
    "confirms isolation without pid before spawning trusted docker exec for $platform $toolName, isolates CLI env, renews, streams post-exit bytes, and reports Linux container /workspace",
    async ({ platform, toolName, otherTool, command, expectedInterpreterArgs, expectedEnv }) => {
      const confirmGate = Promise.withResolvers<ResourceResponse>();
      const finishGate = Promise.withResolvers<ResourceResponse>();
      let reserveCount = 0;
      let resolved = false;
      const harness = await loadDesktopIsolatedShellHarness({
        platform,
        toolName,
        resource: async (request) => {
          if (request.action === "reserve") {
            reserveCount += 1;
            return {
              status: reserveCount === 1 ? 202 : 200,
              reason: reserveCount === 1 ? "waiting" : "reserved",
              epoch: EPOCH,
              operationId: OPERATION_ID,
            };
          }
          if (request.action === "confirm") return confirmGate.promise;
          if (request.action === "finish") return finishGate.promise;
          return undefined;
        },
      });

      expect(harness.session.nativeTools.has(toolName)).toBe(true);
      expect(harness.session.nativeTools.has(otherTool)).toBe(false);
      const userBash = harness.session.handlers.get("user_bash") as () => {
        result: { exitCode: number };
      };
      expect(userBash().result.exitCode).toBe(1);

      const execution = harness.approveAndRun(`call-${platform}`, command).then((res) => {
        resolved = true;
        return res;
      });

      // Queued reserve waits 500ms before retrying and does not spawn yet.
      await harness.waitForTimer();
      expect(harness.timers.pending.map((timer) => timer.delayMs)).toEqual([500]);
      expect(harness.spawnRecords).toHaveLength(0);
      const expectedApprovalHeader =
        toolName === "powershell"
          ? "PowerShell 7 · Linux container · /workspace · Linux Git"
          : "Bash · Linux container · /workspace · Linux Git";
      const expectedSummary = `${expectedApprovalHeader}\n${JSON.stringify({ command }, null, 2)}`;
      expect(harness.confirmDetails[0]).toEqual({
        title: `Allow ${toolName}?`,
        detail: expectedSummary,
      });
      expect(harness.projectOperations[0]?.summary).toBe(expectedSummary);
      harness.timers.pending[0]!.trigger();

      // Confirm is sent WITHOUT pid, and spawn has NOT occurred yet.
      await harness.until("confirm");
      expect(harness.actions()).toEqual(["reserve", "reserve", "launch", "confirm"]);
      expect(harness.spawnRecords).toHaveLength(0);
      const confirmReq = harness.resourceCalls[3]!.request;
      expect("pid" in confirmReq).toBe(false);
      expect("shellTool" in confirmReq).toBe(false);
      expect(confirmReq).toMatchObject({
        action: "confirm",
        operationId: OPERATION_ID,
        epoch: EPOCH,
        cwd: WORKSPACE_CWD,
        operation: { tool: toolName, path: WORKSPACE_CWD, summary: expectedSummary },
        shell: { tool: toolName, toolCallId: `call-${platform}`, command },
      });

      // Host confirms isolation and returns trusted docker exec prefix -> now spawn runs.
      confirmGate.resolve({
        status: 200,
        reason: "running",
        epoch: EPOCH,
        containerId: CONTAINER_ID,
        isolatedExec: { command: harness.dockerCommand, args: harness.dockerExecPrefix },
      });

      const child = await harness.spawned;
      await harness.waitForTimer();
      expect(harness.spawnRecords).toHaveLength(1);
      const spawn = harness.spawnRecords[0]!;
      expect(spawn.command).toBe(harness.dockerCommand);
      expect(spawn.args).toEqual([...harness.dockerExecPrefix, ...expectedInterpreterArgs]);
      expect(spawn.options.stdio).toEqual(["ignore", "pipe", "pipe"]);
      if (platform === "win32") expect(spawn.options.windowsHide).toBe(true);
      // CLI env receives ONLY minimal host keys; host secrets, DOCKER_* and options.env are excluded.
      expect(spawn.options.env).toEqual(expectedEnv);
      expect(spawn.options.env?.DOCKER_HOST).toBeUndefined();
      expect(spawn.options.env?.DOCKER_CONTEXT).toBeUndefined();
      expect(spawn.options.env?.DOCKER_CONFIG).toBeUndefined();
      expect(spawn.options.env?.OPENAI_API_KEY).toBeUndefined();
      expect(spawn.options.env?.[EXODUS_MCP_BEARER_ENV]).toBeUndefined();
      expect(spawn.options.env?.SAFE_VAR).toBeUndefined();
      expect(spawn.options.env?.PATH).toBeUndefined();

      // Heartbeat renews on 5000ms timer with shell identity.
      expect(harness.timers.pending.map((timer) => timer.delayMs)).toEqual([5000]);
      const nextTimer = harness.until("timer");
      harness.timers.pending[0]!.trigger();
      await nextTimer;
      expect(harness.actions()).toEqual(["reserve", "reserve", "launch", "confirm", "renew"]);
      expect(harness.resourceCalls[4]!.request.shell).toEqual({
        tool: toolName,
        toolCallId: `call-${platform}`,
        command,
      });

      // Exit stops heartbeat, sends finish without shell/signal, and drains post-exit output until close.
      child.stdout.write(Buffer.from("before-exit\n"));
      const finishSent = harness.until("finish");
      child.emitExit(0, null);
      await finishSent;
      expect(harness.timers.pending).toEqual([]);
      const finishCall = harness.resourceCalls[5]!;
      expect(finishCall.signal).toBeUndefined();
      expect(finishCall.request.shell).toBeUndefined();
      expect(finishCall.request.shellTool).toBeUndefined();
      expect(resolved).toBe(false);

      const finishCompleted = harness.until("finished");
      finishGate.resolve({ status: 200, reason: "released", epoch: EPOCH });
      await finishCompleted;
      expect(resolved).toBe(false);

      child.stdout.write(Buffer.from("after-exit\n"));
      child.stderr.write(Buffer.from("stderr-tail\n"));
      child.emitClose(0, null);

      const result = await execution;
      const output = result.content.map((part) => part.text ?? "").join("");
      expect(output).toContain("before-exit\n");
      expect(output).toContain("after-exit\n");
      expect(output).toContain("stderr-tail\n");
      expect(result.structuredContent).toMatchObject({ exit_code: 0 });
      expect(result.details?.exodusCommandLocation).toEqual({
        host: "Linux container",
        cwd: "/workspace",
      });
    },
  );

  it.each([
    {
      name: "missing launch containerId",
      launch: {
        status: 200,
        reason: "launching",
        epoch: EPOCH,
        directory: DESKTOP_OPERATION_SCOPE,
      },
      expectedActions: ["reserve", "launch", "finish"],
      expectedError: /isolated container identity/i,
    },
    {
      name: "non-64-hex launch containerId",
      launch: {
        status: 200,
        reason: "launching",
        epoch: EPOCH,
        directory: DESKTOP_OPERATION_SCOPE,
        containerId: "deadbeef1234",
      },
      expectedActions: ["reserve", "launch", "finish"],
      expectedError: /isolated container identity/i,
    },
    {
      name: "early isolatedExec in launch while confirm fails 409",
      launch: {
        status: 200,
        reason: "launching",
        epoch: EPOCH,
        directory: DESKTOP_OPERATION_SCOPE,
        containerId: CONTAINER_ID,
        isolatedExec: {
          command: "docker",
          args: ["exec", "-i", CONTAINER_ID],
        },
      },
      confirm: { status: 409, reason: "isolation_unverified", epoch: EPOCH },
      finish: { status: 409, reason: "stale_operation", epoch: EPOCH },
      expectedActions: ["reserve", "launch", "confirm", "finish"],
      expectedError: "Resource admission failed: isolation_unverified",
    },
    {
      name: "missing isolatedExec on confirm",
      confirm: { status: 200, reason: "running", epoch: EPOCH, containerId: CONTAINER_ID },
      expectedActions: ["reserve", "launch", "confirm", "finish"],
      expectedError: /Missing isolated exec/i,
    },
    {
      name: "mismatched confirm containerId",
      confirm: {
        status: 200,
        reason: "running",
        epoch: EPOCH,
        containerId: OTHER_CONTAINER_ID,
        isolatedExec: { command: "docker", args: ["exec", "-i", CONTAINER_ID] },
      },
      expectedActions: ["reserve", "launch", "confirm", "finish"],
      expectedError: /Mismatched isolated container identity/i,
    },
    {
      name: "mismatched confirm directory",
      confirm: {
        status: 200,
        reason: "running",
        epoch: EPOCH,
        directory: "other-operation-scope",
        containerId: CONTAINER_ID,
        isolatedExec: { command: "docker", args: ["exec", "-i", CONTAINER_ID] },
      },
      expectedActions: ["reserve", "launch", "confirm", "finish"],
      expectedError: /Mismatched operation scope/i,
    },
    {
      name: "mismatched containerId in isolatedExec args",
      confirm: {
        status: 200,
        reason: "running",
        epoch: EPOCH,
        containerId: CONTAINER_ID,
        isolatedExec: { command: "docker", args: ["exec", "-i", OTHER_CONTAINER_ID] },
      },
      expectedActions: ["reserve", "launch", "confirm", "finish"],
      expectedError: /Mismatched or invalid isolated container exec prefix/i,
    },
    {
      name: "missing -i flag in isolatedExec args",
      confirm: {
        status: 200,
        reason: "running",
        epoch: EPOCH,
        containerId: CONTAINER_ID,
        isolatedExec: { command: "docker", args: ["exec", "-w", "/workspace", CONTAINER_ID] },
      },
      expectedActions: ["reserve", "launch", "confirm", "finish"],
      expectedError: /Mismatched or invalid isolated container exec prefix/i,
    },
    {
      name: "missing exec subcommand in isolatedExec args",
      confirm: {
        status: 200,
        reason: "running",
        epoch: EPOCH,
        containerId: CONTAINER_ID,
        isolatedExec: { command: "docker", args: ["run", "-i", CONTAINER_ID] },
      },
      expectedActions: ["reserve", "launch", "confirm", "finish"],
      expectedError: /Mismatched or invalid isolated container exec prefix/i,
    },
    {
      name: "interpreter smuggled after containerId in isolatedExec args",
      confirm: {
        status: 200,
        reason: "running",
        epoch: EPOCH,
        containerId: CONTAINER_ID,
        isolatedExec: { command: "docker", args: ["exec", "-i", CONTAINER_ID, "/bin/sh"] },
      },
      expectedActions: ["reserve", "launch", "confirm", "finish"],
      expectedError: /Mismatched or invalid isolated container exec prefix/i,
    },
  ])(
    "rejects $name without spawning docker exec and still finishes the lease",
    async ({ launch, confirm, finish, expectedActions, expectedError }) => {
      for (const [platform, toolName] of [
        ["win32", "powershell"],
        ["darwin", "bash"],
      ] as const) {
        const harness = await loadDesktopIsolatedShellHarness({
          platform,
          toolName,
          resource: async (request) => {
            if (request.action === "launch" && launch) return launch;
            if (request.action === "confirm" && confirm) return confirm;
            if (request.action === "finish" && finish) return finish;
            return undefined;
          },
        });
        await expect(harness.approveAndRun("call-reject", "echo denied")).rejects.toThrow(
          expectedError,
        );
        expect(harness.spawnRecords).toHaveLength(0);
        expect(harness.actions()).toEqual(expectedActions);
      }
    },
  );

  it("enforces approval binding, pre-spawn cancel, renew revocation, spawn errors, and cleanup_unknown on desktop isolated shell", async () => {
    // 1. Direct execute without approval or with mutated command is rejected before any admission call.
    const approvalHarness = await loadDesktopIsolatedShellHarness({
      platform: "win32",
      toolName: "powershell",
    });
    await expect(
      approvalHarness.execute!("unapproved", { command: "Write-Output 'no'" }),
    ).rejects.toThrow("Missing project approval for powershell.");
    expect(
      await approvalHarness.toolCallHook(
        {
          toolName: "powershell",
          toolCallId: "mutated",
          input: { command: "Write-Output 'original'" },
        },
        { cwd: WORKSPACE_CWD, ui: { confirm: async () => true } },
      ),
    ).toBeUndefined();
    await expect(
      approvalHarness.execute!("mutated", { command: "Write-Output 'changed'" }),
    ).rejects.toThrow("Invalid project approval.");
    expect(approvalHarness.resourceCalls).toHaveLength(0);
    expect(approvalHarness.spawnRecords).toHaveLength(0);

    // 2. Abort during confirm never spawns docker exec and finishes the lease.
    const abortController = new AbortController();
    const confirmGate = Promise.withResolvers<ResourceResponse>();
    const abortHarness = await loadDesktopIsolatedShellHarness({
      platform: "win32",
      toolName: "powershell",
      resource: async (request) => (request.action === "confirm" ? confirmGate.promise : undefined),
    });
    const abortedRun = abortHarness.approveAndRun(
      "call-abort-confirm",
      "Start-Sleep 5",
      abortController.signal,
    );
    await abortHarness.until("confirm");
    abortController.abort();
    confirmGate.resolve({
      status: 200,
      reason: "running",
      epoch: EPOCH,
      containerId: CONTAINER_ID,
      isolatedExec: { command: abortHarness.dockerCommand, args: abortHarness.dockerExecPrefix },
    });
    await expect(abortedRun).rejects.toThrow("aborted");
    expect(abortHarness.spawnRecords).toHaveLength(0);
    expect(abortHarness.actions()).toEqual(["reserve", "launch", "confirm", "finish"]);

    // 3. Renew 403 kills child with SIGKILL and preserves the revocation error over stale finish.
    const renewHarness = await loadDesktopIsolatedShellHarness({
      platform: "darwin",
      toolName: "bash",
      resource: async (request) => {
        if (request.action === "renew") return { status: 403 };
        if (request.action === "finish") {
          return { status: 409, reason: "stale_operation", epoch: EPOCH };
        }
        return undefined;
      },
    });
    const renewRun = renewHarness.approveAndRun("call-renew-403", "sleep 60");
    const renewChild = await renewHarness.spawned;
    await renewHarness.waitForTimer();
    renewHarness.timers.pending[0]!.trigger();
    await expect(renewRun).rejects.toThrow("Exodus refused the bash operation.");
    expect(renewChild.killSignals).toContain("SIGKILL");

    // 4. Normal exit 0 + 409 cleanup_unknown surfaces the finish error without hanging on pipes.
    const cleanupHarness = await loadDesktopIsolatedShellHarness({
      platform: "win32",
      toolName: "powershell",
      resource: async (request) =>
        request.action === "finish"
          ? { status: 409, reason: "cleanup_unknown", epoch: EPOCH }
          : undefined,
    });
    const cleanupRun = cleanupHarness.approveAndRun("call-cleanup-unknown", "Write-Output 'ok'");
    const cleanupChild = await cleanupHarness.spawned;
    await cleanupHarness.waitForTimer();
    cleanupChild.stdout.write(Buffer.from("partial\n"));
    cleanupChild.emitExit(0, null);
    await expect(cleanupRun).rejects.toThrow("Resource admission failed: cleanup_unknown");

    // 5. Spawn ENOENT (pid === undefined) finishes lease without hanging on close.
    const enoentHarness = await loadDesktopIsolatedShellHarness({
      platform: "darwin",
      toolName: "bash",
      childOptions: { pid: undefined },
    });
    const enoentRun = enoentHarness.approveAndRun("call-enoent", "echo hi");
    const enoentChild = await enoentHarness.spawned;
    enoentChild.emit("error", Object.assign(new Error("spawn docker ENOENT"), { code: "ENOENT" }));
    await expect(enoentRun).rejects.toThrow("ENOENT");
    expect(enoentHarness.actions()).toEqual(["reserve", "launch", "confirm", "finish"]);
  });

  it.each([
    {
      platform: "win32" as const,
      toolName: "powershell" as const,
      expectedHeader: "PowerShell 7 · Linux container · /workspace · Linux Git",
    },
    {
      platform: "darwin" as const,
      toolName: "bash" as const,
      expectedHeader: "Bash · Linux container · /workspace · Linux Git",
    },
  ])(
    "sends shellTool without bounded shell for oversized $platform $toolName commands while preserving full command and bounded approval summary",
    async ({ platform, toolName, expectedHeader }) => {
      const longCommand = `${toolName === "powershell" ? "Write-Output" : "echo"} '${"x".repeat(17_000)}'`;
      const harness = await loadDesktopIsolatedShellHarness({ platform, toolName });
      const execution = harness.approveAndRun(`call-long-${platform}`, longCommand);
      const child = await harness.spawned;
      await harness.waitForTimer();

      // Both confirm detail and project operation summary carry the desktop header and stay within 4500 chars.
      const detail = harness.confirmDetails[0]?.detail ?? "";
      const projectSummary = harness.projectOperations[0]?.summary ?? "";
      expect(detail).toBe(projectSummary);
      expect(detail.startsWith(`${expectedHeader}\n`)).toBe(true);
      expect(detail).toContain("more characters not shown (sha256 ");
      expect(detail.length).toBeLessThanOrEqual(4500);

      // Renew once to verify shellTool on reserve, launch, confirm, and renew.
      const nextTimer = harness.until("timer");
      harness.timers.pending[0]!.trigger();
      await nextTimer;

      child.stdout.write(Buffer.from("long-ok\n"));
      const finishDone = harness.until("finished");
      child.emitExit(0, null);
      await finishDone;
      child.emitClose(0, null);

      const result = await execution;
      expect(result.structuredContent).toMatchObject({ exit_code: 0 });
      expect(harness.spawnRecords[0]!.args.at(-1)).toBe(longCommand);

      expect(harness.actions()).toEqual(["reserve", "launch", "confirm", "renew", "finish"]);
      for (const call of harness.resourceCalls.slice(0, 4)) {
        expect("shell" in call.request).toBe(false);
        expect(call.request.shellTool).toBe(toolName);
      }
      const finishReq = harness.resourceCalls[4]!.request;
      expect("shell" in finishReq).toBe(false);
      expect("shellTool" in finishReq).toBe(false);
    },
  );
});
