import * as HostProcess from "@exodus/shared/HostProcess";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import {
  isolatedCliEnvironment,
  prepareManagedLaunch,
} from "../../../src/host/admission/managedLaunch.ts";
import { layer, PhysicalResourceAdmission } from "../../../src/host/admission/resourceAdmission.ts";
import { LinuxOperationScope } from "../../../src/platform/process/scope/agentScope.ts";
import {
  DesktopEngine,
  desktopEngine,
} from "../../../src/platform/process/scope/desktopOperationScope.ts";
import { linuxOperationScope } from "../../../src/platform/process/scope/linuxOperationScope.ts";
import { layerAvailableHost } from "./resourceAdmission.testkit.ts";

const platform = HostProcess.Platform.defaultValue();
const admission = layer.pipe(Layer.provide(layerAvailableHost));

it.live("keeps bounded reads available and refuses uncontained host scripts before bootstrap", () =>
  Effect.gen(function* () {
    const broker = yield* PhysicalResourceAdmission;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const cwd = yield* fs.makeTempDirectoryScoped();
    const runId = "native-host";
    const denied = yield* Effect.flip(prepareManagedLaunch(broker, fs, path, { cwd, runId }));
    assert.equal(denied.reason, "containment_unavailable");
    const read = yield* broker.handle({
      cwd,
      runId,
      sessionId: "native",
      operationId: "read",
      workload: { kind: "bounded_read", maxBytes: 65536 },
      action: "reserve",
    });
    assert.equal(read.status, 204);
    assert.deepEqual((yield* SubscriptionRef.get(broker.snapshot)).operations, []);
  }).pipe(
    Effect.provide(admission.pipe(Layer.provideMerge(NodeServices.layer))),
    Effect.provideService(DesktopEngine, {
      command: "/nonexistent/exodus-test/docker",
      endpoint: "unused",
    }),
  ),
);

it.live.runIf(process.env.EXODUS_TEST_DESKTOP_ENGINE === "1")(
  "shares a single approved workspace across isolated PowerShell, Bash and Linux Git operations",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const engine =
        platform === "linux"
          ? { command: "/usr/bin/docker", endpoint: "unix:///var/run/docker.sock" }
          : yield* desktopEngine;
      assert.isDefined(engine);
      const env = isolatedCliEnvironment(yield* HostProcess.Environment);
      const home = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
      const cwd = path.join(home, "project with spaces");
      yield* fs.makeDirectory(cwd);
      yield* Effect.gen(function* () {
        const broker = yield* PhysicalResourceAdmission;
        assert.isTrue(yield* broker.reconcileStartup());
        const denied = yield* Effect.scoped(
          Effect.flip(prepareManagedLaunch(broker, fs, path, { cwd: home, runId: "home" })),
        );
        assert.equal(denied.reason, "linux_runtime_unavailable");
        const run = Effect.fn("DesktopTest.run")(function* (program: string, argv: string[]) {
          const launch = yield* prepareManagedLaunch(broker, fs, path, { cwd, runId: program });
          assert.isDefined(launch.isolatedExec);
          const [command, ...args] = launch.command(program, argv);
          yield* launch.supervise(
            Effect.gen(function* () {
              const child = yield* spawner.spawn(
                ChildProcess.make(command!, args, {
                  cwd,
                  extendEnv: false,
                  env: { ...env, HOME: home, USERPROFILE: home },
                }),
              );
              yield* launch.confirm(Number(child.pid));
              assert.equal(Number(yield* child.exitCode), 0);
            }),
          );
          assert.equal((yield* SubscriptionRef.get(broker.snapshot)).reservedBytes, 0);
        }, Effect.scoped);
        yield* run("pwsh", [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          "if (!$IsLinux -or $PSVersionTable.PSVersion.Major -ne 7) {exit 1}; Set-Content -NoNewline note hello",
        ]);
        yield* run("bash", [
          "-c",
          'test "$PWD" = /workspace && test "$(cat note)" = hello && git init -q && git add note',
        ]);
        yield* run("git", ["ls-files", "--error-unmatch", "note"]);
        assert.equal(yield* fs.readFileString(path.join(cwd, "note")), "hello");
        assert.isTrue(yield* fs.exists(path.join(cwd, ".git", "index")));
      }).pipe(
        Effect.provide(admission),
        Effect.provideService(HostProcess.HomeDirectory, home),
        Effect.provideService(DesktopEngine, engine),
      );
    }).pipe(Effect.provide(NodeServices.layer)),
);

// Only the disposable CI unit delegates a real controller. Never point at existing user scopes.
it.live.runIf(process.env.EXODUS_TEST_DELEGATED_SCOPE === "1")(
  "checks membership and cwd, serves reads during contention and drains a live process tree",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const group = (yield* fs.readFileString("/proc/self/cgroup")).trim();
      assert.match(group, /^0::\/system\.slice\/exodus-admission-[0-9]+\.service\/runner$/);
      const domain = "/sys/fs/cgroup" + path.dirname(group.slice(3)) + "/workloads";
      const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-managed-" });
      const receipt = path.join(cwd, "launched");
      const service = admission.pipe(
        Layer.provide(
          Layer.succeed(LinuxOperationScope, {
            ...linuxOperationScope,
            prepareWorkloadDomain: () => linuxOperationScope.prepareWorkloadDomain(domain),
            operationScopeDirectory: () =>
              linuxOperationScope.operationScopeDirectory(undefined, domain),
            scanOperationScopes: () => Effect.succeed({ ok: true, scopes: [] } as const),
          }),
        ),
      );
      yield* Effect.gen(function* () {
        const broker = yield* PhysicalResourceAdmission;
        assert.isTrue(yield* broker.reconcileStartup());
        for (const correct of [false, true]) {
          const directory = yield* Effect.scoped(
            Effect.gen(function* () {
              const launch = yield* prepareManagedLaunch(broker, fs, path, {
                cwd,
                runId: "ci-script",
              });
              const [command, ...args] = launch.command("/bin/sh", [
                "-c",
                'sleep 45 & printf started > "$1" && printf R; wait',
                "payload",
                receipt,
              ]);
              const child = yield* spawner.spawn(
                ChildProcess.make(command!, args, {
                  cwd: correct ? cwd : path.dirname(cwd),
                  extendEnv: false,
                  env: { PATH: "/usr/bin:/bin", HOME: cwd },
                }),
              );
              const scope = args[3]!;
              assert.equal((yield* fs.readFileString(scope + "/memory.max")).trim(), "1073741824");
              const confirm = launch.confirm(Number(child.pid));
              if (!correct) {
                assert.equal((yield* Effect.flip(confirm)).reason, "membership_unverified");
                assert.isFalse(yield* fs.exists(receipt));
              } else {
                yield* confirm;
                const ready = yield* child.stdout.pipe(
                  Stream.take(1),
                  Stream.decodeText(),
                  Stream.mkString,
                );
                assert.equal(ready, "R");
                assert.equal(yield* fs.readFileString(receipt), "started");
                const members = (yield* fs.readFileString(scope + "/cgroup.procs"))
                  .trim()
                  .split(/\s+/);
                assert.isAtLeast(members.length, 2);
                const [active] = (yield* SubscriptionRef.get(broker.snapshot)).operations;
                assert.equal(active?.containment, "verified");
                const next = {
                  cwd,
                  runId: "second",
                  sessionId: "second",
                  operationId: "pending",
                  workload: { kind: "shell" },
                } as const;
                const queued = yield* broker.handle({ ...next, action: "reserve" });
                assert.equal(queued.status, 202);
                const light = yield* broker.handle({
                  ...next,
                  runId: "third",
                  sessionId: "third",
                  operationId: "read",
                  action: "reserve",
                  workload: { kind: "bounded_read", maxBytes: 4096 },
                });
                assert.equal(light.status, 204);
                const cancelled = yield* broker.handle({
                  ...next,
                  action: "finish",
                  epoch: queued.epoch,
                  operationId: queued.operationId!,
                });
                assert.equal(cancelled.status, 200);
                // Finish before the spawner's scope closes so the broker owns the drain.
                yield* launch.supervise(Effect.void);
                assert.isFalse(yield* fs.exists(scope));
              }
              return scope;
            }),
          );
          assert.isFalse(yield* fs.exists(directory));
          assert.equal((yield* SubscriptionRef.get(broker.snapshot)).reservedBytes, 0);
        }
      }).pipe(Effect.provide(service));
    }).pipe(Effect.provide(NodeServices.layer)),
);
