import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import * as GitVcsDriver from "../../../../../src/workspace/source-control/git/driver/GitVcsDriver.ts";
import {
  commitInitialRepo,
  git,
  layerTest,
  makeTmpDir,
  writeTextFile,
} from "./GitVcsDriverCoreHarness.ts";

it.layer(layerTest)("Git worktree edits", (it) => {
  it.effect(
    "stages literal selections and all files, and unstages without touching worktree edits",
    () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        yield* commitInitialRepo(cwd, ["-b", "main"]);
        const driver = yield* GitVcsDriver.GitVcsDriver;
        yield* writeTextFile(cwd, "README.md", "staged contents\n");
        yield* writeTextFile(cwd, "[draft].txt", "literal\n");
        yield* writeTextFile(cwd, "d.txt", "not a pathspec match\n");
        yield* writeTextFile(cwd, "-notes.txt", "not an option\n");
        yield* driver.stageFiles({ cwd, filePaths: ["README.md", "[draft].txt", "-notes.txt"] });
        yield* writeTextFile(cwd, "README.md", "later edits\n");
        const index = () => git(cwd, ["diff", "--cached", "--name-only"]);
        assert.deepEqual((yield* index()).split("\n"), ["-notes.txt", "README.md", "[draft].txt"]);
        const status = yield* driver.statusDetailsLocal(cwd);
        assert.include(
          status.workingTree.files.find((file) => file.path === "README.md"),
          {
            status: "modified",
            staged: true,
            unstaged: true,
            untracked: false,
            conflicted: false,
          },
        );
        assert.include(
          status.workingTree.files.find((file) => file.path === "d.txt"),
          {
            status: "untracked",
            staged: false,
            unstaged: true,
            untracked: true,
          },
        );
        yield* driver.unstageFiles({ cwd, filePaths: ["README.md"] });
        assert.deepEqual((yield* index()).split("\n"), ["-notes.txt", "[draft].txt"]);
        yield* driver.stageFiles({ cwd, filePaths: [] });
        assert.deepEqual((yield* index()).split("\n"), [
          "-notes.txt",
          "README.md",
          "[draft].txt",
          "d.txt",
        ]);
        yield* driver.unstageFiles({ cwd });
        assert.equal(yield* index(), "");
        assert.include(yield* git(cwd, ["diff", "--", "README.md"]), "+later edits");
      }),
  );

  it.effect(
    "unstages selected and all files before the initial commit while preserving worktree contents",
    () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        const driver = yield* GitVcsDriver.GitVcsDriver;
        yield* git(cwd, ["init", "-b", "main"]);
        yield* writeTextFile(cwd, "one.txt", "staged");
        yield* writeTextFile(cwd, "two.txt", "other file");
        yield* driver.stageFiles({ cwd });
        yield* writeTextFile(cwd, "one.txt", "edited after staging");
        yield* driver.unstageFiles({ cwd, filePaths: ["one.txt"] });
        assert.equal(yield* git(cwd, ["ls-files"]), "two.txt");
        yield* driver.unstageFiles({ cwd, filePaths: [] });
        assert.equal(yield* git(cwd, ["ls-files"]), "");
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        assert.equal(yield* fs.readFileString(path.join(cwd, "one.txt")), "edited after staging");
        assert.equal(yield* fs.readFileString(path.join(cwd, "two.txt")), "other file");
      }),
  );

  const expectedStatesFor = (
    driver: GitVcsDriver.GitVcsDriver["Service"],
    cwd: string,
    filePaths: readonly string[],
  ) =>
    Effect.gen(function* () {
      const status = yield* driver.statusDetailsLocal(cwd);
      return filePaths.map((filePath) => {
        const file = status.workingTree.files.find((entry) => entry.path === filePath);
        assert.ok(file?.stateDigest, `Expected stateDigest for ${filePath}`);
        return { path: filePath, stateDigest: file.stateDigest };
      });
    });

  it.effect(
    "discards only unstaged worktree edits while preserving staged index changes, and discards all when explicitly requested",
    () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        const driver = yield* GitVcsDriver.GitVcsDriver;
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        yield* commitInitialRepo(cwd, ["-b", "main"]);
        yield* writeTextFile(cwd, "README.md", "staged-A\n");
        yield* git(cwd, ["add", "README.md"]);
        yield* writeTextFile(cwd, "README.md", "unstaged-B\n");
        yield* writeTextFile(cwd, "discard/note.txt", "untracked\n");
        yield* writeTextFile(cwd, "keep.txt", "untracked\n");

        const initialStates = yield* expectedStatesFor(driver, cwd, ["README.md", "discard/"]);
        const error = yield* driver
          .discardFiles({
            cwd,
            filePaths: ["README.md", "../outside"],
            scope: "worktree",
            expectedStates: [
              initialStates[0]!,
              { path: "../outside", stateDigest: "0".repeat(32) },
            ],
          })
          .pipe(Effect.flip);
        assert.include(error.detail, "relative");
        assert.equal(yield* fs.readFileString(path.join(cwd, "README.md")), "unstaged-B\n");

        // Discarding worktree changes restores README.md from index (staged-A) and deletes discard/.
        yield* driver.discardFiles({
          cwd,
          filePaths: ["README.md", "discard/"],
          scope: "worktree",
          expectedStates: initialStates,
        });
        assert.equal(yield* fs.readFileString(path.join(cwd, "README.md")), "staged-A\n");
        assert.equal(yield* git(cwd, ["show", ":README.md"]), "staged-A");
        assert.isFalse(yield* fs.exists(path.join(cwd, "discard/note.txt")));
        assert.equal(yield* git(cwd, ["status", "--porcelain"]), "M  README.md\n?? keep.txt");

        // A staged-only file cannot be discarded with scope "worktree".
        const stagedOnlyStates = yield* expectedStatesFor(driver, cwd, ["README.md"]);
        const noUnstagedError = yield* driver
          .discardFiles({
            cwd,
            filePaths: ["README.md"],
            scope: "worktree",
            expectedStates: stagedOnlyStates,
          })
          .pipe(Effect.flip);
        assert.include(noUnstagedError.detail, "no unstaged");
        assert.equal(yield* fs.readFileString(path.join(cwd, "README.md")), "staged-A\n");
        assert.equal(yield* git(cwd, ["show", ":README.md"]), "staged-A");

        // Explicit scope "all" restores both index and worktree to HEAD while leaving keep.txt alone.
        yield* driver.discardFiles({
          cwd,
          filePaths: ["README.md"],
          scope: "all",
          expectedStates: stagedOnlyStates,
        });
        assert.equal(yield* fs.readFileString(path.join(cwd, "README.md")), "# test\n");
        assert.equal(yield* git(cwd, ["status", "--porcelain"]), "?? keep.txt");
      }),
  );

  it.effect(
    "preserves staged additions on worktree discard and removes them on full discard, both before and after the initial commit",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const driver = yield* GitVcsDriver.GitVcsDriver;

        // 1. Before the initial commit (unborn HEAD)
        const unbornCwd = yield* makeTmpDir();
        yield* git(unbornCwd, ["init", "-b", "main"]);
        yield* writeTextFile(unbornCwd, "draft.txt", "staged-draft\n");
        yield* writeTextFile(unbornCwd, "untracked.txt", "temp\n");
        yield* driver.stageFiles({ cwd: unbornCwd, filePaths: ["draft.txt"] });
        yield* writeTextFile(unbornCwd, "draft.txt", "unstaged-draft\n");

        const unbornMixed = yield* expectedStatesFor(driver, unbornCwd, [
          "draft.txt",
          "untracked.txt",
        ]);
        yield* driver.discardFiles({
          cwd: unbornCwd,
          filePaths: ["draft.txt", "untracked.txt"],
          scope: "worktree",
          expectedStates: unbornMixed,
        });
        assert.equal(yield* fs.readFileString(path.join(unbornCwd, "draft.txt")), "staged-draft\n");
        assert.equal(yield* git(unbornCwd, ["ls-files"]), "draft.txt");
        assert.isFalse(yield* fs.exists(path.join(unbornCwd, "untracked.txt")));

        const unbornStagedOnly = yield* expectedStatesFor(driver, unbornCwd, ["draft.txt"]);
        const unbornWorktreeErr = yield* driver
          .discardFiles({
            cwd: unbornCwd,
            filePaths: ["draft.txt"],
            scope: "worktree",
            expectedStates: unbornStagedOnly,
          })
          .pipe(Effect.flip);
        assert.include(unbornWorktreeErr.detail, "no unstaged");
        assert.equal(yield* git(unbornCwd, ["ls-files"]), "draft.txt");

        yield* driver.discardFiles({
          cwd: unbornCwd,
          filePaths: ["draft.txt"],
          scope: "all",
          expectedStates: unbornStagedOnly,
        });
        assert.equal(yield* git(unbornCwd, ["ls-files"]), "");
        assert.isFalse(yield* fs.exists(path.join(unbornCwd, "draft.txt")));

        // 2. After an initial commit (born HEAD): staged addition + unstaged edit, plus unstaged deletion
        const bornCwd = yield* makeTmpDir();
        yield* commitInitialRepo(bornCwd, ["-b", "main"]);
        yield* writeTextFile(bornCwd, "added.txt", "staged-new\n");
        yield* driver.stageFiles({ cwd: bornCwd, filePaths: ["added.txt"] });
        yield* writeTextFile(bornCwd, "added.txt", "unstaged-new\n");

        const bornMixed = yield* expectedStatesFor(driver, bornCwd, ["added.txt"]);
        yield* driver.discardFiles({
          cwd: bornCwd,
          filePaths: ["added.txt"],
          scope: "worktree",
          expectedStates: bornMixed,
        });
        assert.equal(yield* fs.readFileString(path.join(bornCwd, "added.txt")), "staged-new\n");
        assert.equal(yield* git(bornCwd, ["status", "--porcelain"]), "A  added.txt");

        yield* fs.remove(path.join(bornCwd, "added.txt"));
        const bornDeletedWorktree = yield* expectedStatesFor(driver, bornCwd, ["added.txt"]);
        yield* driver.discardFiles({
          cwd: bornCwd,
          filePaths: ["added.txt"],
          scope: "worktree",
          expectedStates: bornDeletedWorktree,
        });
        assert.equal(yield* fs.readFileString(path.join(bornCwd, "added.txt")), "staged-new\n");
        assert.equal(yield* git(bornCwd, ["status", "--porcelain"]), "A  added.txt");

        const bornStagedOnly = yield* expectedStatesFor(driver, bornCwd, ["added.txt"]);
        yield* driver.discardFiles({
          cwd: bornCwd,
          filePaths: ["added.txt"],
          scope: "all",
          expectedStates: bornStagedOnly,
        });
        assert.equal(yield* git(bornCwd, ["status", "--porcelain"]), "");
        assert.isFalse(yield* fs.exists(path.join(bornCwd, "added.txt")));
      }),
  );

  it.effect(
    "handles staged deletion with untracked replacement and staged rename with unstaged edits",
    () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        const driver = yield* GitVcsDriver.GitVcsDriver;
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        yield* commitInitialRepo(cwd, ["-b", "main"]);
        yield* writeTextFile(cwd, "move-me.txt", "original-body\n");
        yield* git(cwd, ["add", "move-me.txt"]);
        yield* git(cwd, ["commit", "-m", "Add move-me"]);

        // Staged deletion + untracked replacement at the same path
        yield* git(cwd, ["rm", "README.md"]);
        yield* writeTextFile(cwd, "README.md", "untracked-replacement\n");
        const replacementState = yield* expectedStatesFor(driver, cwd, ["README.md"]);
        yield* driver.discardFiles({
          cwd,
          filePaths: ["README.md"],
          scope: "worktree",
          expectedStates: replacementState,
        });
        assert.isFalse(yield* fs.exists(path.join(cwd, "README.md")));
        assert.equal(yield* git(cwd, ["status", "--porcelain"]), "D  README.md");

        const deletedStagedState = yield* expectedStatesFor(driver, cwd, ["README.md"]);
        yield* driver.discardFiles({
          cwd,
          filePaths: ["README.md"],
          scope: "all",
          expectedStates: deletedStagedState,
        });
        assert.equal(yield* fs.readFileString(path.join(cwd, "README.md")), "# test\n");

        // Staged rename + unstaged edit on the renamed path
        yield* git(cwd, ["mv", "move-me.txt", "moved.txt"]);
        yield* writeTextFile(cwd, "moved.txt", "edited-after-rename\n");
        const renamedState = yield* expectedStatesFor(driver, cwd, ["moved.txt"]);
        yield* driver.discardFiles({
          cwd,
          filePaths: ["moved.txt"],
          scope: "worktree",
          expectedStates: renamedState,
        });
        assert.equal(yield* fs.readFileString(path.join(cwd, "moved.txt")), "original-body\n");
        assert.equal(yield* git(cwd, ["status", "--porcelain"]), "R  move-me.txt -> moved.txt");
      }),
  );

  it.effect(
    "rejects stale discard requests when another window stages, unstages, or edits files before execution",
    () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        const driver = yield* GitVcsDriver.GitVcsDriver;
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        yield* commitInitialRepo(cwd, ["-b", "main"]);

        // 1. Another window stages an unstaged edit before Window 1 confirms discard.
        yield* writeTextFile(cwd, "README.md", "edit-v1\n");
        const staleBeforeStage = yield* expectedStatesFor(driver, cwd, ["README.md"]);
        yield* git(cwd, ["add", "README.md"]);
        const stagedConflict = yield* driver
          .discardFiles({
            cwd,
            filePaths: ["README.md"],
            scope: "worktree",
            expectedStates: staleBeforeStage,
          })
          .pipe(Effect.flip);
        assert.include(stagedConflict.detail, "no longer match");
        assert.equal(yield* git(cwd, ["show", ":README.md"]), "edit-v1");
        assert.equal(yield* fs.readFileString(path.join(cwd, "README.md")), "edit-v1\n");

        // 2. Another window edits worktree bytes (same byte length!) before Window 1 confirms.
        yield* writeTextFile(cwd, "README.md", "edit-v2\n");
        const staleBeforeEdit = yield* expectedStatesFor(driver, cwd, ["README.md"]);
        yield* writeTextFile(cwd, "README.md", "edit-v3\n");
        const editedConflict = yield* driver
          .discardFiles({
            cwd,
            filePaths: ["README.md"],
            scope: "worktree",
            expectedStates: staleBeforeEdit,
          })
          .pipe(Effect.flip);
        assert.include(editedConflict.detail, "no longer match");
        assert.equal(yield* fs.readFileString(path.join(cwd, "README.md")), "edit-v3\n");

        // 3. Another window unstages the staged half of a mixed file before Window 1 confirms.
        const staleBeforeUnstage = yield* expectedStatesFor(driver, cwd, ["README.md"]);
        yield* driver.unstageFiles({ cwd, filePaths: ["README.md"] });
        const unstagedConflict = yield* driver
          .discardFiles({
            cwd,
            filePaths: ["README.md"],
            scope: "worktree",
            expectedStates: staleBeforeUnstage,
          })
          .pipe(Effect.flip);
        assert.include(unstagedConflict.detail, "no longer match");
        assert.equal(yield* fs.readFileString(path.join(cwd, "README.md")), "edit-v3\n");

        // 4. Another window stages an untracked file before Window 1 confirms delete.
        yield* writeTextFile(cwd, "fresh.txt", "new-content\n");
        const staleUntracked = yield* expectedStatesFor(driver, cwd, ["fresh.txt"]);
        yield* git(cwd, ["add", "fresh.txt"]);
        const untrackedStagedConflict = yield* driver
          .discardFiles({
            cwd,
            filePaths: ["fresh.txt"],
            scope: "worktree",
            expectedStates: staleUntracked,
          })
          .pipe(Effect.flip);
        assert.include(untrackedStagedConflict.detail, "no longer match");
        assert.isTrue(yield* fs.exists(path.join(cwd, "fresh.txt")));
        assert.equal(yield* git(cwd, ["show", ":fresh.txt"]), "new-content");

        // 5. Another window modifies an untracked directory AND multi-file batch rejects atomically.
        yield* writeTextFile(cwd, "dir/one.txt", "one\n");
        const batchStates = yield* expectedStatesFor(driver, cwd, ["README.md", "dir/"]);
        yield* writeTextFile(cwd, "dir/two.txt", "two\n");
        const dirConflict = yield* driver
          .discardFiles({
            cwd,
            filePaths: ["README.md", "dir/"],
            scope: "worktree",
            expectedStates: batchStates,
          })
          .pipe(Effect.flip);
        assert.include(dirConflict.detail, "no longer match");
        assert.equal(yield* fs.readFileString(path.join(cwd, "README.md")), "edit-v3\n");
        assert.isTrue(yield* fs.exists(path.join(cwd, "dir/two.txt")));

        // 6. Nested cwd verifies and discards relative to worktree root.
        const nestedCwd = path.join(cwd, "dir");
        const nestedState = yield* expectedStatesFor(driver, nestedCwd, ["README.md"]);
        yield* driver.discardFiles({
          cwd: nestedCwd,
          filePaths: ["README.md"],
          scope: "worktree",
          expectedStates: nestedState,
        });
        assert.equal(yield* fs.readFileString(path.join(cwd, "README.md")), "# test\n");
      }),
  );

  it.effect("cherry-picks a commit and aborts a later conflict without changing HEAD", () =>
    Effect.gen(function* () {
      const cwd = yield* makeTmpDir();
      const driver = yield* GitVcsDriver.GitVcsDriver;
      yield* commitInitialRepo(cwd, ["-b", "main"]);
      yield* git(cwd, ["switch", "-c", "feature"]);
      yield* writeTextFile(cwd, "feature.txt", "feature\n");
      yield* git(cwd, ["add", "feature.txt"]);
      yield* git(cwd, ["commit", "-m", "Feature file"]);
      const first = yield* git(cwd, ["rev-parse", "HEAD"]);
      yield* writeTextFile(cwd, "README.md", "feature conflict\n");
      yield* git(cwd, ["commit", "-am", "Feature readme"]);
      const conflicting = yield* git(cwd, ["rev-parse", "HEAD"]);
      yield* git(cwd, ["switch", "main"]);
      yield* writeTextFile(cwd, "README.md", "main conflict\n");
      yield* git(cwd, ["commit", "-am", "Main readme"]);

      const picked = yield* driver.cherryPick({ cwd, commitSha: first });
      assert.deepEqual(picked, {
        subject: "Feature file",
        commitSha: yield* git(cwd, ["rev-parse", "HEAD"]),
      });
      const error = yield* driver.cherryPick({ cwd, commitSha: conflicting }).pipe(Effect.flip);
      assert.include(error.detail, "README.md");
      assert.include(error.detail, "aborted");
      assert.equal(yield* git(cwd, ["status", "--porcelain"]), "");
      assert.equal(yield* git(cwd, ["rev-parse", "HEAD"]), picked.commitSha);
      assert.equal(yield* git(cwd, ["show", "HEAD:README.md"]), "main conflict");
      const invalid = yield* driver.cherryPick({ cwd, commitSha: "--continue" }).pipe(Effect.flip);
      assert.include(invalid.detail, "cannot start");
    }),
  );

  it.effect("fast-forwards a clean target branch and reports an already-integrated source", () =>
    Effect.gen(function* () {
      const cwd = yield* makeTmpDir();
      const driver = yield* GitVcsDriver.GitVcsDriver;
      yield* commitInitialRepo(cwd, ["-b", "main"]);
      yield* git(cwd, ["switch", "-c", "feature"]);
      yield* writeTextFile(cwd, "README.md", "feature\n");
      yield* git(cwd, ["commit", "-am", "Feature"]);
      const commitSha = yield* git(cwd, ["rev-parse", "HEAD"]);
      yield* writeTextFile(cwd, "README.md", "local work\n");
      const dirty = yield* driver
        .mergeBranch({ cwd, sourceBranch: "feature", targetBranch: "main" })
        .pipe(Effect.flip);
      assert.include(dirty.detail, "must be clean");
      assert.equal(yield* git(cwd, ["branch", "--show-current"]), "feature");
      yield* git(cwd, ["restore", "README.md"]);
      assert.deepEqual(
        yield* driver.mergeBranch({ cwd, sourceBranch: "feature", targetBranch: "main" }),
        {
          targetBranch: "main",
          mergedBranch: "feature",
          commitSha,
          alreadyUpToDate: false,
        },
      );
      assert.equal(yield* git(cwd, ["branch", "--show-current"]), "main");
      assert.isTrue((yield* driver.mergeBranch({ cwd, sourceBranch: "feature" })).alreadyUpToDate);
      for (const input of [
        { cwd, sourceBranch: "--abort" },
        { cwd, sourceBranch: "feature", targetBranch: "-" },
      ]) {
        const error = yield* driver.mergeBranch(input).pipe(Effect.flip);
        assert.include(error.detail, "cannot start");
      }
    }),
  );

  it.effect("records a three-way merge and rolls back a subsequent conflicting merge", () =>
    Effect.gen(function* () {
      const cwd = yield* makeTmpDir();
      const driver = yield* GitVcsDriver.GitVcsDriver;
      yield* commitInitialRepo(cwd, ["-b", "main"]);
      yield* git(cwd, ["branch", "conflict"]);
      yield* git(cwd, ["switch", "-c", "feature"]);
      yield* writeTextFile(cwd, "feature.txt", "feature\n");
      yield* git(cwd, ["add", "feature.txt"]);
      yield* git(cwd, ["commit", "-m", "Feature"]);
      const feature = yield* git(cwd, ["rev-parse", "HEAD"]);
      yield* git(cwd, ["switch", "conflict"]);
      yield* writeTextFile(cwd, "README.md", "conflicting branch\n");
      yield* git(cwd, ["commit", "-am", "Conflicting branch"]);
      yield* git(cwd, ["switch", "main"]);
      yield* writeTextFile(cwd, "README.md", "main branch\n");
      yield* git(cwd, ["commit", "-am", "Main branch"]);
      const main = yield* git(cwd, ["rev-parse", "HEAD"]);

      const merged = yield* driver.mergeBranch({ cwd, sourceBranch: "feature" });
      assert.equal(
        yield* git(cwd, ["show", "-s", "--format=%P", merged.commitSha]),
        `${main} ${feature}`,
      );
      const error = yield* driver.mergeBranch({ cwd, sourceBranch: "conflict" }).pipe(Effect.flip);
      assert.include(error.detail, "README.md");
      assert.include(error.detail, "aborted");
      assert.equal(yield* git(cwd, ["rev-parse", "HEAD"]), merged.commitSha);
      assert.equal(yield* git(cwd, ["status", "--porcelain"]), "");

      // Create a conflict outside the RPC to observe porcelain's unmerged record.
      yield* git(cwd, ["merge", "--no-edit", "conflict"]).pipe(Effect.flip);
      const status = yield* driver.statusDetailsLocal(cwd);
      assert.include(
        status.workingTree.files.find((file) => file.path === "README.md"),
        {
          status: "conflicted",
          staged: true,
          unstaged: true,
          conflicted: true,
          untracked: false,
        },
      );
      const busy = yield* driver.mergeBranch({ cwd, sourceBranch: "feature" }).pipe(Effect.flip);
      assert.include(busy.detail, "already in progress");
      assert.include(yield* git(cwd, ["status", "--porcelain"]), "UU README.md");
      yield* git(cwd, ["merge", "--abort"]);
    }),
  );
});
