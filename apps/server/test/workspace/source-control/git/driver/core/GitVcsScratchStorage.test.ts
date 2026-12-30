// @effect-diagnostics nodeBuiltinImport:off -- Symlink and temp directory assertions verify real host filesystem behavior.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import { ChildProcessSpawner } from "effect/process";

import { makeGitVcsExec } from "../../../../../../src/workspace/source-control/git/driver/core/GitVcsExec.ts";
import {
  makeGitReviewIndexPathScoped,
  makeGitScratchDirectoryScoped,
} from "../../../../../../src/workspace/source-control/git/driver/core/review/GitVcsScratchStorage.ts";
import {
  git,
  initRepoWithCommit,
  layerTest,
  makeTmpDir,
  writeTextFile,
} from "../GitVcsDriverCoreHarness.ts";
import { initDesktopRepoWithWorktree } from "./GitVcsDesktopHarness.ts";

const makeDirectExec = () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const commandSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    return makeGitVcsExec({
      fileSystem,
      path,
      commandSpawner,
      hostPlatform: "linux",
      configuredAdmission: Option.none(),
      resolveRepositoryPaths: () => Effect.succeed(null),
    });
  });

it.layer(layerTest)("GitVcsScratchStorage", (it) => {
  it.effect(
    "stages in verified git private dir on desktop for main repo and linked worktree, and cleans up on success and failure",
    () =>
      Effect.gen(function* () {
        const root = yield* makeTmpDir();
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const { repo, worktree } = yield* initDesktopRepoWithWorktree(root);

        const exec = yield* makeDirectExec();
        for (const cwd of [repo, worktree]) {
          const gitDir = yield* git(cwd, ["rev-parse", "--absolute-git-dir"]);
          let created = "";
          yield* Effect.scoped(
            Effect.gen(function* () {
              const first = yield* makeGitScratchDirectoryScoped({
                exec,
                fileSystem,
                path,
                hostPlatform: "darwin",
                cwd,
                operation: "test.scratch",
                prefix: "t3code-commit-index-",
              });
              const second = yield* makeGitScratchDirectoryScoped({
                exec,
                fileSystem,
                path,
                hostPlatform: "darwin",
                cwd,
                operation: "test.scratch",
                prefix: "t3code-commit-index-",
              });
              created = first;
              assert.notEqual(first, second);
              assert.equal(path.dirname(first), gitDir);
              assert.isTrue(NodeFS.existsSync(first));
              yield* writeTextFile(first, "probe", "data\n");
              assert.equal(yield* git(cwd, ["status", "--porcelain", "--untracked-files=all"]), "");
            }),
          );
          assert.isFalse(NodeFS.existsSync(created));

          let failedDir = "";
          const failure = yield* Effect.scoped(
            Effect.gen(function* () {
              failedDir = yield* makeGitScratchDirectoryScoped({
                exec,
                fileSystem,
                path,
                hostPlatform: "darwin",
                cwd,
                operation: "test.scratch.fail",
                prefix: "t3code-commit-index-",
              });
              yield* writeTextFile(failedDir, "probe", "data\n");
              return yield* Effect.fail("boom");
            }),
          ).pipe(Effect.flip);
          assert.equal(failure, "boom");
          assert.isFalse(NodeFS.existsSync(failedDir));
        }
      }),
  );

  it.effect("rejects symlinked or out-of-boundary git directories before creating scratch", () =>
    Effect.gen(function* () {
      const root = yield* makeTmpDir();
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const repo = path.join(root, "repo");
      yield* fileSystem.makeDirectory(repo);
      yield* initRepoWithCommit(repo);

      const externalWorktree = path.join(root, "external-wt");
      yield* git(repo, ["worktree", "add", "--quiet", "-b", "external", externalWorktree]);
      const externalGitDir = yield* git(externalWorktree, ["rev-parse", "--absolute-git-dir"]);
      const exec = yield* makeDirectExec();
      const externalError = yield* Effect.scoped(
        makeGitScratchDirectoryScoped({
          exec,
          fileSystem,
          path,
          hostPlatform: "darwin",
          cwd: externalWorktree,
          operation: "test.external",
          prefix: "t3code-commit-index-",
        }),
      ).pipe(Effect.flip);
      assert.equal(externalError._tag, "GitCommandError");
      assert.isEmpty(
        NodeFS.readdirSync(externalGitDir).filter((name) =>
          name.startsWith("t3code-commit-index-"),
        ),
      );

      const realExternal = path.join(root, "moved-git");
      const symlinkRepo = path.join(root, "symlink-repo");
      yield* fileSystem.makeDirectory(symlinkRepo);
      yield* initRepoWithCommit(symlinkRepo);
      NodeFS.renameSync(path.join(symlinkRepo, ".git"), realExternal);
      NodeFS.symlinkSync(realExternal, path.join(symlinkRepo, ".git"), "dir");
      const symlinkError = yield* Effect.scoped(
        makeGitScratchDirectoryScoped({
          exec: {
            ...exec,
            runGitStdout: () => Effect.succeed(`${path.join(symlinkRepo, ".git")}\n`),
          },
          fileSystem,
          path,
          hostPlatform: "darwin",
          cwd: symlinkRepo,
          operation: "test.symlink",
          prefix: "t3code-commit-index-",
        }),
      ).pipe(Effect.flip);
      assert.equal(symlinkError._tag, "GitCommandError");
      assert.isEmpty(
        NodeFS.readdirSync(realExternal).filter((name) => name.startsWith("t3code-commit-index-")),
      );
    }),
  );

  it.effect("preserves host OS temp directory staging on Linux", () =>
    Effect.gen(function* () {
      const repo = yield* makeTmpDir();
      yield* initRepoWithCommit(repo);
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const exec = yield* makeDirectExec();
      const osTmp = NodeFS.realpathSync(NodeOS.tmpdir());

      yield* Effect.scoped(
        Effect.gen(function* () {
          const patchDir = yield* makeGitScratchDirectoryScoped({
            exec,
            fileSystem,
            path,
            hostPlatform: "linux",
            cwd: repo,
            operation: "test.linux.patch",
            prefix: "t3code-commit-index-",
          });
          const reviewIsolated = yield* makeGitReviewIndexPathScoped({
            exec,
            fileSystem,
            path,
            hostPlatform: "linux",
            cwd: repo,
            isolated: true,
          });
          const reviewCopied = yield* makeGitReviewIndexPathScoped({
            exec,
            fileSystem,
            path,
            hostPlatform: "linux",
            cwd: repo,
            isolated: false,
          });
          assert.isTrue(NodeFS.realpathSync(patchDir).startsWith(osTmp));
          assert.isTrue(NodeFS.realpathSync(NodePath.dirname(reviewIsolated)).startsWith(osTmp));
          assert.isTrue(NodeFS.realpathSync(reviewCopied).startsWith(osTmp));
        }),
      );
      assert.isEmpty(
        NodeFS.readdirSync(path.join(repo, ".git")).filter((name) => name.startsWith("t3code-")),
      );
    }),
  );
});
