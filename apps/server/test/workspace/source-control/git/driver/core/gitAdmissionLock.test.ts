import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import { ChildProcessSpawner } from "effect/process";

import {
  PhysicalResourceAdmission,
  type ResourceRequest,
} from "../../../../../../src/host/admission/resourceAdmission.ts";
import { makeGitVcsExec } from "../../../../../../src/workspace/source-control/git/driver/core/GitVcsExec.ts";
import { makeEmptyAdmissionSnapshot } from "../../../../../host/admission/resourceAdmission.testkit.ts";

it.live(
  "allows a real light Git read while a config-writing sparse checkout waits and rejects its changed target after admission",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-git-admission-lock-" });
      const waiting = yield* Deferred.make<void>();
      const allow = yield* Deferred.make<void>();
      const requests: ResourceRequest[] = [];
      let admitted = false;
      let changed = false;
      const broker = PhysicalResourceAdmission.of({
        snapshot: yield* makeEmptyAdmissionSnapshot(),
        reconcileStartup: () => Effect.succeed(true),
        handle: (request) =>
          Effect.gen(function* () {
            requests.push(request);
            if (request.action === "reserve") {
              if (!admitted) {
                admitted = true;
                yield* Deferred.succeed(waiting, undefined);
                return { status: 202, epoch: "test", operationId: "lease", reason: "waiting" };
              }
              yield* Deferred.await(allow);
              return { status: 200, epoch: "test", operationId: "lease", reason: "reserved" };
            }
            return { status: 200, reason: request.action, directory: cwd };
          }),
      });
      const exec = makeGitVcsExec({
        fileSystem: fs,
        path,
        commandSpawner: spawner,
        hostPlatform: yield* HostProcess.Platform,
        configuredAdmission: Option.some(broker),
        resolveRepositoryPaths: (_cwd, refresh) =>
          Effect.sync(() => {
            if (refresh) assert.isTrue(refresh);
            return {
              gitCommonDir: changed ? cwd + "/other" : cwd + "/repo",
              worktreeRoot: cwd,
              isAtRepositoryRoot: true,
            };
          }),
      });
      const heavy = yield* exec
        .execute({
          operation: "test.sparseCheckout",
          cwd,
          args: ["sparse-checkout", "set", "src"],
          writesSharedConfig: true,
        })
        .pipe(Effect.flip, Effect.forkScoped);
      yield* Deferred.await(waiting);
      // This takes the same common-directory config lock and executes a real Git process.
      const light = yield* exec
        .execute({ operation: "test.lightRead", cwd, args: ["version"], writesSharedConfig: true })
        .pipe(Effect.timeout("2 seconds"));
      assert.include(light.stdout, "git version");
      changed = true;
      yield* Deferred.succeed(allow, undefined);
      const rejected = yield* Fiber.join(heavy);
      assert.include(rejected.detail, "target changed");
      assert.equal(requests.at(-1)?.action, "finish");
      assert.isFalse(requests.some((request) => request.action === "confirm"));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
