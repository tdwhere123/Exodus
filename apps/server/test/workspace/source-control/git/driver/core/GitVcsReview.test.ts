// @effect-diagnostics nodeBuiltinImport:off - realpathSync.native resolves Windows 8.3 short names, which the Effect realPath does not.
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as HostProcess from "@exodus/shared/HostProcess";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { GitCommandError, ReviewDiffPreviewInput } from "@exodus/contracts/workspace";
import { symlinksSupported } from "@exodus/shared/testing/symlinks";
import { makeGitVcsDriverCore } from "../../../../../../src/workspace/source-control/git/driver/GitVcsDriverCore.ts";
import * as GitVcsDriver from "../../../../../../src/workspace/source-control/git/driver/GitVcsDriver.ts";

import {
  git,
  initRepoWithCommit,
  layerServerConfig,
  layerTest,
  makeNonRepositoryHandle,
  makeReviewDiffFileContentsInput,
  makeSuccessfulHandle,
  makeTmpDir,
  writeTextFile,
} from "../GitVcsDriverCoreHarness.ts";

it.layer(layerTest)("GitVcsDriver review integration", (it) => {
  it.effect("diffs a root commit against the empty tree but rejects a shallow boundary", () =>
    Effect.gen(function* () {
      const upstream = yield* makeTmpDir();
      yield* initRepoWithCommit(upstream);
      const driver = yield* GitVcsDriver.GitVcsDriver;
      // Git for Windows rejects the null device as a path, so use an empty file.
      const emptyDir = yield* makeTmpDir("git-vcs-driver-empty-");
      yield* writeTextFile(emptyDir, "empty", "");
      const emptyFile = NodePath.join(emptyDir, "empty");
      const emptyTree = yield* git(upstream, ["hash-object", "-t", "tree", emptyFile]);
      const root = yield* git(upstream, ["rev-parse", "HEAD"]);
      const rootSource = (yield* driver.getReviewDiffPreview({ cwd: upstream, commitSha: root }))
        .sources[0]!;
      assert.equal(rootSource.baseRef, emptyTree);
      assert.include(rootSource.diff, "+# test");
      const rootMetadata = (yield* driver.getReviewDiffPreview({
        cwd: upstream,
        commitSha: root,
        metadataOnly: true,
      })).sources[0]!;
      assert.deepStrictEqual(rootMetadata.files, rootSource.files);
      assert.isTrue(rootMetadata.patchesDeferred);
      assert.isEmpty(rootMetadata.diff);

      yield* writeTextFile(upstream, "README.md", "# boundary\n");
      yield* git(upstream, ["commit", "-am", "boundary"]);
      const sha = yield* git(upstream, ["rev-parse", "HEAD"]);
      const cwd = yield* makeTmpDir();
      yield* git(upstream, ["clone", "--depth=1", NodeURL.pathToFileURL(upstream).href, cwd], {
        GIT_CONFIG_GLOBAL: emptyFile,
        GIT_CONFIG_NOSYSTEM: "1",
      });
      assert.equal(yield* git(cwd, ["rev-parse", "--is-shallow-repository"]), "true");
      for (const request of [
        driver.getReviewDiffPreview({ cwd, commitSha: sha }),
        driver.getReviewDiffFileContents(
          makeReviewDiffFileContentsInput(cwd, {
            sourceKind: "commit",
            changeType: "new",
            headRef: sha,
            baseRef: emptyTree,
          }),
        ),
      ]) {
        const error = yield* Effect.asVoid<unknown, GitCommandError, never>(request).pipe(
          Effect.flip,
        );
        assert.include(error.detail, "parent");
      }
    }),
  );

  it.effect("previews one selected commit, a merge against its first parent", () =>
    Effect.gen(function* () {
      const cwd = yield* makeTmpDir();
      const { initialBranch } = yield* initRepoWithCommit(cwd);
      const driver = yield* GitVcsDriver.GitVcsDriver;
      yield* git(cwd, ["checkout", "-b", "feature/merge-preview"]);
      yield* git(cwd, ["checkout", "-b", "feature/side"]);
      yield* writeTextFile(cwd, "README.md", "# side commit\n");
      yield* git(cwd, ["add", "README.md"]);
      yield* git(cwd, ["commit", "-m", "side change"]);
      yield* git(cwd, ["checkout", "feature/merge-preview"]);
      yield* writeTextFile(cwd, "feature.txt", "feature commit\n");
      yield* git(cwd, ["add", "feature.txt"]);
      yield* git(cwd, ["commit", "-m", "feature change"]);
      const firstParent = yield* git(cwd, ["rev-parse", "HEAD"]);
      yield* git(cwd, ["merge", "--no-ff", "--no-edit", "feature/side"]);
      const mergeSha = yield* git(cwd, ["rev-parse", "HEAD"]);
      yield* git(cwd, ["checkout", "-b", "feature/elsewhere", initialBranch]);
      yield* writeTextFile(cwd, "elsewhere.txt", "elsewhere\n");
      yield* git(cwd, ["add", "elsewhere.txt"]);
      yield* git(cwd, ["commit", "-m", "elsewhere change", "-m", "Details on their own line."]);
      const elsewhereSha = yield* git(cwd, ["rev-parse", "HEAD"]);
      yield* git(cwd, ["checkout", "feature/merge-preview"]);
      yield* writeTextFile(cwd, "README.md", "# dirty tree\n");

      const elsewhere = yield* driver.getReviewDiffPreview({ cwd, commitSha: elsewhereSha });
      assert.equal(elsewhere.sources[0]?.commitBody, "Details on their own line.");
      assert.deepStrictEqual(
        elsewhere.sources
          .find((candidate) => candidate.kind === "commit")
          ?.files?.map((file) => file.path),
        ["elsewhere.txt"],
      );

      const preview = yield* driver.getReviewDiffPreview({
        cwd,
        baseRef: initialBranch,
        commitSha: mergeSha,
      });
      const source = preview.sources.find((candidate) => candidate.kind === "commit")!;
      assert.strictEqual(source.baseRef, firstParent);
      assert.strictEqual(source.headRef, mergeSha);
      assert.deepStrictEqual(
        source.files?.map((file) => file.path),
        ["README.md"],
      );
      assert.include(source.diff, "+# side commit");
      assert.notInclude(source.diff, "dirty tree");
      assert.notInclude(source.diff, "feature.txt");

      const patch = yield* driver.getReviewDiffPreview({
        cwd,
        baseRef: initialBranch,
        commitSha: mergeSha,
        file: { path: "README.md", previousPath: null, sourceKind: "commit" },
      });
      assert.include(
        patch.sources.find((candidate) => candidate.kind === "commit")!.diff,
        "+# side commit",
      );
      const contents = yield* driver.getReviewDiffFileContents(
        makeReviewDiffFileContentsInput(cwd, {
          sourceKind: "commit",
          baseRef: source.baseRef,
          headRef: source.headRef,
        }),
      );
      assert.deepStrictEqual(contents, {
        oldContents: "# test\n",
        newContents: "# side commit\n",
      });
    }),
  );

  it.effect("loads repository-relative files from nested directories and aliases", () =>
    Effect.gen(function* () {
      const directory = yield* makeTmpDir();
      const path = yield* Path.Path;
      const fileSystem = yield* FileSystem.FileSystem;
      const platform = yield* HostProcess.Platform;
      const cwd = path.join(directory, platform === "win32" ? "repository" : "repository\n ");
      yield* fileSystem.makeDirectory(cwd);
      const { initialBranch } = yield* initRepoWithCommit(cwd);
      yield* git(cwd, ["checkout", "-b", "feature/nested"]);
      yield* writeTextFile(cwd, "nested/tracked.txt", "committed\n");
      yield* git(cwd, ["add", "."]);
      yield* git(cwd, ["commit", "-m", "nested file"]);
      yield* writeTextFile(cwd, "nested/tracked.txt", "changed\n");
      yield* writeTextFile(cwd, "untracked.txt", "new\n");
      const driver = yield* GitVcsDriver.GitVcsDriver;
      const nestedCwd = path.join(cwd, "nested");
      const clone = path.join(nestedCwd, "clone");
      yield* fileSystem.makeDirectory(clone);
      yield* initRepoWithCommit(clone);
      const projectDirectories = [nestedCwd];
      if (symlinksSupported) {
        const alias = path.join(directory, "alias");
        yield* fileSystem.symlink(nestedCwd, alias);
        projectDirectories.push(alias);
      }
      for (const projectDirectory of projectDirectories) {
        const preview = yield* driver.getReviewDiffPreview({
          cwd: projectDirectory,
          baseRef: initialBranch,
        });
        assert.equal(
          preview.sources.find((source) => source.kind === "working-tree")!.files!.length,
          3,
        );
        for (const source of preview.sources) {
          for (const file of source.files ?? []) {
            const scoped = yield* driver.getReviewDiffPreview({
              cwd: projectDirectory,
              baseRef: initialBranch,
              file: {
                path: file.path,
                previousPath: file.previousPath,
                sourceKind: source.kind,
                ...(file.changeType ? { changeType: file.changeType } : {}),
              },
            });
            const patch = scoped.sources.find((item) => item.kind === source.kind)!;
            assert.deepStrictEqual(patch.files, [file]);
            assert.include(patch.diff, `b/${file.path}`);
          }
        }
      }
    }),
  );

  it.effect("rejects a file selector for a different source than the request", () =>
    Effect.gen(function* () {
      const cwd = yield* makeTmpDir();
      yield* initRepoWithCommit(cwd);
      yield* writeTextFile(cwd, "README.md", "dirty\n");
      const driver = yield* GitVcsDriver.GitVcsDriver;
      const file = { path: "README.md", previousPath: null };

      for (const [sourceKind, fileKind] of [
        ["working-tree", "branch-range"],
        ["branch-range", "working-tree"],
      ] as const) {
        const conflict = yield* driver
          .getReviewDiffPreview({ cwd, sourceKind, file: { ...file, sourceKind: fileKind } })
          .pipe(Effect.flip);
        assert.equal(conflict.operation, "GitVcsDriver.getReviewDiffPreview");
        assert.equal(conflict.detail, "Review source selectors must agree.");
      }
    }),
  );

  it.effect("propagates patch failures instead of reporting an empty complete diff", () =>
    Effect.gen(function* () {
      const cwd = yield* makeTmpDir();
      yield* initRepoWithCommit(cwd);
      yield* writeTextFile(cwd, "README.md", "changed\n");
      const delegate = yield* ChildProcessSpawner.ChildProcessSpawner;
      const spawner = ChildProcessSpawner.make((command) =>
        ChildProcess.isStandardCommand(command) && command.args.includes("--patch")
          ? Effect.succeed(makeNonRepositoryHandle())
          : delegate.spawn(command),
      );
      const driver = yield* makeGitVcsDriverCore().pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.provide(layerServerConfig),
      );
      const result = yield* driver.getReviewDiffPreview({ cwd }).pipe(Effect.result);
      assert.isTrue(Result.isFailure(result));
      if (Result.isFailure(result)) {
        assert.equal(result.failure.operation, "GitVcsDriver.getReviewDiffPreview.patch");
      }
      const metadata = yield* driver.getReviewDiffPreview({
        cwd,
        sourceKind: "working-tree",
        metadataOnly: true,
      });
      assert.isTrue(metadata.sources[0]!.patchesDeferred);
      assert.isEmpty(metadata.sources[0]!.diff);
      assert.deepStrictEqual(metadata.sources[0]!.files, [
        {
          path: "README.md",
          previousPath: null,
          changeType: "change",
          additions: 1,
          deletions: 1,
        },
      ]);
    }),
  );

  it.effect("keeps the patch format clients parse when the repository changes it", () =>
    Effect.gen(function* () {
      const cwd = yield* makeTmpDir();
      const { initialBranch } = yield* initRepoWithCommit(cwd);
      const driver = yield* GitVcsDriver.GitVcsDriver;
      yield* git(cwd, ["config", "diff.noprefix", "true"]);
      yield* git(cwd, ["config", "diff.mnemonicPrefix", "true"]);
      yield* git(cwd, ["config", "diff.suppressBlankEmpty", "true"]);
      yield* git(cwd, ["checkout", "-b", "feature/noprefix"]);
      yield* writeTextFile(cwd, "README.md", "# test\n\ncommitted change\n");
      yield* git(cwd, ["add", "README.md"]);
      yield* git(cwd, ["commit", "-m", "committed change"]);
      yield* writeTextFile(cwd, "README.md", "# test\n\ndirty change\n");
      yield* writeTextFile(cwd, "untracked.txt", "untracked\n");

      const preview = yield* driver.getReviewDiffPreview({
        cwd,
        baseRef: initialBranch,
        ignoreWhitespace: false,
      });

      const workingTree = preview.sources.find((source) => source.kind === "working-tree")?.diff;
      const branchRange = preview.sources.find((source) => source.kind === "branch-range")?.diff;
      assert.include(workingTree, "diff --git a/README.md b/README.md");
      assert.include(workingTree, " # test\n \n-committed change\n+dirty change\n");
      assert.include(workingTree, "+++ b/untracked.txt");
      assert.include(branchRange, "diff --git a/README.md b/README.md");
    }),
  );

  it.effect("keeps the review working beside a nested repository with no commits", () =>
    Effect.gen(function* () {
      const cwd = yield* makeTmpDir();
      yield* initRepoWithCommit(cwd);
      const driver = yield* GitVcsDriver.GitVcsDriver;
      yield* git(cwd, ["init", "scaffold"]);
      const committed = `${cwd}/committed`;
      yield* (yield* FileSystem.FileSystem).makeDirectory(committed);
      yield* initRepoWithCommit(committed);
      yield* writeTextFile(cwd, "README.md", "# tracked change\n");
      yield* writeTextFile(cwd, "untracked.txt", "untracked contents\n");

      const preview = yield* driver.getReviewDiffPreview({ cwd, ignoreWhitespace: false });
      const diff = preview.sources.find((source) => source.kind === "working-tree")?.diff ?? "";

      assert.include(diff, "+# tracked change");
      assert.include(diff, "+untracked contents");
      assert.notInclude(diff, "scaffold");
      assert.include(diff, "diff --git a/committed b/committed");

      const status = yield* driver.statusDetailsLocal(cwd, { includeBranchChanges: true });
      assert.deepStrictEqual(status.branchChanges, {
        baseRef: null,
        insertions: 3,
        deletions: 1,
      });
    }),
  );

  it.effect("detects an unstaged rename with edits without mutating a split index", () =>
    Effect.gen(function* () {
      const cwd = yield* makeTmpDir();
      yield* initRepoWithCommit(cwd);
      const driver = yield* GitVcsDriver.GitVcsDriver;
      const fileSystem = yield* FileSystem.FileSystem;
      const pathService = yield* Path.Path;
      yield* writeTextFile(cwd, "before.ts", "one\ntwo\nthree\nfour\nfive\n");
      yield* git(cwd, ["add", "before.ts"]);
      yield* git(cwd, ["commit", "-m", "add source file"]);
      yield* git(cwd, ["config", "core.splitIndex", "true"]);
      yield* git(cwd, ["config", "splitIndex.sharedIndexExpire", "now"]);
      yield* git(cwd, ["update-index", "--split-index"]);
      const indexPath = yield* git(cwd, ["rev-parse", "--git-path", "index"]);
      const indexHashBefore = yield* git(cwd, ["hash-object", indexPath]);
      const gitDirValue = yield* git(cwd, ["rev-parse", "--git-dir"]);
      const gitDir = pathService.isAbsolute(gitDirValue)
        ? gitDirValue
        : pathService.resolve(cwd, gitDirValue);
      const sharedIndexesBefore = (yield* fileSystem.readDirectory(gitDir))
        .filter((entry) => entry.startsWith("sharedindex."))
        .sort();
      yield* fileSystem.rename(
        pathService.join(cwd, "before.ts"),
        pathService.join(cwd, "after.ts"),
      );
      yield* writeTextFile(cwd, "after.ts", "one\ntwo\nTHREE\nfour\nfive\n");

      const preview = yield* driver.getReviewDiffPreview({ cwd, ignoreWhitespace: false });
      const diff = preview.sources.find((source) => source.kind === "working-tree")?.diff ?? "";
      const indexHashAfter = yield* git(cwd, ["hash-object", indexPath]);
      const sharedIndexesAfter = (yield* fileSystem.readDirectory(gitDir))
        .filter((entry) => entry.startsWith("sharedindex."))
        .sort();

      const source = preview.sources.find((candidate) => candidate.kind === "working-tree")!;
      assert.deepStrictEqual(source.files, [
        {
          path: "after.ts",
          previousPath: "before.ts",
          changeType: "rename-changed",
          additions: 1,
          deletions: 1,
        },
      ]);
      const scoped = yield* driver.getReviewDiffPreview({
        cwd,
        file: { path: "after.ts", previousPath: "before.ts", sourceKind: "working-tree" },
      });
      const scopedSource = scoped.sources.find((candidate) => candidate.kind === "working-tree")!;
      assert.deepStrictEqual(scopedSource.files, source.files);
      assert.equal(scopedSource.diff, diff);
      assert.include(diff, "rename from before.ts");
      assert.include(diff, "rename to after.ts");
      assert.include(diff, "-three");
      assert.include(diff, "+THREE");
      assert.strictEqual(diff.match(/^diff --git /gm)?.length, 1);
      assert.strictEqual(indexHashAfter, indexHashBefore);
      assert.deepStrictEqual(sharedIndexesAfter, sharedIndexesBefore);
    }),
  );

  it.effect.each(["fails", "exceeds the output limit"] as const)(
    "keeps tracked changes visible when untracked discovery %s",
    (scenario) =>
      Effect.gen(function* () {
        const delegate = yield* ChildProcessSpawner.ChildProcessSpawner;
        const failingLsFilesSpawner = ChildProcessSpawner.make((command) => {
          if (!ChildProcess.isStandardCommand(command)) {
            return Effect.die("expected a standard Git command");
          }
          if (command.args[0] !== "ls-files" || command.args[1] !== "--others") {
            return delegate.spawn(command);
          }
          return Effect.succeed(
            scenario === "fails"
              ? makeNonRepositoryHandle()
              : makeSuccessfulHandle("a".repeat(16 * 1024 * 1024 + 1)),
          );
        });
        const driver = yield* makeGitVcsDriverCore().pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, failingLsFilesSpawner),
          Effect.provide(layerServerConfig),
        );
        const cwd = yield* makeTmpDir();
        yield* initRepoWithCommit(cwd).pipe(
          Effect.provideService(GitVcsDriver.GitVcsDriver, driver),
        );
        yield* writeTextFile(cwd, "README.md", "# tracked change\n");

        const preview = yield* driver.getReviewDiffPreview({
          cwd,
          ignoreWhitespace: false,
          metadataOnly: true,
        });
        const diff = preview.sources.find((source) => source.kind === "working-tree")?.diff ?? "";

        const source = preview.sources.find((source) => source.kind === "working-tree")!;
        assert.isUndefined(source.patchesDeferred);
        assert.isUndefined(source.files);
        assert.isTrue(source.truncated);
        assert.include(diff, "-# test");
        assert.include(diff, "+# tracked change");
      }),
  );

  it.effect.each([
    { stagedCopy: false, expected: ["deleted file mode", "-remove me"] },
    { stagedCopy: true, expected: ["rename from removed.txt", "rename to copy.txt"] },
  ])(
    "preserves a staged deletion when the removed path still exists (staged copy: $stagedCopy)",
    ({ stagedCopy, expected }) =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        yield* initRepoWithCommit(cwd);
        const driver = yield* GitVcsDriver.GitVcsDriver;
        yield* writeTextFile(cwd, "removed.txt", "remove me\n");
        yield* git(cwd, ["add", "removed.txt"]);
        yield* git(cwd, ["commit", "-m", "add removable file"]);
        yield* git(cwd, ["rm", "--cached", "removed.txt"]);
        if (stagedCopy) {
          yield* writeTextFile(cwd, "copy.txt", "remove me\n");
          yield* git(cwd, ["add", "copy.txt"]);
        }

        const preview = yield* driver.getReviewDiffPreview({ cwd, ignoreWhitespace: false });
        const source = preview.sources.find((candidate) => candidate.kind === "working-tree")!;
        const [file] = source.files ?? [];
        const single = yield* driver.getReviewDiffPreview({
          cwd,
          sourceKind: "working-tree",
          file: { path: file!.path, previousPath: file!.previousPath, sourceKind: source.kind },
        });

        for (const diff of [source.diff, single.sources[0]!.diff]) {
          for (const text of expected) assert.include(diff, text);
          assert.notInclude(diff, "new file mode");
        }
      }),
  );

  it.effect.each([false, true])(
    "keeps the preceding second cached in review previews (split: %s)",
    (splitIndex) =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        yield* initRepoWithCommit(cwd);
        const driver = yield* GitVcsDriver.GitVcsDriver;
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        yield* writeTextFile(cwd, ".gitattributes", "stable.txt filter=probe\n");
        yield* writeTextFile(cwd, "stable.txt", "unchanged\n");
        yield* writeTextFile(
          cwd,
          ".git/filter.cjs",
          'require("node:fs").appendFileSync(".git/filter-runs", "read\\n"); process.stdin.pipe(process.stdout);',
        );
        yield* git(cwd, ["config", "filter.probe.clean", "node .git/filter.cjs"]);
        yield* fs.utimes(path.join(cwd, "stable.txt"), 1_699_999_999.5, 1_699_999_999.5);
        yield* git(cwd, ["add", "."]);
        yield* git(cwd, ["commit", "-m", "cache stable file"]);
        if (splitIndex) yield* git(cwd, ["update-index", "--split-index"]);
        const indexPath = path.join(cwd, ".git", "index");
        yield* fs.utimes(indexPath, 1_700_000_000, 1_700_000_000);
        const originalIndex = yield* fs.readFile(indexPath);
        const originalMtime = (yield* fs.stat(indexPath)).mtime;
        yield* writeTextFile(cwd, ".git/filter-runs", "");
        yield* writeTextFile(cwd, "untracked.txt", "new\n");
        const preview = yield* driver.getReviewDiffPreview({ cwd });
        assert.deepStrictEqual(
          preview.sources.find((source) => source.kind === "working-tree")!.files,
          [
            {
              path: "untracked.txt",
              previousPath: null,
              changeType: "new",
              additions: 1,
              deletions: 0,
            },
          ],
        );
        assert.strictEqual(yield* fs.readFileString(path.join(cwd, ".git/filter-runs")), "");
        assert.deepStrictEqual(yield* fs.readFile(indexPath), originalIndex);
        assert.deepStrictEqual((yield* fs.stat(indexPath)).mtime, originalMtime);
      }),
  );

  it.effect.each([
    [1_700_000_000, false],
    [1_700_000_000.9999, false],
    [1_700_000_000, true],
    [1_700_000_000.9999, true],
  ] as const)(
    "preserves same-size edits with a racy review index (%s, split: %s)",
    ([timestamp, splitIndex]) =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        yield* initRepoWithCommit(cwd);
        const driver = yield* GitVcsDriver.GitVcsDriver;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const filePath = path.join(cwd, "tracked.txt");
        const indexPath = path.join(cwd, ".git", "index");
        yield* git(cwd, ["config", "core.trustctime", "false"]);
        yield* writeTextFile(cwd, "tracked.txt", "before\n");
        yield* fileSystem.utimes(filePath, timestamp, timestamp);
        yield* git(cwd, ["add", "tracked.txt"]);
        yield* git(cwd, ["commit", "-m", "record racy file"]);
        if (splitIndex) yield* git(cwd, ["update-index", "--split-index"]);
        yield* fileSystem.utimes(indexPath, timestamp, timestamp);
        const originalIndex = yield* fileSystem.readFile(indexPath);
        const originalIndexMtime = (yield* fileSystem.stat(indexPath)).mtime;
        yield* writeTextFile(cwd, "tracked.txt", "after!\n");
        yield* fileSystem.utimes(filePath, timestamp, timestamp);
        yield* writeTextFile(cwd, "untracked.txt", "new\n");

        const preview = yield* driver.getReviewDiffPreview({ cwd });
        const dirty = preview.sources.find((source) => source.kind === "working-tree")!;
        assert.deepStrictEqual(dirty.files, [
          {
            path: "tracked.txt",
            previousPath: null,
            changeType: "change",
            additions: 1,
            deletions: 1,
          },
          {
            path: "untracked.txt",
            previousPath: null,
            changeType: "new",
            additions: 1,
            deletions: 0,
          },
        ]);
        assert.include(dirty.diff, "-before");
        assert.include(dirty.diff, "+after!");
        assert.deepStrictEqual(yield* fileSystem.readFile(indexPath), originalIndex);
        assert.deepStrictEqual((yield* fileSystem.stat(indexPath)).mtime, originalIndexMtime);
      }),
  );

  it.effect("keeps complete stats for files beyond the combined patch limit", () =>
    Effect.gen(function* () {
      const cwd = yield* makeTmpDir();
      const { initialBranch } = yield* initRepoWithCommit(cwd);
      const driver = yield* GitVcsDriver.GitVcsDriver;
      const largeContents = "a long line of changed content for the diff preview\n".repeat(4000);
      yield* git(cwd, ["checkout", "-b", "feature/large"]);
      yield* writeTextFile(cwd, "a-large.txt", largeContents);
      yield* writeTextFile(cwd, "z-last.txt", "last file\n");
      yield* git(cwd, ["add", "."]);
      yield* git(cwd, ["commit", "-m", "large change"]);
      yield* writeTextFile(cwd, "a-large.txt", largeContents.replaceAll("changed", "updated"));
      yield* writeTextFile(cwd, "z-last.txt", "last file updated\n");
      yield* writeTextFile(cwd, "untracked.txt", largeContents);

      const preview = yield* driver.getReviewDiffPreview({ cwd, baseRef: initialBranch });
      const branch = preview.sources.find((source) => source.kind === "branch-range")!;
      const dirty = preview.sources.find((source) => source.kind === "working-tree")!;
      assert.isTrue(branch.truncated);
      assert.isTrue(dirty.truncated);
      assert.notInclude(branch.diff, "z-last.txt");
      for (const source of [branch, dirty]) {
        const selected = yield* driver.getReviewDiffPreview({
          cwd,
          baseRef: initialBranch,
          sourceKind: source.kind === "working-tree" ? "working-tree" : "branch-range",
        });
        assert.deepStrictEqual(selected.sources, [source]);
        const metadata = (yield* driver.getReviewDiffPreview({
          cwd,
          baseRef: initialBranch,
          sourceKind: source.kind === "working-tree" ? "working-tree" : "branch-range",
          metadataOnly: true,
        })).sources[0]!;
        assert.deepStrictEqual(metadata.files, source.files);
        assert.isTrue(metadata.patchesDeferred);
        assert.isFalse(metadata.truncated);
        assert.isEmpty(metadata.diff);
        for (const file of source.files ?? []) {
          const individual = yield* driver.getReviewDiffPreview({
            cwd,
            baseRef: initialBranch,
            file: { path: file.path, previousPath: file.previousPath, sourceKind: source.kind },
          });
          const patch = individual.sources.find((candidate) => candidate.kind === source.kind)!;
          assert.isFalse(patch.truncated);
          assert.deepStrictEqual(patch.files, [file]);
          assert.include(patch.diff, `b/${file.path}`);
          assert.isEmpty(
            individual.sources.find((candidate) => candidate.kind !== source.kind)!.diff,
          );
        }
      }

      assert.deepStrictEqual(branch.files, [
        {
          path: "a-large.txt",
          previousPath: null,
          changeType: "new",
          additions: 4000,
          deletions: 0,
        },
        {
          path: "untracked.txt",
          previousPath: null,
          changeType: "new",
          additions: 4000,
          deletions: 0,
        },
        { path: "z-last.txt", previousPath: null, changeType: "new", additions: 1, deletions: 0 },
      ]);
      assert.deepStrictEqual(dirty.files, [
        {
          path: "a-large.txt",
          previousPath: null,
          changeType: "change",
          additions: 4000,
          deletions: 4000,
        },
        {
          path: "untracked.txt",
          previousPath: null,
          changeType: "new",
          additions: 4000,
          deletions: 0,
        },
        {
          path: "z-last.txt",
          previousPath: null,
          changeType: "change",
          additions: 1,
          deletions: 1,
        },
      ]);
    }),
  );

  it.effect("preserves renames, unusual paths, modes, and binary statistics", () =>
    Effect.gen(function* () {
      const cwd = yield* makeTmpDir();
      const { initialBranch } = yield* initRepoWithCommit(cwd);
      const driver = yield* GitVcsDriver.GitVcsDriver;
      yield* writeTextFile(cwd, "mode-only.sh", "echo unchanged\n");
      yield* writeTextFile(cwd, "removed.txt", "removed\n");
      yield* git(cwd, ["add", "mode-only.sh", "removed.txt"]);
      yield* git(cwd, ["commit", "-m", "add executable candidate"]);
      yield* git(cwd, ["checkout", "-b", "feature/paths"]);
      yield* git(cwd, ["mv", "README.md", "renamed.md"]);
      yield* git(cwd, ["rm", "removed.txt"]);
      yield* writeTextFile(cwd, "[literal].txt", "literal\n");
      yield* writeTextFile(cwd, " leading.txt", "whitespace path\n");
      yield* writeTextFile(cwd, "l.txt", "other\n");
      yield* writeTextFile(cwd, "binary.dat", "binary\0data");
      if ((yield* HostProcess.Platform) !== "win32") {
        yield* writeTextFile(cwd, "tab\tand\nnewline.txt", "unusual path\n");
      }
      yield* git(cwd, ["add", "."]);
      yield* git(cwd, ["update-index", "--chmod=+x", "mode-only.sh"]);
      yield* git(cwd, ["commit", "-m", "rename and add files"]);
      yield* git(cwd, ["checkout", "--", "mode-only.sh"]);
      const preview = yield* driver.getReviewDiffPreview({
        cwd,
        baseRef: initialBranch,
      });
      const branch = preview.sources.find((source) => source.kind === "branch-range")!;
      const decodeReviewDiffPreviewInput = Schema.decodeEffect(ReviewDiffPreviewInput);

      for (const path of ["renamed.md", "[literal].txt", " leading.txt", "mode-only.sh"]) {
        const stat = branch.files!.find((file) => file.path === path)!;
        const request = yield* decodeReviewDiffPreviewInput({
          cwd,
          baseRef: initialBranch,
          mergeBase: branch.mergeBase!,
          file: { path, previousPath: stat.previousPath, sourceKind: "branch-range" },
        });
        const result = yield* driver.getReviewDiffPreview(request);
        const scoped = result.sources.find((source) => source.kind === "branch-range")!;
        assert.deepStrictEqual(scoped.files, [stat]);
        assert.notInclude(scoped.diff, "b/l.txt");
        if (path === "renamed.md") assert.include(scoped.diff, "rename from README.md");
        if (path === "mode-only.sh") {
          assert.include(scoped.diff, "old mode 100644");
          assert.include(scoped.diff, "new mode 100755");
        }
      }
      assert.include(branch.diff, "rename from README.md");
      assert.include(branch.diff, "rename to renamed.md");
      assert.deepInclude(branch.files ?? [], {
        path: "renamed.md",
        previousPath: "README.md",
        changeType: "rename-pure",
        additions: 0,
        deletions: 0,
      });
      assert.deepInclude(branch.files ?? [], {
        path: "removed.txt",
        previousPath: null,
        changeType: "deleted",
        additions: 0,
        deletions: 1,
      });
      assert.deepInclude(branch.files ?? [], {
        path: "mode-only.sh",
        previousPath: null,
        changeType: "change",
        additions: 0,
        deletions: 0,
      });
      assert.deepInclude(branch.files ?? [], {
        path: "binary.dat",
        previousPath: null,
        changeType: "new",
        additions: 0,
        deletions: 0,
      });
      if ((yield* HostProcess.Platform) !== "win32") {
        assert.deepInclude(branch.files ?? [], {
          path: "tab\tand\nnewline.txt",
          previousPath: null,
          changeType: "new",
          additions: 1,
          deletions: 0,
        });
      }
    }),
  );

  it.effect(
    "preserves GBK and UTF-8 together in a read-only patch and expands revision/disk bytes",
    () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        yield* initRepoWithCommit(cwd);
        const driver = yield* GitVcsDriver.GitVcsDriver;
        const fs = yield* FileSystem.FileSystem;
        const old = Uint8Array.of(0xd6, 0xd0, 0xce, 0xc4, 10);
        const next = Uint8Array.of(0xd6, 0xd0, 0xb9, 0xfa, 10);
        yield* fs.writeFile(`${cwd}/README.md`, old);
        yield* git(cwd, ["commit", "-am", "legacy text"]);
        yield* fs.writeFile(`${cwd}/README.md`, next);
        yield* writeTextFile(cwd, "现代.txt", "现代文本\n");
        const diff = (yield* driver.getReviewDiffPreview({ cwd })).sources.find(
          (source) => source.kind === "working-tree",
        )!.diff;
        assert.include(diff, "-中文\n");
        assert.include(diff, "+中国\n");
        assert.include(diff, "+现代文本\n");
        const contents = yield* driver.getReviewDiffFileContents(
          makeReviewDiffFileContentsInput(cwd),
        );
        assert.deepStrictEqual(contents, { oldContents: "中文\n", newContents: "中国\n" });
        assert.deepStrictEqual([...(yield* fs.readFile(`${cwd}/README.md`))], [...next]);
        yield* fs.writeFile(`${cwd}/README.md`, Uint8Array.of(0, 0xd6, 0xd0));
        const error = yield* driver
          .getReviewDiffFileContents(makeReviewDiffFileContentsInput(cwd))
          .pipe(Effect.flip);
        assert.include(error.message, "binary");
      }),
  );
  it.effect.each([false, true])(
    "keeps staged, unstaged and canonical bytes distinct (working-tree-encoding: %s)",
    (transcoded) =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        yield* initRepoWithCommit(cwd);
        const driver = yield* GitVcsDriver.GitVcsDriver;
        const fs = yield* FileSystem.FileSystem;
        const relativePath = "中文.txt";
        const diskPath = NodePath.join(cwd, relativePath);
        if (transcoded) {
          yield* writeTextFile(cwd, ".gitattributes", "*.txt text working-tree-encoding=GB18030\n");
          yield* git(cwd, ["add", "--", ".gitattributes"]);
        }
        yield* fs.writeFile(diskPath, Uint8Array.of(0xd6, 0xd0, 10)); // 中
        yield* git(cwd, ["add", "--", relativePath]);
        yield* git(cwd, ["commit", "-m", "fixture"]);
        yield* fs.writeFile(diskPath, Uint8Array.of(0xd6, 0xd0, 0xce, 0xc4, 10)); // 中文
        yield* git(cwd, ["add", "--", relativePath]);
        const raw = Uint8Array.of(0xd6, 0xd0, 0xb9, 0xfa, 10); // 中国
        yield* fs.writeFile(diskPath, raw);
        const originalIndex = yield* fs.readFile(NodePath.join(cwd, ".git", "index"));
        for (const [comparison, before, after] of [
          ["head-index", "中", "中文"],
          ["index-worktree", "中文", "中国"],
        ] as const) {
          const result = yield* driver.getReviewDiffPreview({
            cwd,
            file: {
              path: relativePath,
              previousPath: null,
              sourceKind: "working-tree",
              comparison,
            },
          });
          assert.strictEqual(result.sources[0]?.files?.[0]?.path, relativePath);
          assert.include(result.sources[0]?.diff ?? "", `-${before}\n+${after}\n`);
        }
        const expanded = yield* driver.getReviewDiffFileContents(
          makeReviewDiffFileContentsInput(cwd, { newPath: relativePath, oldPath: relativePath }),
        );
        assert.deepStrictEqual(expanded, { oldContents: "中\n", newContents: "中国\n" });
        // Git stores UTF-8 in the index when this declared encoding is active, unlike disk.
        if (transcoded) assert.strictEqual(yield* git(cwd, ["show", `:${relativePath}`]), "中文");
        assert.deepStrictEqual([...(yield* fs.readFile(diskPath))], [...raw]);
        assert.deepStrictEqual(
          yield* fs.readFile(NodePath.join(cwd, ".git", "index")),
          originalIndex,
        );
      }),
  );
  it.effect("loads full file contents for working-tree diff expansion", () =>
    Effect.gen(function* () {
      const cwd = yield* makeTmpDir();
      yield* initRepoWithCommit(cwd);
      const driver = yield* GitVcsDriver.GitVcsDriver;
      const pathService = yield* Path.Path;
      yield* writeTextFile(cwd, "nested/.keep", "");
      yield* writeTextFile(cwd, "README.md", "# changed\nunchanged context\n");

      const contents = yield* driver.getReviewDiffFileContents(
        makeReviewDiffFileContentsInput(pathService.join(cwd, "nested")),
      );

      assert.strictEqual(contents.oldContents, "# test\n");
      assert.strictEqual(contents.newContents, "# changed\nunchanged context\n");
    }),
  );

  it.effect.each([
    { scenario: "kept", before: "\uFEFFold\n", after: "\uFEFFnew\n" },
    { scenario: "added", before: "same\n", after: "\uFEFFsame\n" },
    { scenario: "removed", before: "\uFEFFsame\n", after: "same\n" },
  ])("preserves byte-order marks in diff expansion when $scenario", ({ before, after }) =>
    Effect.gen(function* () {
      const cwd = yield* makeTmpDir();
      yield* initRepoWithCommit(cwd);
      yield* writeTextFile(cwd, "README.md", before);
      yield* git(cwd, ["commit", "-am", "write original contents"]);
      yield* writeTextFile(cwd, "README.md", after);
      const driver = yield* GitVcsDriver.GitVcsDriver;

      const contents = yield* driver.getReviewDiffFileContents(
        makeReviewDiffFileContentsInput(cwd),
      );

      assert.deepStrictEqual(contents, { oldContents: before, newContents: after });
    }),
  );

  it.effect("reads a base ref that looks like an option as a revision", () =>
    Effect.gen(function* () {
      const cwd = yield* makeTmpDir();
      yield* initRepoWithCommit(cwd);
      const driver = yield* GitVcsDriver.GitVcsDriver;
      const fileSystem = yield* FileSystem.FileSystem;
      const output = (yield* Path.Path).join(yield* makeTmpDir(), "out");

      yield* driver
        .getReviewDiffFileContents(
          makeReviewDiffFileContentsInput(cwd, { baseRef: `--output=${output}` }),
        )
        .pipe(Effect.flip);
      yield* driver.readRangeContext(cwd, `--output=${output}`).pipe(Effect.flip);

      assert.isFalse(yield* fileSystem.exists(`${output}:README.md`));
      assert.isFalse(yield* fileSystem.exists(`${output}..HEAD`));
    }),
  );

  it.effect("reads raw range context regardless of Git display configuration", () =>
    Effect.gen(function* () {
      const cwd = yield* makeTmpDir();
      const { initialBranch } = yield* initRepoWithCommit(cwd);
      yield* git(cwd, ["config", "diff.probe.textconv", "touch textconv-ran; echo converted"]);
      yield* git(cwd, ["config", "color.ui", "always"]);
      yield* git(cwd, ["config", "diff.relative", "true"]);
      yield* git(cwd, ["config", "log.decorate", "short"]);
      yield* git(cwd, ["checkout", "-b", "feature/range"]);
      yield* writeTextFile(cwd, ".gitattributes", "*.doc diff=probe\n");
      yield* writeTextFile(cwd, "notes.doc", "source line\n");
      yield* writeTextFile(cwd, "plain.txt", "plain line\n");
      yield* writeTextFile(cwd, "binary.dat", "binary\0data");
      yield* git(cwd, ["add", "."]);
      const signingKey = `${yield* makeTmpDir("git-vcs-driver-signing-key-")}/key`;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const keygen = ChildProcess.make("ssh-keygen", [
        "-q",
        "-t",
        "ed25519",
        "-N",
        "",
        "-f",
        signingKey,
      ]);
      assert.equal(Number(yield* spawner.exitCode(keygen)), 0);
      yield* git(cwd, ["config", "gpg.format", "ssh"]);
      // A global signer such as 1Password's cannot use the fixture's generated key.
      yield* git(cwd, ["config", "gpg.ssh.program", "ssh-keygen"]);
      yield* git(cwd, ["config", "user.signingkey", `${signingKey}.pub`]);
      yield* git(cwd, ["config", "log.showSignature", "true"]);
      yield* git(cwd, ["commit", "-S", "-m", "range files"]);
      const driver = yield* GitVcsDriver.GitVcsDriver;
      const fileSystem = yield* FileSystem.FileSystem;
      const projectCwd = `${cwd}/app`;
      yield* fileSystem.makeDirectory(projectCwd);

      const context = yield* driver.readRangeContext(projectCwd, initialBranch);

      assert.match(context.commitSummary.trim(), /^[a-f0-9]+ range files$/);
      assert.include(context.diffPatch, "+source line");
      assert.notInclude(context.diffPatch, "converted");
      assert.include(context.diffPatch, "+plain line");
      assert.include(context.diffPatch, "Binary files /dev/null and b/binary.dat differ");
      assert.include(context.diffSummary, "notes.doc");
      for (const output of [context.commitSummary, context.diffSummary, context.diffPatch]) {
        assert.notInclude(output, "\u001b[");
      }
      assert.isFalse(yield* fileSystem.exists(`${cwd}/textconv-ran`));

      yield* writeTextFile(cwd, "notes.doc", "updated source line\n");
      const staged = yield* driver.prepareCommitContext(projectCwd, ["notes.doc"]);
      assert.include(staged?.stagedPatch ?? "", "+updated source line");
      assert.notInclude(staged?.stagedPatch ?? "", "converted");
      assert.notInclude(staged?.stagedPatch ?? "", "\u001b[");
      assert.include(staged?.stagedSummary ?? "", "notes.doc");
      assert.isFalse(yield* fileSystem.exists(`${cwd}/textconv-ran`));
    }),
  );

  it.effect("loads new and deleted files without reading their missing side", () =>
    Effect.gen(function* () {
      const cwd = yield* makeTmpDir();
      yield* initRepoWithCommit(cwd);
      const driver = yield* GitVcsDriver.GitVcsDriver;
      const fileSystem = yield* FileSystem.FileSystem;
      const pathService = yield* Path.Path;
      yield* writeTextFile(cwd, "added.ts", "export const added = true;\n");
      yield* fileSystem.remove(pathService.join(cwd, "README.md"));

      const [added, deleted] = yield* Effect.all([
        driver.getReviewDiffFileContents(
          makeReviewDiffFileContentsInput(cwd, {
            changeType: "new",
            oldPath: "added.ts",
            newPath: "added.ts",
          }),
        ),
        driver.getReviewDiffFileContents(
          makeReviewDiffFileContentsInput(cwd, { changeType: "deleted" }),
        ),
      ]);

      assert.deepStrictEqual(added, {
        oldContents: "",
        newContents: "export const added = true;\n",
      });
      assert.deepStrictEqual(deleted, {
        oldContents: "# test\n",
        newContents: "",
      });
    }),
  );

  it.effect("loads merge-base and disk contents for Changes expansion", () =>
    Effect.gen(function* () {
      const cwd = yield* makeTmpDir();
      const { initialBranch } = yield* initRepoWithCommit(cwd);
      const driver = yield* GitVcsDriver.GitVcsDriver;
      yield* git(cwd, ["checkout", "-b", "feature/context"]);
      yield* writeTextFile(cwd, "README.md", "# branch change\nunchanged context\n");
      yield* git(cwd, ["add", "README.md"]);
      yield* git(cwd, ["commit", "-m", "change readme"]);
      yield* writeTextFile(cwd, "README.md", "# dirty change\nunchanged context\n");

      const contents = yield* driver.getReviewDiffFileContents(
        makeReviewDiffFileContentsInput(cwd, {
          sourceKind: "branch-range",
          baseRef: initialBranch,
          headRef: "feature/context",
        }),
      );

      assert.strictEqual(contents.oldContents, "# test\n");
      assert.strictEqual(contents.newContents, "# dirty change\nunchanged context\n");
    }),
  );

  it.effect("loads working-tree contents as Git diffs them under the ident attribute", () =>
    Effect.gen(function* () {
      const cwd = yield* makeTmpDir();
      yield* initRepoWithCommit(cwd);
      const driver = yield* GitVcsDriver.GitVcsDriver;
      const fileSystem = yield* FileSystem.FileSystem;
      const filePath = (yield* Path.Path).join(cwd, "README.md");
      const committed = "$Id$\nfirst\nsecond\n";
      yield* writeTextFile(cwd, ".gitattributes", "README.md ident\n");
      yield* writeTextFile(cwd, "README.md", committed);
      yield* writeTextFile(cwd, "PLAIN.md", "plain\n");
      yield* git(cwd, ["add", "."]);
      yield* git(cwd, ["commit", "-m", "add ident keyword"]);
      // Checkout smudges the keyword to `$Id: <blob> $`.
      yield* fileSystem.remove(filePath);
      yield* git(cwd, ["checkout-index", "--force", "README.md"]);
      const smudged = yield* fileSystem.readFileString(filePath);
      assert.match(smudged, /^\$Id: [0-9a-f]{40} \$\n/);
      yield* writeTextFile(cwd, "README.md", smudged.replace("first", "edited"));
      yield* writeTextFile(cwd, "PLAIN.md", "$Id: literal $\n");
      const disk = yield* fileSystem.readFile(filePath);

      const contents = yield* driver.getReviewDiffFileContents(
        makeReviewDiffFileContentsInput(cwd),
      );
      const plain = yield* driver.getReviewDiffFileContents(
        makeReviewDiffFileContentsInput(cwd, { oldPath: "PLAIN.md", newPath: "PLAIN.md" }),
      );

      assert.deepStrictEqual(contents, {
        oldContents: committed,
        newContents: "$Id$\nedited\nsecond\n",
      });
      assert.strictEqual(plain.newContents, "$Id: literal $\n");
      yield* writeTextFile(cwd, "README.md", "$Id: x $Id: y $\n");
      const sharedDollar = yield* driver.getReviewDiffFileContents(
        makeReviewDiffFileContentsInput(cwd),
      );
      assert.strictEqual(sharedDollar.newContents, "$Id$Id: y $\n");
      yield* git(cwd, ["config", "filter.unrelated.clean", "touch filter-ran; cat"]);
      yield* writeTextFile(cwd, ".gitattributes", "README.md ident text eol=lf\n");
      yield* writeTextFile(
        cwd,
        "README.md",
        smudged.replace("first", "edited").replaceAll("\n", "\r\n"),
      );
      const crlf = yield* driver.getReviewDiffFileContents(makeReviewDiffFileContentsInput(cwd));
      assert.strictEqual(crlf.newContents, "$Id$\r\nedited\r\nsecond\r\n");
      yield* fileSystem.writeFile(filePath, disk);
      yield* writeTextFile(cwd, ".gitattributes", "README.md ident=set\n");
      const literal = yield* driver.getReviewDiffFileContents(makeReviewDiffFileContentsInput(cwd));
      assert.strictEqual(literal.newContents, smudged.replace("first", "edited"));
      yield* writeTextFile(cwd, ".gitattributes", "README.md ident filter=probe\n");
      yield* git(cwd, ["config", "filter.probe.clean", "touch filter-ran; cat"]);
      const filtered = yield* driver.getReviewDiffFileContents(
        makeReviewDiffFileContentsInput(cwd),
      );
      assert.strictEqual(filtered.newContents, literal.newContents);
      yield* writeTextFile(cwd, ".gitattributes", "README.md ident filter=unspecified\n");
      yield* git(cwd, ["config", "filter.unspecified.clean", "touch filter-ran; cat"]);
      const reservedFilter = yield* driver.getReviewDiffFileContents(
        makeReviewDiffFileContentsInput(cwd),
      );
      assert.strictEqual(reservedFilter.newContents, literal.newContents);
      assert.isFalse(yield* fileSystem.exists((yield* Path.Path).join(cwd, "filter-ran")));
      assert.deepStrictEqual(yield* fileSystem.readFile(filePath), disk);
    }),
  );
});
