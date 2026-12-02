// @effect-diagnostics nodeBuiltinImport:off - realpathSync.native resolves Windows 8.3 short names, which the Effect realPath does not.
import { assert, it, describe } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as TestClock from "effect/testing/TestClock";

import * as GitVcsDriver from "../../../../../../src/workspace/source-control/git/driver/GitVcsDriver.ts";
import { parseGitCheckoutProgressLine } from "../../../../../../src/workspace/source-control/git/driver/GitVcsDriverCore.ts";

import { git, gitWithStdin, initRepoWithCommit, layerTest, makeTmpDir, writeTextFile } from "../GitVcsDriverCoreHarness.ts";

describe("parseGitCheckoutProgressLine", () => {
  it("parses checkout progress lines from git's stderr", () => {
    assert.deepStrictEqual(parseGitCheckoutProgressLine("Updating files:  78% (2104/2700)"), {
      percent: 78,
      completed: 2104,
      total: 2700,
    });
    assert.deepStrictEqual(
      parseGitCheckoutProgressLine("Updating files: 100% (2700/2700), done."),
      { percent: 100, completed: 2700, total: 2700 },
    );
    assert.strictEqual(parseGitCheckoutProgressLine("Preparing worktree (new branch 'x')"), null);
  });
});

it.layer(layerTest)('GitVcsDriver checkout integration', (it) => {

    it.effect("treats ref names that look like options as ref names", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        const { initialBranch } = yield* initRepoWithCommit(cwd);
        const driver = yield* GitVcsDriver.GitVcsDriver;
        const fileSystem = yield* FileSystem.FileSystem;
        const pathService = yield* Path.Path;
        const remote = yield* makeTmpDir("git-remote-");
        yield* git(remote, ["init", "--bare"]);
        yield* git(cwd, ["remote", "add", "origin", remote]);
        yield* git(cwd, ["push", "origin", "HEAD:refs/heads/feature", "HEAD:refs/heads/-M"]);
        // Git refuses such branch names, but update-ref writes them, here tracking origin/feature.
        yield* git(cwd, ["update-ref", "refs/heads/-f", "HEAD"]);
        yield* git(cwd, ["config", "branch.-f.remote", "origin"]);
        yield* git(cwd, ["config", "branch.-f.merge", "refs/heads/feature"]);
        yield* git(cwd, ["branch", "keep"]);
        yield* writeTextFile(cwd, "README.md", "uncommitted work\n");
        const branches = yield* driver.listLocalBranchNames(cwd);

        yield* driver.switchRef({ cwd, refName: "-f" }).pipe(Effect.flip);
        yield* driver.switchRef({ cwd, refName: "origin/feature" }).pipe(Effect.flip);
        yield* driver.createRef({ cwd, refName: "--list" }).pipe(Effect.flip);

        assert.equal(
          yield* fileSystem.readFileString(pathService.join(cwd, "README.md")),
          "uncommitted work\n",
        );
        assert.equal(yield* git(cwd, ["branch", "--show-current"]), initialBranch);
        assert.deepEqual(yield* driver.listLocalBranchNames(cwd), branches);

        yield* git(cwd, ["checkout", "-q", "keep"]);
        yield* git(cwd, ["checkout", "-q", initialBranch]);
        assert.equal((yield* driver.switchRef({ cwd, refName: "-" })).refName, "keep");
      }),
    );

    it.effect("reports a rename as done when Git moved the ref but kept the config locked", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        yield* initRepoWithCommit(cwd);
        yield* git(cwd, ["checkout", "-b", "t3/abcd1234"]);
        yield* writeTextFile(cwd, ".git/config.lock", "");
        const driver = yield* GitVcsDriver.GitVcsDriver;

        const renamed = yield* TestClock.withLive(
          driver.renameBranch({ cwd, oldBranch: "t3/abcd1234", newBranch: "t3/fix-login" }),
        );

        assert.equal(renamed.branch, "t3/fix-login");
        assert.equal(yield* git(cwd, ["branch", "--show-current"]), "t3/fix-login");
      }),
    );

    it.effect("gives parallel renames to one generated name distinct branches", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        const { initialBranch } = yield* initRepoWithCommit(cwd);
        const path = yield* Path.Path;
        const worktrees = yield* makeTmpDir("git-worktrees-");
        const driver = yield* GitVcsDriver.GitVcsDriver;
        // A multi-model send launches one worktree per model with the same message, so their
        // generated names often match and the renames can land together.
        const temporaryBranches = ["t3/aaaa1111", "t3/bbbb2222", "t3/cccc3333"];
        yield* Effect.forEach(temporaryBranches, (branch) =>
          driver.createWorktree({
            cwd,
            path: path.join(worktrees, branch.replace("/", "-")),
            refName: initialBranch,
            newRefName: branch,
          }),
        );

        const renamed = yield* Effect.forEach(
          temporaryBranches,
          (branch) =>
            driver.renameBranch({
              cwd: path.join(worktrees, branch.replace("/", "-")),
              oldBranch: branch,
              newBranch: "feat/add-search",
            }),
          { concurrency: "unbounded" },
        );

        assert.deepStrictEqual(renamed.map((result) => result.branch).toSorted(), [
          "feat/add-search",
          "feat/add-search-1",
          "feat/add-search-2",
        ]);
      }),
    );

    it.effect("preserves exact custom names and refuses collisions without a suffix", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        const { initialBranch } = yield* initRepoWithCommit(cwd);
        const driver = yield* GitVcsDriver.GitVcsDriver;
        yield* driver.createRef({ cwd, refName: "Julius/ABC-123" });
        const failed = yield* driver
          .renameBranch({
            cwd,
            oldBranch: initialBranch,
            newBranch: "Julius/ABC-123",
            exactName: true,
          })
          .pipe(Effect.exit);
        assert.equal(failed._tag, "Failure");
        assert.equal(yield* git(cwd, ["branch", "--show-current"]), initialBranch);
        const renamed = yield* driver.renameBranch({
          cwd,
          oldBranch: initialBranch,
          newBranch: "Julius/ABC-124.v2",
          exactName: true,
        });
        assert.equal(renamed.branch, "Julius/ABC-124.v2");
      }),
    );

    it.effect.each(["t3", "T3"])("flattens a generated name when parent %s blocks it", (parent) =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        yield* initRepoWithCommit(cwd);
        const driver = yield* GitVcsDriver.GitVcsDriver;
        // A local `t3` branch is why launches start on the flat `t3-<hex>` temporary branch.
        yield* git(cwd, ["branch", parent]);
        yield* git(cwd, ["checkout", "-b", "t3-abcd1234"]);
        yield* git(cwd, ["branch", "t3-fix-login"]);

        const renamed = yield* driver.renameBranch({
          cwd,
          oldBranch: "t3-abcd1234",
          newBranch: "t3/fix-login",
        });

        assert.equal(renamed.branch, "t3-fix-login-1");
        assert.equal(yield* git(cwd, ["branch", "--show-current"]), "t3-fix-login-1");
      }),
    );

    it.effect.each(["t3-fix-login/child", "T3-Fix-Login/child", "T3-FIX-LOGIN"])(
      "skips a flattened name blocked by %s",
      (occupied) =>
        Effect.gen(function* () {
          const cwd = yield* makeTmpDir();
          yield* initRepoWithCommit(cwd);
          const driver = yield* GitVcsDriver.GitVcsDriver;
          yield* git(cwd, ["branch", "t3"]);
          yield* git(cwd, ["checkout", "-b", "t3-abcd1234"]);
          yield* git(cwd, ["branch", occupied]);

          const renamed = yield* driver.renameBranch({
            cwd,
            oldBranch: "t3-abcd1234",
            newBranch: "t3/fix-login",
          });

          assert.equal(renamed.branch, "t3-fix-login-1");
          assert.equal(yield* git(cwd, ["branch", "--show-current"]), "t3-fix-login-1");
        }),
    );

    it.effect("refuses exhausted automatic suffixes without changing existing branches", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        const { initialBranch } = yield* initRepoWithCommit(cwd);
        const driver = yield* GitVcsDriver.GitVcsDriver;
        const oid = yield* git(cwd, ["rev-parse", "HEAD"]);
        yield* gitWithStdin(
          cwd,
          ["update-ref", "--stdin"],
          Array.from(
            { length: 101 },
            (_, index) => `create refs/heads/${index === 0 ? "topic" : `topic-${index}`} ${oid}\n`,
          ).join(""),
        );
        const result = yield* driver
          .renameBranch({ cwd, oldBranch: initialBranch, newBranch: "topic" })
          .pipe(Effect.result);
        assert.isTrue(Result.isFailure(result));
        if (Result.isFailure(result))
          assert.include(result.failure.detail, "Could not find an available branch name");
        assert.equal(yield* git(cwd, ["branch", "--show-current"]), initialBranch);
        assert.equal((yield* driver.listLocalBranchNames(cwd)).length, 102);
      }),
    );

    it.effect.each(["untracked", "other-remote"] as const)(
      "refuses a remote switch that collides with a local branch (%s)",
      (tracking) =>
        Effect.gen(function* () {
          const cwd = yield* makeTmpDir();
          const { initialBranch } = yield* initRepoWithCommit(cwd);
          const remote = yield* makeTmpDir("git-remote-");
          yield* git(remote, ["init", "--bare"]);
          yield* git(cwd, ["remote", "add", "upstream", remote]);
          yield* git(cwd, ["push", "upstream", "HEAD:refs/heads/feature"]);
          yield* git(cwd, ["fetch", "upstream"]);
          yield* git(cwd, ["checkout", "--no-track", "-b", "feature"]);
          yield* git(cwd, ["commit", "--allow-empty", "-m", "Local work"]);
          if (tracking === "other-remote") {
            yield* git(cwd, ["remote", "add", "origin", remote]);
            yield* git(cwd, ["fetch", "origin"]);
            yield* git(cwd, ["branch", "--set-upstream-to=origin/feature", "feature"]);
          }
          const featureHead = yield* git(cwd, ["rev-parse", "feature"]);
          const upstream = yield* git(cwd, [
            "for-each-ref",
            "--format=%(upstream)",
            "refs/heads/feature",
          ]);
          yield* git(cwd, ["checkout", initialBranch]);
          const head = yield* git(cwd, ["rev-parse", "HEAD"]);
          yield* writeTextFile(cwd, "README.md", "Uncommitted work\n");
          const driver = yield* GitVcsDriver.GitVcsDriver;

          const result = yield* driver
            .switchRef({ cwd, refName: "upstream/feature" })
            .pipe(Effect.result);
          assert.isTrue(Result.isFailure(result));
          assert.equal(yield* git(cwd, ["branch", "--show-current"]), initialBranch);
          assert.equal(yield* git(cwd, ["rev-parse", "HEAD"]), head);
          assert.equal(yield* git(cwd, ["rev-parse", "feature"]), featureHead);
          assert.equal(
            yield* git(cwd, ["for-each-ref", "--format=%(upstream)", "refs/heads/feature"]),
            upstream,
          );
          assert.equal(
            yield* (yield* FileSystem.FileSystem).readFileString(
              (yield* Path.Path).join(cwd, "README.md"),
            ),
            "Uncommitted work\n",
          );
          // Selecting the existing local branch remains an explicit, attached checkout.
          assert.equal((yield* driver.switchRef({ cwd, refName: "feature" })).refName, "feature");
          assert.equal(yield* git(cwd, ["symbolic-ref", "HEAD"]), "refs/heads/feature");
        }),
    );

    it.effect("rejects a missing branch without restoring a matching dirty file", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        const { initialBranch } = yield* initRepoWithCommit(cwd);
        const driver = yield* GitVcsDriver.GitVcsDriver;
        yield* writeTextFile(cwd, "obsolete-branch", "original\n");
        yield* git(cwd, ["add", "obsolete-branch"]);
        yield* git(cwd, ["commit", "-m", "tracked file"]);
        yield* git(cwd, ["branch", "obsolete-branch"]);
        yield* git(cwd, ["branch", "-D", "obsolete-branch"]);
        yield* writeTextFile(cwd, "obsolete-branch", "uncommitted work\n");

        const result = yield* driver
          .switchRef({ cwd, refName: "obsolete-branch" })
          .pipe(Effect.result);

        assert.equal(result._tag, "Failure");
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        assert.equal(
          yield* fileSystem.readFileString(path.join(cwd, "obsolete-branch")),
          "uncommitted work\n",
        );
        assert.equal(yield* git(cwd, ["branch", "--show-current"]), initialBranch);
      }),
    );

    it.effect("explains how to proceed when local changes block a branch switch", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        const { initialBranch } = yield* initRepoWithCommit(cwd);
        const driver = yield* GitVcsDriver.GitVcsDriver;
        yield* writeTextFile(cwd, "example.txt", "main\n");
        yield* git(cwd, ["add", "example.txt"]);
        yield* git(cwd, ["commit", "-m", "main example"]);
        yield* git(cwd, ["checkout", "-q", "-b", "feature"]);
        yield* writeTextFile(cwd, "example.txt", "feature\n");
        yield* git(cwd, ["commit", "-am", "feature example"]);
        yield* git(cwd, ["checkout", "-q", initialBranch]);
        yield* writeTextFile(cwd, "example.txt", "uncommitted work\n");

        const error = yield* driver.switchRef({ cwd, refName: "feature" }).pipe(Effect.flip);

        assert.match(error.detail, /local changes/i);
        assert.match(error.detail, /commit|stash|discard/i);
        assert.equal(yield* git(cwd, ["branch", "--show-current"]), initialBranch);
      }),
    );
});
