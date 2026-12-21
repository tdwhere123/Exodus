import * as Effect from "effect/Effect";
import * as RequestResolver from "effect/RequestResolver";
import type {
  PullRequestActor,
  PullRequestComment,
  PullRequestCommit,
} from "@exodus/contracts/workspace";
import * as GitHubRequestPolicy from "../../api/GitHubRequestPolicy.ts";
import * as GitHubGraphQlClient from "../../api/gitHubGraphQlClient.ts";
import { PullRequestSummary, PullRequestWatchFingerprint } from "../gitHubPullRequestBatches.ts";
import {
  PullRequestActivity,
  PullRequestCheckContexts,
  PullRequestCommitStats,
  PullRequestCore,
  PullRequestPreview as PullRequestPreviewQuery,
} from "../gitHubPullRequestQueries.ts";
import * as SourceControlRateLimit from "@exodus/source-control-core/server/SourceControlRateLimit";
import {
  pullRequestChecksFromContexts,
  pullRequestLookup,
  toPullRequestActivityPage,
  toPullRequestCommitStats,
  toPullRequestCheckContextsPage,
  toPullRequestCore,
  toPullRequestPreview,
  toPullRequestSummary,
  toPullRequestWatchFingerprint,
  decodePullRequestStacksJson,
  type GitHubPullRequestActivity,
  type GitHubPullRequestActivityPage,
} from "../gitHubPullRequestJson.ts";
import { GitHubRepositorySelectorError, type PullRequestService } from "./contracts.ts";
import {
  isNotFoundOnly,
  tolerateMissingPullRef,
  STAT_ALIASES_PER_REQUEST,
  REVIEW_THREAD_PAGES,
  parseRepositorySelector,
  readError,
  graphql,
  found,
  batchedRead,
  type Transport,
} from "./transport.ts";

const CHECK_CONTEXT_PAGES = 10;

const SUMMARY_BATCH_WINDOW = "10 millis";

/** Older Enterprise servers may lack `isRequired`. */
const asksRequired = (host: string) => host.toLowerCase() === "github.com";

/**
 * Every check context of the head commit, a page at a time, for a rollup the detail read cut at
 * its first hundred. Each page names the head it read, so a push mid-walk fails rather than
 * mixing two revisions' checks.
 */
function makeCheckReader({ client }: Transport) {
  const readAllCheckContexts = Effect.fn("GitHubPullRequestApi.readAllCheckContexts")(function* (
    input: Parameters<PullRequestService["getPullRequestDetail"]>[0],
    allowReserve: boolean,
    first: NonNullable<ReturnType<typeof toPullRequestCheckContextsPage>>,
  ) {
    const { owner, name } = parseRepositorySelector(input.repository);
    const target = { ...input, operation: "getPullRequestDetail", allowReserve };
    const contexts = [...first.contexts];
    let after = first.nextCursor;
    for (let page = 1; after !== null && page < CHECK_CONTEXT_PAGES; page++) {
      const result = yield* client
        .execute(PullRequestCheckContexts, {
          owner,
          name,
          number: input.number,
          required: asksRequired(input.host),
          after,
        })
        .pipe(graphql(target));
      const next = toPullRequestCheckContextsPage(result);
      if (next === null || next.headSha !== first.headSha) {
        return yield* readError(
          input.cwd,
          "getPullRequestDetail",
          new Error("Pull request head changed while reading checks."),
        );
      }
      if (next.nextCursor === after) return { contexts, truncated: true };
      contexts.push(...next.contexts);
      after = next.nextCursor;
    }
    return { contexts, truncated: first.nextCursor === null || after !== null };
  });

  return readAllCheckContexts;
}

export function makeDetail(transport: Transport) {
  const { client, readRequestedReviewers } = transport;
  const readAllCheckContexts = makeCheckReader(transport);
  const getPullRequestDetail: PullRequestService["getPullRequestDetail"] = (input) => {
    const { owner, name } = parseRepositorySelector(input.repository);
    const operation = "getPullRequestDetail";
    const read = (requestedReviewers: number) =>
      client.execute(
        PullRequestCore,
        {
          owner,
          name,
          number: input.number,
          headRef: `refs/pull/${input.number}/head`,
          required: asksRequired(input.host),
          requestedReviewers,
          mergeQueue: input.host.toLowerCase() === "github.com",
        },
        { tolerateErrors: tolerateMissingPullRef },
      );
    return SourceControlRateLimit.Interactive.pipe(
      Effect.flatMap((allowReserve) =>
        readRequestedReviewers(input, 100, read).pipe(
          graphql({ ...input, operation, allowReserve }),
          Effect.flatMap((result) =>
            found({ ...input, operation })(toPullRequestCore(result)).pipe(
              Effect.filterOrElse(
                (core) => !core.checksTruncated,
                (core) =>
                  readAllCheckContexts(
                    input,
                    allowReserve,
                    toPullRequestCheckContextsPage(result)!,
                  ).pipe(
                    Effect.map((all) => ({
                      ...core,
                      ...pullRequestChecksFromContexts(all.contexts),
                      checksTruncated: all.truncated,
                    })),
                  ),
              ),
            ),
          ),
        ),
      ),
    );
  };

  return {
    getPullRequestDetail,
    getPullRequestPreview: Effect.fn("GitHubPullRequestApi.getPullRequestPreview")(
      function (input) {
        const { owner, name } = parseRepositorySelector(input.repository);
        const operation = "getPullRequestPreview";
        return client
          .execute(PullRequestPreviewQuery, { owner, name, number: input.number })
          .pipe(
            graphql({ ...input, operation }),
            Effect.map(toPullRequestPreview),
            Effect.flatMap(found({ ...input, operation })),
          );
      },
    ),
  } satisfies Partial<PullRequestService>;
}

export function makeSummaries({ client }: Transport) {
  // Batch by host/credential; isolate missing PRs.
  const summaryResolver = client
    .aliased(PullRequestSummary)
    .pipe(
      RequestResolver.setDelay(SUMMARY_BATCH_WINDOW),
      RequestResolver.batchN(STAT_ALIASES_PER_REQUEST),
    );
  const getPullRequestSummary: PullRequestService["getPullRequestSummary"] = Effect.fn(
    "GitHubPullRequestApi.getPullRequestSummary",
  )(
    function* (input) {
      const lookup = pullRequestLookup(input);
      if (lookup === null) {
        return yield* new GitHubRepositorySelectorError({
          cwd: input.cwd,
          operation: "getPullRequestSummary",
        });
      }
      const result = yield* GitHubGraphQlClient.request(
        { ...lookup, stacks: input.host.toLowerCase() === "github.com" },
        summaryResolver,
      );
      const pullRequest = result.repository?.pullRequest;
      if (pullRequest == null) {
        return yield* new GitHubRequestPolicy.GitHubApiNotFoundError({
          host: input.host,
          operation: "getPullRequestSummary",
        });
      }
      return toPullRequestSummary(pullRequest);
    },
    (effect, input) =>
      effect.pipe((effect) =>
        batchedRead({ ...input, operation: "getPullRequestSummary" }, effect),
      ),
  );

  // A missing fingerprint triggers a full watch read; a failed request fails the whole batch.
  const watchFingerprintResolver = client
    .aliased(PullRequestWatchFingerprint)
    .pipe(
      RequestResolver.setDelay(SUMMARY_BATCH_WINDOW),
      RequestResolver.batchN(STAT_ALIASES_PER_REQUEST),
    );
  const getPullRequestWatchFingerprint: PullRequestService["getPullRequestWatchFingerprint"] = (
    input,
  ) => {
    const lookup = pullRequestLookup(input);
    if (lookup === null) return Effect.succeed(null);
    return GitHubGraphQlClient.request(
      { ...lookup, mergeQueue: input.host.toLowerCase() === "github.com" },
      watchFingerprintResolver,
    ).pipe(
      Effect.map((result) => {
        const pullRequest = result.repository?.pullRequest;
        return pullRequest == null ? null : toPullRequestWatchFingerprint(pullRequest);
      }),
      Effect.catchIf(isNotFoundOnly, () => Effect.succeed(null)),
      (effect) => batchedRead({ ...input, operation: "getPullRequestWatchFingerprint" }, effect),
    );
  };

  return {
    getPullRequestSummary,
    getPullRequestWatchFingerprint,
  } satisfies Partial<PullRequestService>;
}

export function makeActivity({ client }: Transport) {
  return {
    getPullRequestActivity: Effect.fn("GitHubPullRequestApi.getPullRequestActivity")(
      function* (input) {
        const { owner, name } = parseRepositorySelector(input.repository);
        let author: PullRequestActor | null = null;
        let commits: ReadonlyArray<PullRequestCommit> = [];
        let nonMergeCommitIds: ReadonlyArray<string> = [];
        const remarks: PullRequestComment[] = [];
        let commentsAfter: string | null = null;
        let reviewsAfter: string | null = null;
        let withComments = true;
        let withReviews = true;
        const target = { ...input, operation: "getPullRequestActivity" };
        const readPage = Effect.fn("GitHubPullRequestApi.readActivityPage")(function* (
          page: number,
        ) {
          const read: GitHubPullRequestActivityPage = yield* client
            .execute(PullRequestActivity, {
              owner,
              name,
              number: input.number,
              head: page === 0,
              withComments,
              commentsAfter,
              withReviews,
              reviewsAfter,
            })
            .pipe(
              graphql(target),
              Effect.map(toPullRequestActivityPage),
              Effect.flatMap(found(target)),
            );
          if (page === 0) {
            author = read.author ?? null;
            commits = read.commits ?? [];
            nonMergeCommitIds = read.nonMergeCommitIds;
          }
          remarks.push(...read.remarks);
          commentsAfter = read.nextCommentsCursor;
          reviewsAfter = read.nextReviewsCursor;
          withComments = withComments && commentsAfter !== null;
          withReviews = withReviews && reviewsAfter !== null;
        });
        yield* readPage(0);
        const laterPages = Effect.gen(function* () {
          for (let page = 1; page < REVIEW_THREAD_PAGES; page++) {
            if (!withComments && !withReviews) return;
            yield* readPage(page);
          }
        });
        const emptyStats = toPullRequestCommitStats({ nodes: [] });
        const [, commitStats] = yield* Effect.all(
          [
            laterPages,
            nonMergeCommitIds.length === 0
              ? Effect.succeed(emptyStats)
              : client.execute(PullRequestCommitStats, { ids: nonMergeCommitIds }).pipe(
                  graphql(target),
                  Effect.map(toPullRequestCommitStats),
                  Effect.orElseSucceed(() => emptyStats),
                ),
          ],
          { concurrency: 2 },
        );
        return {
          author,
          comments: remarks.toSorted((left, right) =>
            left.createdAt.localeCompare(right.createdAt),
          ),
          commits: commits.map((commit) => ({ ...commit, ...commitStats.get(commit.oid) })),
          truncated: commentsAfter !== null || reviewsAfter !== null,
        } satisfies GitHubPullRequestActivity;
      },
    ),
  } satisfies Partial<PullRequestService>;
}

export function makeStacks({ restRead, revalidatedRestRead }: Transport) {
  return {
    getPullRequestStack: Effect.fn("GitHubPullRequestApi.getPullRequestStack")(function (input) {
      const { owner, name } = parseRepositorySelector(input.repository);
      // Polled by the pull request sync for every linked pull request, so revalidate it.
      return revalidatedRestRead({
        cwd: input.cwd,
        host: input.host,
        operation: "getPullRequestStack",
        path: `repos/${owner}/${name}/stacks?pull_request=${input.number}`,
        decode: decodePullRequestStacksJson,
      }).pipe(
        // @effect-diagnostics-next-line flatMapConditionalToFilterOrFail:off - the fallback needs a non-null stack, which a predicate that also reads includeDetails cannot refine.
        Effect.flatMap((stack) => {
          if (!input.includeDetails || stack === null) return Effect.succeed(stack);
          return restRead({
            cwd: input.cwd,
            host: input.host,
            operation: "getPullRequestStack",
            path: `repos/${owner}/${name}/stacks/${stack.number}`,
            decode: (raw) => decodePullRequestStacksJson(`[${raw}]`),
          });
        }),
        // 404 means stacks are unsupported; other failures must preserve synced stacks for a retry.
        Effect.catchTags({
          GitHubApiNotFoundError: () => Effect.succeed(null),
        }),
      );
    }),
  } satisfies Partial<PullRequestService>;
}
