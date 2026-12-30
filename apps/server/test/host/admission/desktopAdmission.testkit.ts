import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as HostProcess from "@exodus/shared/HostProcess";
import { assert } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { isolatedCliEnvironment } from "../../../src/host/admission/managedLaunch.ts";
import {
  layer,
  OperationWorkspaceReservation,
  PhysicalResourceAdmission,
} from "../../../src/host/admission/resourceAdmission.ts";
import * as ServerConfig from "../../../src/platform/config/ServerConfig.ts";
import {
  DesktopEngine,
  desktopEngine,
} from "../../../src/platform/process/scope/desktopOperationScope.ts";
import {
  operationWorkspaceReservation,
  withCheckpointRestoreReservation,
} from "../../../src/workspace/files/leases/workspaceLease.ts";
import * as GitVcsDriver from "../../../src/workspace/source-control/git/driver/GitVcsDriver.ts";
import * as VcsProcess from "../../../src/workspace/source-control/git/driver/VcsProcess.ts";
import { layerAvailableHost } from "./resourceAdmission.testkit.ts";

export const DESKTOP_TEST_MEMORY_BYTES = 1024 ** 3;
export const TEMP_GIT_IDENTITY_ARGS = [
  "-c",
  "user.name=Exodus Test",
  "-c",
  "user.email=test@example.invalid",
] as const;

const hostPlatform = HostProcess.Platform.defaultValue();
// Linux CI exercises the desktop container path via an explicit local Docker engine.
export const desktopPlatform: NodeJS.Platform = hostPlatform === "linux" ? "darwin" : hostPlatform;

export type DesktopEngineConfig = NonNullable<Effect.Success<typeof desktopEngine>> & {
  readonly args?: readonly string[];
};

export interface DesktopFixture {
  readonly engine: DesktopEngineConfig;
  readonly home: string;
  readonly probeConfigDir: string;
  readonly env: NodeJS.ProcessEnv;
}

export const prepareDesktopFixture = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const engine: DesktopEngineConfig | undefined =
    hostPlatform === "linux"
      ? { command: "/usr/bin/docker", endpoint: "unix:///var/run/docker.sock" }
      : yield* desktopEngine;
  assert.isDefined(engine);
  const home = yield* fs.realPath(
    yield* fs.makeTempDirectoryScoped({ prefix: "exodus-desktop-home-" }),
  );
  const probeConfigDir = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-desktop-probe-" });
  const env: NodeJS.ProcessEnv = {
    ...isolatedCliEnvironment(yield* HostProcess.Environment),
    HOME: home,
    USERPROFILE: home,
  };
  return { engine, home, probeConfigDir, env } satisfies DesktopFixture;
});

export const runDocker = Effect.fn("DesktopTest.docker")(function* (
  fixture: DesktopFixture,
  args: ReadonlyArray<string>,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const child = yield* spawner.spawn(
        ChildProcess.make(
          fixture.engine.command,
          [
            ...(fixture.engine.args ?? []),
            "--host",
            fixture.engine.endpoint,
            "--config",
            fixture.probeConfigDir,
            ...args,
          ],
          {
            extendEnv: false,
            env: fixture.env,
            ...(hostPlatform === "win32" ? { windowsHide: true } : {}),
          },
        ),
      );
      const [stdout, stderr, exitCode] = yield* Effect.all(
        [
          child.stdout.pipe(Stream.decodeText(), Stream.mkString),
          child.stderr.pipe(Stream.decodeText(), Stream.mkString),
          child.exitCode,
        ],
        { concurrency: "unbounded" },
      );
      return { exitCode: Number(exitCode), stdout: stdout.trim(), stderr: stderr.trim() };
    }),
  );
});

export const listOperationContainers = Effect.fn("DesktopTest.listOperationContainers")(function* (
  fixture: DesktopFixture,
) {
  const result = yield* runDocker(fixture, [
    "container",
    "ls",
    "-a",
    "--no-trunc",
    "--filter",
    "label=org.exodus.operation",
    "--format",
    "{{.ID}} {{.Names}}",
  ]);
  assert.equal(result.exitCode, 0, result.stderr || "docker container ls failed");
  const containers: Array<{ readonly id: string; readonly name: string }> = [];
  for (const row of result.stdout ? result.stdout.split(/\r?\n/) : []) {
    const [id, name] = row.split(" ");
    if (id && name) containers.push({ id, name });
  }
  return containers;
});

export const containerExists = (fixture: DesktopFixture, id: string) =>
  runDocker(fixture, ["container", "inspect", "--format", "{{.Id}}", id]).pipe(
    Effect.map((result) => result.exitCode === 0 && result.stdout === id),
  );

export const inspectContainerRunning = (fixture: DesktopFixture, id: string) =>
  runDocker(fixture, ["container", "inspect", "--format", "{{.State.Running}}", id]).pipe(
    Effect.map((result) => result.exitCode === 0 && result.stdout === "true"),
  );

export const assertIdleAdmission = Effect.fn("DesktopTest.assertIdleAdmission")(function* (
  broker: PhysicalResourceAdmission["Service"],
) {
  const snapshot = yield* SubscriptionRef.get(broker.snapshot);
  assert.deepEqual(snapshot.operations, []);
  assert.equal(snapshot.reservedBytes, 0);
  assert.equal(snapshot.heavyAdmissionFreeSlots, 1);
});

export const assertActiveAdmission = Effect.fn("DesktopTest.assertActiveAdmission")(function* (
  broker: PhysicalResourceAdmission["Service"],
  expectedRunId: string,
) {
  const snapshot = yield* SubscriptionRef.get(broker.snapshot);
  assert.equal(snapshot.operations.length, 1);
  assert.equal(snapshot.operations[0]?.runId, expectedRunId);
  assert.equal(snapshot.operations[0]?.phase, "running");
  assert.equal(snapshot.operations[0]?.containment, "verified");
  assert.equal(snapshot.reservedBytes, DESKTOP_TEST_MEMORY_BYTES);
  assert.equal(snapshot.heavyAdmissionFreeSlots, 0);
});

export const assertWorkspaceReservation = Effect.fn("DesktopTest.assertWorkspaceReservation")(
  function* (cwd: string, state: "blocked" | "released") {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const result = yield* withCheckpointRestoreReservation(
      fs,
      path,
      cwd,
      Effect.succeed("acquired" as const),
    ).pipe(Effect.timeoutOption(state === "blocked" ? "200 millis" : "2 seconds"));
    assert.equal(Option.isSome(result), state === "released");
  },
);

export const makeDesktopAdmissionLayer = (fixture: DesktopFixture) => {
  const hostContext = Layer.mergeAll(
    Layer.succeed(HostProcess.Platform, desktopPlatform),
    Layer.succeed(HostProcess.HomeDirectory, fixture.home),
    Layer.succeed(HostProcess.Environment, fixture.env),
    Layer.succeed(DesktopEngine, fixture.engine),
    Layer.succeed(OperationWorkspaceReservation, operationWorkspaceReservation),
  );
  return layer.pipe(Layer.provide(layerAvailableHost), Layer.provideMerge(hostContext));
};

export const makeDesktopGitHostLayer = (fixture: DesktopFixture) => {
  const hostAdmission = makeDesktopAdmissionLayer(fixture);
  const vcsProcess = VcsProcess.layer.pipe(Layer.provideMerge(hostAdmission));
  const serverConfig = ServerConfig.layerTest(fixture.home, { prefix: "exodus-desktop-state-" });
  return Layer.mergeAll(GitVcsDriver.layerVcs, GitVcsDriver.layer).pipe(
    Layer.provide(serverConfig),
    Layer.provide(NodeCrypto.layer),
    Layer.provideMerge(vcsProcess),
  );
};
