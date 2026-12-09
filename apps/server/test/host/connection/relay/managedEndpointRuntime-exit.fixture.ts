// Isolated process for ManagedEndpointRuntime SIGINT/SIGTERM and IPC-stop drain.
// @effect-diagnostics nodeBuiltinImport:off -- Fixture talks to the parent over Node IPC.
import * as NodeFS from "node:fs";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as RelayClient from "@exodus/shared/relayClient";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as Sink from "effect/Sink";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { HttpClient } from "effect/http";

import * as ServerSecretStore from "../../../../src/access/secrets/ServerSecretStore.ts";
import * as ServerConfig from "../../../../src/platform/config/ServerConfig.ts";
import * as ManagedEndpointRuntime from "../../../../src/host/connection/relay/ManagedEndpointRuntime.ts";
import * as RelayClientLedger from "../../../../src/host/connection/relay/RelayClientLedger.ts";

const mode = process.argv[2] ?? "drain";
if (!process.send) throw new Error("Expected IPC from the isolated-process parent.");

const send = (message: unknown) => {
  process.send?.(message);
};

const spawned: Array<number> = [];
const killed: Array<number> = [];
let completeExit: (() => void) | undefined;
const useRealChild = mode === "real-group-exit";

const layerRelayClientAvailable = Layer.succeed(
  RelayClient.RelayClient,
  RelayClient.RelayClient.of({
    resolve: Effect.succeed({
      status: "available",
      executablePath: "cloudflared",
      source: "path",
      version: RelayClient.CLOUDFLARED_VERSION,
    }),
    install: Effect.die("unused"),
    installWithProgress: () => Effect.die("unused"),
    pruneManagedVersions: Effect.void,
  }),
);

const fakeSpawner = ChildProcessSpawner.make(() =>
  Effect.gen(function* () {
    const pid = 400 + spawned.length;
    spawned.push(pid);
    send({ type: "spawn", pid, count: spawned.length });
    const firstExit = yield* Deferred.make<ChildProcessSpawner.ExitCode>();
    completeExit = () => {
      Deferred.doneUnsafe(firstExit, Exit.succeed(ChildProcessSpawner.ExitCode(0)));
    };
    const handle = ChildProcessSpawner.makeHandle({
      pid: ChildProcessSpawner.ProcessId(pid),
      exitCode: Deferred.await(firstExit),
      isRunning: Effect.sync(() => killed.includes(pid) === false),
      kill: () =>
        Effect.sync(() => {
          killed.push(pid);
          send({ type: "kill", pid, count: killed.length });
          completeExit?.();
        }),
      unref: Effect.succeed(Effect.void),
      stdin: Sink.drain,
      stdout: Stream.empty,
      stderr: Stream.empty,
      all: Stream.empty,
      getInputFd: () => Sink.drain,
      getOutputFd: () => Stream.empty,
    });
    yield* Effect.addFinalizer(() => handle.kill().pipe(Effect.ignore));
    return handle;
  }),
);

const layerRealSpawner = Layer.effect(
  ChildProcessSpawner.ChildProcessSpawner,
  Effect.gen(function* () {
    const live = yield* ChildProcessSpawner.ChildProcessSpawner;
    return ChildProcessSpawner.make(() =>
      live
        .spawn(
          ChildProcess.make(process.execPath, ["-e", "setInterval(() => {}, 1 << 30)"], {
            detached: false,
            shell: false,
            stdin: "ignore",
            stdout: "ignore",
            stderr: "ignore",
          }),
        )
        .pipe(
          Effect.tap((handle) =>
            Effect.sync(() => {
              const pid = Number(handle.pid);
              spawned.push(pid);
              send({ type: "spawn", pid, count: spawned.length });
            }),
          ),
        ),
    );
  }),
).pipe(Layer.provide(NodeServices.layer));

const pgidOf = (pid: number) => {
  try {
    const stat = NodeFS.readFileSync(`/proc/${pid}/stat`, "utf8");
    const afterComm = stat.slice(stat.lastIndexOf(")") + 2);
    const pgid = Number(afterComm.split(" ")[2]);
    return Number.isFinite(pgid) ? pgid : undefined;
  } catch {
    return undefined;
  }
};

const runtimeLayer = ManagedEndpointRuntime.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      useRealChild
        ? layerRealSpawner
        : Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, fakeSpawner),
      Layer.succeed(
        HttpClient.HttpClient,
        HttpClient.make(() => Effect.die("unused")),
      ),
      layerRelayClientAvailable,
      Layer.mock(ServerSecretStore.ServerSecretStore)({
        get: () => Effect.succeedNone,
        set: () => Effect.void,
      }),
      RelayClientLedger.layerTest,
      ServerConfig.layerTest(process.cwd(), { prefix: "t3-managed-endpoint-isolated-" }),
    ).pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  ),
);

const listenerCount = (signal: NodeJS.Signals) => process.listeners(signal).length;

const completeConnectorIfGroupExit = () => {
  if (mode === "group-exit" || mode === "duplicate") completeExit?.();
};

if (!useRealChild) {
  process.on("SIGINT", completeConnectorIfGroupExit);
  process.on("SIGTERM", completeConnectorIfGroupExit);
}

NodeRuntime.runMain(
  Effect.gen(function* () {
    const runtime = yield* ManagedEndpointRuntime.CloudManagedEndpointRuntime;
    const started = yield* runtime.applyConfig({
      providerKind: "cloudflare_tunnel",
      connectorToken: "token",
      tunnelId: "tunnel-isolated",
    });
    const childPid = spawned.at(-1);
    const parentPgid = pgidOf(process.pid);
    const childPgid = childPid === undefined ? undefined : pgidOf(childPid);
    if (
      useRealChild &&
      (parentPgid === undefined || childPgid === undefined || childPid === undefined)
    ) {
      throw new Error("real-group-exit could not read parent/connector process group ids");
    }
    send({
      type: "ready",
      mode,
      status: started.status,
      spawned: spawned.length,
      sigintListeners: listenerCount("SIGINT"),
      sigtermListeners: listenerCount("SIGTERM"),
      parentPid: process.pid,
      childPid,
      parentPgid,
      childPgid,
    });
    if (mode === "ipc-stop") {
      yield* Effect.callback<void>((resume) => {
        const onMessage = (message: unknown) => {
          if (message === "stop") {
            process.off("message", onMessage);
            resume(Effect.interrupt);
          }
        };
        process.on("message", onMessage);
        return Effect.sync(() => process.off("message", onMessage));
      });
    }
    return yield* Effect.never;
  }).pipe(
    Effect.provide(runtimeLayer),
    Effect.provideService(HostProcess.Environment, {}),
    Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} }))),
    Effect.ensuring(
      Effect.sync(() => {
        send({
          type: "final",
          spawned: spawned.length,
          killed: killed.length,
          sigintListeners: listenerCount("SIGINT"),
          sigtermListeners: listenerCount("SIGTERM"),
        });
      }),
    ),
  ),
);
