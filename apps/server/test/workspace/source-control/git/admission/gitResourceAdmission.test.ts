// @effect-diagnostics nodeBuiltinImport:off -- gate the Linux launch test on bwrap availability.
import * as HostProcess from "@exodus/shared/HostProcess";
import * as NodeFS from "node:fs";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import {
  PhysicalResourceAdmission,
  type ResourceRequest,
} from "../../../../../src/host/admission/resourceAdmission.ts";
import { makeEmptyAdmissionSnapshot } from "../../../../host/admission/resourceAdmission.testkit.ts";
import {
  isHeavyGitCommand,
  prepareManagedLaunch,
} from "../../../../../src/workspace/source-control/git/admission/gitResourceAdmission.ts";

it("distinguishes expensive Git launches from lookups and help probes", () => {
  for (const args of [
    ["fetch"],
    ["fetch", "--", "-h"],
    ["clone", "remote"],
    ["gc"],
    ["repack"],
    ["checkout", "branch"],
    ["-c", "checkout.workers=2", "worktree", "add", "path"],
  ])
    assert.isTrue(isHeavyGitCommand(args));
  for (const args of [
    ["status"],
    ["diff"],
    ["rev-parse", "HEAD"],
    ["worktree", "list"],
    ["worktree", "add", "-h"],
  ])
    assert.isFalse(isHeavyGitCommand(args));
});

it.effect("never releases the bootstrap before confirmation and finishes a rejected lease", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const requests: ResourceRequest[] = [];
    const snapshot = yield* makeEmptyAdmissionSnapshot();
    const broker = yield* PhysicalResourceAdmission.pipe(
      Effect.provide(
        Layer.mock(PhysicalResourceAdmission)({
          snapshot,
          handle: (request) =>
            Effect.sync(() => {
              requests.push(request);
              switch (request.action) {
                case "reserve":
                  return { status: 200, epoch: "epoch", operationId: "lease", reason: "reserved" };
                case "launch":
                  return { status: 200, directory: "/scope", reason: "launching" };
                case "confirm":
                  return { status: 409, reason: "membership_unverified" };
                case "finish":
                  return { status: 200, reason: "terminal" };
                default:
                  throw new Error("unexpected heartbeat");
              }
            }),
        }),
      ),
    );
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

describe.runIf(
  HostProcess.Platform.defaultValue() === "linux" && NodeFS.existsSync("/usr/bin/bwrap"),
)("Linux bwrap", () => {
  it.live.each([{ allow: true }, { allow: false }])(
    "runs the real bwrap bootstrap and releases its lease (confirm=$allow)",
    ({ allow }) => {
      return Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-managed-launch-test-" });
        const membership = path.join(cwd, "cgroup.procs");
        const payloadReceipt = path.join(cwd, "payload-started");
        const requests: ResourceRequest[] = [];
        // The real bootstrap and child run here. The broker replaces the delegated kernel cgroup with a fixture file.
        const brokerLayer = Layer.mock(PhysicalResourceAdmission)({
          snapshot: yield* makeEmptyAdmissionSnapshot(),
          handle: (request) =>
            Effect.gen(function* () {
              requests.push(request);
              switch (request.action) {
                case "reserve":
                  return { status: 200, epoch: "epoch", operationId: "lease", reason: "reserved" };
                case "launch":
                  return { status: 200, directory: cwd, reason: "launching" };
                case "confirm": {
                  const recordedPid = yield* fs.readFileString(membership).pipe(Effect.orDie);
                  assert.equal(Number(recordedPid), request.pid);
                  assert.isFalse(yield* fs.exists(payloadReceipt).pipe(Effect.orDie));
                  return allow
                    ? { status: 200, reason: "confirmed" }
                    : { status: 409, reason: "membership_unverified" };
                }
                case "finish":
                  return { status: 200, reason: "terminal" };
                default:
                  return yield* Effect.die("Unexpected resource request");
              }
            }),
        });
        const broker = yield* PhysicalResourceAdmission.pipe(Effect.provide(brokerLayer));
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
});
