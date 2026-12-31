import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@exodus/shared/HostProcess";
import { DEFAULT_RESOURCE_ADMISSION_SETTINGS } from "@exodus/contracts/host";
import { assert, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import * as ServerSettings from "../../../src/host/settings/serverSettings.ts";
import { prepareManagedLaunch } from "../../../src/host/admission/managedLaunch.ts";
import {
  layer,
  OperationWorkspaceReservation,
  PhysicalResourceAdmission,
} from "../../../src/host/admission/resourceAdmission.ts";
import { LinuxOperationScope } from "../../../src/platform/process/scope/agentScope.ts";
import { linuxOperationScope } from "../../../src/platform/process/scope/linuxOperationScope.ts";
import {
  operationWorkspaceReservation,
  withCheckpointRestoreReservation,
} from "../../../src/workspace/files/leases/workspaceLease.ts";
import { layerAvailableHost, layerNativeTestScope } from "./resourceAdmission.testkit.ts";

const NATIVE_TEST_MEMORY_BYTES = 1024 ** 3;
const platform = HostProcess.Platform.defaultValue();
// Exercise native admission on real Windows/macOS hosts, and via simulated darwin on Linux hosts.
const nativePlatform: NodeJS.Platform =
  platform === "win32" || platform === "darwin" ? platform : "darwin";
const admission = layer.pipe(Layer.provide(layerAvailableHost));
const nativeAdmission = admission.pipe(
  Layer.provide(
    Layer.mergeAll(
      Layer.succeed(HostProcess.Platform, nativePlatform),
      layerNativeTestScope,
      Layer.succeed(OperationWorkspaceReservation, operationWorkspaceReservation),
    ),
  ),
);

const assertIdleAdmission = Effect.fn("NativeAdmissionTest.assertIdle")(function* (
  broker: PhysicalResourceAdmission["Service"],
) {
  const snapshot = yield* SubscriptionRef.get(broker.snapshot);
  assert.deepEqual(snapshot.operations, []);
  assert.equal(snapshot.reservedBytes, 0);
  assert.equal(snapshot.heavyAdmissionFreeSlots, 1);
});

const assertActiveNativeAdmission = Effect.fn("NativeAdmissionTest.assertActive")(function* (
  broker: PhysicalResourceAdmission["Service"],
  expectedRunId: string,
) {
  const snapshot = yield* SubscriptionRef.get(broker.snapshot);
  assert.equal(snapshot.operations.length, 1);
  assert.equal(snapshot.operations[0]?.runId, expectedRunId);
  assert.equal(snapshot.operations[0]?.phase, "running");
  assert.equal(snapshot.operations[0]?.containment, "unknown");
  assert.equal(snapshot.reservedBytes, NATIVE_TEST_MEMORY_BYTES);
  assert.equal(snapshot.heavyAdmissionFreeSlots, 0);
});

const assertWorkspaceReservation = Effect.fn("NativeAdmissionTest.assertWorkspaceReservation")(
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

it.live(
  "runs native launches in a real temp directory, reports unknown containment, serves bounded reads during contention, and releases capacity and workspace reservation",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const cwd = yield* fs.realPath(
        yield* fs.makeTempDirectoryScoped({ prefix: "exodus-native-admission-" }),
      );
      const receipt = path.join(cwd, "receipt.txt");

      yield* Effect.gen(function* () {
        const broker = yield* PhysicalResourceAdmission;
        assert.isTrue(yield* broker.reconcileStartup());
        yield* assertIdleAdmission(broker);

        yield* Effect.scoped(
          Effect.gen(function* () {
            const launch = yield* prepareManagedLaunch(broker, fs, path, {
              cwd,
              runId: "native-launch",
            });
            assert.isTrue(launch.native);
            const argv = ["-e", 'require("node:fs").writeFileSync("receipt.txt", process.cwd())'];
            const [command, ...args] = launch.command(process.execPath, argv);
            assert.deepEqual([command, ...args], [process.execPath, ...argv]);

            yield* assertActiveNativeAdmission(broker, "native-launch");
            yield* assertWorkspaceReservation(cwd, "blocked");

            const read = yield* broker.handle({
              cwd,
              runId: "native-read",
              sessionId: "native-read",
              operationId: "read",
              workload: { kind: "bounded_read", maxBytes: 65536 },
              action: "reserve",
            });
            assert.equal(read.status, 204);

            const queued = yield* broker.handle({
              cwd,
              runId: "native-waiter",
              sessionId: "native-waiter",
              operationId: "waiter",
              workload: { kind: "shell" },
              action: "reserve",
            });
            assert.equal(queued.status, 202);
            const cancelled = yield* broker.handle({
              cwd,
              runId: "native-waiter",
              sessionId: "native-waiter",
              operationId: queued.operationId!,
              epoch: queued.epoch,
              workload: { kind: "shell" },
              action: "finish",
            });
            assert.equal(cancelled.status, 200);

            yield* launch.supervise(
              Effect.scoped(
                Effect.gen(function* () {
                  const child = yield* spawner.spawn(
                    ChildProcess.make(command!, args, {
                      cwd,
                      ...(platform === "win32" ? { windowsHide: true } : {}),
                    }),
                  );
                  yield* launch.confirm(Number(child.pid));
                  assert.equal(Number(yield* child.exitCode), 0);
                }),
              ),
            );
          }),
        );

        assert.equal(yield* fs.realPath(yield* fs.readFileString(receipt)), cwd);
        yield* assertIdleAdmission(broker);
        yield* assertWorkspaceReservation(cwd, "released");
      }).pipe(Effect.provide(nativeAdmission));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live(
  "releases native admission capacity and workspace reservation when an active launch is cancelled",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const cwd = yield* fs.realPath(
        yield* fs.makeTempDirectoryScoped({ prefix: "exodus-native-cancel-" }),
      );

      yield* Effect.gen(function* () {
        const broker = yield* PhysicalResourceAdmission;
        assert.isTrue(yield* broker.reconcileStartup());
        yield* assertIdleAdmission(broker);

        const ready = yield* Deferred.make<void>();
        const decoder = new TextDecoder();
        let observedStdout = "";
        const running = yield* Effect.scoped(
          Effect.gen(function* () {
            const launch = yield* prepareManagedLaunch(broker, fs, path, {
              cwd,
              runId: "native-cancel",
            });
            assert.isTrue(launch.native);
            const [command, ...args] = launch.command(process.execPath, [
              "-e",
              'process.stdout.write("READY\\n"); setInterval(() => {}, 1000);',
            ]);
            yield* launch.supervise(
              Effect.scoped(
                Effect.gen(function* () {
                  const child = yield* spawner.spawn(
                    ChildProcess.make(command!, args, {
                      cwd,
                      ...(platform === "win32" ? { windowsHide: true } : {}),
                    }),
                  );
                  yield* launch.confirm(Number(child.pid));
                  yield* child.stdout.pipe(
                    Stream.runForEach((chunk) =>
                      Effect.sync(() => {
                        observedStdout += decoder.decode(chunk, { stream: true });
                        if (observedStdout.includes("READY")) {
                          Deferred.doneUnsafe(ready, Effect.void);
                        }
                      }),
                    ),
                  );
                  yield* child.exitCode;
                }),
              ),
            );
          }),
        ).pipe(Effect.forkScoped);

        assert.isTrue(
          Option.isSome(yield* Deferred.await(ready).pipe(Effect.timeoutOption("15 seconds"))),
          "cancellable native launch did not emit READY",
        );
        yield* assertActiveNativeAdmission(broker, "native-cancel");
        yield* assertWorkspaceReservation(cwd, "blocked");

        yield* Fiber.interrupt(running);

        yield* assertIdleAdmission(broker);
        yield* assertWorkspaceReservation(cwd, "released");

        // Verify a follow-up native launch reuses the released slot and workspace cleanly.
        yield* Effect.scoped(
          Effect.gen(function* () {
            const followUp = yield* prepareManagedLaunch(broker, fs, path, {
              cwd,
              runId: "native-followup",
            });
            assert.isTrue(followUp.native);
            yield* assertActiveNativeAdmission(broker, "native-followup");
            yield* followUp.supervise(Effect.void);
          }),
        );
        yield* assertIdleAdmission(broker);
        yield* assertWorkspaceReservation(cwd, "released");
      }).pipe(Effect.provide(nativeAdmission));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live(
  "rejects mismatched confirm cwd, missing launch cwd, pid-bearing native confirms, and workspace conflicts while releasing leases",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const cwd = yield* fs.realPath(
        yield* fs.makeTempDirectoryScoped({ prefix: "exodus-native-cwd-" }),
      );
      const otherCwd = yield* fs.realPath(
        yield* fs.makeTempDirectoryScoped({ prefix: "exodus-native-other-" }),
      );
      const missingCwd = path.join(cwd, "missing-subdir");

      yield* Effect.gen(function* () {
        const broker = yield* PhysicalResourceAdmission;
        assert.isTrue(yield* broker.reconcileStartup());
        yield* assertIdleAdmission(broker);

        // Missing cwd is rejected at launch and releases the lease.
        const missingLaunch = yield* Effect.scoped(
          Effect.flip(
            prepareManagedLaunch(broker, fs, path, { cwd: missingCwd, runId: "missing" }),
          ),
        );
        assert.equal(missingLaunch.reason, "workspace_conflict");
        yield* assertIdleAdmission(broker);

        // Confirm with a different cwd is rejected and releases both capacity and workspace reservation.
        const base = {
          cwd,
          runId: "native-mismatch",
          sessionId: "native-mismatch",
          operationId: "mismatch",
          workload: { kind: "shell" },
        } as const;
        const reserved = yield* broker.handle({ ...base, action: "reserve" });
        assert.equal(reserved.status, 200);
        const leased = {
          ...base,
          epoch: reserved.epoch,
          operationId: reserved.operationId!,
        };
        const launched = yield* broker.handle({ ...leased, action: "launch" });
        assert.equal(launched.status, 200);
        assert.isTrue(launched.directory?.startsWith("native-"));
        assert.isTrue(launched.native);
        yield* assertWorkspaceReservation(cwd, "blocked");

        const mismatched = yield* broker.handle({ ...leased, cwd: otherCwd, action: "confirm" });
        assert.equal(mismatched.status, 409);
        assert.equal(mismatched.reason, "membership_unverified");
        yield* assertIdleAdmission(broker);
        yield* assertWorkspaceReservation(cwd, "released");

        // Confirm with a pid on a native scope is rejected and releases the lease.
        const second = yield* broker.handle({
          ...base,
          runId: "native-pid",
          sessionId: "native-pid",
          operationId: "pid",
          action: "reserve",
        });
        assert.equal(second.status, 200);
        const secondLease = {
          ...base,
          runId: "native-pid",
          sessionId: "native-pid",
          epoch: second.epoch,
          operationId: second.operationId!,
        };
        const secondLaunch = yield* broker.handle({ ...secondLease, action: "launch" });
        assert.equal(secondLaunch.status, 200);
        assert.isTrue(secondLaunch.native);
        yield* assertWorkspaceReservation(cwd, "blocked");

        const pidRejected = yield* broker.handle({
          ...secondLease,
          action: "confirm",
          pid: process.pid,
        });
        assert.equal(pidRejected.status, 409);
        assert.equal(pidRejected.reason, "membership_unverified");
        yield* assertIdleAdmission(broker);
        yield* assertWorkspaceReservation(cwd, "released");

        // An active checkpoint restore blocks overlapping native launches with workspace_conflict.
        const conflict = yield* withCheckpointRestoreReservation(
          fs,
          path,
          cwd,
          Effect.scoped(
            Effect.flip(prepareManagedLaunch(broker, fs, path, { cwd, runId: "native-conflict" })),
          ),
        );
        assert.equal(conflict.reason, "workspace_conflict");
        yield* assertIdleAdmission(broker);
        yield* assertWorkspaceReservation(cwd, "released");
      }).pipe(Effect.provide(nativeAdmission));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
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
      const unit = "/sys/fs/cgroup" + path.dirname(group.slice(3));
      // Delegate=memory makes the controller available to this unit. Enable it for
      // children of the empty unit root, with the test process in its runner subgroup.
      yield* fs.writeFileString(path.join(unit, "cgroup.subtree_control"), "+memory");
      const domain = path.join(unit, "workloads");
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
                  stderr: "inherit",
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

it.effect(
  "reserves only the configured estimate on native hosts, without claiming a Linux limit",
  () =>
    Effect.gen(function* () {
      const broker = yield* PhysicalResourceAdmission;
      const request = {
        cwd: "",
        workload: { kind: "build" as const },
        runId: "native-estimate",
        sessionId: "native-estimate",
        operationId: "native-estimate",
        action: "reserve" as const,
      };
      const result = yield* broker.handle(request);
      assert.equal(result.status, 200);
      const snapshot = yield* SubscriptionRef.get(broker.snapshot);
      assert.equal(snapshot.reservedBytes, 512 * 1024 ** 2);
      assert.deepEqual(
        snapshot.operations.map((op) => ({
          estimatedBytes: op.estimatedBytes,
          linuxHardLimitBytes: op.linuxHardLimitBytes,
          containment: op.containment,
        })),
        [{ estimatedBytes: 512 * 1024 ** 2, linuxHardLimitBytes: null, containment: "unknown" }],
      );
      assert.equal(
        (yield* broker.handle({
          ...request,
          action: "finish",
          epoch: result.epoch,
          operationId: result.operationId!,
        })).status,
        200,
      );
      assert.equal((yield* SubscriptionRef.get(broker.snapshot)).reservedBytes, 0);
    }).pipe(
      Effect.provide(
        nativeAdmission.pipe(
          Layer.provide(
            ServerSettings.layerTest({
              resourceAdmission: {
                ...DEFAULT_RESOURCE_ADMISSION_SETTINGS,
                heavyMemoryEstimateBytes: 512 * 1024 ** 2,
                linuxOperationLimitBytes: 2 * 1024 ** 3,
              },
            }),
          ),
          Layer.provide(NodeServices.layer),
        ),
      ),
    ),
);
