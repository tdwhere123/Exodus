import type { ThreadId } from "@exodus/contracts/protocol/identity";
import type {
  PullRequestInvolvement,
  PullRequestMergeMethod,
  PullRequestReviewVerdict,
  PullRequestState,
} from "@exodus/contracts/workspace";

export type PullRequestTargetInput = {
  readonly threadId?: ThreadId | undefined;
  readonly url?: string | undefined;
  readonly repository?: string | undefined;
  readonly number?: number | undefined;
  readonly host?: string | undefined;
};

export type ThreadPullRequestInput = {
  readonly number?: number | undefined;
  readonly repository?: string | undefined;
};

export type PullRequestReadSection = "body" | "checks" | "threads" | "comments" | "diff";

export type ReviewLineComment = {
  readonly path: string;
  readonly line: number;
  readonly startLine?: number | undefined;
  readonly side?: "new" | "old" | undefined;
  readonly body: string;
};

export type LinkPullRequestsInput = {
  readonly threadId?: ThreadId | undefined;
  readonly urls: ReadonlyArray<string>;
};

export type UnlinkPullRequestsInput = {
  readonly threadId?: ThreadId | undefined;
  readonly states: ReadonlyArray<PullRequestState>;
};

export type ListThreadPullRequestsInput = {
  readonly threadId?: ThreadId | undefined;
  readonly cursor?: string | undefined;
  readonly states?: ReadonlyArray<PullRequestState> | undefined;
};

export type WritePullRequestGuidesInput = {
  readonly pullRequests: ReadonlyArray<Omit<PullRequestTargetInput, "threadId">>;
};

export type PullRequestReadInput = ThreadPullRequestInput & {
  readonly include?: ReadonlyArray<PullRequestReadSection> | undefined;
  readonly includeResolved?: boolean | undefined;
  readonly cursor?: string | undefined;
};

export type PullRequestListInput = {
  readonly state?: "open" | "closed" | "merged" | "all" | undefined;
  readonly involvement?: PullRequestInvolvement | undefined;
  readonly query?: string | undefined;
  readonly limit?: number | undefined;
  readonly cursor?: string | undefined;
};

export type PullRequestCreateInput = {
  readonly title: string;
  readonly body: string;
  readonly base?: string | undefined;
  readonly draft?: boolean | undefined;
  readonly private?: boolean | undefined;
};

export type PullRequestUpdateInput = ThreadPullRequestInput & {
  readonly title?: string | undefined;
  readonly body?: string | undefined;
  readonly ready?: boolean | undefined;
  readonly state?: "open" | "closed" | undefined;
  readonly addLabels?: ReadonlyArray<string> | undefined;
  readonly removeLabels?: ReadonlyArray<string> | undefined;
  readonly requestReviewers?: ReadonlyArray<string> | undefined;
};

export type PullRequestRespondInput = ThreadPullRequestInput & {
  readonly reviewThreadId?: string | undefined;
  readonly body?: string | undefined;
  readonly resolved?: boolean | undefined;
};

export type PullRequestReviewInput = ThreadPullRequestInput & {
  readonly verdict: PullRequestReviewVerdict;
  readonly body?: string | undefined;
  readonly comments?: ReadonlyArray<ReviewLineComment> | undefined;
};

export type PullRequestMergeInput = ThreadPullRequestInput & {
  readonly expectedHeadSha: string;
  readonly auto?: boolean | undefined;
  readonly stack?: boolean | undefined;
  readonly method?: PullRequestMergeMethod | undefined;
};

export type PullRequestCiLogsInput = ThreadPullRequestInput & {
  readonly tailLines?: number | undefined;
  readonly check?: string | undefined;
};

export type PullRequestCiRerunInput = ThreadPullRequestInput & {
  readonly check?: string | undefined;
};
