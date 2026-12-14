import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Hex from "effect/encoding/Hex";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import type * as Scope from "effect/Scope";

import {
  GitCommandError,
  type ReviewDiffFileContentsInput,
  type ReviewDiffFileStat,
  type ReviewDiffPreviewInput,
  type ReviewDiffPreviewSource,
} from "@exodus/contracts/workspace";
import type * as GitVcsDriver from "../GitVcsDriverContract.ts";
import { decodeReviewContents, decodeReviewPatch } from "./review/GitReviewText.ts";
import { isMissingGitCwdError, isUnbornHeadStderr } from "./GitVcsExecFailure.ts";
import { REVIEW_METADATA_MAX_OUTPUT_BYTES, type GitVcsExec } from "./GitVcsExec.ts";
import {
  GIT_IDENT_KEYWORD,
  REVIEW_DIFF_ARGS,
  REVIEW_DIFF_PATCH_MAX_OUTPUT_BYTES,
  parseReviewNumstat,
} from "./GitVcsPatch.ts";

const REVIEW_TRACKED_PREVIEW_CAPACITY = 16;
const REVIEW_TRACKED_PREVIEW_TTL_MS = 30_000;
const REVIEW_DIFF_FILE_MAX_OUTPUT_BYTES = 1024 * 1024;

export interface GitVcsReviewDeps {
  readonly exec: GitVcsExec;
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly isServerInternalPath: (candidate: string) => Effect.Effect<boolean>;
  readonly resolveReviewRepository: (
    cwd: string,
    needsCurrentBranch: boolean,
  ) => Effect.Effect<
    { worktreeRoot: string; currentBranch: string | null } | null,
    GitCommandError,
    never
  >;
  readonly prepareUntrackedReviewIndex: (
    cwd: string,
    pathArgs: ReadonlyArray<string>,
    onlyPath?: string,
  ) => Effect.Effect<
    { env?: NodeJS.ProcessEnv | undefined; omitted: boolean } | null,
    GitCommandError,
    Scope.Scope
  >;
  readonly resolveReviewMergeBase: (
    cwd: string,
    branch: string | null,
    explicitBaseRef?: string,
  ) => Effect.Effect<{ baseRef: string | null; mergeBase: string }, GitCommandError, never>;
  readonly resolveReviewCommit: (
    cwd: string,
    sha: string,
  ) => Effect.Effect<{ sha: string; parent: string }, GitCommandError, never>;
  readonly readEmptyTreeHash: (cwd: string) => Effect.Effect<string, GitCommandError, never>;
  readonly reviewCommitError: (cwd: string, detail: string) => GitCommandError;
  readonly readReviewCommitMessage: (
    cwd: string,
    sha: string,
  ) => Effect.Effect<{ subject: string; body: string }, GitCommandError, never>;
}

export const makeGitVcsReview = Effect.fn("makeGitVcsReview")(function* (deps: GitVcsReviewDeps) {
  const digest = yield* Digest.Digest;
  const random = yield* SecureRandom.SecureRandom;
  const {
    exec,
    fileSystem,
    path,
    isServerInternalPath,
    resolveReviewRepository,
    prepareUntrackedReviewIndex,
    resolveReviewMergeBase,
    resolveReviewCommit,
    readEmptyTreeHash,
    reviewCommitError,
    readReviewCommitMessage,
  } = deps;
  const { executeGit, runGitStdout, runGitStdoutWithOptions } = exec;

  type ReviewTrackedDiff = {
    readonly stdout: string;
    readonly stdoutTruncated: boolean;
    readonly files: ReadonlyArray<ReviewDiffFileStat>;
  };
  // A trackedOnly read, kept by its completionToken so the complete read that follows it adds
  // only the untracked files. Taken once, so a later complete read always reads fresh.
  const trackedReviewPreviews = new Map<
    string,
    {
      readonly key: string;
      readonly expiresAt: number;
      readonly repository: { readonly worktreeRoot: string; readonly currentBranch: string | null };
      readonly review: { readonly baseRef: string | null; readonly mergeBase: string | null };
      readonly dirty: ReviewTrackedDiff;
      readonly base: ReviewTrackedDiff;
    }
  >();
  const trackedReviewPreviewKey = (input: ReviewDiffPreviewInput) =>
    JSON.stringify([
      input.cwd,
      input.baseRef ?? null,
      input.sourceKind ?? null,
      input.ignoreWhitespace === true,
      input.metadataOnly === true,
    ]);
  const takeTrackedReviewPreview = Effect.fn("takeTrackedReviewPreview")(function* (
    input: ReviewDiffPreviewInput,
  ) {
    if (input.completionToken === undefined || input.trackedOnly) return undefined;
    const entry = trackedReviewPreviews.get(input.completionToken);
    if (entry === undefined) return undefined;
    trackedReviewPreviews.delete(input.completionToken);
    if (entry.key !== trackedReviewPreviewKey(input)) return undefined;
    if ((yield* Clock.currentTimeMillis) > entry.expiresAt) return undefined;
    return entry;
  });

  const getReviewDiffPreview = Effect.fn("getReviewDiffPreview")(function* (
    input: ReviewDiffPreviewInput,
  ) {
    const pathArgs = input.file
      ? [input.file.path, ...(input.file.previousPath ? [input.file.previousPath] : [])].map(
          (path) => `:(top,literal)${path}`,
        )
      : [];
    const patchLimit = input.file
      ? REVIEW_DIFF_FILE_MAX_OUTPUT_BYTES
      : REVIEW_DIFF_PATCH_MAX_OUTPUT_BYTES;
    if (
      input.sourceKind !== undefined &&
      input.file &&
      input.file.sourceKind !== input.sourceKind
    ) {
      return yield* new GitCommandError({
        operation: "GitVcsDriver.getReviewDiffPreview",
        command: "git diff",
        cwd: input.cwd,
        detail: "Review source selectors must agree.",
      });
    }
    const sourceKind = input.file?.sourceKind ?? input.sourceKind;
    const comparison = input.file?.comparison;
    if (
      comparison !== undefined &&
      (sourceKind !== "working-tree" ||
        input.baseRef !== undefined ||
        input.mergeBase !== undefined ||
        input.commitSha !== undefined ||
        input.completionToken !== undefined ||
        input.trackedOnly ||
        input.metadataOnly)
    ) {
      return yield* new GitCommandError({
        operation: "GitVcsDriver.getReviewDiffPreview.indexScope",
        command: "git diff",
        cwd: input.cwd,
        detail:
          "An index comparison requires a single working-tree file without revision selectors.",
      });
    }
    const previewMergeBase =
      input.file?.sourceKind === "branch-range" ? input.mergeBase : undefined;
    const needsCurrentBranch =
      input.commitSha === undefined &&
      input.file?.sourceKind !== "commit" &&
      sourceKind !== "working-tree" &&
      previewMergeBase === undefined;
    const reusesTracked = input.file === undefined && input.commitSha === undefined;
    const tracked = reusesTracked ? yield* takeTrackedReviewPreview(input) : undefined;
    const repository =
      tracked?.repository ??
      (yield* resolveReviewRepository(input.cwd, needsCurrentBranch).pipe(
        Effect.catchTags({
          GitCommandError: (error) =>
            isMissingGitCwdError(error) ? Effect.succeed(null) : Effect.fail(error),
        }),
      ));
    if (!repository?.worktreeRoot) {
      return {
        cwd: input.cwd,
        generatedAt: yield* DateTime.now,
        sources: [],
      };
    }

    const cwd = repository.worktreeRoot;
    const hashDiff = (diff: string, files: ReadonlyArray<ReviewDiffFileStat>) =>
      digest.digest(Digest.sha256, new TextEncoder().encode(JSON.stringify([diff, files]))).pipe(
        Effect.map(Hex.encode),
        Effect.mapError(
          (cause) =>
            new GitCommandError({
              operation: "GitVcsDriver.getReviewDiffPreview.hash",
              command: "crypto.digest SHA-256",
              cwd,
              detail: "Failed to hash review diff.",
              cause,
            }),
        ),
      );
    if (input.file && comparison !== undefined) {
      const scopedError = (detail: string) =>
        new GitCommandError({
          operation: "GitVcsDriver.getReviewDiffPreview.indexScope",
          command: "git diff",
          cwd,
          detail,
        });
      const result = yield* executeGit(
        "GitVcsDriver.getReviewDiffPreview.indexScope",
        cwd,
        [
          ...REVIEW_DIFF_ARGS,
          ...(input.ignoreWhitespace ? ["--ignore-all-space"] : []),
          ...(comparison === "head-index" ? ["--cached"] : []),
          "--raw",
          "--numstat",
          "-z",
          "--patch",
          "--",
          ...pathArgs,
        ],
        {
          maxOutputBytes: patchLimit,
          appendTruncationMarker: true,
          decodeStdout: decodeReviewPatch,
        },
      );
      let diff = "";
      let files: ReviewDiffFileStat[] = [];
      if (result.stdout.length > 0) {
        // Git separates the NUL-delimited metadata and patch with an additional NUL.
        const patchStart = result.stdout.indexOf("\0\0diff --git ");
        if (patchStart < 0) {
          return yield* scopedError("Git did not return a usable file comparison.");
        }
        const metadata = result.stdout.slice(0, patchStart);
        if (
          metadata
            .split("\0")
            .some((field) => /^:[0-7]{6} [0-7]{6} [0-9a-f]+ [0-9a-f]+ U$/.test(field))
        ) {
          return yield* scopedError("An unmerged file does not have a single index comparison.");
        }
        files = parseReviewNumstat(metadata);
        if (files.length !== 1 || files[0]?.path !== input.file.path) {
          return yield* scopedError("Git did not resolve the selected file for this comparison.");
        }
        diff = result.stdout.slice(patchStart + 2);
      } else {
        const indexed = yield* executeGit(
          "GitVcsDriver.getReviewDiffPreview.indexScope.file",
          cwd,
          ["ls-files", "--cached", "-z", "--", `:(top,literal)${input.file.path}`],
          { maxOutputBytes: REVIEW_METADATA_MAX_OUTPUT_BYTES },
        );
        if (indexed.stdout !== `${input.file.path}\0`) {
          return yield* scopedError("The selected file has no single entry in the Git index.");
        }
      }
      return {
        cwd: input.cwd,
        generatedAt: yield* DateTime.now,
        sources: [
          {
            id: "working-tree",
            kind: "working-tree" as const,
            comparison,
            title: comparison === "head-index" ? "Staged changes" : "Unstaged changes",
            baseRef: null,
            headRef: null,
            diff,
            diffHash: yield* hashDiff(diff, files),
            files,
            truncated: result.stdoutTruncated,
          },
        ],
      };
    }

    if (input.commitSha !== undefined || input.file?.sourceKind === "commit") {
      if (!input.commitSha || (input.file && input.file.sourceKind !== "commit")) {
        return yield* reviewCommitError(cwd, "Selected commit request is invalid.");
      }
      const commit = yield* resolveReviewCommit(cwd, input.commitSha);
      const { subject, body } = yield* readReviewCommitMessage(cwd, commit.sha);
      const diffArgs = [
        ...REVIEW_DIFF_ARGS,
        ...(input.ignoreWhitespace ? ["--ignore-all-space"] : []),
      ];
      const stat = yield* executeGit(
        "GitVcsDriver.getReviewDiffPreview.commitStat",
        cwd,
        [...diffArgs, "--raw", "--numstat", "-z", commit.parent, commit.sha, "--", ...pathArgs],
        { maxOutputBytes: REVIEW_METADATA_MAX_OUTPUT_BYTES },
      );
      const files = parseReviewNumstat(stat.stdout);
      const patch =
        input.metadataOnly && !input.file
          ? { stdout: "", stdoutTruncated: false }
          : yield* executeGit(
              "GitVcsDriver.getReviewDiffPreview.commitPatch",
              cwd,
              [...diffArgs, "--patch", commit.parent, commit.sha, "--", ...pathArgs],
              {
                maxOutputBytes: patchLimit,
                appendTruncationMarker: true,
                decodeStdout: decodeReviewPatch,
              },
            );
      const diffHash = yield* hashDiff(patch.stdout, files);
      return {
        cwd: input.cwd,
        generatedAt: yield* DateTime.now,
        sources: [
          {
            id: commit.sha,
            kind: "commit" as const,
            title: `Commit ${commit.sha.slice(0, 7)}`,
            ...(subject.trim() ? { commitSubject: subject.trim() } : {}),
            ...(body ? { commitBody: body } : {}),
            baseRef: commit.parent,
            headRef: commit.sha,
            diff: patch.stdout,
            files,
            diffHash,
            truncated: patch.stdoutTruncated,
            ...(input.metadataOnly && !input.file ? { patchesDeferred: true } : {}),
          },
        ],
      };
    }

    const dirtyRef = sourceKind === "branch-range" ? null : "HEAD";
    const review =
      tracked?.review ??
      (sourceKind === "working-tree"
        ? { baseRef: input.baseRef ?? null, mergeBase: null }
        : previewMergeBase !== undefined
          ? { baseRef: input.baseRef ?? null, mergeBase: previewMergeBase }
          : yield* resolveReviewMergeBase(cwd, repository.currentBranch, input.baseRef));

    const diffArgs = [
      ...REVIEW_DIFF_ARGS,
      ...(input.ignoreWhitespace ? ["--ignore-all-space"] : []),
    ];
    const readStats = Effect.fn("GitVcsDriver.getReviewDiffPreview.stat")(function* (
      ref: string,
      env?: NodeJS.ProcessEnv,
    ) {
      const args = [...diffArgs, "--raw", "--numstat", "-z"];
      const result = yield* executeGit(
        "GitVcsDriver.getReviewDiffPreview.stat",
        cwd,
        [...args, ref, "--", ...pathArgs],
        { allowNonZeroExit: true, maxOutputBytes: REVIEW_METADATA_MAX_OUTPUT_BYTES, env },
      );
      if (result.exitCode === 0) return { ref, files: parseReviewNumstat(result.stdout) };
      if (ref === "HEAD" && isUnbornHeadStderr(result.stderr)) {
        const emptyTree = yield* readEmptyTreeHash(cwd);
        const stdout = yield* runGitStdoutWithOptions(
          "GitVcsDriver.getReviewDiffPreview.unbornStat",
          cwd,
          [...args, emptyTree, "--", ...pathArgs],
          { maxOutputBytes: REVIEW_METADATA_MAX_OUTPUT_BYTES, env },
        );
        return { ref: emptyTree, files: parseReviewNumstat(stdout) };
      }
      return yield* new GitCommandError({
        operation: "GitVcsDriver.getReviewDiffPreview.stat",
        cwd,
        command: "git diff --numstat",
        detail: "Could not read complete diff statistics.",
        exitCode: result.exitCode,
      });
    });
    // A file the preview did not list as new is stat-ed against the real index first. `git diff`
    // lists an indexed path as anything but deleted, and `ls-files --others` never lists one.
    const indexedRef =
      input.file && !input.trackedOnly && input.file.changeType && input.file.changeType !== "new"
        ? (dirtyRef ?? review.mergeBase)
        : null;
    const indexedStat = indexedRef === null ? undefined : yield* readStats(indexedRef);
    const indexed =
      indexedStat?.files.some(
        (file) =>
          file.path === input.file?.path &&
          file.changeType !== undefined &&
          file.changeType !== "deleted",
      ) === true;
    const readTrackedDiff = Effect.fn("GitVcsDriver.getReviewDiffPreview.tracked")(function* (
      ref: string | null,
      env?: NodeJS.ProcessEnv,
      metadataOnly = false,
    ) {
      if (ref === null) return { stdout: "", stdoutTruncated: false, files: [] };
      const stat =
        env === undefined && ref === indexedRef && indexedStat !== undefined
          ? indexedStat
          : yield* readStats(ref, env);
      if (metadataOnly || stat.files.length === 0) {
        return { stdout: "", stdoutTruncated: false, files: stat.files };
      }
      const patch = yield* executeGit(
        "GitVcsDriver.getReviewDiffPreview.patch",
        cwd,
        [...diffArgs, "--patch", stat.ref, "--", ...pathArgs],
        {
          maxOutputBytes: patchLimit,
          appendTruncationMarker: true,
          decodeStdout: decodeReviewPatch,
          env,
        },
      );
      return { ...patch, files: stat.files };
    });
    const [dirtyTrackedResult, baseResult] = yield* Effect.gen(function* () {
      const untracked =
        input.trackedOnly || indexed
          ? { env: undefined, omitted: false }
          : yield* prepareUntrackedReviewIndex(cwd, pathArgs, input.file?.path);
      // Untracked files left out make the file list partial, so the bounded patch is sent instead.
      const complete = untracked !== null && !untracked.omitted;
      // With no untracked files to add, the tracked read already is the complete diff.
      if (tracked !== undefined && complete && untracked.env === undefined) {
        return [tracked.dirty, tracked.base] as const;
      }
      const metadataOnly = input.metadataOnly === true && !input.file && complete;
      const [dirty, base] =
        review.mergeBase === dirtyRef
          ? yield* readTrackedDiff(dirtyRef, untracked?.env, metadataOnly).pipe(
              Effect.map((result) => [result, result] as const),
            )
          : yield* Effect.all(
              [
                readTrackedDiff(dirtyRef, untracked?.env, metadataOnly),
                readTrackedDiff(review.mergeBase, untracked?.env, metadataOnly),
              ],
              { concurrency: 2 },
            );
      if (complete) return [dirty, base] as const;
      const incomplete = (ref: string | null, result: typeof dirty) =>
        ref === null ? result : { ...result, files: undefined, stdoutTruncated: true };
      return [incomplete(dirtyRef, dirty), incomplete(review.mergeBase, base)] as const;
    }).pipe(Effect.scoped);
    let completionToken: string | undefined;
    if (input.trackedOnly && reusesTracked && dirtyTrackedResult.files && baseResult.files) {
      completionToken = yield* random.uuidV4();
      trackedReviewPreviews.set(completionToken, {
        key: trackedReviewPreviewKey(input),
        expiresAt: (yield* Clock.currentTimeMillis) + REVIEW_TRACKED_PREVIEW_TTL_MS,
        repository,
        review,
        dirty: { ...dirtyTrackedResult, files: dirtyTrackedResult.files },
        base: { ...baseResult, files: baseResult.files },
      });
      if (trackedReviewPreviews.size > REVIEW_TRACKED_PREVIEW_CAPACITY) {
        const oldestKey = trackedReviewPreviews.keys().next().value;
        if (oldestKey !== undefined) trackedReviewPreviews.delete(oldestKey);
      }
    }
    const dirtyFiles = dirtyTrackedResult.files;
    const baseFiles = baseResult.files;
    const dirtyDiff = dirtyTrackedResult.stdout;
    const baseDiff = baseResult.stdout;
    const [dirtyDiffHash, baseDiffHash] = yield* Effect.all([
      hashDiff(dirtyDiff, dirtyFiles ?? []),
      hashDiff(baseDiff, baseFiles ?? []),
    ]);

    const sources: ReviewDiffPreviewSource[] = [
      {
        id: "working-tree",
        kind: "working-tree",
        title: "Uncommitted",
        baseRef: "HEAD",
        headRef: null,
        diff: dirtyDiff,
        ...(dirtyFiles === undefined ? {} : { files: dirtyFiles }),
        diffHash: dirtyDiffHash,
        truncated: dirtyTrackedResult.stdoutTruncated,
        ...(input.metadataOnly && !input.file && dirtyFiles !== undefined
          ? { patchesDeferred: true }
          : {}),
      },
      {
        id: "branch-range",
        kind: "branch-range",
        title: review.baseRef ? `Changes vs ${review.baseRef}` : "Changes",
        baseRef: review.baseRef,
        headRef: repository.currentBranch ?? "HEAD",
        ...(review.mergeBase === null ? {} : { mergeBase: review.mergeBase }),
        diff: baseDiff,
        ...(baseFiles === undefined ? {} : { files: baseFiles }),
        diffHash: baseDiffHash,
        truncated: baseResult.stdoutTruncated,
        ...(input.metadataOnly && !input.file && baseFiles !== undefined
          ? { patchesDeferred: true }
          : {}),
      },
    ];

    return {
      cwd: input.cwd,
      generatedAt: yield* DateTime.now,
      sources: input.sourceKind
        ? sources.filter((source) => source.kind === input.sourceKind)
        : sources,
      ...(input.trackedOnly ? { incomplete: true } : {}),
      ...(completionToken === undefined ? {} : { completionToken }),
    };
  });

  const reviewDiffFileError = (
    input: ReviewDiffFileContentsInput,
    detail: string,
    cause?: unknown,
  ) =>
    new GitCommandError({
      operation: "GitVcsDriver.getReviewDiffFileContents",
      command: "git",
      cwd: input.cwd,
      detail,
      ...(cause === undefined ? {} : { cause }),
    });

  const isPathWithinRoot = (root: string, candidate: string) => {
    const relative = path.relative(root, candidate);
    return (
      relative === "" ||
      (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
    );
  };

  const readReviewFileAtRevision = Effect.fn("readReviewFileAtRevision")(function* (
    input: ReviewDiffFileContentsInput,
    revision: string,
    relativePath: string,
  ) {
    const result = yield* executeGit(
      "GitVcsDriver.getReviewDiffFileContents.revision",
      input.cwd,
      ["show", "--end-of-options", `${revision}:${relativePath}`],
      {
        maxOutputBytes: REVIEW_DIFF_FILE_MAX_OUTPUT_BYTES,
        decodeStdout: (bytes) => decodeReviewContents(relativePath, bytes),
      },
    );
    return result.stdout;
  });

  const readWorkingTreeReviewFile = Effect.fn("readWorkingTreeReviewFile")(function* (
    input: ReviewDiffFileContentsInput,
    repositoryRoot: string,
  ) {
    const fileError = (stage: string, detail: string, cause?: unknown) =>
      new GitCommandError({
        operation: `GitVcsDriver.getReviewDiffFileContents.workingTree.${stage}`,
        command: stage,
        cwd: input.cwd,
        detail,
        ...(cause === undefined ? {} : { cause }),
      });
    const requestedPath = path.resolve(repositoryRoot, input.newPath);
    if (!isPathWithinRoot(repositoryRoot, requestedPath)) {
      return yield* fileError(
        "path.resolve",
        `Diff file '${input.newPath}' resolves outside the review workspace.`,
      );
    }

    const [realRepositoryRoot, realTarget] = yield* Effect.all([
      fileSystem.realPath(repositoryRoot),
      fileSystem.realPath(requestedPath),
    ]).pipe(
      Effect.mapError((cause) =>
        fileError("fs.realPath", `Could not resolve diff file '${input.newPath}'.`, cause),
      ),
    );
    if (!isPathWithinRoot(realRepositoryRoot, realTarget)) {
      return yield* fileError(
        "fs.realPath",
        `Diff file '${input.newPath}' resolves outside the review workspace.`,
      );
    }
    if (yield* isServerInternalPath(realTarget)) {
      return yield* fileError("fs.realPath", `Diff file '${input.newPath}' is not available.`);
    }

    const info = yield* fileSystem
      .stat(realTarget)
      .pipe(
        Effect.mapError((cause) =>
          fileError("fs.stat", `Could not inspect diff file '${input.newPath}'.`, cause),
        ),
      );
    if (info.type !== "File") {
      return yield* fileError("fs.stat", `Diff path '${input.newPath}' is not a file.`);
    }
    if (info.size > BigInt(REVIEW_DIFF_FILE_MAX_OUTPUT_BYTES)) {
      return yield* fileError(
        "fs.stat",
        `Diff file '${input.newPath}' exceeds the 1 MB expansion limit.`,
      );
    }

    const bytes = yield* fileSystem
      .readFile(realTarget)
      .pipe(
        Effect.mapError((cause) =>
          fileError("fs.readFile", `Could not read diff file '${input.newPath}'.`, cause),
        ),
      );
    const contents = yield* Effect.try({
      try: () => decodeReviewContents(input.newPath, bytes),
      catch: () => fileError("fs.readFile", `Cannot expand binary file '${input.newPath}'.`),
    });
    if (!contents.includes("$Id:")) return contents;
    const collapsed = contents.replace(GIT_IDENT_KEYWORD, () => "$Id$");
    if (collapsed === contents) return contents;
    // check-attr reports both boolean ident and literal ident=set as "set".
    const attribute = yield* runGitStdout(
      "GitVcsDriver.getReviewDiffFileContents.workingTree.ident",
      repositoryRoot,
      ["check-attr", "-z", "ident", "filter", "--", input.newPath],
    );
    const attributes = attribute.split("\0");
    if (attributes[2] !== "set" || attributes[5] !== "unspecified") return contents;

    // Literal filter=unspecified is indistinguishable from an absent filter in check-attr.
    const filters = yield* executeGit(
      "GitVcsDriver.getReviewDiffFileContents.workingTree.filters",
      repositoryRoot,
      ["config", "--name-only", "--get-regexp", "^filter\\.unspecified\\."],
      { allowNonZeroExit: true },
    );
    if (filters.exitCode !== 1 || filters.stdout.length > 0) return contents;
    // Probe a nonoverlapping keyword so ident conversion runs once on the actual file.
    const [canonicalHash, collapsedHash] = yield* Effect.all([
      runGitStdoutWithOptions(
        "GitVcsDriver.getReviewDiffFileContents.workingTree.canonicalHash",
        repositoryRoot,
        ["hash-object", "--stdin", `--path=${input.newPath}`],
        { stdin: "$Id: probe $" },
      ),
      runGitStdoutWithOptions(
        "GitVcsDriver.getReviewDiffFileContents.workingTree.collapsedHash",
        repositoryRoot,
        ["hash-object", "--stdin", `--path=${input.newPath}`],
        { stdin: "$Id$" },
      ),
    ]);
    return canonicalHash === collapsedHash ? collapsed : contents;
  });

  const getReviewDiffFileContents: GitVcsDriver.GitVcsDriver["Service"]["getReviewDiffFileContents"] =
    Effect.fn("getReviewDiffFileContents")(function* (input: ReviewDiffFileContentsInput) {
      const repositoryRoot = yield* runGitStdout(
        "GitVcsDriver.getReviewDiffFileContents.repositoryRoot",
        input.cwd,
        ["rev-parse", "--show-toplevel"],
      ).pipe(Effect.map((value) => value.trim()));
      if (repositoryRoot.length === 0) {
        return yield* reviewDiffFileError(input, "Could not resolve the Git repository root.");
      }
      if (input.sourceKind === "commit") {
        if (!input.headRef) {
          return yield* reviewDiffFileError(input, "Selected commit is no longer available.");
        }
        const commit = yield* resolveReviewCommit(input.cwd, input.headRef);
        if (input.baseRef !== commit.parent) {
          return yield* reviewDiffFileError(
            input,
            "Selected commit changed. Refresh the comparison.",
          );
        }
        const [oldContents, newContents] = yield* Effect.all(
          [
            input.changeType === "new"
              ? Effect.succeed("")
              : readReviewFileAtRevision(input, commit.parent, input.oldPath),
            input.changeType === "deleted"
              ? Effect.succeed("")
              : readReviewFileAtRevision(input, commit.sha, input.newPath),
          ],
          { concurrency: 2 },
        );
        return { oldContents, newContents };
      }
      const oldRevision =
        input.sourceKind === "working-tree"
          ? (input.baseRef ?? "HEAD")
          : (yield* resolveReviewMergeBase(input.cwd, null, input.baseRef ?? undefined)).mergeBase;
      const [oldContents, newContents] = yield* Effect.all(
        [
          input.changeType === "new"
            ? Effect.succeed("")
            : readReviewFileAtRevision(input, oldRevision, input.oldPath),
          input.changeType === "deleted"
            ? Effect.succeed("")
            : readWorkingTreeReviewFile(input, repositoryRoot),
        ],
        { concurrency: 2 },
      );
      return { oldContents, newContents };
    });

  return {
    getReviewDiffPreview,
    getReviewDiffFileContents,
  };
});
