import { pruneLocalDeviceTools } from "../service/deviceToolMaintenance.ts";
import {
  deviceToolInstallMessage,
  LOCAL_DEVICE_HOST_ID,
  LOCAL_DEVICE_HOST_LABEL,
  type DeviceHostSummary,
  type DevicePlatform,
  type DevicePlatformAvailability,
} from "@exodus/contracts/workspace";
// The hub runs at origin root; T3 strips its prefix and the Device panel derives stream URLs from it.
import * as HostProcess from "@exodus/shared/HostProcess";
import {
  resolveNodeExecutable,
  type NodeRuntimeUnavailableError,
} from "@exodus/shared/nodeRuntime";
import * as NetService from "@exodus/shared/Net";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";
import { HttpClient } from "effect/http";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ServerConfig from "../../../platform/config/ServerConfig.ts";
import * as ProcessRunner from "../../../platform/process/processRunner.ts";
import { releaseAgentDeviceSession } from "../control/AgentDeviceTarget.ts";
import { makeDeviceHubOperations } from "../service/DeviceHubOperations.ts";
import {
  type DeviceToolPaths,
  ensureAgentDevice,
  ensureDeviceHub,
  isAgentDeviceInstalled,
  isDeviceHubInstalled,
  deviceToolVersions,
  DEVICE_HUB_VERSION,
} from "../service/DeviceToolchain.ts";
import * as DeviceHost from "./DeviceHost.ts";
import {
  androidSdk,
  deviceHostEnvironment,
  emulatorBinaryName,
  hubEnvironment,
  platformReason,
  type AndroidSdkInfo,
} from "./localDeviceEnvironment.ts";
import {
  AgentDeviceDaemonFile,
  isProcessAlive,
  makeLocalDeviceProcesses,
  stopHubProcess,
  type HubProcess,
  type RunningHost,
} from "./localDeviceProcesses.ts";

const HUB_RESTART_STABLE_UPTIME_MS = 60_000;
const HUB_RESTART_MAX_DELAY_MS = 30_000;

const hubHelperPaths = (path: Path.Path, hubTool: DeviceToolPaths) => {
  const serveSimDist = path.join(
    hubTool.installDir,
    "node_modules",
    "expo-device-hub",
    "vendor",
    "serve-sim",
    "dist",
  );
  return {
    serveSimAxSettings: path.join(serveSimDist, "simax", "serve-sim-ax-settings"),
    serveSimCli: path.join(serveSimDist, "serve-sim.js"),
  };
};

interface HostLifecycleContext {
  readonly hostId: DeviceHost.DeviceHost["Service"]["id"];
  readonly baseDir: string;
  readonly workingDirectory: string;
  readonly hostPlatform: NodeJS.Platform;
  readonly fs: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly runner: ProcessRunner.ProcessRunner["Service"];
  readonly httpClient: HttpClient.HttpClient;
  readonly environment: NodeJS.ProcessEnv;
  readonly startLock: Semaphore.Semaphore;
  readonly runningRef: Ref.Ref<RunningHost | null>;
  readonly restartDelayRef: Ref.Ref<number>;
  readonly currentSdk: Effect.Effect<AndroidSdkInfo>;
  readonly currentHubEnvironment: Effect.Effect<NodeJS.ProcessEnv>;
  readonly localNode: Effect.Effect<string, NodeRuntimeUnavailableError>;
  readonly emulatorStamp: Effect.Effect<string | undefined>;
  readonly processes: ReturnType<typeof makeLocalDeviceProcesses>;
}

const makePlatformAvailability = (ctx: HostLifecycleContext) =>
  Effect.fn("LocalDeviceHost.platformAvailability")(function* (
    platform: DevicePlatform,
  ): Effect.fn.Return<DevicePlatformAvailability> {
    const reason = yield* platformReason(platform).pipe(
      Effect.provideService(FileSystem.FileSystem, ctx.fs),
      Effect.provideService(Path.Path, ctx.path),
      Effect.provideService(HostProcess.Environment, ctx.environment),
      Effect.provideService(HostProcess.Platform, ctx.hostPlatform),
    );
    return reason === null ? { platform, available: true } : { platform, available: false, reason };
  });

// Shares the enclosing LocalDeviceHost span while computing the host summary.
const makeSummary = Effect.fnUntraced(function* (
  ctx: HostLifecycleContext,
  platformAvailability: (platform: DevicePlatform) => Effect.Effect<DevicePlatformAvailability>,
): Effect.fn.Return<DeviceHostSummary> {
  const [platforms, hubInstalled, agentDeviceInstalled] = yield* Effect.all([
    Effect.all([platformAvailability("ios"), platformAvailability("android")]),
    isDeviceHubInstalled(ctx.baseDir).pipe(
      Effect.provideService(FileSystem.FileSystem, ctx.fs),
      Effect.provideService(Path.Path, ctx.path),
    ),
    isAgentDeviceInstalled(ctx.baseDir).pipe(
      Effect.provideService(FileSystem.FileSystem, ctx.fs),
      Effect.provideService(Path.Path, ctx.path),
    ),
  ]);
  const running = yield* Ref.get(ctx.runningRef);
  const daemon = running?.agentDevice
    ? yield* ctx.processes.readDaemonFile().pipe(Effect.option)
    : Option.none();
  const hubAlive = running
    ? yield* running.hub.child.isRunning.pipe(Effect.orElseSucceed(() => false))
    : false;
  const agentAlive =
    Option.isSome(daemon) && daemon.value.pid ? yield* isProcessAlive(daemon.value.pid) : false;
  const tools = yield* deviceToolVersions(ctx.baseDir, {
    ...(hubAlive ? { hub: DEVICE_HUB_VERSION } : {}),
    ...(agentAlive && Option.isSome(daemon) && daemon.value.version
      ? { agent: daemon.value.version }
      : {}),
  }).pipe(
    Effect.provideService(FileSystem.FileSystem, ctx.fs),
    Effect.provideService(Path.Path, ctx.path),
  );
  return {
    tools,
    id: ctx.hostId,
    kind: "local",
    label: LOCAL_DEVICE_HOST_LABEL,
    platforms,
    hubInstalled,
    agentDeviceInstalled,
  };
});

const makeCommandRunner =
  (ctx: HostLifecycleContext): DeviceHost.DeviceHostReady["run"] =>
  (command, args, options) =>
    ctx.currentSdk.pipe(
      Effect.flatMap((sdk) =>
        ctx.runner.run({
          command:
            command === "emulator" && sdk.root
              ? ctx.path.join(sdk.root, "emulator", emulatorBinaryName(ctx.hostPlatform))
              : command,
          args,
          cwd: ctx.workingDirectory,
          env: deviceHostEnvironment(ctx.environment, sdk.root, ctx.hostPlatform, ctx.path),
          timeout: Duration.millis(options?.timeoutMs ?? 20_000),
          timeoutBehavior: "timedOutResult",
          ...(options?.stdin === undefined ? {} : { stdin: options.stdin }),
          ...(options?.maxOutputBytes === undefined
            ? {}
            : { maxOutputBytes: options.maxOutputBytes }),
        }),
      ),
      Effect.map((result) => ({
        stdout: result.stdout,
        stderr: result.stderr,
        code: result.timedOut ? 124 : Number(result.code ?? 127),
      })),
      Effect.catch((cause) => Effect.succeed({ stdout: "", stderr: String(cause), code: 127 })),
    );

const makeHubSupervisor = (ctx: HostLifecycleContext) => {
  // Waits for the hub's lifetime and re-forks on restart; a span would nest across restarts.
  const superviseHub: (hub: HubProcess, hubTool: DeviceToolPaths) => Effect.Effect<void> =
    Effect.fnUntraced(
      function* (hub: HubProcess, hubTool: DeviceToolPaths) {
        yield* Effect.result(hub.child.exitCode);
        const running = yield* Ref.get(ctx.runningRef);
        if (running?.hub.child.pid !== hub.child.pid) return;
        const uptime = (yield* Clock.currentTimeMillis) - hub.startedAtMillis;
        const delay = yield* Ref.modify(ctx.restartDelayRef, (current) => {
          if (uptime >= HUB_RESTART_STABLE_UPTIME_MS) return [0, 0];
          const next = current === 0 ? 1_000 : Math.min(current * 2, HUB_RESTART_MAX_DELAY_MS);
          return [current, next];
        });
        yield* Effect.logWarning("Device hub exited; restarting", {
          pid: Number(hub.child.pid),
          delayMs: delay,
        });
        yield* Effect.sleep(Duration.millis(delay));
        yield* ctx.startLock.withPermits(1)(
          Effect.gen(function* () {
            const current = yield* Ref.get(ctx.runningRef);
            if (current?.hub.child.pid !== hub.child.pid) return;
            const replacement = yield* ctx.processes.spawnHub(
              hubTool,
              hub.nodePath,
              yield* ctx.currentHubEnvironment,
            );
            yield* Ref.set(ctx.runningRef, { ...current, hub: replacement });
            yield* Effect.forkDetach(superviseHub(replacement, hubTool));
          }),
        );
      },
      Effect.catchCause((cause) => Effect.logWarning("Device hub supervisor failed", { cause })),
    );
  return superviseHub;
};

const makeEnsureHubReady = (
  ctx: HostLifecycleContext,
  summary: Effect.Effect<DeviceHostSummary>,
  superviseHub: (hub: HubProcess, hubTool: DeviceToolPaths) => Effect.Effect<void>,
) =>
  Effect.fn("LocalDeviceHost.ensureHubReady")(function* (
    onPhase: (phase: "installing" | "starting", detail?: string) => Effect.Effect<void>,
  ): Effect.fn.Return<RunningHost, DeviceHost.DeviceHostError | NodeRuntimeUnavailableError> {
    const running = yield* Ref.get(ctx.runningRef);
    let env: NodeJS.ProcessEnv | undefined;
    // A dead hub's record stays until a replacement is published: the agent
    // daemon outlives the hub, and close needs its endpoint if the restart fails.
    if (running) {
      const alive = yield* running.hub.child.isRunning.pipe(Effect.orElseSucceed(() => false));
      if (alive) {
        const stamp = yield* ctx.emulatorStamp;
        if (stamp === running.hub.emulatorStamp) return running;
        // An updated emulator can change the camera overrides; replace the hub only if they did.
        env = yield* ctx.currentHubEnvironment;
        if (env.EXPO_DEVICE_HUB_EMULATOR_EXTRA_ARGS === running.hub.emulatorExtraArgs) {
          const next = { ...running, hub: { ...running.hub, emulatorStamp: stamp } };
          yield* Ref.set(ctx.runningRef, next);
          return next;
        }
        yield* stopHubProcess(running.hub);
      }
    }
    const nodePath = yield* ctx.localNode;
    const installed = yield* isDeviceHubInstalled(ctx.baseDir).pipe(
      Effect.provideService(FileSystem.FileSystem, ctx.fs),
      Effect.provideService(Path.Path, ctx.path),
    );
    if (!installed) {
      const inventory = yield* summary;
      yield* onPhase("installing", deviceToolInstallMessage("device hub", inventory.tools?.hub));
    }
    const hubTool = yield* ensureDeviceHub(ctx.baseDir).pipe(
      Effect.provideService(FileSystem.FileSystem, ctx.fs),
      Effect.provideService(Path.Path, ctx.path),
      Effect.provideService(ProcessRunner.ProcessRunner, ctx.runner),
      Effect.mapError(
        (cause) =>
          new DeviceHost.DeviceHostError({
            hostId: ctx.hostId,
            step: "installing device support",
            cause,
          }),
      ),
    );
    yield* onPhase("starting");
    const hub = yield* ctx.processes.spawnHub(
      hubTool,
      nodePath,
      env ?? (yield* ctx.currentHubEnvironment),
    );
    const next = yield* Effect.gen(function* () {
      yield* pruneLocalDeviceTools(ctx.baseDir, nodePath, "hub").pipe(
        Effect.provideService(Path.Path, ctx.path),
        Effect.provideService(ProcessRunner.ProcessRunner, ctx.runner),
        Effect.ignore,
      );
      const candidate = hubHelperPaths(ctx.path, hubTool);
      const [axExists, cliExists] = yield* Effect.all([
        ctx.fs.exists(candidate.serveSimAxSettings).pipe(Effect.orElseSucceed(() => false)),
        ctx.fs.exists(candidate.serveSimCli).pipe(Effect.orElseSucceed(() => false)),
      ]);
      const updated: RunningHost = {
        hub,
        agentDevice: running?.agentDevice ?? null,
        helpers: {
          serveSimAxSettings: axExists ? candidate.serveSimAxSettings : null,
          serveSimCli: cliExists ? candidate.serveSimCli : null,
        },
      };
      yield* Ref.set(ctx.runningRef, updated);
      return updated;
    }).pipe(Effect.onError(() => stopHubProcess(hub)));
    yield* Ref.set(ctx.restartDelayRef, 0);
    yield* Effect.forkDetach(superviseHub(hub, hubTool));
    return next;
  });

const makeEnsureAgentReady =
  (
    ctx: HostLifecycleContext,
    summary: Effect.Effect<DeviceHostSummary>,
    ensureHubReady: ReturnType<typeof makeEnsureHubReady>,
    toReady: (running: RunningHost) => DeviceHost.DeviceHostReady,
  ): DeviceHost.DeviceHost["Service"]["ensureAgentReady"] =>
  (onPhase) =>
    ctx.startLock.withPermits(1)(
      Effect.gen(function* (): Generator<
        Effect.Effect<
          unknown,
          | DeviceHost.DeviceHostError
          | DeviceHost.DeviceHostTimeoutError
          | DeviceHost.AgentDeviceStartError
          | NodeRuntimeUnavailableError
        >,
        DeviceHost.DeviceHostAgentReady
      > {
        const running = yield* ensureHubReady(onPhase);
        if (running.agentDevice) {
          const agentDevice = yield* ctx.processes.startAgentDeviceDaemon(
            running.agentDevice,
            running.hub.nodePath,
          );
          yield* Ref.set(ctx.runningRef, { ...running, agentDevice });
          return { ...toReady(running), agentDevice };
        }
        const installed = yield* isAgentDeviceInstalled(ctx.baseDir).pipe(
          Effect.provideService(FileSystem.FileSystem, ctx.fs),
          Effect.provideService(Path.Path, ctx.path),
        );
        if (!installed) {
          const inventory = yield* summary;
          yield* onPhase(
            "installing",
            deviceToolInstallMessage("agent tools", inventory.tools?.agent),
          );
        }
        const agentTool = yield* ensureAgentDevice(ctx.baseDir).pipe(
          Effect.provideService(FileSystem.FileSystem, ctx.fs),
          Effect.provideService(Path.Path, ctx.path),
          Effect.provideService(ProcessRunner.ProcessRunner, ctx.runner),
          Effect.mapError(
            (cause) =>
              new DeviceHost.DeviceHostError({
                hostId: ctx.hostId,
                step: "installing agent tools",
                cause,
              }),
          ),
        );
        yield* onPhase("starting");
        const agentDevice = yield* ctx.processes.startAgentDeviceDaemon(
          agentTool,
          running.hub.nodePath,
        );
        yield* pruneLocalDeviceTools(ctx.baseDir, running.hub.nodePath, "agent").pipe(
          Effect.provideService(Path.Path, ctx.path),
          Effect.provideService(ProcessRunner.ProcessRunner, ctx.runner),
          Effect.ignore,
        );
        const next = { ...running, agentDevice };
        yield* Ref.set(ctx.runningRef, next);
        return { ...toReady(next), agentDevice };
      }),
    );

const makeReadyHost =
  (
    ctx: HostLifecycleContext,
    platformAvailability: (platform: DevicePlatform) => Effect.Effect<DevicePlatformAvailability>,
    run: DeviceHost.DeviceHostReady["run"],
  ) =>
  (running: RunningHost): DeviceHost.DeviceHostReady => ({
    hub: { origin: running.hub.origin } satisfies DeviceHost.DeviceHubEndpoint,
    devices: makeDeviceHubOperations({
      hostId: ctx.hostId,
      origin: running.hub.origin,
      http: ctx.httpClient,
      run,
      platformAvailable: (platform) =>
        platformAvailability(platform).pipe(Effect.map((availability) => availability.available)),
    }),
    nodePath: running.hub.nodePath,
    run,
    helpers: running.helpers,
    ...(running.agentDevice
      ? { releaseAgentSession: releaseAgentDeviceSession(ctx.httpClient, running.agentDevice) }
      : {}),
  });

// Lightweight stat helper invoked within the LocalDeviceHost readiness span.
const createEmulatorStamp = Effect.fnUntraced(function* (
  currentSdk: Effect.Effect<AndroidSdkInfo>,
  fs: FileSystem.FileSystem,
  path: Path.Path,
  hostPlatform: NodeJS.Platform,
) {
  const sdk = yield* currentSdk;
  if (!sdk.root) return undefined;
  const binary = path.join(sdk.root, "emulator", emulatorBinaryName(hostPlatform));
  const info = yield* fs.stat(binary).pipe(Effect.option);
  if (Option.isNone(info)) return undefined;
  return `${Option.getOrUndefined(info.value.mtime)?.getTime()}:${info.value.size}`;
});

const buildLocalDeviceHost = (ctx: HostLifecycleContext): DeviceHost.DeviceHost["Service"] => {
  const platformAvailability = makePlatformAvailability(ctx);
  const summary = makeSummary(ctx, platformAvailability);
  const run = makeCommandRunner(ctx);
  const toReady = makeReadyHost(ctx, platformAvailability, run);
  const ensureHubReady = makeEnsureHubReady(ctx, summary, makeHubSupervisor(ctx));
  const stopAgent: DeviceHost.DeviceHost["Service"]["stopAgent"] = ctx.startLock.withPermits(1)(
    Effect.gen(function* () {
      yield* ctx.processes.stopAgentDeviceDaemon;
      yield* Ref.update(ctx.runningRef, (running) =>
        running ? { ...running, agentDevice: null } : running,
      );
    }),
  );
  const stop: DeviceHost.DeviceHost["Service"]["stop"] = ctx.startLock.withPermits(1)(
    Effect.gen(function* () {
      const running = yield* Ref.getAndSet(ctx.runningRef, null);
      // Hub cleanup waits for its exit unbounded; it must not strand the detached agent daemon.
      yield* Effect.all(
        [
          stopHubProcess(running?.hub).pipe(
            Effect.andThen(
              ctx.fs.remove(ctx.processes.hubStatePath(), { force: true }).pipe(Effect.ignore),
            ),
          ),
          ctx.processes.stopAgentDeviceDaemon,
        ],
        { concurrency: "unbounded", discard: true },
      );
    }),
  );
  return {
    id: ctx.hostId,
    label: LOCAL_DEVICE_HOST_LABEL,
    developmentTools: ctx.localNode.pipe(Effect.map((nodePath) => ({ nodePath, run }))),
    summary,
    platformAvailability,
    ensureReady: (onPhase) =>
      ctx.startLock.withPermits(1)(ensureHubReady(onPhase).pipe(Effect.map(toReady))),
    ensureAgentReady: makeEnsureAgentReady(ctx, summary, ensureHubReady, toReady),
    current: Ref.get(ctx.runningRef).pipe(
      Effect.map((running) => (running ? toReady(running) : null)),
    ),
    stopAgent,
    stop,
  };
};

export const make = Effect.fn("LocalDeviceHost.make")(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const config = yield* ServerConfig.ServerConfig;
  const path = yield* Path.Path;
  const fs = yield* FileSystem.FileSystem;
  const net = yield* NetService.NetService;
  const runner = yield* ProcessRunner.ProcessRunner;
  const httpClient = yield* HttpClient.HttpClient;
  const environment = yield* HostProcess.Environment;
  const workingDirectory = yield* HostProcess.WorkingDirectory;
  const hostPlatform = yield* HostProcess.Platform;
  const hostId = LOCAL_DEVICE_HOST_ID;
  // Resolved per use: the desktop shell snapshot can select another SDK after the host exists.
  const currentSdk = androidSdk.pipe(
    Effect.provideService(FileSystem.FileSystem, fs),
    Effect.provideService(Path.Path, path),
    Effect.provideService(HostProcess.Environment, environment),
    Effect.provideService(HostProcess.Platform, hostPlatform),
  );
  const currentHostEnvironment = currentSdk.pipe(
    Effect.map((sdk) => deviceHostEnvironment(environment, sdk.root, hostPlatform, path)),
  );
  const currentHubEnvironment = currentHostEnvironment.pipe(
    Effect.flatMap((env) =>
      hubEnvironment(env).pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
        Effect.provideService(ProcessRunner.ProcessRunner, runner),
        Effect.provideService(HostProcess.Platform, hostPlatform),
      ),
    ),
  );
  const localNode = currentHostEnvironment.pipe(
    Effect.flatMap((env) => resolveNodeExecutable("Local device support", env)),
    Effect.provideService(HostProcess.Platform, hostPlatform),
    Effect.provideService(FileSystem.FileSystem, fs),
    Effect.provideService(Path.Path, path),
  );
  // The camera probe spawns the emulator; re-run it for a live hub only after the binary changes.
  const emulatorStamp = createEmulatorStamp(currentSdk, fs, path, hostPlatform);
  const processes = makeLocalDeviceProcesses({
    hostId,
    baseDir: config.baseDir,
    stateDir: config.stateDir,
    workingDirectory,
    hostPlatform,
    fs,
    path,
    net,
    spawner,
    runner,
    httpClient,
    currentHostEnvironment,
    emulatorStamp,
  });
  const host = buildLocalDeviceHost({
    hostId,
    baseDir: config.baseDir,
    workingDirectory,
    hostPlatform,
    fs,
    path,
    runner,
    httpClient,
    environment,
    startLock: yield* Semaphore.make(1),
    runningRef: yield* Ref.make<RunningHost | null>(null),
    restartDelayRef: yield* Ref.make(0),
    currentSdk,
    currentHubEnvironment,
    localNode,
    emulatorStamp,
    processes,
  });
  yield* Effect.addFinalizer(() => host.stop);
  return host;
});

export const layer = Layer.effect(DeviceHost.DeviceHost, make());

export const __testing = {
  AgentDeviceDaemonFile,
  androidSdk,
  platformReason,
  deviceHostEnvironment,
  hubEnvironment,
};
