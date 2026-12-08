// @effect-diagnostics nodeBuiltinImport:off - realpathSync.native resolves Windows 8.3 short names, which the Effect realPath does not.
import { assert, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { ReviewDiffPreviewInput, type ReviewDiffPreviewResult } from "@exodus/contracts/workspace";
import { makeGitVcsDriverCore } from "../../../../../../src/workspace/source-control/git/driver/GitVcsDriverCore.ts";
import * as GitVcsDriver from "../../../../../../src/workspace/source-control/git/driver/GitVcsDriver.ts";

import {
  git,
  initRepoWithCommit,
  layerServerConfig,
  layerTest,
  makeReviewDiffFileContentsInput,
  makeTmpDir,
  writeTextFile,
} from "../GitVcsDriverCoreHarness.ts";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

it.layer(layerTest)("GitVcsDriver review Changes", (it) => {
  it.effect("Changes combines commits, uncommitted edits, and untracked files", () =>
    Effect.gen(function* () {
      const cwd = yield* makeTmpDir();
      const { initialBranch } = yield* initRepoWithCommit(cwd);
      const driver = yield* GitVcsDriver.GitVcsDriver;
      const sourceFiles = (
        preview: ReviewDiffPreviewResult,
        kind: "working-tree" | "branch-range",
      ) => preview.sources.find((source) => source.kind === kind)!.files;
      yield* git(cwd, ["checkout", "-b", "feature/combined"]);
      yield* writeTextFile(cwd, "README.md", "# test\ncommitted\n");
      yield* git(cwd, ["commit", "-am", "commit edit"]);

      const clean = yield* driver.getReviewDiffPreview({ cwd, baseRef: initialBranch });
      assert.deepStrictEqual(sourceFiles(clean, "working-tree"), []);
      assert.deepStrictEqual(sourceFiles(clean, "branch-range"), [
        {
          path: "README.md",
          previousPath: null,
          changeType: "change",
          additions: 1,
          deletions: 0,
        },
      ]);

      yield* writeTextFile(cwd, "README.md", "# test\ncommitted\ndirty\n");
      yield* writeTextFile(cwd, "new.txt", "new\n");
      const dirty = yield* driver.getReviewDiffPreview({ cwd, baseRef: initialBranch });
      const changes = dirty.sources.find((source) => source.kind === "branch-range")!;
      assert.deepStrictEqual(changes.files, [
        {
          path: "README.md",
          previousPath: null,
          changeType: "change",
          additions: 2,
          deletions: 0,
        },
        { path: "new.txt", previousPath: null, changeType: "new", additions: 1, deletions: 0 },
      ]);
      assert.strictEqual(changes.diff.match(/^diff --git a\/README\.md /gm)?.length, 1);
      assert.include(changes.diff, "+dirty");
      assert.deepStrictEqual(sourceFiles(dirty, "working-tree"), [
        {
          path: "README.md",
          previousPath: null,
          changeType: "change",
          additions: 1,
          deletions: 0,
        },
        { path: "new.txt", previousPath: null, changeType: "new", additions: 1, deletions: 0 },
      ]);
    }),
  );

  it.effect("reads opposite sides of a partially staged file without rewriting the index", () =>
    Effect.gen(function* () {
      const cwd = yield* makeTmpDir();
      yield* initRepoWithCommit(cwd);
      const driver = yield* GitVcsDriver.GitVcsDriver;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      yield* writeTextFile(cwd, "partially-staged.txt", "original\n");
      yield* git(cwd, ["add", "--", "partially-staged.txt"]);
      yield* git(cwd, ["commit", "-m", "add scoped diff fixture"]);
      yield* writeTextFile(cwd, "partially-staged.txt", "staged\n");
      yield* git(cwd, ["add", "--", "partially-staged.txt"]);
      yield* writeTextFile(cwd, "partially-staged.txt", "original\n");
      const indexPath = path.join(cwd, ".git", "index");
      const aggregate = yield* driver.getReviewDiffPreview({ cwd, sourceKind: "working-tree" });
      const beforeIndex = yield* fs.readFile(indexPath);
      const request = {
        cwd,
        file: {
          path: "partially-staged.txt",
          previousPath: null,
          sourceKind: "working-tree",
        },
      } as const;
      const staged = yield* driver.getReviewDiffPreview({
        ...request,
        file: { ...request.file, comparison: "head-index" },
      });
      const unstaged = yield* driver.getReviewDiffPreview({
        ...request,
        file: { ...request.file, comparison: "index-worktree" },
      });
      const stagedSource = staged.sources[0]!;
      const unstagedSource = unstaged.sources[0]!;
      assert.strictEqual(aggregate.sources[0]?.comparison, undefined);
      assert.strictEqual(aggregate.sources[0]?.diff, "");
      assert.strictEqual(stagedSource.comparison, "head-index");
      assert.include(stagedSource.diff, "-original\n+staged");
      assert.strictEqual(unstagedSource.comparison, "index-worktree");
      assert.include(unstagedSource.diff, "-staged\n+original");
      for (const source of [stagedSource, unstagedSource]) {
        assert.deepStrictEqual(source.files, [
          {
            path: "partially-staged.txt",
            previousPath: null,
            changeType: "change",
            additions: 1,
            deletions: 1,
          },
        ]);
      }
      assert.deepStrictEqual(yield* fs.readFile(indexPath), beforeIndex);
    }),
  );

  it.effect("binds an index comparison to one exact tracked file", () =>
    Effect.gen(function* () {
      const cwd = yield* makeTmpDir();
      yield* initRepoWithCommit(cwd);
      const driver = yield* GitVcsDriver.GitVcsDriver;
      yield* writeTextFile(cwd, "untouched.txt", "keep\n");
      yield* writeTextFile(cwd, "a[1].txt", "old\n");
      yield* git(cwd, ["add", "--", "untouched.txt", "a[1].txt"]);
      yield* git(cwd, ["commit", "-m", "add literal paths"]);
      yield* writeTextFile(cwd, "a[1].txt", "new\n");
      yield* writeTextFile(cwd, "untouched.txt", "also changed\n");
      yield* writeTextFile(cwd, "a1.txt", "untracked\n");
      const request = {
        cwd,
        file: {
          path: "a[1].txt",
          previousPath: null,
          sourceKind: "working-tree",
          comparison: "index-worktree",
        },
      } as const;

      const result = yield* driver.getReviewDiffPreview(request);
      assert.deepStrictEqual(
        result.sources[0]?.files?.map((file) => file.path),
        ["a[1].txt"],
      );
      const unrelated = yield* Effect.flip(
        driver.getReviewDiffPreview({
          ...request,
          file: { ...request.file, previousPath: "untouched.txt" },
        }),
      );
      assert.include(unrelated.detail, "did not resolve the selected file");
      const untracked = yield* Effect.flip(
        driver.getReviewDiffPreview({ ...request, file: { ...request.file, path: "a1.txt" } }),
      );
      assert.include(untracked.detail, "no single entry");
      const revision = yield* Effect.flip(
        driver.getReviewDiffPreview({ ...request, baseRef: "HEAD" }),
      );
      assert.include(revision.detail, "without revision selectors");
    }),
  );

  it.effect("retains index scope for a staged rename and an unstaged destination edit", () =>
    Effect.gen(function* () {
      const cwd = yield* makeTmpDir();
      yield* initRepoWithCommit(cwd);
      const driver = yield* GitVcsDriver.GitVcsDriver;
      yield* git(cwd, ["mv", "README.md", "RENAMED.md"]);
      yield* writeTextFile(cwd, "RENAMED.md", "# test\nnew worktree line\n");
      const request = {
        cwd,
        file: {
          path: "RENAMED.md",
          previousPath: "README.md",
          sourceKind: "working-tree",
        },
      } as const;
      const staged = yield* driver.getReviewDiffPreview({
        ...request,
        file: { ...request.file, comparison: "head-index" },
      });
      assert.include(staged.sources[0]!.diff, "rename to RENAMED.md");
      assert.notInclude(staged.sources[0]!.diff, "new worktree line");
      assert.deepStrictEqual(
        staged.sources[0]?.files?.map((entry) => entry.previousPath),
        ["README.md"],
      );
      const unstaged = yield* driver.getReviewDiffPreview({
        ...request,
        file: { ...request.file, comparison: "index-worktree" },
      });
      assert.include(unstaged.sources[0]!.diff, "+new worktree line");
      assert.deepStrictEqual(
        unstaged.sources[0]?.files?.map((entry) => entry.previousPath),
        [null],
      );
    }),
  );

  it.effect(
    "reads a staged file before HEAD exists and preserves an empty tracked comparison",
    () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        yield* git(cwd, ["init"]);
        const driver = yield* GitVcsDriver.GitVcsDriver;
        yield* writeTextFile(cwd, "new.txt", "in the index\n");
        yield* git(cwd, ["add", "--", "new.txt"]);
        const request = {
          cwd,
          file: { path: "new.txt", previousPath: null, sourceKind: "working-tree" },
        } as const;
        const staged = yield* driver.getReviewDiffPreview({
          ...request,
          file: { ...request.file, comparison: "head-index" },
        });
        assert.include(staged.sources[0]!.diff, "+in the index");
        assert.strictEqual(staged.sources[0]?.files?.[0]?.changeType, "new");
        const unstaged = yield* driver.getReviewDiffPreview({
          ...request,
          file: { ...request.file, comparison: "index-worktree" },
        });
        assert.strictEqual(unstaged.sources[0]?.comparison, "index-worktree");
        assert.strictEqual(unstaged.sources[0]?.diff, "");
        assert.deepStrictEqual(unstaged.sources[0]?.files, []);
      }),
  );

  it.effect("does not give an unmerged file a misleading one-sided patch", () =>
    Effect.gen(function* () {
      const cwd = yield* makeTmpDir();
      const { initialBranch } = yield* initRepoWithCommit(cwd);
      const driver = yield* GitVcsDriver.GitVcsDriver;
      yield* git(cwd, ["checkout", "-b", "scoped-conflict"]);
      yield* writeTextFile(cwd, "README.md", "side\n");
      yield* git(cwd, ["commit", "-am", "side"]);
      yield* git(cwd, ["checkout", initialBranch]);
      yield* writeTextFile(cwd, "README.md", "main\n");
      yield* git(cwd, ["commit", "-am", "main"]);
      yield* Effect.flip(git(cwd, ["merge", "scoped-conflict"]));
      for (const comparison of ["head-index", "index-worktree"] as const) {
        const error = yield* Effect.flip(
          driver.getReviewDiffPreview({
            cwd,
            file: { path: "README.md", previousPath: null, sourceKind: "working-tree", comparison },
          }),
        );
        assert.strictEqual(error.operation, "GitVcsDriver.getReviewDiffPreview.indexScope");
      }
    }),
  );

  it("only decodes named index comparisons, never caller-provided revisions", () => {
    const decode = Schema.decodeUnknownSync(ReviewDiffPreviewInput);
    const request = {
      cwd: "/repo",
      file: { path: "a.txt", previousPath: null, sourceKind: "working-tree" },
    };
    assert.strictEqual(decode(request).file?.comparison, undefined);
    for (const comparison of ["head-index", "index-worktree"]) {
      assert.strictEqual(
        decode({ ...request, file: { ...request.file, comparison } }).file?.comparison,
        comparison,
      );
    }
    assert.throws(() => decode({ ...request, file: { ...request.file, comparison: "--cached" } }));
  });

  it.effect("Changes on the default branch compares with its remote copy", () =>
    Effect.gen(function* () {
      const cwd = yield* makeTmpDir();
      const remote = yield* makeTmpDir();
      yield* initRepoWithCommit(cwd);
      const driver = yield* GitVcsDriver.GitVcsDriver;
      yield* git(cwd, ["branch", "-M", "main"]);
      yield* writeTextFile(cwd, "unpushed.txt", "unpushed\n");
      yield* git(cwd, ["add", "unpushed.txt"]);
      yield* git(cwd, ["commit", "-m", "unpushed"]);

      const local = yield* driver.getReviewDiffPreview({ cwd });
      const localChanges = local.sources.find((source) => source.kind === "branch-range")!;
      assert.isNull(localChanges.baseRef);
      assert.deepStrictEqual(localChanges.files, []);

      yield* git(remote, ["init", "--bare"]);
      yield* git(cwd, ["remote", "add", "origin", remote]);
      yield* git(cwd, ["push", "origin", "HEAD~1:refs/heads/main"]);
      yield* git(cwd, ["fetch", "origin"]);
      const preview = yield* driver.getReviewDiffPreview({ cwd });
      const changes = preview.sources.find((source) => source.kind === "branch-range")!;
      assert.strictEqual(changes.baseRef, "origin/main");
      assert.deepStrictEqual(changes.files, [
        {
          path: "unpushed.txt",
          previousPath: null,
          changeType: "new",
          additions: 1,
          deletions: 0,
        },
      ]);
    }),
  );

  it.effect("honors configured remote-qualified bases for Changes and ahead counts", () =>
    Effect.gen(function* () {
      const cwd = yield* makeTmpDir();
      const fork = yield* makeTmpDir();
      const upstream = yield* makeTmpDir();
      yield* initRepoWithCommit(cwd);
      const driver = yield* GitVcsDriver.GitVcsDriver;
      yield* git(cwd, ["branch", "-M", "main"]);
      yield* git(fork, ["init", "--bare"]);
      yield* git(upstream, ["init", "--bare"]);
      yield* git(cwd, ["remote", "add", "origin", fork]);
      yield* git(cwd, ["remote", "add", "upstream", upstream]);
      yield* git(cwd, ["remote", "add", "canonical/team", upstream]);
      yield* git(cwd, ["push", "origin", "main"]);
      yield* writeTextFile(cwd, "upstream.txt", "unrelated upstream work\n");
      yield* git(cwd, ["add", "upstream.txt"]);
      yield* git(cwd, ["commit", "-m", "upstream work"]);
      yield* git(cwd, ["push", "upstream", "main"]);
      yield* git(cwd, ["fetch", "canonical/team"]);
      yield* git(cwd, ["branch", "release/v2"]);
      yield* git(cwd, ["checkout", "-b", "feature/configured-base"]);
      yield* writeTextFile(cwd, "feature.txt", "intended branch change\n");
      yield* git(cwd, ["add", "feature.txt"]);
      yield* git(cwd, ["commit", "-m", "feature work"]);

      for (const baseRef of ["upstream/main", "canonical/team/main", "release/v2"]) {
        yield* git(cwd, ["config", "branch.feature/configured-base.gh-merge-base", baseRef]);
        const status = yield* driver.statusDetailsLocal(cwd, { includeBranchChanges: true });
        assert.deepStrictEqual(status.branchChanges, { baseRef, insertions: 1, deletions: 0 });
        assert.strictEqual(status.aheadCount, 1);
        const preview = yield* driver.getReviewDiffPreview({ cwd });
        const changes = preview.sources.find((source) => source.kind === "branch-range")!;
        assert.strictEqual(changes.baseRef, baseRef);
        assert.deepStrictEqual(changes.files, [
          {
            path: "feature.txt",
            previousPath: null,
            changeType: "new",
            additions: 1,
            deletions: 0,
          },
        ]);
      }

      for (const baseRef of ["origin/main", "upstream/missing", "main"]) {
        yield* git(cwd, ["config", "branch.feature/configured-base.gh-merge-base", baseRef]);
        const status = yield* driver.statusDetailsLocal(cwd, { includeBranchChanges: true });
        assert.deepStrictEqual(status.branchChanges, {
          baseRef: "origin/main",
          insertions: 2,
          deletions: 0,
        });
        assert.strictEqual(status.aheadCount, 2);
      }

      yield* git(cwd, [
        "config",
        "branch.feature/configured-base.gh-merge-base",
        "refs/remotes/upstream/main",
      ]);
      yield* writeTextFile(cwd, "upstream.txt", "feature edits upstream file\n");
      for (const shadowRef of ["refs/heads/upstream/main", "refs/tags/upstream/main"]) {
        yield* git(cwd, ["update-ref", shadowRef, "HEAD~2"]);
        const status = yield* driver.statusDetailsLocal(cwd, { includeBranchChanges: true });
        assert.deepStrictEqual(status.branchChanges, {
          baseRef: "refs/remotes/upstream/main",
          insertions: 2,
          deletions: 1,
        });
        assert.strictEqual(status.aheadCount, 1);
        const preview = yield* driver.getReviewDiffPreview({ cwd });
        const changes = preview.sources.find((source) => source.kind === "branch-range")!;
        assert.strictEqual(changes.baseRef, "refs/remotes/upstream/main");
        assert.deepStrictEqual(changes.files, [
          {
            path: "feature.txt",
            previousPath: null,
            changeType: "new",
            additions: 1,
            deletions: 0,
          },
          {
            path: "upstream.txt",
            previousPath: null,
            changeType: "change",
            additions: 1,
            deletions: 1,
          },
        ]);
        const contents = yield* driver.getReviewDiffFileContents(
          makeReviewDiffFileContentsInput(cwd, {
            sourceKind: "branch-range",
            baseRef: changes.baseRef,
            headRef: "feature/configured-base",
            oldPath: "upstream.txt",
            newPath: "upstream.txt",
          }),
        );
        assert.deepStrictEqual(contents, {
          oldContents: "unrelated upstream work\n",
          newContents: "feature edits upstream file\n",
        });
        yield* git(cwd, ["update-ref", "-d", shadowRef]);
      }
    }),
  );

  it.effect("compares a plain recorded base with the remote that base branch tracks", () =>
    Effect.gen(function* () {
      const cwd = yield* makeTmpDir();
      const fork = yield* makeTmpDir();
      const upstream = yield* makeTmpDir();
      yield* initRepoWithCommit(cwd);
      const driver = yield* GitVcsDriver.GitVcsDriver;
      yield* git(cwd, ["branch", "-M", "main"]);
      yield* git(fork, ["init", "--bare"]);
      yield* git(upstream, ["init", "--bare"]);
      yield* git(cwd, ["remote", "add", "origin", fork]);
      yield* git(cwd, ["remote", "add", "upstream", upstream]);
      yield* git(cwd, ["push", "origin", "main"]);
      yield* writeTextFile(cwd, "upstream.txt", "unrelated upstream work\n");
      yield* git(cwd, ["add", "upstream.txt"]);
      yield* git(cwd, ["commit", "-m", "upstream work"]);
      yield* git(cwd, ["push", "-u", "upstream", "main"]);
      yield* git(cwd, ["checkout", "-b", "feature/from-local-main"]);
      yield* git(cwd, ["config", "branch.feature/from-local-main.t3-merge-base", "main"]);
      yield* writeTextFile(cwd, "feature.txt", "intended branch change\n");
      yield* git(cwd, ["add", "feature.txt"]);
      yield* git(cwd, ["commit", "-m", "feature work"]);

      const status = yield* driver.statusDetailsLocal(cwd, { includeBranchChanges: true });
      assert.deepStrictEqual(status.branchChanges, {
        baseRef: "upstream/main",
        insertions: 1,
        deletions: 0,
      });
      assert.strictEqual(status.aheadCount, 1);
      const preview = yield* driver.getReviewDiffPreview({ cwd });
      const changes = preview.sources.find((source) => source.kind === "branch-range")!;
      assert.strictEqual(changes.baseRef, "upstream/main");
      assert.deepStrictEqual(
        changes.files?.map((file) => file.path),
        ["feature.txt"],
      );
    }),
  );

  it.effect("does not guess a Changes base for a branch renamed during the status read", () =>
    Effect.gen(function* () {
      const cwd = yield* makeTmpDir();
      const fork = yield* makeTmpDir();
      const upstream = yield* makeTmpDir();
      yield* initRepoWithCommit(cwd);
      yield* git(cwd, ["branch", "-M", "main"]);
      yield* git(fork, ["init", "--bare"]);
      yield* git(upstream, ["init", "--bare"]);
      yield* git(cwd, ["remote", "add", "origin", fork]);
      yield* git(cwd, ["remote", "add", "upstream", upstream]);
      yield* git(cwd, ["push", "origin", "main"]);
      yield* writeTextFile(cwd, "upstream.txt", "work missing from the fork\n");
      yield* git(cwd, ["add", "upstream.txt"]);
      yield* git(cwd, ["commit", "-m", "upstream work"]);
      yield* git(cwd, ["push", "upstream", "main"]);
      yield* git(cwd, ["fetch", "origin"]);
      yield* git(cwd, ["fetch", "upstream"]);
      yield* git(cwd, ["checkout", "-b", "t3/temporary"]);
      yield* git(cwd, ["config", "branch.t3/temporary.t3-merge-base", "main"]);
      yield* git(cwd, [
        "config",
        "branch.t3/temporary.t3-merge-base-ref",
        "refs/remotes/upstream/main",
      ]);
      yield* writeTextFile(cwd, "feature.txt", "thread work\n");

      const outer = yield* GitVcsDriver.GitVcsDriver;
      const delegate = yield* ChildProcessSpawner.ChildProcessSpawner;
      const renameClaimed = yield* Ref.make(false);
      const renamed = yield* Deferred.make<void>();
      // Rename after `git status` has read HEAD, as the thread launcher does after the first turn.
      // Base config reads start only after status completes; hold every one until the rename lands.
      const spawner = ChildProcessSpawner.make((command) =>
        Effect.gen(function* () {
          if (
            ChildProcess.isStandardCommand(command) &&
            command.args[0] === "config" &&
            !command.args.includes("status.showUntrackedFiles")
          ) {
            if (!(yield* Ref.getAndSet(renameClaimed, true))) {
              yield* git(cwd, ["branch", "-m", "t3/temporary", "feature/named"]).pipe(
                Effect.provideService(GitVcsDriver.GitVcsDriver, outer),
                Effect.orDie,
              );
              yield* Deferred.succeed(renamed, undefined);
            }
            yield* Deferred.await(renamed);
          }
          return yield* delegate.spawn(command);
        }),
      );
      const driver = yield* makeGitVcsDriverCore().pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.provide(layerServerConfig),
      );

      const status = yield* driver.statusDetailsLocal(cwd, { includeBranchChanges: true });

      assert.strictEqual(status.branch, "t3/temporary");
      assert.deepStrictEqual(status.branchChanges, {
        baseRef: null,
        insertions: 1,
        deletions: 0,
      });
    }),
  );

  it.effect("keeps local branch bases consistent when tags share their names", () =>
    Effect.gen(function* () {
      const cwd = yield* makeTmpDir();
      yield* initRepoWithCommit(cwd);
      const driver = yield* GitVcsDriver.GitVcsDriver;
      yield* git(cwd, ["branch", "-M", "main"]);
      const initialCommit = yield* git(cwd, ["rev-parse", "HEAD"]);
      yield* git(cwd, ["update-ref", "refs/tags/main", initialCommit]);
      yield* git(cwd, ["update-ref", "refs/tags/release/v2", initialCommit]);
      yield* writeTextFile(cwd, "README.md", "# test\nbase work\n");
      yield* git(cwd, ["commit", "-am", "base work"]);
      yield* git(cwd, ["branch", "release/v2", "HEAD"]);
      yield* git(cwd, ["checkout", "-b", "feature/local-base", "HEAD"]);
      yield* writeTextFile(cwd, "README.md", "# test\nbase work\nfeature work\n");
      yield* git(cwd, ["commit", "-am", "feature work"]);

      for (const configuredBase of [undefined, "main", "release/v2"]) {
        if (configuredBase !== undefined) {
          yield* git(cwd, ["config", "branch.feature/local-base.gh-merge-base", configuredBase]);
        }
        const baseRef = configuredBase ?? "main";
        const status = yield* driver.statusDetailsLocal(cwd, { includeBranchChanges: true });
        assert.deepStrictEqual(status.branchChanges, { baseRef, insertions: 1, deletions: 0 });
        assert.strictEqual(status.aheadCount, 1);
        const preview = yield* driver.getReviewDiffPreview({ cwd });
        const changes = preview.sources.find((source) => source.kind === "branch-range")!;
        assert.strictEqual(changes.baseRef, baseRef);
        assert.deepStrictEqual(changes.files, [
          {
            path: "README.md",
            previousPath: null,
            changeType: "change",
            additions: 1,
            deletions: 0,
          },
        ]);
        const scoped = yield* driver.getReviewDiffPreview({
          cwd,
          baseRef,
          file: { path: "README.md", previousPath: null, sourceKind: "branch-range" },
        });
        const scopedChanges = scoped.sources.find((source) => source.kind === "branch-range")!;
        assert.deepStrictEqual(scopedChanges.files, changes.files);
        assert.strictEqual(scopedChanges.diff, changes.diff);
        const contents = yield* driver.getReviewDiffFileContents(
          makeReviewDiffFileContentsInput(cwd, {
            sourceKind: "branch-range",
            baseRef: changes.baseRef,
            headRef: "feature/local-base",
          }),
        );
        assert.deepStrictEqual(contents, {
          oldContents: "# test\nbase work\n",
          newContents: "# test\nbase work\nfeature work\n",
        });
      }

      for (const baseRef of ["refs/tags/main", initialCommit, "HEAD~2"]) {
        const contents = yield* driver.getReviewDiffFileContents(
          makeReviewDiffFileContentsInput(cwd, {
            sourceKind: "branch-range",
            baseRef,
            headRef: "feature/local-base",
          }),
        );
        assert.strictEqual(contents.oldContents, "# test\n");
      }
    }),
  );

  it.effect("Changes accepts an explicit base on a detached HEAD and rejects a bad one", () =>
    Effect.gen(function* () {
      const cwd = yield* makeTmpDir();
      const { initialBranch } = yield* initRepoWithCommit(cwd);
      const driver = yield* GitVcsDriver.GitVcsDriver;
      yield* git(cwd, ["checkout", "--detach"]);
      yield* writeTextFile(cwd, "detached.txt", "detached\n");
      yield* git(cwd, ["add", "detached.txt"]);
      yield* git(cwd, ["commit", "-m", "detached work"]);

      const explicit = yield* driver.getReviewDiffPreview({ cwd, baseRef: initialBranch });
      assert.deepStrictEqual(
        explicit.sources.find((source) => source.kind === "branch-range")!.files,
        [
          {
            path: "detached.txt",
            previousPath: null,
            changeType: "new",
            additions: 1,
            deletions: 0,
          },
        ],
      );
      const implicit = yield* driver.getReviewDiffPreview({ cwd });
      assert.deepStrictEqual(
        implicit.sources.find((source) => source.kind === "branch-range")!.files,
        [],
      );
      const error = yield* driver
        .getReviewDiffPreview({ cwd, baseRef: "missing-base" })
        .pipe(Effect.flip);
      assert.strictEqual(error.operation, "GitVcsDriver.resolveReviewMergeBase");
    }),
  );

  it.effect("Changes compares with the empty tree before the first commit", () =>
    Effect.gen(function* () {
      const upstream = yield* makeTmpDir();
      yield* initRepoWithCommit(upstream);
      yield* git(upstream, ["branch", "-M", "main"]);
      const cwd = yield* makeTmpDir();
      const driver = yield* GitVcsDriver.GitVcsDriver;
      yield* git(cwd, ["init", "-b", "main"]);
      yield* git(cwd, ["remote", "add", "origin", upstream]);
      yield* git(cwd, ["fetch", "origin"]);
      yield* writeTextFile(cwd, "new.txt", "one\ntwo\n");

      const preview = yield* driver.getReviewDiffPreview({ cwd });
      const changes = preview.sources.find((source) => source.kind === "branch-range")!;
      assert.isNull(changes.baseRef);
      assert.deepStrictEqual(changes.files, [
        { path: "new.txt", previousPath: null, changeType: "new", additions: 2, deletions: 0 },
      ]);
      const status = yield* driver.statusDetailsLocal(cwd, { includeBranchChanges: true });
      assert.deepStrictEqual(status.branchChanges, {
        baseRef: null,
        insertions: 2,
        deletions: 0,
      });
    }),
  );

  it.effect("Changes does not show newer base commits as deletions", () =>
    Effect.gen(function* () {
      const cwd = yield* makeTmpDir();
      const { initialBranch } = yield* initRepoWithCommit(cwd);
      const driver = yield* GitVcsDriver.GitVcsDriver;
      yield* git(cwd, ["checkout", "-b", "feature/rebased"]);
      yield* writeTextFile(cwd, "feature.txt", "feature\n");
      yield* git(cwd, ["add", "feature.txt"]);
      yield* git(cwd, ["commit", "-m", "feature work"]);
      yield* git(cwd, ["checkout", initialBranch]);
      yield* writeTextFile(cwd, "upstream.txt", "upstream\n");
      yield* git(cwd, ["add", "upstream.txt"]);
      yield* git(cwd, ["commit", "-m", "base moves"]);
      yield* git(cwd, ["checkout", "feature/rebased"]);

      for (const rebase of [false, true]) {
        if (rebase) yield* git(cwd, ["rebase", initialBranch]);
        const preview = yield* driver.getReviewDiffPreview({ cwd, baseRef: initialBranch });
        assert.deepStrictEqual(
          preview.sources.find((source) => source.kind === "branch-range")!.files,
          [
            {
              path: "feature.txt",
              previousPath: null,
              changeType: "new",
              additions: 1,
              deletions: 0,
            },
          ],
        );
      }
    }),
  );

  it.effect("keeps an oversized untracked file out of the review diff", () =>
    Effect.gen(function* () {
      const cwd = yield* makeTmpDir();
      yield* initRepoWithCommit(cwd);
      const driver = yield* GitVcsDriver.GitVcsDriver;
      const fileSystem = yield* FileSystem.FileSystem;
      const pathService = yield* Path.Path;
      yield* writeTextFile(cwd, "README.md", "# tracked change\n");
      yield* writeTextFile(cwd, "ordinary.txt", "new\n");
      yield* writeTextFile(cwd, "large.data", "");
      // Sparse: the logical size is over the budget without allocating it.
      yield* fileSystem.truncate(pathService.join(cwd, "large.data"), 257 * 1024 * 1024);

      const preview = yield* driver.getReviewDiffPreview({ cwd, metadataOnly: true });

      const source = preview.sources.find((source) => source.kind === "working-tree")!;
      assert.isUndefined(source.files);
      assert.isUndefined(source.patchesDeferred);
      assert.isTrue(source.truncated);
      assert.include(source.diff, "+# tracked change");
      assert.include(source.diff, "b/ordinary.txt");
      assert.notInclude(source.diff, "large.data");
    }),
  );
});
