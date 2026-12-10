import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it, vi } from "@effect/vitest";
import { CheckpointRef, ProjectId } from "@exodus/contracts/protocol/identity";
import { VcsProcessTimeoutError, VcsUnsupportedOperationError } from "@exodus/contracts/workspace";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../../../../src/platform/config/ServerConfig.ts";
import * as ProjectStore from "../../../../src/workspace/project/store/ProjectStore.ts";
import * as VcsDriverRegistry from "../../../../src/workspace/source-control/git/driver/VcsDriverRegistry.ts";
import * as VcsProcess from "../../../../src/workspace/source-control/git/driver/VcsProcess.ts";
import { GitCheckpointPort } from "../../../../src/workspace/source-control/git/GitCheckpointPort.ts";
import * as GitService from "../../../../src/workspace/source-control/git/GitService.ts";
import * as GitTurnCheckpointService from "../../../../src/workspace/source-control/git/GitTurnCheckpointService.ts";
import {
  CHECKPOINT_REFS_PREFIX,
  checkpointRefForScopeOrdinal,
} from "../../../../src/workspace/source-control/git/gitCheckpointDiff.ts";

const makeRealCheckpointLayer = () => {
  const layerNode = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
  const layerVcsProcess = VcsProcess.layer.pipe(Layer.provide(layerNode));
  const layerRegistry = VcsDriverRegistry.layer.pipe(
    Layer.provide(layerVcsProcess),
    Layer.provide(layerNode),
  );
  const layerPort = GitTurnCheckpointService.layerCheckpointPortFromVcsRegistry.pipe(
    Layer.provide(layerRegistry),
    Layer.provide(layerNode),
  );
  return Layer.mergeAll(
    layerNode,
    layerVcsProcess,
    layerRegistry,
    layerPort,
    GitTurnCheckpointService.layer.pipe(
      Layer.provide(Layer.mergeAll(layerPort, layerRegistry, layerNode)),
    ),
  );
};

describe("GitTurnCheckpointService", () => {
  it.effect(
    "captures baseline and turn snapshots, diffs patches, enforces dirty-worktree guard, restores safely, and prunes refs on a real Git repo",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const vcsProcess = yield* VcsProcess.VcsProcess;
        const service = yield* GitTurnCheckpointService.GitTurnCheckpointService;

        const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-git-checkpoint-real-" });
        const git = (...args: ReadonlyArray<string>) =>
          vcsProcess.run({ operation: "test.git", command: "git", cwd, args });

        yield* git("init");
        yield* git("config", "user.email", "test@exodus.dev");
        yield* git("config", "user.name", "Test User");
        yield* fs.writeFileString(path.join(cwd, "README.md"), "baseline\n");
        yield* git("add", ".");
        yield* git("commit", "-m", "initial commit");

        const scopeId = "scope:real-turn-lifecycle";
        const ref0 = yield* checkpointRefForScopeOrdinal({ scopeId, ordinalWithinScope: 0 });
        assert.isTrue(ref0.startsWith(`${CHECKPOINT_REFS_PREFIX}/`));
        assert.isTrue(yield* service.isGitRepository(cwd));

        yield* service.captureBaseline({ scope: { id: scopeId, cwd }, ordinalWithinScope: 0 });
        assert.isTrue(yield* service.hasCheckpointRef({ cwd, checkpointRef: ref0 }));

        // Turn 1 modifies a tracked file and adds a new file.
        yield* fs.writeFileString(path.join(cwd, "README.md"), "turn 1\n");
        yield* fs.makeDirectory(path.join(cwd, "src"), { recursive: true });
        yield* fs.writeFileString(path.join(cwd, "src/app.ts"), "export const v = 1;\n");

        const snap1 = yield* service.captureTurnSnapshot({
          scopeId,
          cwd,
          ordinalWithinScope: 1,
        });
        assert.strictEqual(snap1.status, "ready");
        assert.isFalse(snap1.summaryFailed);
        assert.deepEqual(
          snap1.files.map((f) => f.path),
          ["README.md", "src/app.ts"],
        );

        const patch = yield* service.patchBetween({
          cwd,
          fromCheckpointRef: ref0,
          toCheckpointRef: snap1.ref,
          ignoreWhitespace: true,
          maxOutputBytes: 64 * 1024,
        });
        assert.include(patch, "src/app.ts");
        assert.include(patch, "+export const v = 1;");

        // Dirty-worktree guard: deny restore without allowDirty when untracked or modified files exist.
        yield* fs.writeFileString(path.join(cwd, "untracked.tmp"), "keep me\n");
        const denied = yield* Effect.result(
          service.restore({
            targets: [
              {
                scopeId,
                cwd,
                ordinalWithinScope: 0,
                ref: ref0,
                status: "ready",
              },
            ],
            scopes: [{ id: scopeId, cwd }],
          }),
        );
        assert.strictEqual(denied._tag, "Failure");
        if (denied._tag === "Failure") {
          assert.strictEqual(denied.failure.reason, "dirty_worktree");
        }
        assert.strictEqual(yield* fs.readFileString(path.join(cwd, "untracked.tmp")), "keep me\n");

        // Clean restore without allowDirty succeeds when working tree matches HEAD.
        yield* fs.remove(path.join(cwd, "untracked.tmp"));
        yield* git("add", ".");
        yield* git("commit", "-m", "commit turn 1");
        yield* service.restore({
          targets: [{ scopeId, cwd, ordinalWithinScope: 0, ref: ref0, status: "ready" }],
          scopes: [{ id: scopeId, cwd }],
        });
        assert.strictEqual(yield* fs.readFileString(path.join(cwd, "README.md")), "baseline\n");
        assert.isFalse(yield* fs.exists(path.join(cwd, "src/app.ts")));

        // allowDirty: true allows restoring across dirty uncommitted changes.
        yield* fs.writeFileString(path.join(cwd, "README.md"), "dirty overwrite\n");
        yield* fs.writeFileString(path.join(cwd, "extra.tmp"), "discard me\n");
        yield* service.restore({
          targets: [{ scopeId, cwd, ordinalWithinScope: 1, ref: snap1.ref, status: "ready" }],
          scopes: [{ id: scopeId, cwd }],
          allowDirty: true,
        });
        assert.strictEqual(yield* fs.readFileString(path.join(cwd, "README.md")), "turn 1\n");
        assert.isTrue(yield* fs.exists(path.join(cwd, "src/app.ts")));
        assert.isFalse(yield* fs.exists(path.join(cwd, "extra.tmp")));

        // Ref cleanup prunes checkpoint refs cleanly.
        yield* service.deleteRefs({ scopeId, cwd, checkpointRefs: [ref0, snap1.ref] });
        assert.isFalse(yield* service.hasCheckpointRef({ cwd, checkpointRef: ref0 }));
        assert.isFalse(yield* service.hasCheckpointRef({ cwd, checkpointRef: snap1.ref }));
      }).pipe(Effect.provide(makeRealCheckpointLayer())),
  );

  it.effect(
    "enforces strict projectless isolation with zero git spawns for scratch, null, and worker-attempt scopes",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-projectless-ckpt-" });
        const scratchRoot = path.join(baseDir, "scratch");
        const scratchCwd = path.join(scratchRoot, "main-thread");
        yield* fs.makeDirectory(scratchCwd, { recursive: true });
        const nonScratchTempCwd = yield* fs.makeTempDirectoryScoped({
          prefix: "exodus-repo-ckpt-",
        });

        const gitSpawnSpy = vi.fn(() => undefined);
        const failGit = () => {
          gitSpawnSpy();
          return Effect.die(
            "Projectless violation: Git operation must not run for projectless scope",
          );
        };

        const layerProjectless = GitTurnCheckpointService.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              ServerConfig.layerTest(baseDir, baseDir),
              Layer.mock(ProjectStore.ProjectStoreV2)({
                list: () => Effect.succeed([]),
                get: () => Effect.succeedNone,
              }),
              Layer.succeed(GitService.GitService, {
                isInsideWorkTree: () => failGit(),
              } as never),
              Layer.mock(GitCheckpointPort)({
                captureCheckpoint: () => failGit(),
                resolveCleanHead: () => failGit(),
                captureHeadCheckpoint: () => failGit(),
                hasCheckpointRef: () => failGit(),
                restoreCheckpoint: () => failGit(),
                diffCheckpoints: () => failGit(),
                listAuthoredPaths: () => failGit(),
                deleteCheckpointRefs: () => failGit(),
              }),
            ).pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
          ),
        );

        const ref = yield* checkpointRefForScopeOrdinal({
          scopeId: "scope:d25",
          ordinalWithinScope: 1,
        }).pipe(Effect.provide(NodeCrypto.layer));
        const workerProjectId = ProjectId.make("exodus-isolated-worker:attempt-1");

        yield* Effect.gen(function* () {
          const service = yield* GitTurnCheckpointService.GitTurnCheckpointService;
          for (const target of [
            { cwd: scratchCwd as string | null, hint: {} },
            { cwd: null, hint: {} },
            { cwd: "", hint: {} },
            { cwd: nonScratchTempCwd, hint: { projectId: workerProjectId } },
          ]) {
            assert.isFalse(yield* service.isGitRepository(target.cwd, target.hint));
            assert.isFalse(
              yield* service.hasCheckpointRef({
                cwd: target.cwd,
                checkpointRef: ref,
                ...target.hint,
              }),
            );
            yield* service.captureBaseline({
              scope: { id: "scope:d25", cwd: target.cwd },
              ordinalWithinScope: 0,
              ...target.hint,
            });
            const baseline = yield* service.materializeBaselineStatus({
              scopeId: "scope:d25",
              cwd: target.cwd,
              ordinalWithinScope: 0,
              ...target.hint,
            });
            assert.strictEqual(baseline.status, "missing");
            const turn = yield* service.captureTurnSnapshot({
              scopeId: "scope:d25",
              cwd: target.cwd,
              ordinalWithinScope: 1,
              ...target.hint,
            });
            assert.strictEqual(turn.status, "missing");
            assert.deepEqual(turn.files, []);
            assert.isTrue(
              Option.isNone(
                yield* service.captureRepositoryTurn({
                  scopeId: "scope:d25",
                  cwd: target.cwd,
                  ordinalWithinScope: 1,
                  ...target.hint,
                }),
              ),
            );
            assert.strictEqual(
              yield* service.diffCheckpoints({
                cwd: target.cwd,
                fromCheckpointRef: ref,
                toCheckpointRef: ref,
                fallbackFromToHead: false,
                ignoreWhitespace: true,
                ...target.hint,
              }),
              "",
            );
            assert.strictEqual(
              yield* service.patchBetween({
                cwd: target.cwd,
                fromCheckpointRef: ref,
                toCheckpointRef: ref,
                ignoreWhitespace: true,
                maxOutputBytes: 4096,
                ...target.hint,
              }),
              "",
            );
            yield* service.deleteRefs({
              scopeId: "scope:d25",
              cwd: target.cwd,
              checkpointRefs: [ref],
              ...target.hint,
            });
          }

          const restoreDenied = yield* Effect.result(
            service.restore({
              targets: [
                {
                  scopeId: "scope:d25",
                  cwd: scratchCwd,
                  ordinalWithinScope: 0,
                  ref,
                  status: "ready",
                },
              ],
              scopes: [{ id: "scope:d25", cwd: scratchCwd }],
            }),
          );
          assert.strictEqual(restoreDenied._tag, "Failure");
          if (restoreDenied._tag === "Failure") {
            assert.strictEqual(restoreDenied.failure.reason, "projectless");
          }
          assert.strictEqual(gitSpawnSpy.mock.calls.length, 0);
        }).pipe(Effect.provide(layerProjectless));
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "skips unsupported baseline and turn checkpoints without swallowing timeout failures",
    () =>
      Effect.gen(function* () {
        const cwd = "/repo/ignored";
        const scopeId = "scope:capture-failure";
        for (const captureError of [
          new VcsProcessTimeoutError({
            operation: "test.capture",
            command: "git",
            cwd,
            timeoutMs: 30000,
          }),
          new VcsUnsupportedOperationError({
            operation: "test.capture",
            kind: "git",
            detail: "The workspace directory is ignored by its Git repository.",
          }),
        ]) {
          const layerTest = GitTurnCheckpointService.layer.pipe(
            Layer.provide(
              Layer.mergeAll(
                NodeServices.layer,
                NodeCrypto.layer,
                Layer.succeed(GitService.GitService, {
                  isInsideWorkTree: () => Effect.succeed(true),
                } as never),
                Layer.mock(GitCheckpointPort)({
                  hasCheckpointRef: () => Effect.succeed(false),
                  captureCheckpoint: () => Effect.fail(captureError),
                }),
              ),
            ),
          );
          yield* Effect.gen(function* () {
            const service = yield* GitTurnCheckpointService.GitTurnCheckpointService;
            const baseline = yield* Effect.result(
              service.captureBaseline({ scope: { id: scopeId, cwd }, ordinalWithinScope: 0 }),
            );
            const turn = yield* service.captureTurnSnapshot({
              scopeId,
              cwd,
              ordinalWithinScope: 1,
            });
            assert.deepEqual(
              { baseline: baseline._tag, turn: turn.status, files: turn.files },
              captureError._tag === "VcsUnsupportedOperationError"
                ? { baseline: "Success", turn: "missing", files: [] }
                : { baseline: "Failure", turn: "error", files: [] },
            );
            if (baseline._tag === "Failure") {
              assert.strictEqual(baseline.failure.cause, captureError);
            } else {
              const materialized = yield* service.materializeBaselineStatus({
                scopeId,
                cwd,
                ordinalWithinScope: 0,
              });
              assert.strictEqual(materialized.status, "missing");
            }
          }).pipe(Effect.provide(layerTest));
        }
      }),
  );

  it.effect(
    "bounds slow baseline capture and backs off baseline retries after repeated timeouts",
    () =>
      Effect.gen(function* () {
        const cwd = "/repo/slow";
        const scopeId = "scope:slow-baseline";
        const refs = yield* Ref.make<ReadonlySet<string>>(new Set());
        const snapshots = yield* Ref.make(0);
        const firstStarted = yield* Deferred.make<void>();
        const layerTest = GitTurnCheckpointService.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              NodeServices.layer,
              NodeCrypto.layer,
              Layer.succeed(GitService.GitService, {
                isInsideWorkTree: () => Effect.succeed(true),
              } as never),
              Layer.mock(GitCheckpointPort)({
                hasCheckpointRef: ({ checkpointRef }) =>
                  Ref.get(refs).pipe(Effect.map((current) => current.has(checkpointRef))),
                captureCheckpoint: ({ checkpointRef }) =>
                  Effect.gen(function* () {
                    yield* Ref.update(snapshots, (n) => n + 1);
                    yield* Deferred.succeed(firstStarted, undefined);
                    yield* Effect.sleep("10 seconds");
                    yield* Ref.update(refs, (current) => new Set([...current, checkpointRef]));
                  }),
              }),
            ),
          ),
        );

        yield* Effect.gen(function* () {
          const service = yield* GitTurnCheckpointService.GitTurnCheckpointService;
          const postTurn = yield* service
            .captureTurnSnapshot({ scopeId, cwd, ordinalWithinScope: 1 })
            .pipe(Effect.forkChild);
          yield* Deferred.await(firstStarted);
          const waitingBaseline = yield* service
            .captureBaseline({ scope: { id: scopeId, cwd }, ordinalWithinScope: 1 })
            .pipe(Effect.result, Effect.forkChild);
          yield* TestClock.adjust("10 seconds");
          assert.strictEqual((yield* Fiber.join(postTurn)).status, "ready");
          assert.strictEqual((yield* Fiber.join(waitingBaseline))._tag, "Success");

          for (const ordinalWithinScope of [2, 3]) {
            const slowBaseline = yield* service
              .captureBaseline({ scope: { id: scopeId, cwd }, ordinalWithinScope })
              .pipe(Effect.result, Effect.forkChild);
            yield* TestClock.adjust("5 seconds");
            const result = yield* Fiber.join(slowBaseline);
            assert.strictEqual(result._tag, "Failure");
            if (result._tag === "Failure")
              assert.isTrue(Cause.isTimeoutError(result.failure.cause));
          }
          const backedOff = yield* service
            .captureBaseline({ scope: { id: scopeId, cwd }, ordinalWithinScope: 4 })
            .pipe(Effect.result, Effect.forkChild);
          yield* TestClock.adjust("5 seconds");
          assert.strictEqual((yield* Fiber.join(backedOff))._tag, "Success");
          assert.strictEqual(yield* Ref.get(snapshots), 3);
        }).pipe(Effect.provide(layerTest));
      }),
  );

  it.effect("keeps the pre-rewind snapshot of a folder a failed rewind could not put back", () => {
    const targets = ["first", "second"].map((name) => ({
      scopeId: `scope:rewind:${name}`,
      cwd: `/repo/${name}`,
      ordinalWithinScope: 1,
      ref: CheckpointRef.make(`refs/exodus/test/rewind/${name}`),
      status: "ready" as const,
    }));
    const failure = new VcsProcessTimeoutError({
      operation: "test.restore",
      command: "git",
      cwd: "/repo",
      timeoutMs: 30000,
    });
    const preRewindRefs = new Map<string, string>();
    const captured: Array<string> = [];
    const existing = new Set<string>();
    const deleted: Array<{ readonly cwd: string; readonly ref: string }> = [];
    const layerTest = GitTurnCheckpointService.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          NodeServices.layer,
          NodeCrypto.layer,
          Layer.mock(GitCheckpointPort)({
            hasCheckpointRef: (input) =>
              Effect.sync(
                () =>
                  targets.some((t) => t.ref === input.checkpointRef) ||
                  existing.has(input.checkpointRef),
              ),
            captureCheckpoint: (input) =>
              Effect.sync(() => {
                captured.push(input.cwd);
                existing.add(input.checkpointRef);
                preRewindRefs.set(input.cwd, input.checkpointRef);
              }),
            restoreCheckpoint: (input) =>
              input.checkpointRef === targets[1]!.ref ||
              input.checkpointRef === preRewindRefs.get("/repo/first")
                ? Effect.fail(failure)
                : Effect.succeed(true),
            deleteCheckpointRefs: (input) =>
              Effect.sync(() => {
                for (const ref of input.checkpointRefs) {
                  existing.delete(ref);
                  deleted.push({ cwd: input.cwd, ref });
                }
              }),
          }),
        ),
      ),
    );
    return Effect.gen(function* () {
      const service = yield* GitTurnCheckpointService.GitTurnCheckpointService;
      const result = yield* Effect.result(
        service.restore({
          targets,
          scopes: targets.map((t) => ({ id: t.scopeId, cwd: t.cwd })),
          allowDirty: true,
        }),
      );
      assert.strictEqual(result._tag, "Failure");
      assert.deepEqual(deleted, [{ cwd: "/repo/second", ref: preRewindRefs.get("/repo/second")! }]);

      yield* Effect.result(
        service.restore({
          targets,
          scopes: targets.map((t) => ({ id: t.scopeId, cwd: t.cwd })),
          allowDirty: true,
        }),
      );
      assert.deepEqual(captured, ["/repo/first", "/repo/second", "/repo/second"]);
    }).pipe(Effect.provide(layerTest));
  });
});
