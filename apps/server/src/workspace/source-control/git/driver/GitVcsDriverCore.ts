import * as Cache from "effect/Cache";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import { ChildProcessSpawner } from "effect/process";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";

import { GitCommandError } from "@exodus/contracts/workspace";
import * as HostProcess from "@exodus/shared/HostProcess";
import { PhysicalResourceAdmission } from "../../../../host/admission/resourceAdmission.ts";
import { makeIsServerInternalPath } from "../../../../access/session/serverInternalPaths.ts";
import * as ServerConfig from "../../../../platform/config/ServerConfig.ts";
import { VcsAutomaticFetchInterval } from "../status/VcsAutomaticFetchInterval.ts";
import * as GitVcsDriver from "./GitVcsDriverContract.ts";
import { makeGitVcsCheckout, parseGitCheckoutProgressLine } from "./core/GitVcsCheckout.ts";
import {
  makeGitVcsExec,
  splitNullSeparatedGitStdoutPaths,
  windowsLongPathConfigEnv,
  type GitVcsRepositoryPaths,
} from "./core/GitVcsExec.ts";
import { isNonRepositoryGitStderr } from "./core/GitVcsExecFailure.ts";
import { makeGitVcsFetch } from "./core/GitVcsFetch.ts";
import { makeGitVcsPatch, PATCH_RENDER_PREFIX_ARGS, parseReviewNumstat } from "./core/GitVcsPatch.ts";
import { makeGitVcsRefs } from "./core/GitVcsRefs.ts";
import { makeGitVcsRemote } from "./core/GitVcsRemote.ts";
import { makeGitVcsReview } from "./core/GitVcsReview.ts";
import { makeGitVcsReviewIndex } from "./core/GitVcsReviewIndex.ts";
import { makeGitVcsStatus } from "./core/GitVcsStatus.ts";
import { makeGitVcsStatusRemote } from "./core/GitVcsStatusRemote.ts";
import { makeGitVcsWorktree } from "./core/GitVcsWorktree.ts";

export {
  PATCH_RENDER_PREFIX_ARGS,
  splitNullSeparatedGitStdoutPaths,
  parseGitCheckoutProgressLine,
  isNonRepositoryGitStderr,
  windowsLongPathConfigEnv,
};

export const makeGitVcsDriverCore = Effect.fn("makeGitVcsDriverCore")(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const commandSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const configuredAdmission = yield* Effect.serviceOption(PhysicalResourceAdmission);
  const { worktreesDir, worktreeCheckoutCacheDir } = yield* ServerConfig.ServerConfig;
  const isServerInternalPath = yield* makeIsServerInternalPath;
  const digest = yield* Digest.Digest;
  const random = yield* SecureRandom.SecureRandom;
  const hostPlatform = yield* HostProcess.Platform;
  const serviceScope = yield* Effect.scope;
  const automaticFetchInterval = yield* VcsAutomaticFetchInterval;

  type GitError<A> = Effect.Effect<A, GitCommandError, never>;
  let resolveRepositoryPaths!: (
    cwd: string,
    refresh?: boolean,
  ) => GitError<GitVcsRepositoryPaths | null>;
  let readGitCommonDir!: (cwd: string) => GitError<string | null>;
  let readWorktreeRoot!: (cwd: string) => GitError<string | null>;
  let readCurrentBranch!: (operation: string, cwd: string) => GitError<string | null>;
  let resolveGitCommonDir!: (cwd: string) => GitError<string>;
  let normalizeRepositoryPathsCacheKey!: (cwd: string) => string;
  let repositoryPathsCache!: Cache.Cache<string, GitVcsRepositoryPaths | null, GitCommandError>;
  let repositoryPathsRefreshCache!: Cache.Cache<
    string,
    GitVcsRepositoryPaths | null,
    GitCommandError
  >;
  let invalidateStatusStaticCaches!: (
    cwd: string,
    gitCommonDir?: string | null,
  ) => Effect.Effect<void, never, never>;
  let primaryRemoteExistsCached!: (gitCommonDir: string) => GitError<boolean>;
  let readConfigValue!: GitVcsDriver.GitVcsDriver["Service"]["readConfigValue"];
  let writeConfigValue!: GitVcsDriver.GitVcsDriver["Service"]["writeConfigValue"];
  let retryWhileConfigLocked!: <A>(effect: GitError<A>) => GitError<A>;
  let currentListRefsGeneration!: (gitCommonDir: string) => number;
  let invalidateListRefsSnapshot!: (
    cwd: string,
    gitCommonDir?: string | null,
  ) => GitError<void>;
  let listRemoteNames!: (
    cwd: string,
    gitDirArgs?: ReadonlyArray<string>,
  ) => GitError<ReadonlyArray<string>>;
  let findPrimaryRemoteName!: (cwd: string) => GitError<string | null>;
  let originRemoteExists!: (cwd: string) => GitError<boolean>;
  let hasAnyRemote!: (cwd: string) => GitError<boolean>;
  let resolvePrimaryDefaultBranchName!: (
    cwd: string,
    gitDirArgs?: ReadonlyArray<string>,
  ) => GitError<string | null>;
  let resolvePrimaryRemoteName!: (cwd: string) => GitError<string>;
  let computeAheadCountAgainstBase!: (cwd: string, refName: string) => GitError<number>;
  let refreshStatusUpstreamIfStale!: (
    cwd: string,
    knownHeadRef?: string,
  ) => GitError<string | undefined>;
  let refreshStatusUpstream!: (cwd: string) => GitError<string | undefined>;
  let readStatusDetailsRemote!: (
    cwd: string,
    refreshUpstream: boolean,
    includeAheadOfDefault: boolean,
  ) => GitError<GitVcsDriver.GitRemoteStatusDetails>;
  let readCurrentUpstreamRef!: (cwd: string) => GitError<string | null>;
  let resolveCurrentUpstream!: (
    cwd: string,
    upstreamRef: string,
  ) => GitError<{ remoteName: string; branchName: string; upstreamRef: string } | null>;
  let resolveBaseBranchForNoUpstream!: (
    cwd: string,
    branch: string,
    options?: { allowRemoteOfCurrent?: boolean },
  ) => GitError<{ baseRef: string | null; comparisonRef?: string } | null>;
  let readBranchBase!: GitVcsDriver.GitVcsDriver["Service"]["readBranchBase"];
  let resolveBranchBase!: (
    cwd: string,
    baseRefName: string,
  ) => GitError<{ branchName: string; baseRef: string } | null>;
  let readEmptyTreeHash!: (cwd: string) => GitError<string>;
  let readBranchChangeTotals!: (
    cwd: string,
    branch: string | null,
    options?: {
      readonly untrackedRoots: ReadonlyArray<string>;
      readonly headOid: string | null;
      readonly indexPath?: string;
    },
  ) => GitError<GitVcsDriver.GitStatusDetails["branchChanges"]>;
  let branchExists!: (cwd: string, refName: string) => GitError<boolean>;
  let resolveCommit!: GitVcsDriver.GitVcsDriver["Service"]["resolveCommit"];
  let createBranchAt!: (
    operation: string,
    input: GitVcsDriver.GitCreateBranchInput,
    fallbackErrorDetail: string,
  ) => GitError<void>;
  let deleteLocalBranch!: GitVcsDriver.GitVcsDriver["Service"]["deleteLocalBranch"];
  let switchRef!: GitVcsDriver.GitVcsDriver["Service"]["switchRef"];
  let resolveAvailableBranchName!: (cwd: string, requested: string) => GitError<string>;
  let supportsPathspecFromFile!: (cwd: string) => GitError<boolean>;
  let prepareUntrackedReviewIndex!: (
    cwd: string,
    pathArgs: ReadonlyArray<string>,
    onlyPath?: string,
  ) => GitError<{ env?: NodeJS.ProcessEnv; omitted: boolean } | null>;
  let resolveReviewMergeBase!: (
    cwd: string,
    branch: string | null,
    explicitBaseRef?: string,
  ) => GitError<{ baseRef: string | null; mergeBase: string }>;
  let resolveReviewCommit!: (
    cwd: string,
    sha: string,
  ) => GitError<{ sha: string; parent: string }>;

  const exec = makeGitVcsExec({
    fileSystem,
    path,
    commandSpawner,
    hostPlatform,
    configuredAdmission,
    resolveRepositoryPaths: (cwd) => resolveRepositoryPaths(cwd),
  });

  const checkout = makeGitVcsCheckout({
    exec,
    retryWhileConfigLocked: (effect) => retryWhileConfigLocked(effect),
    resolveCommit: (input) => resolveCommit(input),
  });
  branchExists = checkout.branchExists;
  createBranchAt = checkout.createBranchAt;
  deleteLocalBranch = checkout.deleteLocalBranch;
  switchRef = checkout.switchRef;
  resolveAvailableBranchName = checkout.resolveAvailableBranchName;

  const fetch = yield* makeGitVcsFetch({
    exec,
    fileSystem,
    path,
    hostPlatform,
    serviceScope,
    resolvePrimaryRemoteName: (cwd) => resolvePrimaryRemoteName(cwd),
    listRemoteNames: (cwd, gitDirArgs) => listRemoteNames(cwd, gitDirArgs),
    branchExists: (cwd, refName) => branchExists(cwd, refName),
    createBranchAt: (operation, input, fallbackErrorDetail) =>
      createBranchAt(operation, input, fallbackErrorDetail),
  });
  resolveCommit = fetch.resolveCommit;

  const remote = makeGitVcsRemote({
    exec,
    readCurrentBranch: (operation, cwd) => readCurrentBranch(operation, cwd),
    readConfigValue: (cwd, key) => readConfigValue(cwd, key),
    writeConfigValue: (input) => writeConfigValue(input),
    resolveDefaultBranchName: (cwd, remoteName, gitDirArgs) =>
      fetch.resolveDefaultBranchName(cwd, remoteName, gitDirArgs),
    resolveBaseBranchForNoUpstream: (cwd, branch, options) =>
      resolveBaseBranchForNoUpstream(cwd, branch, options),
    readCurrentUpstreamRef: (cwd) => readCurrentUpstreamRef(cwd),
    resolveCurrentUpstream: (cwd, upstreamRef) => resolveCurrentUpstream(cwd, upstreamRef),
    resolveGitCommonDir: (cwd) => resolveGitCommonDir(cwd),
    resolveRepositoryPaths: (cwd, refresh) => resolveRepositoryPaths(cwd, refresh),
    primaryRemoteExistsCached: (gitCommonDir) => primaryRemoteExistsCached(gitCommonDir),
    retryWhileConfigLocked: (effect) => retryWhileConfigLocked(effect),
    refreshStatusUpstream: (cwd) => refreshStatusUpstream(cwd),
    readStatusDetailsRemote: (cwd, refreshUpstream, includeAheadOfDefault) =>
      readStatusDetailsRemote(cwd, refreshUpstream, includeAheadOfDefault),
    fetchRemoteTrackingBranch: (input) => fetch.fetchRemoteTrackingBranch(input),
    readBranchBase: (cwd, branch) => readBranchBase(cwd, branch),
    statusFetches: fetch.statusFetches,
  });
  listRemoteNames = remote.listRemoteNames;
  findPrimaryRemoteName = remote.findPrimaryRemoteName;
  originRemoteExists = remote.originRemoteExists;
  hasAnyRemote = remote.hasAnyRemote;
  resolvePrimaryDefaultBranchName = remote.resolvePrimaryDefaultBranchName;
  resolvePrimaryRemoteName = remote.resolvePrimaryRemoteName;

  const refs = yield* makeGitVcsRefs({
    exec,
    fileSystem,
    path,
    resolveRepositoryPaths: (cwd, refresh) => resolveRepositoryPaths(cwd, refresh),
    resolveGitCommonDir: (cwd) => resolveGitCommonDir(cwd),
    readGitCommonDir: (cwd) => readGitCommonDir(cwd),
    readCurrentBranch: (operation, cwd) => readCurrentBranch(operation, cwd),
    resolvePrimaryRemoteName: (cwd) => resolvePrimaryRemoteName(cwd),
    remoteBranchExists: (input) => remote.remoteBranchExists(input),
    branchExists: (cwd, refName) => branchExists(cwd, refName),
    listRemoteNames: (cwd, gitDirArgs) => listRemoteNames(cwd, gitDirArgs),
    switchRef: (input) => switchRef(input),
    normalizeRepositoryPathsCacheKey: (cwd) => normalizeRepositoryPathsCacheKey(cwd),
    getRepositoryPathsCache: () => repositoryPathsCache,
    getRepositoryPathsRefreshCache: () => repositoryPathsRefreshCache,
  });
  readConfigValue = refs.readConfigValue;
  writeConfigValue = refs.writeConfigValue;
  retryWhileConfigLocked = refs.retryWhileConfigLocked;
  currentListRefsGeneration = refs.currentListRefsGeneration;
  invalidateListRefsSnapshot = refs.invalidateListRefsSnapshot;
  readBranchBase = refs.readBranchBase;
  resolveBranchBase = refs.resolveBranchBase;

  const patch = makeGitVcsPatch({
    exec,
    fileSystem,
    path,
    hostPlatform,
    readConfigValue: (cwd, key) => readConfigValue(cwd, key),
    readEmptyTreeHash: (cwd) => readEmptyTreeHash(cwd),
  });
  supportsPathspecFromFile = patch.supportsPathspecFromFile;

  const statusRemote = yield* makeGitVcsStatusRemote({
    exec,
    fileSystem,
    path,
    automaticFetchInterval,
    resolveGitCommonDir: (cwd) => resolveGitCommonDir(cwd),
    resolveRepositoryPaths: (cwd, refresh) => resolveRepositoryPaths(cwd, refresh),
    readWorktreeRoot: (cwd) => readWorktreeRoot(cwd),
    readCurrentBranch: (operation, cwd) => readCurrentBranch(operation, cwd),
    readGitCommonDir: (cwd) => readGitCommonDir(cwd),
    readConfigValue: (cwd, key) => readConfigValue(cwd, key),
    listRemoteNames: (cwd, gitDirArgs) => listRemoteNames(cwd, gitDirArgs),
    hasAnyRemote: (cwd) => hasAnyRemote(cwd),
    findPrimaryRemoteName: (cwd) => findPrimaryRemoteName(cwd),
    resolvePrimaryDefaultBranchName: (cwd, gitDirArgs) =>
      resolvePrimaryDefaultBranchName(cwd, gitDirArgs),
    originRemoteExists: (cwd) => originRemoteExists(cwd),
    refreshStatusRemote: (gitCommonDir, remoteName) =>
      fetch.refreshStatusRemote(gitCommonDir, remoteName),
    readBranchBase: (cwd, branch) => readBranchBase(cwd, branch),
    branchExists: (cwd, refName) => branchExists(cwd, refName),
    resolveDefaultBranchName: (cwd, remoteName, gitDirArgs) =>
      fetch.resolveDefaultBranchName(cwd, remoteName, gitDirArgs),
    remoteBranchExists: (input) => remote.remoteBranchExists(input),
    normalizeRepositoryPathsCacheKey: (cwd) => normalizeRepositoryPathsCacheKey(cwd),
  });
  computeAheadCountAgainstBase = statusRemote.computeAheadCountAgainstBase;
  refreshStatusUpstreamIfStale = statusRemote.refreshStatusUpstreamIfStale;
  readStatusDetailsRemote = statusRemote.readStatusDetailsRemote;
  readCurrentUpstreamRef = statusRemote.readCurrentUpstreamRef;
  resolveCurrentUpstream = statusRemote.resolveCurrentUpstream;
  resolveBaseBranchForNoUpstream = statusRemote.resolveBaseBranchForNoUpstream;

  const status = yield* makeGitVcsStatus({
    exec,
    fileSystem,
    path,
    readConfigValue: (cwd, key) => readConfigValue(cwd, key),
    currentListRefsGeneration: (gitCommonDir) => currentListRefsGeneration(gitCommonDir),
    parseReviewNumstat,
    readEmptyTreeHash: (cwd) => readEmptyTreeHash(cwd),
    listRemoteNames: (cwd, gitDirArgs) => listRemoteNames(cwd, gitDirArgs),
    resolvePrimaryDefaultBranchName: (cwd, gitDirArgs) =>
      resolvePrimaryDefaultBranchName(cwd, gitDirArgs),
    computeAheadCountAgainstBase: (cwd, refName) => computeAheadCountAgainstBase(cwd, refName),
    readBranchChangeTotals: (cwd, branch, options) =>
      readBranchChangeTotals(cwd, branch, options),
    refreshStatusUpstreamIfStale: (cwd, knownHeadRef) =>
      refreshStatusUpstreamIfStale(cwd, knownHeadRef),
    readStatusDetailsRemote: (cwd, refreshUpstream, includeAheadOfDefault) =>
      readStatusDetailsRemote(cwd, refreshUpstream, includeAheadOfDefault),
  });
  resolveRepositoryPaths = status.resolveRepositoryPaths;
  readGitCommonDir = status.readGitCommonDir;
  readWorktreeRoot = status.readWorktreeRoot;
  readCurrentBranch = status.readCurrentBranch;
  resolveGitCommonDir = status.resolveGitCommonDir;
  normalizeRepositoryPathsCacheKey = status.normalizeRepositoryPathsCacheKey;
  repositoryPathsCache = status.repositoryPathsCache;
  repositoryPathsRefreshCache = status.repositoryPathsRefreshCache;
  invalidateStatusStaticCaches = status.invalidateStatusStaticCaches;
  primaryRemoteExistsCached = status.primaryRemoteExistsCached;
  refreshStatusUpstream = status.refreshStatusUpstream;

  const resolveReviewRepository = Effect.fn("resolveReviewRepository")(function* (
    cwd: string,
    needsCurrentBranch: boolean,
  ) {
    if (
      !needsCurrentBranch &&
      !(yield* fileSystem.exists(cwd).pipe(Effect.orElseSucceed(() => true)))
    ) {
      return null;
    }
    const repository = yield* resolveRepositoryPaths(cwd);
    if (repository?.worktreeRoot == null) return null;
    const currentBranch = needsCurrentBranch
      ? yield* readCurrentBranch("GitVcsDriver.review.currentBranch", cwd)
      : null;
    return { worktreeRoot: repository.worktreeRoot, currentBranch };
  });

  const reviewIndex = makeGitVcsReviewIndex({
    exec,
    fileSystem,
    path,
    isServerInternalPath,
    resolveRepositoryPaths: (cwd, refresh) => resolveRepositoryPaths(cwd, refresh),
    readCurrentBranch: (operation, cwd) => readCurrentBranch(operation, cwd),
    branchExists: (cwd, refName) => branchExists(cwd, refName),
    resolveBaseBranchForNoUpstream: (cwd, branch, options) =>
      resolveBaseBranchForNoUpstream(cwd, branch, options),
    resolveComparisonBaseRef: (cwd, baseRef) =>
      statusRemote.resolveComparisonBaseRef(cwd, baseRef),
    supportsPathspecFromFile: (cwd) => supportsPathspecFromFile(cwd),
  });
  readEmptyTreeHash = reviewIndex.readEmptyTreeHash;
  readBranchChangeTotals = reviewIndex.readBranchChangeTotals;
  prepareUntrackedReviewIndex = reviewIndex.prepareUntrackedReviewIndex;
  resolveReviewMergeBase = reviewIndex.resolveReviewMergeBase;
  resolveReviewCommit = reviewIndex.resolveReviewCommit;

  const review = yield* makeGitVcsReview({
    exec,
    fileSystem,
    path,
    isServerInternalPath,
    resolveReviewRepository,
    prepareUntrackedReviewIndex: (cwd, pathArgs, onlyPath) =>
      prepareUntrackedReviewIndex(cwd, pathArgs, onlyPath),
    resolveReviewMergeBase: (cwd, branch, explicitBaseRef) =>
      resolveReviewMergeBase(cwd, branch, explicitBaseRef),
    resolveReviewCommit: (cwd, sha) => resolveReviewCommit(cwd, sha),
    readEmptyTreeHash: (cwd) => readEmptyTreeHash(cwd),
    reviewCommitError: reviewIndex.reviewCommitError,
    readReviewCommitMessage: (cwd, sha) => reviewIndex.readReviewCommitMessage(cwd, sha),
  });

  const worktree = yield* makeGitVcsWorktree({
    exec,
    fileSystem,
    path,
    digest,
    random,
    worktreesDir,
    worktreeCheckoutCacheDir,
    readGitCommonDir: (cwd) => readGitCommonDir(cwd),
    readConfigValue: (cwd, key) => readConfigValue(cwd, key),
    writeConfigValue: (input) => writeConfigValue(input),
    resolveBranchBase: (cwd, baseRefName) => resolveBranchBase(cwd, baseRefName),
    createBranchAt: (operation, input, fallbackErrorDetail) =>
      createBranchAt(operation, input, fallbackErrorDetail),
    deleteLocalBranch: (input) => deleteLocalBranch(input),
  });

  const withListRefsInvalidation = <A, E = never, R = never>(
    cwd: string,
    effect: Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E, R> =>
    effect.pipe(
      Effect.ensuring(
        Effect.all([
          invalidateListRefsSnapshot(cwd).pipe(Effect.ignore),
          invalidateStatusStaticCaches(cwd).pipe(Effect.ignore),
        ]),
      ),
    );
  const invalidateWorktreeCreationCaches = Effect.fn(
    "GitVcsDriverCore.invalidateWorktreeCreationCaches",
  )(function* (cwd: string) {
    let gitCommonDir = yield* readGitCommonDir(cwd).pipe(
      Effect.catchTags({ GitCommandError: () => Effect.succeed(null) }),
    );
    if (gitCommonDir === null) {
      gitCommonDir = yield* Cache.getOption(
        repositoryPathsCache,
        normalizeRepositoryPathsCacheKey(cwd),
      ).pipe(
        Effect.map((cached) => Option.getOrNull(cached)?.gitCommonDir ?? null),
        Effect.orElseSucceed(() => null),
      );
    }
    yield* Effect.all([
      invalidateListRefsSnapshot(cwd, gitCommonDir).pipe(Effect.ignore),
      invalidateStatusStaticCaches(cwd, gitCommonDir).pipe(Effect.ignore),
    ]);
  });
  const initRepoWithListRefsInvalidation: GitVcsDriver.GitVcsDriver["Service"]["initRepo"] = (
    input,
  ) =>
    refs.initRepo(input).pipe(
      Effect.ensuring(
        Effect.gen(function* () {
          const cacheKey = normalizeRepositoryPathsCacheKey(input.cwd);
          yield* Cache.invalidate(repositoryPathsRefreshCache, cacheKey);
          yield* Cache.invalidate(repositoryPathsCache, cacheKey);
          yield* invalidateListRefsSnapshot(input.cwd).pipe(Effect.ignore);
        }),
      ),
    );

  return GitVcsDriver.GitVcsDriver.of({
    execute: exec.execute,
    status: status.status,
    statusDetails: status.statusDetails,
    statusDetailsLocal: status.statusDetailsLocal,
    statusDetailsRemote: status.statusDetailsRemote,
    readLocalStatusRefSnapshot: refs.readLocalStatusRefSnapshot,
    readRefSnapshot: refs.readRefSnapshot,
    prepareCommitContext: patch.prepareCommitContext,
    commit: Effect.fnUntraced(function* (cwd, subject, body, options) {
      return yield* withListRefsInvalidation(cwd, patch.commit(cwd, subject, body, options));
    }),
    resolvePushTarget: remote.resolvePushTarget,
    pushCurrentBranch: Effect.fnUntraced(function* (cwd, fallbackBranch, options) {
      return yield* withListRefsInvalidation(cwd, remote.pushCurrentBranch(cwd, fallbackBranch, options));
    }),
    pullCurrentBranch: Effect.fnUntraced(function* (cwd) {
      return yield* withListRefsInvalidation(cwd, remote.pullCurrentBranch(cwd));
    }),
    readRangeContext: patch.readRangeContext,
    getReviewBranchCommits: reviewIndex.getReviewBranchCommits,
    getReviewDiffPreview: review.getReviewDiffPreview,
    getReviewDiffFileContents: review.getReviewDiffFileContents,
    readConfigValue: refs.readConfigValue,
    readBranchBase: refs.readBranchBase,
    resolveBranchName: refs.resolveBranchName,
    listRefs: refs.listRefs,
    createWorktree: Effect.fnUntraced(function* (input, options) {
      return yield* worktree.createWorktree(input, options).pipe(
        Effect.ensuring(invalidateWorktreeCreationCaches(input.cwd)),
      );
    }),
    clearWorktreeCheckoutCache: worktree.clearWorktreeCheckoutCache,
    fetchRefIntoBranch: Effect.fnUntraced(function* (input) {
      return yield* withListRefsInvalidation(input.cwd, fetch.fetchRefIntoBranch(input));
    }),
    fetchRefCommit: fetch.fetchRefCommit,
    resolveCommit: fetch.resolveCommit,
    refreshCheckedOutBranch: Effect.fnUntraced(function* (input) {
      return yield* withListRefsInvalidation(input.cwd, checkout.refreshCheckedOutBranch(input));
    }),
    ensureRemote: Effect.fnUntraced(function* (input) {
      return yield* withListRefsInvalidation(input.cwd, remote.ensureRemote(input));
    }),
    resolvePrimaryRemoteName: remote.resolvePrimaryRemoteName,
    resolveDefaultBranchName: fetch.resolveDefaultBranchName,
    fetchRemote: Effect.fnUntraced(function* (input) {
      return yield* withListRefsInvalidation(
        input.cwd,
        fetch.fetchRemote(input).pipe(
          Effect.flatMap((fetched) =>
            fetched
              ? Effect.void
              : fetch.fetchRemote({ cwd: input.cwd, remoteName: input.remoteName }).pipe(Effect.asVoid),
          ),
        ),
      );
    }),
    remoteExists: remote.remoteExists,
    remoteBranchExists: remote.remoteBranchExists,
    resolveRemoteTrackingCommit: fetch.resolveRemoteTrackingCommit,
    resolveWorktreeBaseRemote: fetch.resolveWorktreeBaseRemote,
    fetchWorktreeBaseCommit: Effect.fnUntraced(function* (input) {
      return yield* withListRefsInvalidation(input.cwd, fetch.fetchWorktreeBaseCommit(input));
    }),
    fetchRemoteBranch: Effect.fnUntraced(function* (input) {
      return yield* withListRefsInvalidation(input.cwd, fetch.fetchRemoteBranch(input));
    }),
    fetchRemoteTrackingBranch: Effect.fnUntraced(function* (input) {
      return yield* withListRefsInvalidation(input.cwd, fetch.fetchRemoteTrackingBranch(input));
    }),
    setBranchUpstream: Effect.fnUntraced(function* (input) {
      return yield* withListRefsInvalidation(input.cwd, refs.setBranchUpstream(input));
    }),
    createBranch: Effect.fnUntraced(function* (input) {
      return yield* withListRefsInvalidation(input.cwd, checkout.createBranch(input));
    }),
    writeConfigValue: refs.writeConfigValue,
    removeWorktree: Effect.fnUntraced(function* (input) {
      return yield* withListRefsInvalidation(input.cwd, worktree.removeWorktree(input));
    }),
    pruneWorktrees: Effect.fnUntraced(function* (input) {
      return yield* withListRefsInvalidation(input.cwd, worktree.pruneWorktrees(input));
    }),
    deleteLocalBranch: Effect.fnUntraced(function* (input) {
      return yield* withListRefsInvalidation(input.cwd, checkout.deleteLocalBranch(input));
    }),
    renameBranch: Effect.fnUntraced(function* (input) {
      return yield* withListRefsInvalidation(input.cwd, checkout.renameBranch(input));
    }),
    createRef: Effect.fnUntraced(function* (input) {
      return yield* withListRefsInvalidation(input.cwd, checkout.createRef(input));
    }),
    switchRef: Effect.fnUntraced(function* (input) {
      return yield* withListRefsInvalidation(input.cwd, checkout.switchRef(input));
    }),
    initRepo: initRepoWithListRefsInvalidation,
    invalidateRefs: Effect.fn("GitVcsDriver.invalidateRefs")(function* (cwd) {
      const cacheKey = normalizeRepositoryPathsCacheKey(cwd);
      yield* Cache.invalidate(repositoryPathsRefreshCache, cacheKey);
      yield* Cache.invalidate(repositoryPathsCache, cacheKey);
      return yield* withListRefsInvalidation(cwd, Effect.void);
    }),
    listLocalBranchNames: refs.listLocalBranchNames,
    listWorktreePaths: worktree.listWorktreePaths,
  });
});
