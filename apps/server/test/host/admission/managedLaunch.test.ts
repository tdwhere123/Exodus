// @effect-diagnostics nodeBuiltinImport:off -- gate the Linux launch test on bwrap availability.
import * as HostProcess from "@exodus/shared/HostProcess";
import * as NodeFS from "node:fs";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import * as TestClock from "effect/testing/TestClock";

import {
  ManagedLaunchError,
  prepareManagedLaunch,
  quotePosix,
} from "../../../src/host/admission/managedLaunch.ts";
import { makeLaunchBroker } from "./resourceAdmission.testkit.ts";

const isManagedLaunchError = Schema.is(ManagedLaunchError);

it.effect("reports an unverified drain once without replacing a prior command failure", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const { broker, requests } = yield* makeLaunchBroker({
      finish: () => Effect.succeed({ status: 409, reason: "cleanup_unknown" }),
    });
    const run = <E>(work: Effect.Effect<number, E>) =>
      Effect.scoped(
        Effect.gen(function* () {
          const launch = yield* prepareManagedLaunch(broker, fs, path, {
            cwd: "/project",
            runId: "checkout",
          });
          return yield* launch.supervise(work);
        }),
      );
    const unsettled = yield* Effect.flip(run(Effect.succeed(0)));
    assert.isTrue(isManagedLaunchError(unsettled));
    assert.strictEqual(unsettled.reason, "cleanup_unknown");
    assert.strictEqual(yield* Effect.flip(run(Effect.fail("command failed"))), "command failed");
    assert.deepEqual(
      requests.map(({ action }) => action),
      ["reserve", "launch", "finish", "reserve", "launch", "finish"],
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("never releases the bootstrap before confirmation and finishes a rejected lease", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const { broker, requests } = yield* makeLaunchBroker({
      confirm: () => Effect.succeed({ status: 409, reason: "membership_unverified" }),
    });
    const temporary = yield* Effect.scoped(
      Effect.gen(function* () {
        const launch = yield* prepareManagedLaunch(broker, fs, path, {
          cwd: "/project",
          runId: "clone",
        });
        const [, , , , , state] = launch.command("git", ["clone", "remote"]);
        assert.exists(state);
        yield* fs.writeFileString(path.join(state!, "pid"), "123");
        const refused = yield* launch.confirm(123).pipe(Effect.flip);
        assert.equal(refused.reason, "membership_unverified");
        assert.isFalse(yield* fs.exists(path.join(state!, "go")));
        return state!;
      }),
    );
    assert.isFalse(yield* fs.exists(temporary));
    assert.deepEqual(
      requests.map(({ action }) => action),
      ["reserve", "launch", "confirm", "finish"],
    );
    assert.equal(requests[2]?.pid, 123);
    assert.equal(requests[3]?.operationId, "lease");
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "cancelling a pending confirmation finishes the lease once without releasing the payload",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const confirming = yield* Deferred.make<void>();
      const { broker, requests } = yield* makeLaunchBroker({
        confirm: () => Deferred.succeed(confirming, undefined).pipe(Effect.andThen(Effect.never)),
      });
      const staged = yield* Deferred.make<string>();
      const pending = yield* Effect.gen(function* () {
        const launch = yield* prepareManagedLaunch(broker, fs, path, {
          cwd: "/project",
          runId: "setup",
        });
        const file = yield* launch.writeScript("/bin/sh", ["-c", "echo ready"]);
        const state = path.dirname(file);
        yield* fs.writeFileString(path.join(state, "pid"), "123");
        yield* Deferred.succeed(staged, state);
        yield* launch.confirm(123);
      }).pipe(Effect.scoped, Effect.forkScoped);
      const state = yield* Deferred.await(staged);
      yield* Deferred.await(confirming);
      assert.isFalse(yield* fs.exists(path.join(state, "go")));
      yield* Fiber.interrupt(pending);
      assert.isFalse(yield* fs.exists(state));
      assert.deepEqual(
        requests.map(({ action }) => action),
        ["reserve", "launch", "confirm", "finish"],
      );
      assert.strictEqual(requests.at(-1)?.operationId, "lease");
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("finishes the reserved lease without creating staging when launch is rejected", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    let stagedDirectory: string | undefined;
    const trackedFs: FileSystem.FileSystem = {
      ...fs,
      makeTempDirectoryScoped: (options) =>
        fs.makeTempDirectoryScoped(options).pipe(
          Effect.tap((dir) =>
            Effect.sync(() => {
              stagedDirectory = dir;
            }),
          ),
        ),
    };
    const { broker, requests } = yield* makeLaunchBroker({
      launch: () => Effect.succeed({ status: 409, reason: "workspace_conflict" }),
    });
    const refused = yield* Effect.scoped(
      prepareManagedLaunch(broker, trackedFs, path, {
        cwd: "/project",
        runId: "setup",
      }).pipe(Effect.flip),
    );
    assert.isTrue(isManagedLaunchError(refused));
    assert.strictEqual(refused.reason, "workspace_conflict");
    assert.isUndefined(stagedDirectory);
    assert.deepEqual(
      requests.map(({ action }) => action),
      ["reserve", "launch", "finish"],
    );
    assert.strictEqual(requests[2]?.operationId, "lease");
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("pre-confirms native launches, returns direct argv, and treats confirm as a no-op", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const { broker, requests } = yield* makeLaunchBroker({
      launch: () =>
        Effect.succeed({
          status: 200,
          directory: "native-scope",
          native: true as const,
          reason: "launching",
        }),
      confirm: () => Effect.succeed({ status: 200, reason: "running" }),
    });
    const result = yield* Effect.scoped(
      Effect.gen(function* () {
        const launch = yield* prepareManagedLaunch(broker, fs, path, {
          cwd: "/project",
          runId: "native-setup",
        });
        assert.isTrue(launch.native);
        assert.deepEqual(
          requests.map(({ action }) => action),
          ["reserve", "launch", "confirm"],
        );
        assert.isUndefined(requests[2]?.pid);
        assert.deepEqual(launch.command("git", ["status", "--short"]), [
          "git",
          "status",
          "--short",
        ]);
        yield* launch.confirm(123);
        yield* launch.confirm();
        assert.deepEqual(
          requests.map(({ action }) => action),
          ["reserve", "launch", "confirm"],
        );
        return yield* launch.supervise(Effect.succeed("ok"));
      }),
    );
    assert.strictEqual(result, "ok");
    assert.deepEqual(
      requests.map(({ action }) => action),
      ["reserve", "launch", "confirm", "finish"],
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "finishes the lease without creating staging when native pre-confirmation is rejected",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      let stagedDirectory: string | undefined;
      const trackedFs: FileSystem.FileSystem = {
        ...fs,
        makeTempDirectoryScoped: (options) =>
          fs.makeTempDirectoryScoped(options).pipe(
            Effect.tap((dir) =>
              Effect.sync(() => {
                stagedDirectory = dir;
              }),
            ),
          ),
      };
      const { broker, requests } = yield* makeLaunchBroker({
        launch: () =>
          Effect.succeed({
            status: 200,
            directory: "native-scope",
            native: true as const,
            reason: "launching",
          }),
        confirm: () => Effect.succeed({ status: 409, reason: "membership_unverified" }),
      });
      const refused = yield* Effect.scoped(
        prepareManagedLaunch(broker, trackedFs, path, {
          cwd: "/project",
          runId: "native-denied",
        }).pipe(Effect.flip),
      );
      assert.isTrue(isManagedLaunchError(refused));
      assert.strictEqual(refused.reason, "membership_unverified");
      assert.isUndefined(stagedDirectory);
      assert.deepEqual(
        requests.map(({ action }) => action),
        ["reserve", "launch", "confirm", "finish"],
      );
      assert.isUndefined(requests[2]?.pid);
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("rejects mismatched bootstrap identity without calling confirm or releasing go", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const { broker, requests } = yield* makeLaunchBroker();
    const temporary = yield* Effect.scoped(
      Effect.gen(function* () {
        const launch = yield* prepareManagedLaunch(broker, fs, path, {
          cwd: "/project",
          runId: "setup",
        });
        const [, , , , , state] = launch.command("/bin/sh", ["-c", "echo hi"]);
        assert.exists(state);
        yield* fs.writeFileString(path.join(state!, "pid"), "999");
        const refused = yield* launch.confirm(123).pipe(Effect.flip);
        assert.isTrue(isManagedLaunchError(refused));
        assert.strictEqual(refused.reason, "bootstrap_identity");
        assert.isFalse(yield* fs.exists(path.join(state!, "go")));
        return state!;
      }),
    );
    assert.isFalse(yield* fs.exists(temporary));
    assert.deepEqual(
      requests.map(({ action }) => action),
      ["reserve", "launch", "finish"],
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "times out waiting for bootstrap pid without calling confirm and finishes the lease",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const polled = yield* Deferred.make<void>();
      const watchedFs: FileSystem.FileSystem = {
        ...fs,
        readFileString: (file, encoding) =>
          fs
            .readFileString(file, encoding)
            .pipe(Effect.ensuring(Deferred.succeed(polled, undefined))),
      };
      const { broker, requests } = yield* makeLaunchBroker();
      const temporary = yield* Effect.scoped(
        Effect.gen(function* () {
          const launch = yield* prepareManagedLaunch(broker, watchedFs, path, {
            cwd: "/project",
            runId: "setup",
          });
          const [, , , , , state] = launch.command("/bin/sh", ["-c", "echo hi"]);
          assert.exists(state);
          const pending = yield* launch.confirm().pipe(Effect.flip, Effect.forkScoped);
          yield* Deferred.await(polled);
          yield* Effect.yieldNow;
          yield* TestClock.adjust("15 seconds");
          const timedOut = yield* Fiber.join(pending);
          assert.isTrue(isManagedLaunchError(timedOut));
          assert.strictEqual(timedOut.reason, "bootstrap_timeout");
          assert.isFalse(yield* fs.exists(path.join(state!, "go")));
          return state!;
        }),
      );
      assert.isFalse(yield* fs.exists(temporary));
      assert.deepEqual(
        requests.map(({ action }) => action),
        ["reserve", "launch", "finish"],
      );
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "stages a POSIX-quoted launch script and maps lease renewal failure during supervision",
  () =>
    Effect.gen(function* () {
      assert.strictEqual(quotePosix("it's $(pwd); echo ok"), "'it'\"'\"'s $(pwd); echo ok'");
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { broker, requests } = yield* makeLaunchBroker({
        confirm: () => Effect.succeed({ status: 200, reason: "confirmed" }),
        renew: () => Effect.succeed({ status: 409, reason: "lease_expired" }),
      });
      const scriptFile = yield* Effect.scoped(
        Effect.gen(function* () {
          const launch = yield* prepareManagedLaunch(broker, fs, path, {
            cwd: "/project",
            runId: "setup",
          });
          const args = ["-c", "echo 'hello world'"];
          const file = yield* launch.writeScript("/bin/sh", args);
          const content = yield* fs.readFileString(file);
          assert.strictEqual(
            content,
            `exec ${launch.command("/bin/sh", args).map(quotePosix).join(" ")}\n`,
          );
          const state = path.dirname(file);
          yield* fs.writeFileString(path.join(state, "pid"), "123");
          yield* launch.confirm(123);
          assert.isTrue(yield* fs.exists(path.join(state, "go")));
          const started = yield* Deferred.make<void>();
          const supervised = yield* launch
            .supervise(Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never)))
            .pipe(Effect.flip, Effect.forkScoped);
          yield* Deferred.await(started);
          yield* Effect.yieldNow;
          yield* TestClock.adjust("5 seconds");
          const lost = yield* Fiber.join(supervised);
          assert.isTrue(isManagedLaunchError(lost));
          assert.strictEqual(lost.reason, "lease_expired");
          return file;
        }),
      );
      assert.isFalse(yield* fs.exists(scriptFile));
      assert.deepEqual(
        requests.map(({ action }) => action),
        ["reserve", "launch", "confirm", "renew", "finish"],
      );
    }).pipe(Effect.provide(NodeServices.layer)),
);

describe.runIf(HostProcess.Platform.defaultValue() === "linux")("Linux bootstrap", () => {
  // A denied bootstrap never reaches bwrap and can run even on minimal Linux hosts.
  for (const allow of [true, false]) {
    it.live.skipIf(allow && !NodeFS.existsSync("/usr/bin/bwrap"))(
      `runs the real bootstrap and releases its lease (confirm=${allow})`,
      () => {
        return Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
          const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-managed-launch-test-" });
          const membership = path.join(cwd, "cgroup.procs");
          const payloadReceipt = path.join(cwd, "payload-started");
          // The real bootstrap and child run here. The broker replaces the delegated kernel cgroup with a fixture file.
          const { broker, requests } = yield* makeLaunchBroker({
            launch: () => Effect.succeed({ status: 200, directory: cwd, reason: "launching" }),
            confirm: (request) =>
              Effect.gen(function* () {
                const recordedPid = yield* fs.readFileString(membership);
                assert.equal(Number(recordedPid), request.pid);
                assert.isFalse(yield* fs.exists(payloadReceipt));
                return allow
                  ? { status: 200, reason: "confirmed" }
                  : { status: 409, reason: "membership_unverified" };
              }).pipe(Effect.orDie),
          });
          const state = yield* Effect.scoped(
            Effect.gen(function* () {
              const launch = yield* prepareManagedLaunch(broker, fs, path, {
                cwd,
                runId: "git-launch",
              });
              const [command, ...args] = launch.command("/bin/sh", [
                "-c",
                'test -c /dev/null && printf launched > "$1"',
                "payload",
                payloadReceipt,
              ]);
              const child = yield* spawner.spawn(
                ChildProcess.make(command!, args, {
                  cwd,
                  stderr: "inherit",
                  extendEnv: false,
                  env: { PATH: "/usr/bin:/bin", HOME: cwd },
                }),
              );
              const confirmed = launch.confirm(Number(child.pid));
              if (allow) {
                yield* confirmed;
                assert.equal(yield* launch.supervise(child.exitCode), 0);
              } else {
                assert.equal((yield* Effect.flip(confirmed)).reason, "membership_unverified");
              }
              return args[4]!;
            }),
          );
          assert.equal(yield* fs.exists(payloadReceipt), allow);
          assert.isFalse(yield* fs.exists(state));
          assert.deepEqual(
            requests.map(({ action }) => action),
            ["reserve", "launch", "confirm", "finish"],
          );
          assert.equal(requests.at(-1)?.operationId, "lease");
        }).pipe(Effect.provide(NodeServices.layer));
      },
    );
  }
});
