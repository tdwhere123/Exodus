import { writeFileStringAtomically } from "@exodus/shared/atomicWrite";
import * as HostProcess from "@exodus/shared/HostProcess";
import { waitForHttpReady } from "@exodus/shared/httpReadiness";
import { resolveNodeExecutable } from "@exodus/shared/nodeRuntime";
import type * as NetService from "@exodus/shared/Net";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { HttpClient } from "effect/http";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import type * as ProcessRunner from "../../../platform/process/processRunner.ts";
import {
  AGENT_DEVICE_VERSION,
  agentDeviceStateDir,
  type DeviceToolPaths,
  installedAgentDeviceEntry,
} from "../service/DeviceToolchain.ts";
import * as DeviceHost from "./DeviceHost.ts";
import { hubPlatformArguments } from "./localDeviceEnvironment.ts";

const HUB_READY_TIMEOUT_MS = 30_000;
const DAEMON_READY_TIMEOUT_MS = 30_000;
const DAEMON_POLL_MS = 100;

// Persist hub state so restarts without finalizers can clean up orphaned loopback listeners.
const HubStateFile = Schema.Struct({
  pid: Schema.Int,
  port: Schema.Int,
  entryPath: Schema.String,
});
const decodeHubStateFile = Schema.decodeUnknownEffect(Schema.fromJsonString(HubStateFile));
const encodeHubStateFile = Schema.encodeUnknownEffect(Schema.fromJsonString(HubStateFile));

export const AgentDeviceDaemonFile = Schema.Struct({
  httpPort: Schema.Int,
  token: Schema.String,
  pid: Schema.optional(Schema.Int),
  version: Schema.optional(Schema.String),
});
const decodeDaemonFile = Schema.decodeUnknownEffect(Schema.fromJsonString(AgentDeviceDaemonFile));

const decodeAgentDeviceFailure = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      error: Schema.Struct({
        details: Schema.Struct({
          reason: Schema.String,
          inspection: Schema.optional(Schema.Struct({ reason: Schema.String })),
        }),
      }),
    }),
  ),
);

export interface HubProcess {
  readonly nodePath: string;
  readonly child: ChildProcessSpawner.ChildProcessHandle;
  readonly scope: Scope.Closeable;
  readonly origin: string;
  readonly startedAtMillis: number;
  readonly emulatorExtraArgs: string | undefined;
  readonly emulatorStamp: string | undefined;
}

export interface RunningHost {
  readonly hub: HubProcess;
  readonly agentDevice: DeviceHost.AgentDeviceEndpoint | null;
  readonly helpers: DeviceHost.DeviceHostReady["helpers"];
}

export interface LocalDeviceProcessDeps {
  readonly hostId: DeviceHost.DeviceHost["Service"]["id"];
  readonly baseDir: string;
  readonly stateDir: string;
  readonly workingDirectory: string;
  readonly hostPlatform: NodeJS.Platform;
  readonly fs: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly net: NetService.NetService["Service"];
  readonly spawner: ChildProcessSpawner.ChildProcessSpawner["Service"];
  readonly runner: ProcessRunner.ProcessRunner["Service"];
  readonly httpClient: HttpClient.HttpClient;
  readonly currentHostEnvironment: Effect.Effect<NodeJS.ProcessEnv>;
  readonly emulatorStamp: Effect.Effect<string | undefined>;
}

interface ProcessPaths extends LocalDeviceProcessDeps {
  readonly resolvedStateDir: string;
  readonly hubStateFile: string;
  readonly daemonFile: string;
}

export const isProcessAlive = (pid: number) =>
  Effect.sync(() => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  });

export const stopHubProcess = (hub: HubProcess | undefined) =>
  hub ? Scope.close(hub.scope, Exit.void).pipe(Effect.ignore) : Effect.void;

const observeHubOutput = (hub: HubProcess) =>
  hub.child.all.pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.map((line) => line.trim()),
    Stream.filter((line) => line.length > 0),
    Stream.runForEach((line) =>
      Effect.logDebug("Device hub output", { pid: Number(hub.child.pid), output: line }),
    ),
    Effect.ignoreCause,
  );

const mapAgentDeviceStartErrorReason = (stdout: string) => {
  const failure = decodeAgentDeviceFailure(stdout);
  const details = Option.isSome(failure) ? failure.value.error.details : undefined;
  if (details?.reason === "daemon_registration_unproven") {
    return details.inspection?.reason === "non-directory"
      ? "daemon_lock_not_directory"
      : "daemon_registration_unproven";
  }
  if (details?.reason === "daemon_retirement_unconfirmed") {
    return "daemon_retirement_unconfirmed";
  }
  return "command_failed";
};

const toAgentDeviceEndpoint = (
  file: typeof AgentDeviceDaemonFile.Type,
  entryPath: string,
): DeviceHost.AgentDeviceEndpoint => ({
  baseUrl: `http://127.0.0.1:${file.httpPort}`,
  token: file.token,
  entryPath,
});

const readDaemonFileFrom = Effect.fn("LocalDeviceHost.readDaemonFile")(function* (
  deps: ProcessPaths,
) {
  const raw = yield* deps.fs.readFileString(deps.daemonFile);
  return yield* decodeDaemonFile(raw);
});

const waitForDaemonFile = Effect.fnUntraced(function* (deps: ProcessPaths, entryPath: string) {
  const deadline = (yield* Clock.currentTimeMillis) + DAEMON_READY_TIMEOUT_MS;
  while (true) {
    const file = yield* readDaemonFileFrom(deps).pipe(Effect.option);
    if (file._tag === "Some") return toAgentDeviceEndpoint(file.value, entryPath);
    if ((yield* Clock.currentTimeMillis) > deadline) {
      return yield* new DeviceHost.DeviceHostTimeoutError({
        hostId: deps.hostId,
        timeoutMs: DAEMON_READY_TIMEOUT_MS,
      });
    }
    yield* Effect.sleep(Duration.millis(DAEMON_POLL_MS));
  }
});

// Check PID and entry path before reaping; the PID may have been recycled.
// Shares the LocalDeviceHost startup/shutdown span.
const reapStaleHub = Effect.fnUntraced(
  function* (deps: ProcessPaths) {
    const previous = yield* deps.fs
      .readFileString(deps.hubStateFile)
      .pipe(Effect.flatMap(decodeHubStateFile), Effect.option);
    if (previous._tag === "None") return;
    if (yield* isProcessAlive(previous.value.pid)) {
      const commandLine = yield* deps.runner
        .run({
          command: "ps",
          args: ["-o", "command=", "-p", String(previous.value.pid)],
          timeout: Duration.seconds(5),
          timeoutBehavior: "timedOutResult",
        })
        .pipe(
          Effect.map((result) => result.stdout),
          Effect.orElseSucceed(() => ""),
        );
      if (commandLine.includes(previous.value.entryPath)) {
        yield* Effect.logWarning("Stopping a device hub left behind by a previous server", {
          pid: previous.value.pid,
          port: previous.value.port,
        });
        yield* Effect.sync(() => {
          try {
            process.kill(previous.value.pid, "SIGTERM");
          } catch {}
        });
      }
    }
    yield* deps.fs.remove(deps.hubStateFile, { force: true }).pipe(Effect.ignore);
  },
  (effect) => Effect.ignoreCause(effect),
);

const recordHub = (deps: ProcessPaths, hub: HubProcess, hubTool: DeviceToolPaths) =>
  encodeHubStateFile({
    pid: Number(hub.child.pid),
    port: Number(new URL(hub.origin).port),
    entryPath: hubTool.entryPath,
  }).pipe(
    Effect.flatMap((contents) =>
      writeFileStringAtomically({ filePath: deps.hubStateFile, contents }),
    ),
    Effect.provideService(FileSystem.FileSystem, deps.fs),
    Effect.provideService(Path.Path, deps.path),
    Effect.ignore,
  );

const spawnHubFor = Effect.fn("LocalDeviceHost.spawnHub")(function* (
  deps: ProcessPaths,
  hubTool: DeviceToolPaths,
  nodePath: string,
  env: NodeJS.ProcessEnv,
): Effect.fn.Return<HubProcess, DeviceHost.DeviceHostError> {
  yield* reapStaleHub(deps);
  const stamp = yield* deps.emulatorStamp;
  yield* deps.fs.makeDirectory(deps.resolvedStateDir, { recursive: true }).pipe(Effect.ignore);
  const port = yield* deps.net.reserveLoopbackPort("127.0.0.1").pipe(
    Effect.mapError(
      (cause) =>
        new DeviceHost.DeviceHostError({
          hostId: deps.hostId,
          step: "reserving a port for the device hub",
          cause,
        }),
    ),
  );
  const origin = `http://127.0.0.1:${port}`;
  const scope = yield* Scope.make("sequential");
  // The hub is not recorded yet; stop it on failure or interruption from spawn onward.
  return yield* Effect.gen(function* () {
    const child = yield* deps.spawner
      .spawn(
        ChildProcess.make(
          nodePath,
          [
            hubTool.entryPath,
            "--port",
            String(port),
            "--host",
            "127.0.0.1",
            "--hide-sidebar",
            "--hide-boot-device",
            ...hubPlatformArguments(deps.hostPlatform),
          ],
          {
            cwd: deps.workingDirectory,
            detached: false,
            shell: false,
            stdout: "pipe",
            stderr: "pipe",
            env,
          },
        ),
      )
      .pipe(
        Effect.provideService(Scope.Scope, scope),
        Effect.mapError(
          (cause) =>
            new DeviceHost.DeviceHostError({
              hostId: deps.hostId,
              step: "starting the device hub",
              cause,
            }),
        ),
      );
    const hub: HubProcess = {
      child,
      scope,
      origin,
      startedAtMillis: yield* Clock.currentTimeMillis,
      nodePath,
      emulatorExtraArgs: env.EXPO_DEVICE_HUB_EMULATOR_EXTRA_ARGS,
      emulatorStamp: stamp,
    };
    yield* Effect.forkIn(observeHubOutput(hub), scope);
    yield* waitForHttpReady({
      baseUrl: origin,
      path: "/readyz",
      timeoutMs: HUB_READY_TIMEOUT_MS,
      makeError: (info) =>
        new DeviceHost.DeviceHostError({
          hostId: deps.hostId,
          step: "waiting for the device hub to answer",
          cause: info.cause,
        }),
    }).pipe(Effect.provideService(HttpClient.HttpClient, deps.httpClient));
    yield* recordHub(deps, hub, hubTool);
    yield* Effect.logInfo("Device hub started", { pid: Number(child.pid), port });
    return hub;
  }).pipe(Effect.onError(() => Scope.close(scope, Exit.void).pipe(Effect.ignore)));
});

const probeExistingDaemon = Effect.fnUntraced(function* (deps: ProcessPaths, entryPath: string) {
  const existing = yield* readDaemonFileFrom(deps).pipe(Effect.option);
  if (existing._tag !== "Some") return null;
  const alive = yield* HttpClient.withScope(deps.httpClient)
    .get(`http://127.0.0.1:${existing.value.httpPort}/health`)
    .pipe(
      Effect.timeout(Duration.seconds(2)),
      Effect.flatMap((response) => response.arrayBuffer.pipe(Effect.as(response.status === 200))),
      Effect.scoped,
      Effect.orElseSucceed(() => false),
    );
  if (alive) return toAgentDeviceEndpoint(existing.value, entryPath);
  yield* deps.fs.remove(deps.daemonFile, { force: true }).pipe(Effect.ignore);
  return null;
});

const startAgentDeviceDaemonFor = Effect.fn("LocalDeviceHost.startAgentDeviceDaemon")(function* (
  deps: ProcessPaths,
  agentTool: Pick<DeviceToolPaths, "entryPath">,
  nodePath: string,
): Effect.fn.Return<
  DeviceHost.AgentDeviceEndpoint,
  DeviceHost.DeviceHostError | DeviceHost.DeviceHostTimeoutError | DeviceHost.AgentDeviceStartError
> {
  yield* deps.fs.makeDirectory(deps.resolvedStateDir, { recursive: true }).pipe(Effect.ignore);
  const live = yield* probeExistingDaemon(deps, agentTool.entryPath);
  if (live) return live;
  const daemonEnvironment: NodeJS.ProcessEnv = {
    ...(yield* deps.currentHostEnvironment),
    AGENT_DEVICE_STATE_DIR: deps.resolvedStateDir,
    AGENT_DEVICE_DAEMON_SERVER_MODE: "http",
    // Disable the five-minute idle timeout; the server owns shutdown.
    AGENT_DEVICE_DAEMON_IDLE_TIMEOUT_MS: "0",
    AGENT_DEVICE_NO_UPDATE_NOTIFIER: "1",
    FORCE_COLOR: "0",
    NO_COLOR: "1",
  };
  // No `daemon start` exists; `devices` is the cheapest command that starts and awaits it.
  const runResult = yield* deps.runner
    .run({
      command: nodePath,
      args: [agentTool.entryPath, "devices", "--json"],
      env: daemonEnvironment,
      timeout: Duration.millis(DAEMON_READY_TIMEOUT_MS),
      timeoutBehavior: "timedOutResult",
    })
    .pipe(Effect.result);
  // Discovery may fail after startup; accept a published endpoint or preserve the CLI failure.
  const started = yield* readDaemonFileFrom(deps).pipe(Effect.option);
  if (started._tag === "Some") return toAgentDeviceEndpoint(started.value, agentTool.entryPath);
  if (runResult._tag === "Failure") {
    return yield* new DeviceHost.DeviceHostError({
      hostId: deps.hostId,
      step: "starting agent tools",
      cause: runResult.failure,
    });
  }
  const result = runResult.success;
  if (result.timedOut) {
    return yield* new DeviceHost.DeviceHostTimeoutError({
      hostId: deps.hostId,
      timeoutMs: DAEMON_READY_TIMEOUT_MS,
    });
  }
  if (result.code !== 0) {
    return yield* new DeviceHost.AgentDeviceStartError({
      hostId: deps.hostId,
      stateDir: deps.resolvedStateDir,
      exitCode: result.code === null ? null : Number(result.code),
      reason: mapAgentDeviceStartErrorReason(result.stdout),
      cause: result,
    });
  }
  return yield* waitForDaemonFile(deps, agentTool.entryPath);
});

// The daemon may predate this process (an earlier server was killed, possibly on an
// older pin), so stop it with the CLI of its recorded version when that is installed.
// Shares the LocalDeviceHost cleanup span.
const stopAgentDeviceDaemonFor = Effect.fnUntraced(function* (deps: ProcessPaths) {
  yield* Effect.gen(function* () {
    if (!(yield* deps.fs.exists(deps.daemonFile))) return;
    const recorded = yield* readDaemonFileFrom(deps).pipe(Effect.option);
    if (
      Option.isSome(recorded) &&
      recorded.value.pid &&
      !(yield* isProcessAlive(recorded.value.pid))
    ) {
      return yield* deps.fs.remove(deps.daemonFile, { force: true });
    }
    const entryPath = yield* installedAgentDeviceEntry(deps.baseDir, [
      ...(Option.isSome(recorded) && recorded.value.version ? [recorded.value.version] : []),
      AGENT_DEVICE_VERSION,
    ]);
    if (!entryPath) return;
    const hostEnvironment = yield* deps.currentHostEnvironment;
    const nodePath = yield* resolveNodeExecutable("Local device support", hostEnvironment).pipe(
      Effect.provideService(HostProcess.Platform, deps.hostPlatform),
    );
    yield* deps.runner.run({
      command: nodePath,
      args: [entryPath, "daemon", "stop", "--state-dir", deps.resolvedStateDir],
      env: { ...hostEnvironment, AGENT_DEVICE_NO_UPDATE_NOTIFIER: "1" },
      timeout: Duration.seconds(10),
      timeoutBehavior: "timedOutResult",
    });
  }).pipe(
    Effect.provideService(FileSystem.FileSystem, deps.fs),
    Effect.provideService(Path.Path, deps.path),
    Effect.ignore,
  );
});

export const makeLocalDeviceProcesses = (deps: LocalDeviceProcessDeps) => {
  const resolvedStateDir = agentDeviceStateDir(deps.path, deps.stateDir);
  const paths: ProcessPaths = {
    ...deps,
    resolvedStateDir,
    hubStateFile: deps.path.join(resolvedStateDir, "hub.json"),
    daemonFile: deps.path.join(resolvedStateDir, "daemon.json"),
  };
  return {
    hubStatePath: () => paths.hubStateFile,
    readDaemonFile: () => readDaemonFileFrom(paths),
    spawnHub: (hubTool: DeviceToolPaths, nodePath: string, env: NodeJS.ProcessEnv) =>
      spawnHubFor(paths, hubTool, nodePath, env),
    startAgentDeviceDaemon: (agentTool: Pick<DeviceToolPaths, "entryPath">, nodePath: string) =>
      startAgentDeviceDaemonFor(paths, agentTool, nodePath),
    stopAgentDeviceDaemon: stopAgentDeviceDaemonFor(paths),
  };
};
