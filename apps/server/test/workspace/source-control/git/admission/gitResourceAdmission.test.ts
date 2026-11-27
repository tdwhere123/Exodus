import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import { PhysicalResourceAdmission, type ResourceRequest } from "../../../../../src/host/admission/resourceAdmission.ts";
import { makeEmptyAdmissionSnapshot } from "../../../../host/admission/resourceAdmission.testkit.ts";
import { isHeavyGitCommand, prepareManagedLaunch } from "../../../../../src/workspace/source-control/git/admission/gitResourceAdmission.ts";

it("distinguishes expensive Git launches from lookups and help probes", () => {
  for (const args of [
    ["fetch"], ["fetch", "--", "-h"], ["clone", "remote"], ["gc"], ["repack"], ["checkout", "branch"],
    ["-c", "checkout.workers=2", "worktree", "add", "path"],
  ]) assert.isTrue(isHeavyGitCommand(args));
  for (const args of [
    ["status"], ["diff"], ["rev-parse", "HEAD"], ["worktree", "list"], ["worktree", "add", "-h"],
  ]) assert.isFalse(isHeavyGitCommand(args));
});

it.effect("never releases the bootstrap before confirmation and finishes a rejected lease", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const requests: ResourceRequest[] = [];
    const snapshot = yield* makeEmptyAdmissionSnapshot();
    const broker = yield* PhysicalResourceAdmission.pipe(Effect.provide(
      Layer.mock(PhysicalResourceAdmission)({
        snapshot,
        handle: (request) => Effect.sync(() => {
          requests.push(request);
          switch (request.action) {
            case "reserve": return { status: 200, epoch: "epoch", operationId: "lease", reason: "reserved" };
            case "launch": return { status: 200, directory: "/scope", reason: "launching" };
            case "confirm": return { status: 409, reason: "membership_unverified" };
            case "finish": return { status: 200, reason: "terminal" };
            default: throw new Error("unexpected heartbeat");
          }
        }),
      }),
    ));
    const temporary = yield* Effect.scoped(Effect.gen(function* () {
      const launch = yield* prepareManagedLaunch(broker, fs, path, { cwd: "/project", runId: "clone" });
      const [, , , , , state] = launch.command("git", ["clone", "remote"]);
      assert.exists(state);
      yield* fs.writeFileString(path.join(state!, "pid"), "123");
      const refused = yield* launch.confirm(123).pipe(Effect.flip);
      assert.equal(refused.reason, "membership_unverified");
      assert.isFalse(yield* fs.exists(path.join(state!, "go")));
      return state!;
    }));
    assert.isFalse(yield* fs.exists(temporary));
    assert.deepEqual(requests.map(({ action }) => action), ["reserve", "launch", "confirm", "finish"]);
    assert.equal(requests[2]?.pid, 123);
    assert.equal(requests[3]?.operationId, "lease");
  }).pipe(Effect.provide(NodeServices.layer)),
);
