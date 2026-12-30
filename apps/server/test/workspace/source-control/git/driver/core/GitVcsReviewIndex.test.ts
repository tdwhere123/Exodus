// @effect-diagnostics nodeBuiltinImport:off - realpathSync.native resolves Windows 8.3 short names, which the Effect realPath does not.
import * as NodeFS from "node:fs";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Fiber from "effect/Fiber";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as TestClock from "effect/testing/TestClock";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { makeGitVcsDriverCore } from "../../../../../../src/workspace/source-control/git/driver/GitVcsDriverCore.ts";
import * as GitVcsDriver from "../../../../../../src/workspace/source-control/git/driver/GitVcsDriver.ts";

import {
  git,
  gitWithStdin,
  initRepoWithCommit,
  layerServerConfig,
  layerTest,
  makeSuccessfulHandle,
  makeTmpDir,
  writeTextFile,
} from "../GitVcsDriverCoreHarness.ts";
import { initDesktopRepoWithWorktree, makeDesktopContainerDriver } from "./GitVcsDesktopHarness.ts";

it.layer(layerTest)("branch change totals after a failed read", (it) => {
  it.effect("do not list untracked files again on every status read", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const cwd = yield* makeTmpDir("git-untracked-totals-");
      yield* initRepoWithCommit(cwd);
      const many = path.join(cwd, "many");
      yield* fs.makeDirectory(many);
      yield* Effect.forEach(
        Array.from({ length: 5_001 }, (_, index) => index),
        (index) => fs.writeFileString(path.join(many, `file-${index}`), ""),
        { concurrency: 64, discard: true },
      );

      let listings = 0;
      const delegate = yield* ChildProcessSpawner.ChildProcessSpawner;
      const spawner = ChildProcessSpawner.make((command) =>
        Effect.suspend(() => {
          if (
            ChildProcess.isStandardCommand(command) &&
            command.args.includes("ls-files") &&
            command.args.includes("--others")
          )
            listings++;
          return delegate.spawn(command);
        }),
      );
      const driver = yield* makeGitVcsDriverCore().pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.provide(layerServerConfig),
      );
      const read = driver.statusDetailsLocal(cwd, { includeBranchChanges: true });

      assert.strictEqual((yield* read).branchChanges, undefined, "too many files to count");
      assert.strictEqual(listings, 1);
      yield* read;
      yield* read;
      assert.strictEqual(listings, 1, "the failed listing is not repeated within the backoff");

      yield* TestClock.adjust("1 minute");
      yield* read;
      assert.strictEqual(listings, 2, "it is retried once the backoff passes");
      yield* TestClock.adjust("1 minute");
      yield* read;
      assert.strictEqual(listings, 2, "and the next backoff is longer");

      // A change at the untracked-roots level scans again at once and counts again.
      yield* fs.remove(many, { recursive: true });
      yield* writeTextFile(cwd, "notes.txt", "one\ntwo\n");
      const status = yield* read;
      assert.strictEqual(listings, 3);
      assert.deepStrictEqual(status.branchChanges, { baseRef: null, insertions: 2, deletions: 0 });
    }),
  );

  it.effect("back off a timed-out branch diff until it expires or HEAD moves", () =>
    Effect.gen(function* () {
      const cwd = yield* makeTmpDir("git-branch-totals-timeout-");
      yield* initRepoWithCommit(cwd);
      yield* git(cwd, ["branch", "-M", "main"]);
      yield* git(cwd, ["checkout", "-b", "feature"]);
      yield* writeTextFile(cwd, "feature.txt", "one\n");
      yield* git(cwd, ["add", "feature.txt"]);
      yield* git(cwd, ["commit", "-m", "feature"]);

      let diffs = 0;
      let hang = true;
      const diffStarted = yield* Queue.unbounded<void>();
      const delegate = yield* ChildProcessSpawner.ChildProcessSpawner;
      const spawner = ChildProcessSpawner.make((command) =>
        Effect.suspend(() => {
          // Status diffs the working tree against HEAD; the branch totals diff the merge base.
          if (
            !ChildProcess.isStandardCommand(command) ||
            !command.args.includes("diff-index") ||
            command.args.includes("HEAD")
          ) {
            return delegate.spawn(command);
          }
          diffs++;
          if (!hang) return delegate.spawn(command);
          return Queue.offer(diffStarted, undefined).pipe(
            Effect.as(
              ChildProcessSpawner.makeHandle({
                ...makeSuccessfulHandle(""),
                isRunning: Effect.succeed(true),
                exitCode: Effect.never,
              }),
            ),
          );
        }),
      );
      const driver = yield* makeGitVcsDriverCore().pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.provide(layerServerConfig),
      );
      const read = driver.statusDetailsLocal(cwd, { includeBranchChanges: true });

      const first = yield* read.pipe(Effect.forkChild);
      yield* Queue.take(diffStarted);
      yield* TestClock.adjust("30 seconds");
      assert.strictEqual((yield* Fiber.join(first)).branchChanges, undefined);
      assert.strictEqual(diffs, 1);
      assert.strictEqual((yield* read).branchChanges, undefined);
      assert.strictEqual(diffs, 1, "the same HEAD and base are not diffed within the backoff");

      hang = false;
      yield* TestClock.adjust("1 minute");
      assert.deepStrictEqual((yield* read).branchChanges, {
        baseRef: "main",
        insertions: 1,
        deletions: 0,
      });
      assert.strictEqual(diffs, 2, "it is retried once the backoff passes");

      hang = true;
      const again = yield* read.pipe(Effect.forkChild);
      yield* Queue.take(diffStarted);
      yield* TestClock.adjust("30 seconds");
      yield* Fiber.join(again);
      yield* read;
      assert.strictEqual(diffs, 3);

      hang = false;
      yield* writeTextFile(cwd, "feature.txt", "one\ntwo\n");
      yield* git(cwd, ["commit", "-am", "more"]);
      const status = yield* read;
      assert.strictEqual(diffs, 4, "a new HEAD diffs again within the backoff");
      assert.deepStrictEqual(status.branchChanges, {
        baseRef: "main",
        insertions: 2,
        deletions: 0,
      });
    }),
  );
});

it.layer(layerTest)("GitVcsDriver review untracked index", (it) => {
  it.effect(
    "reads local and remote history without changing HEAD and rejects missing branches",
    () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        const { initialBranch } = yield* initRepoWithCommit(cwd);
        const driver = yield* GitVcsDriver.GitVcsDriver;
        const history = (scope: "local" | "remote", branch?: string) =>
          driver.getReviewBranchCommits({ cwd, history: { scope, ...(branch ? { branch } : {}) } });
        const root = yield* git(cwd, ["rev-parse", "HEAD"]);
        assert.deepStrictEqual((yield* history("remote")).commits, []);
        yield* git(cwd, ["checkout", "-b", "feature/docs"]);
        yield* git(cwd, ["commit", "--allow-empty", "-m", "docs"]);
        const tip = yield* git(cwd, ["rev-parse", "HEAD"]);
        yield* git(cwd, ["update-ref", "refs/remotes/origin/docs", tip]);
        yield* git(cwd, ["tag", "-a", "v1.0", "-m", "release", tip]);
        yield* git(cwd, ["tag", "preview", tip]);
        yield* git(cwd, ["checkout", initialBranch]);
        const local = yield* history("local");
        assert.deepStrictEqual(local.commits[0]?.refs, [
          { kind: "local", name: "feature/docs" },
          { kind: "remote", name: "origin/docs" },
          { kind: "tag", name: "preview" },
          { kind: "tag", name: "v1.0" },
        ]);
        assert.deepStrictEqual(local.commits[1]?.refs, [{ kind: "head", name: initialBranch }]);
        assert.deepStrictEqual(
          local.commits.map((c) => [c.sha, c.parents, c.isHead]),
          [
            [tip, [root], false],
            [root, [], true],
          ],
        );
        assert.deepStrictEqual(
          (yield* history("local", initialBranch)).commits.map((c) => c.sha),
          [root],
        );
        assert.deepStrictEqual((yield* history("remote", "origin/docs")).commits, local.commits);
        assert.deepStrictEqual((yield* history("remote")).commits, local.commits);
        assert.isTrue(yield* Effect.isFailure(history("remote", "feature/docs")));
        assert.strictEqual(yield* git(cwd, ["rev-parse", "HEAD"]), root);
      }),
  );

  it.effect("lists the branch's commits newest first, at most 100, and flags the rest", () =>
    Effect.gen(function* () {
      const cwd = yield* makeTmpDir();
      const { initialBranch } = yield* initRepoWithCommit(cwd);
      const driver = yield* GitVcsDriver.GitVcsDriver;
      yield* git(cwd, ["checkout", "-b", "feature/commits"]);
      const parent = yield* git(cwd, ["rev-parse", "HEAD"]);
      yield* gitWithStdin(
        cwd,
        ["fast-import", "--quiet"],
        Array.from({ length: 202 }, (_, index) => {
          const message = `feature ${index}`;
          return [
            "commit refs/heads/feature/commits",
            `committer Test <test@test.com> ${1_700_000_000 + index} +0000`,
            `data ${Buffer.byteLength(message)}`,
            message,
            ...(index === 0 ? [`from ${parent}`] : []),
            "",
          ].join("\n");
        }).join(""),
      );

      const result = yield* driver.getReviewBranchCommits({ cwd, baseRef: initialBranch });
      assert.strictEqual(result.truncated, true);
      assert.strictEqual(result.commits.length, 100);
      assert.strictEqual(result.commits[0]?.sha, yield* git(cwd, ["rev-parse", "HEAD"]));
      assert.deepStrictEqual(
        [result.commits[0]?.subject, result.commits[99]?.subject],
        ["feature 201", "feature 102"],
      );
      const filter = { scope: "local" as const, branch: "feature/commits" };
      const first = yield* driver.getReviewBranchCommits({ cwd, history: filter });
      const cursor = first.historyPage!.nextCursor!;
      assert.equal(cursor.offset, 100);
      const second = yield* driver.getReviewBranchCommits({ cwd, history: { ...filter, cursor } });
      const last = yield* driver.getReviewBranchCommits({
        cwd,
        history: {
          ...filter,
          cursor: second.historyPage!.nextCursor!,
        },
      });
      assert.deepStrictEqual(
        [first.commits.length, second.commits.length, last.commits.length],
        [100, 100, 3],
      );
      assert.isNull(last.historyPage?.nextCursor);
      assert.isFalse(last.truncated);
      const hashes = [...first.commits, ...second.commits, ...last.commits].map(
        (commit) => commit.sha,
      );
      assert.deepStrictEqual(
        hashes,
        (yield* git(cwd, ["log", "--topo-order", "--format=%H"])).split("\n"),
      );
      const switched = yield* driver.getReviewBranchCommits({
        cwd,
        history: { scope: "local", cursor },
      });
      assert.isTrue(switched.historyPage?.changed);
      assert.lengthOf(switched.commits, 0);
      const changedBoundary = yield* driver.getReviewBranchCommits({
        cwd,
        history: {
          ...filter,
          cursor: { ...cursor, previousSha: parent },
        },
      });
      assert.isTrue(changedBoundary.historyPage?.changed);
      yield* git(cwd, ["commit", "--allow-empty", "-m", "arrived between pages"]);
      const stale = yield* driver.getReviewBranchCommits({ cwd, history: { ...filter, cursor } });
      assert.isTrue(stale.historyPage?.changed);
      assert.lengthOf(stale.commits, 0);
      const reloaded = yield* driver.getReviewBranchCommits({ cwd, history: filter });
      assert.equal(reloaded.commits[0]?.subject, "arrived between pages");
      assert.notEqual(reloaded.historyPage?.snapshot, cursor.snapshot);
    }),
  );

  it.effect("lists untracked files for a file the preview called tracked only when it is not", () =>
    Effect.gen(function* () {
      const cwd = yield* makeTmpDir();
      yield* initRepoWithCommit(cwd);
      yield* writeTextFile(cwd, "tracked.txt", "one\n");
      yield* git(cwd, ["add", "."]);
      yield* git(cwd, ["commit", "-m", "tracked"]);
      yield* writeTextFile(cwd, "tracked.txt", "two\n");
      yield* writeTextFile(cwd, "README.md", "dirty\n");
      const delegate = yield* ChildProcessSpawner.ChildProcessSpawner;
      let listings = 0;
      const spawner = ChildProcessSpawner.make((command) => {
        if (ChildProcess.isStandardCommand(command) && command.args.includes("--others")) {
          listings++;
        }
        return delegate.spawn(command);
      });
      const driver = yield* makeGitVcsDriverCore().pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      );
      const read = (path: string, changeType?: "change") =>
        driver
          .getReviewDiffPreview({
            cwd,
            file: {
              path,
              previousPath: null,
              sourceKind: "working-tree",
              ...(changeType ? { changeType } : {}),
            },
          })
          .pipe(Effect.map((preview) => preview.sources[0]!));

      const tracked = yield* read("tracked.txt", "change");
      assert.include(tracked.diff, "+two");
      assert.equal(listings, 0);

      // A stale hint: the file left the index after the preview listed it.
      yield* git(cwd, ["rm", "--cached", "-q", "README.md"]);
      const stale = yield* read("README.md", "change");
      assert.equal(listings, 1);
      assert.deepStrictEqual(stale, yield* read("README.md"));
    }),
  );

  it.effect("reads complete tracked and untracked manifests beyond 1 MB", () =>
    Effect.gen(function* () {
      const cwd = yield* makeTmpDir();
      const { initialBranch } = yield* initRepoWithCommit(cwd);
      const mergeBase = yield* git(cwd, ["rev-parse", "HEAD"]);
      yield* writeTextFile(cwd, "untracked.txt", "untracked content\n");
      const paths = Array.from({ length: 5000 }, (_, index) => `${"a".repeat(220)}-${index}.txt`);
      const stats = paths.map((path) => `1\t0\t${path}\0`).join("");
      const untracked = [...paths, "untracked.txt"].join("\0") + "\0";
      assert.isAbove(stats.length, 1024 * 1024);
      assert.isAbove(untracked.length, 1024 * 1024);
      let readLargeUntracked = false;
      const delegate = yield* ChildProcessSpawner.ChildProcessSpawner;
      const spawner = ChildProcessSpawner.make((command) => {
        if (ChildProcess.isStandardCommand(command)) {
          if (command.args.includes("--numstat") && command.args.includes(mergeBase)) {
            return Effect.succeed(makeSuccessfulHandle(stats));
          }
          if (command.args.includes("ls-files") && command.args.includes("--others")) {
            return Effect.succeed(makeSuccessfulHandle(readLargeUntracked ? untracked : ""));
          }
        }
        return delegate.spawn(command);
      });
      const driver = yield* makeGitVcsDriverCore().pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.provide(layerServerConfig),
      );
      const branch = yield* driver.getReviewDiffPreview({
        cwd,
        baseRef: initialBranch,
      });
      const files = branch.sources.find((source) => source.kind === "branch-range")!.files!;
      assert.equal(files.length, paths.length);
      assert.equal(files.at(-1)?.path, paths.at(-1));
      assert.equal(
        files.reduce((total, file) => total + file.additions, 0),
        paths.length,
      );
      readLargeUntracked = true;
      const dirty = yield* driver.getReviewDiffPreview({
        cwd,
        file: { path: "untracked.txt", previousPath: null, sourceKind: "working-tree" },
      });
      const source = dirty.sources.find((source) => source.kind === "working-tree")!;
      assert.deepStrictEqual(source.files, [
        {
          path: "untracked.txt",
          previousPath: null,
          changeType: "new",
          additions: 1,
          deletions: 0,
        },
      ]);
      assert.include(source.diff, "+untracked content");
    }),
  );

  it.effect(
    "returns an incomplete selected tracked preview while untracked discovery is held",
    () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        yield* initRepoWithCommit(cwd);
        yield* writeTextFile(cwd, "README.md", "changed\n");
        yield* writeTextFile(cwd, "new.txt", "untracked\n");
        const started = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        let untrackedReads = 0;
        const delegate = yield* ChildProcessSpawner.ChildProcessSpawner;
        const spawner = ChildProcessSpawner.make((command) =>
          Effect.gen(function* () {
            if (ChildProcess.isStandardCommand(command) && command.args.includes("--others")) {
              assert.equal(
                ++untrackedReads,
                1,
                "tracked preview must not enumerate untracked files",
              );
              yield* Deferred.succeed(started, undefined);
              yield* Deferred.await(release);
            }
            return yield* delegate.spawn(command);
          }),
        );
        const driver = yield* makeGitVcsDriverCore().pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
          Effect.provide(layerServerConfig),
        );
        const full = yield* driver
          .getReviewDiffPreview({ cwd, sourceKind: "working-tree" })
          .pipe(Effect.forkChild);
        yield* Deferred.await(started);
        yield* Effect.gen(function* () {
          const preview = yield* driver.getReviewDiffPreview({
            cwd,
            sourceKind: "working-tree",
            trackedOnly: true,
          });
          assert.isTrue(preview.incomplete);
          assert.deepStrictEqual(
            preview.sources.map((source) => source.kind),
            ["working-tree"],
          );
          assert.include(preview.sources[0]!.diff, "+changed");
          assert.notInclude(preview.sources[0]!.diff, "untracked");
          const metadata = yield* driver.getReviewDiffPreview({
            cwd,
            sourceKind: "working-tree",
            trackedOnly: true,
            metadataOnly: true,
          });
          assert.isTrue(metadata.incomplete);
          assert.deepStrictEqual(metadata.sources[0]!.files, preview.sources[0]!.files);
          assert.isTrue(metadata.sources[0]!.patchesDeferred);
          assert.isEmpty(metadata.sources[0]!.diff);
        }).pipe(Effect.ensuring(Deferred.succeed(release, undefined)));
        const complete = yield* Fiber.join(full);
        assert.isUndefined(complete.incomplete);
        assert.include(complete.sources[0]!.diff, "+untracked");
        yield* writeTextFile(cwd, "README.md", "edited again\n");
        const refreshed = yield* driver.getReviewDiffPreview({
          cwd,
          baseRef: "missing-base",
          sourceKind: "working-tree",
          trackedOnly: true,
        });
        assert.include(refreshed.sources[0]!.diff, "+edited again");
      }),
  );

  it.effect("keeps untracked filenames with pathspec magic in the review", () =>
    Effect.gen(function* () {
      const cwd = yield* makeTmpDir();
      yield* initRepoWithCommit(cwd);
      const driver = yield* GitVcsDriver.GitVcsDriver;
      yield* writeTextFile(cwd, ":(exclude)after.ts", "literal pathspec contents\n");
      yield* writeTextFile(cwd, "ordinary.ts", "ordinary contents\n");
      const indexBefore = yield* git(cwd, ["ls-files", "--stage"]);

      const preview = yield* driver.getReviewDiffPreview({ cwd, ignoreWhitespace: false });
      const diff = preview.sources.find((source) => source.kind === "working-tree")?.diff ?? "";

      assert.include(diff, "+literal pathspec contents");
      assert.include(diff, "+ordinary contents");
      const scoped = yield* driver.getReviewDiffPreview({
        cwd,
        file: {
          path: ":(exclude)after.ts",
          previousPath: null,
          sourceKind: "working-tree",
        },
      });
      const scopedSource = scoped.sources.find((source) => source.kind === "working-tree")!;
      assert.deepStrictEqual(scopedSource.files, [
        {
          path: ":(exclude)after.ts",
          previousPath: null,
          changeType: "new",
          additions: 1,
          deletions: 0,
        },
      ]);
      assert.include(scopedSource.diff, "+literal pathspec contents");
      assert.notInclude(scopedSource.diff, "ordinary.ts");
      assert.strictEqual(yield* git(cwd, ["ls-files", "--stage"]), indexBefore);
    }),
  );

  it.effect("reviews untracked files outside the sparse-checkout cone", () =>
    Effect.gen(function* () {
      const cwd = yield* makeTmpDir();
      yield* initRepoWithCommit(cwd);
      const driver = yield* GitVcsDriver.GitVcsDriver;
      yield* writeTextFile(cwd, "excluded/tracked.ts", "tracked\n");
      yield* git(cwd, ["add", "excluded/tracked.ts"]);
      yield* git(cwd, ["commit", "-m", "add excluded directory"]);
      yield* git(cwd, ["sparse-checkout", "set", "--cone", "included"]);
      yield* writeTextFile(cwd, "excluded/new.ts", "outside the cone\n");

      const preview = yield* driver.getReviewDiffPreview({ cwd, ignoreWhitespace: false });

      const source = preview.sources.find((candidate) => candidate.kind === "working-tree")!;
      assert.deepStrictEqual(source.files, [
        {
          path: "excluded/new.ts",
          previousPath: null,
          changeType: "new",
          additions: 1,
          deletions: 0,
        },
      ]);
      assert.include(source.diff, "+outside the cone");
    }),
  );

  it.effect("reports staged and untracked changes before the first commit", () =>
    Effect.gen(function* () {
      const cwd = yield* makeTmpDir();
      yield* git(cwd, ["init"]);
      yield* writeTextFile(cwd, "staged.txt", "staged\n");
      yield* git(cwd, ["add", "staged.txt"]);
      yield* writeTextFile(cwd, "untracked.txt", "untracked\n");
      const driver = yield* GitVcsDriver.GitVcsDriver;
      const preview = yield* driver.getReviewDiffPreview({ cwd });
      const dirty = preview.sources.find((source) => source.kind === "working-tree")!;
      assert.deepStrictEqual(dirty.files, [
        { path: "staged.txt", previousPath: null, changeType: "new", additions: 1, deletions: 0 },
        {
          path: "untracked.txt",
          previousPath: null,
          changeType: "new",
          additions: 1,
          deletions: 0,
        },
      ]);
      assert.include(dirty.diff, "b/staged.txt");
      assert.include(dirty.diff, "b/untracked.txt");
      const single = yield* driver.getReviewDiffPreview({
        cwd,
        sourceKind: "working-tree",
        file: { path: "untracked.txt", previousPath: null, sourceKind: "working-tree" },
      });
      assert.deepStrictEqual(single.sources[0]!.files, dirty.files!.slice(1));
      assert.include(single.sources[0]!.diff, "b/untracked.txt");
    }),
  );
});

it.layer(layerTest)("Desktop isolated GitVcsReviewIndex", (it) => {
  it.effect(
    "reviews untracked files inside .git private scratch on main repo and linked worktree and cleans up on success and failure",
    () =>
      Effect.gen(function* () {
        const root = yield* makeTmpDir();
        const path = yield* Path.Path;
        const { repo, worktree, initialBranch } = yield* initDesktopRepoWithWorktree(root);

        for (const cwd of [repo, worktree]) {
          yield* writeTextFile(cwd, "untracked.txt", "line 1\nline 2\n");
          const gitDir = yield* git(cwd, ["rev-parse", "--absolute-git-dir"]);
          const indexBefore = NodeFS.readFileSync(path.join(gitDir, "index"));

          const { driver, seenIndexPaths } = yield* makeDesktopContainerDriver(repo);
          const preview = yield* driver
            .getReviewDiffPreview({ cwd, sourceKind: "working-tree" })
            .pipe(Effect.provideService(HostProcess.Platform, "darwin"));
          const dirty = preview.sources[0]!;
          assert.include(dirty.diff, "+line 1");
          assert.isAtLeast(seenIndexPaths.length, 3);
          assert.equal(
            new Set(seenIndexPaths).size,
            1,
            "all review commands share one scratch index",
          );

          const single = yield* driver
            .getReviewDiffPreview({
              cwd,
              sourceKind: "working-tree",
              file: { path: "untracked.txt", previousPath: null, sourceKind: "working-tree" },
            })
            .pipe(Effect.provideService(HostProcess.Platform, "darwin"));
          assert.include(single.sources[0]!.diff, "+line 2");
          const status = yield* driver
            .statusDetailsLocal(cwd, { includeBranchChanges: true })
            .pipe(Effect.provideService(HostProcess.Platform, "darwin"));
          assert.deepStrictEqual(status.branchChanges, {
            baseRef: cwd === repo ? null : initialBranch,
            insertions: 2,
            deletions: 0,
          });
          assert.deepEqual(NodeFS.readFileSync(path.join(gitDir, "index")), indexBefore);
          assert.isEmpty(
            NodeFS.readdirSync(gitDir).filter((name) => name.startsWith("t3code-review-index-")),
          );

          const failing = yield* makeDesktopContainerDriver(repo, {
            failWhen: (gitArgs, env) => gitArgs.includes("diff") && Boolean(env.GIT_INDEX_FILE),
          });
          const error = yield* failing.driver
            .getReviewDiffPreview({ cwd, sourceKind: "working-tree" })
            .pipe(Effect.provideService(HostProcess.Platform, "darwin"), Effect.flip);
          assert.equal(error._tag, "GitCommandError");
          assert.isEmpty(
            NodeFS.readdirSync(gitDir).filter((name) => name.startsWith("t3code-review-index-")),
          );
        }
      }),
  );
});
