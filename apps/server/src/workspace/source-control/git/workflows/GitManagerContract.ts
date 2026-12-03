import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";
import type * as Stream from "effect/Stream";
import type {
  GitActionProgressEvent,
  GitCommandError,
  GitPreparePullRequestThreadInput,
  GitPreparePullRequestThreadResult,
  GitPullRequestRefInput,
  GitResolvePullRequestResult,
  GitRunStackedActionInput,
  GitRunStackedActionResult,
  VcsStatusInput,
  VcsStatusResult,
  VcsStatusLocalResult,
  VcsStatusRemoteResult,
  ThreadPullRequestKey,
  VcsCreateWorktreeInput,
  VcsCreateWorktreeResult,
  GitManagerServiceError,
} from "@exodus/contracts/workspace";
import type { ProjectId } from "@exodus/contracts/protocol/identity";
import type {
  CreateWorktreeOptions,
  GitRemoteStatusOptions as GitVcsRemoteStatusOptions,
} from "../driver/GitVcsDriverContract.ts";
import type { GitCreatePullRequestResult } from "./draftOpenedPullRequest.ts";

export interface GitActionProgressReporter {
  readonly publish: (event: GitActionProgressEvent) => Effect.Effect<void, never>;
}

export interface GitRunStackedActionOptions {
  readonly actionId?: string;
  readonly progressReporter?: GitActionProgressReporter;
}

export interface GitLocalStatusOptions {
  /** Defaults to true. The branch-wide totals cost about half of a local status read. */
  readonly includeBranchChanges?: boolean;
}

export interface GitRemoteStatusOptions extends GitVcsRemoteStatusOptions {
  readonly refreshMissingPullRequest?: boolean;
  /** Details the caller just read without fetching; used instead of reading them again. */
  readonly statusDetails?: import("../driver/GitVcsDriverContract.ts").GitRemoteStatusDetails;
}

export type GitBranchPullRequest = NonNullable<VcsStatusResult["pr"]> & {
  readonly repositoryKey: string | null;
  readonly updatedAt: string | null;
  readonly closedAt?: string | null;
  readonly mergedAt?: string | null;
  readonly headSha?: string | null;
};

export class GitManager extends Context.Service<
  GitManager,
  {
    readonly createWorktree: (
      input: VcsCreateWorktreeInput,
      options?: CreateWorktreeOptions,
    ) => Effect.Effect<VcsCreateWorktreeResult, GitCommandError, never>;
    readonly status: (
      input: VcsStatusInput,
    ) => Effect.Effect<VcsStatusResult, GitManagerServiceError, never>;
    readonly localStatus: (
      input: VcsStatusInput,
      options?: GitLocalStatusOptions,
    ) => Effect.Effect<VcsStatusLocalResult, GitManagerServiceError, never>;
    readonly remoteStatus: (
      input: VcsStatusInput,
      options?: GitRemoteStatusOptions,
    ) => Effect.Effect<VcsStatusRemoteResult | null, GitManagerServiceError, never>;
    /**
     * refresh queries the host; freshGitState rereads only git state and is required before persisting.
     * A merged or closed answer is confirmed against git state unless confirmTerminal is false;
     * callers that opt out confirm before acting on it.
     */
    readonly branchPullRequest: (
      input: { readonly cwd: string; readonly branch: string },
      options?: {
        readonly refresh?: boolean;
        readonly freshGitState?: boolean;
        readonly confirmTerminal?: boolean;
        /** Also accept a pull request merged inside a fork when the host searched upstream. */
        readonly includeHeadRepository?: boolean;
      },
    ) => Effect.Effect<GitBranchPullRequest | null, GitManagerServiceError, never>;
    /** Whether T3 checked this pull request out onto the branch, which ties it to later threads. */
    readonly checkedOutPullRequest: (input: {
      readonly cwd: string;
      readonly branch: string;
      readonly url: string;
    }) => Effect.Effect<boolean, never, never>;
    readonly invalidateLocalStatus: (cwd: string) => Effect.Effect<void, never, never>;
    readonly invalidateRemoteStatus: (cwd: string) => Effect.Effect<void, never, never>;
    readonly invalidateStatus: (cwd: string) => Effect.Effect<void, never, never>;
    readonly invalidateLocalStatusReads: (cwd: string) => Effect.Effect<void, never, never>;
    readonly invalidateRemoteStatusReads: (cwd: string) => Effect.Effect<void, never, never>;
    readonly invalidateStatusReads: (cwd: string) => Effect.Effect<void, never, never>;
    readonly resolvePullRequest: (
      input: GitPullRequestRefInput,
    ) => Effect.Effect<GitResolvePullRequestResult, GitManagerServiceError, never>;
    readonly preparePullRequestThread: (
      input: GitPreparePullRequestThreadInput,
    ) => Effect.Effect<GitPreparePullRequestThreadResult, GitManagerServiceError, never>;
    readonly runStackedAction: (
      input: GitRunStackedActionInput,
      options?: GitRunStackedActionOptions,
    ) => Effect.Effect<GitRunStackedActionResult, GitManagerServiceError, never>;
    /** Pushes the checkout's branch when needed, then opens its PR or returns the one already open. */
    readonly createPullRequest: (input: {
      readonly cwd: string;
      readonly projectId: ProjectId;
      readonly title: string;
      readonly body: string;
      readonly baseBranch?: string | undefined;
      readonly draft?: boolean | undefined;
      /**
       * Opens it where only people with write access see it. The branch goes to the host's
       * private companion repository and never to the repository itself. Fails on a host
       * without private pull requests.
       */
      readonly private?: boolean | undefined;
    }) => Effect.Effect<GitCreatePullRequestResult, GitManagerServiceError, never>;
    readonly subscribePullRequestStateChanges: Effect.Effect<
      Stream.Stream<ThreadPullRequestKey>,
      never,
      Scope.Scope
    >;
  }
>()("@exodus/server/workspace/source-control/git/workflows/GitManagerContract/GitManager") {}
