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

  it.effect(
    "discards only selected tracked and untracked paths and rejects traversal before editing",
    () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        const driver = yield* GitVcsDriver.GitVcsDriver;
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        yield* commitInitialRepo(cwd, ["-b", "main"]);
        yield* writeTextFile(cwd, "README.md", "staged\n");
        yield* git(cwd, ["add", "README.md"]);
        yield* writeTextFile(cwd, "README.md", "unstaged\n");
        yield* writeTextFile(cwd, "discard/note.txt", "untracked\n");
        yield* writeTextFile(cwd, "keep.txt", "untracked\n");
        const error = yield* driver
          .discardFiles({ cwd, filePaths: ["README.md", "../outside"] })
          .pipe(Effect.flip);
        assert.include(error.detail, "relative");
        assert.equal(yield* fs.readFileString(path.join(cwd, "README.md")), "unstaged\n");
        yield* driver.discardFiles({ cwd, filePaths: ["README.md", "discard/"] });
        assert.equal(yield* fs.readFileString(path.join(cwd, "README.md")), "# test\n");
        assert.isFalse(yield* fs.exists(path.join(cwd, "discard/note.txt")));
        assert.equal(yield* git(cwd, ["status", "--porcelain"]), "?? keep.txt");
      }),
  );

  it.effect("discards a staged addition before the initial commit", () =>
    Effect.gen(function* () {
      const cwd = yield* makeTmpDir();
      const driver = yield* GitVcsDriver.GitVcsDriver;
      yield* git(cwd, ["init", "-b", "main"]);
      yield* writeTextFile(cwd, "draft.txt", "draft");
      yield* driver.stageFiles({ cwd });
      yield* driver.discardFiles({ cwd, filePaths: ["draft.txt"] });
      assert.equal(yield* git(cwd, ["ls-files"]), "");
      const fs = yield* FileSystem.FileSystem;
      assert.isFalse(yield* fs.exists((yield* Path.Path).join(cwd, "draft.txt")));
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
