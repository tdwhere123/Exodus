import * as Effect from "effect/Effect";
import { ViewerPermissions } from "../gitHubPullRequestQueries.ts";
import {
  LabelCandidates,
  RepositoryAuthors,
  RepositoryLabels,
  RepositoryReferences,
  ReviewerCandidates,
} from "../gitHubPullRequestReviewQueries.ts";
import {
  buildReviewerRequest,
  toLabelCandidates,
  toRepositoryAuthors,
  toRepositoryReferences,
  referenceSearchQuery,
  toRepositoryLabels,
  toReviewerCandidates,
  toViewerPermissions,
  buildLabelRequest,
} from "../gitHubPullRequestJson.ts";
import type { PullRequestService } from "./contracts.ts";
import {
  isNotFoundOnly,
  parseRepositorySelector,
  graphql,
  found,
  type Transport,
} from "./transport.ts";

export function makeReviewers({ api, client }: Transport) {
  return {
    getViewerAccess: Effect.fn("GitHubPullRequestApi.getViewerAccess")(function (input) {
      const { owner, name } = parseRepositorySelector(input.repository);
      const operation = "getViewerAccess";
      return client
        .execute(ViewerPermissions, { owner, name, number: input.number })
        .pipe(
          graphql({ ...input, operation }),
          Effect.map(toViewerPermissions),
          Effect.flatMap(found({ ...input, operation })),
        );
    }),

    listReviewerCandidates: Effect.fn("GitHubPullRequestApi.listReviewerCandidates")(
      function (input) {
        const { owner, name } = parseRepositorySelector(input.repository);
        const operation = "listReviewerCandidates";
        return client
          .execute(ReviewerCandidates, {
            owner,
            name,
            number: input.number,
            query: input.query ?? null,
          })
          .pipe(
            graphql({ ...input, operation, allowReserve: true }),
            Effect.map((result) => toReviewerCandidates(result, input.query)),
            Effect.flatMap(found({ ...input, operation })),
          );
      },
    ),

    setReviewerRequest: Effect.fn("GitHubPullRequestApi.setReviewerRequest")(function (input) {
      const { owner, name } = parseRepositorySelector(input.repository);
      return api
        .rest({
          host: input.host,
          operation: "setReviewerRequest",
          method: input.requested ? "POST" : "DELETE",
          path: `repos/${owner}/${name}/pulls/${input.number}/requested_reviewers`,
          body: buildReviewerRequest(input.reviewers),
        })
        .pipe(Effect.asVoid);
    }),
  } satisfies Partial<PullRequestService>;
}

export function makeLabels({ api, client }: Transport) {
  return {
    listLabelCandidates: Effect.fn("GitHubPullRequestApi.listLabelCandidates")(function (input) {
      const { owner, name } = parseRepositorySelector(input.repository);
      const operation = "listLabelCandidates";
      return client
        .execute(LabelCandidates, { owner, name, number: input.number })
        .pipe(
          graphql({ ...input, operation, allowReserve: true }),
          Effect.map(toLabelCandidates),
          Effect.flatMap(found({ ...input, operation })),
        );
    }),

    listRepositoryLabels: Effect.fn("GitHubPullRequestApi.listRepositoryLabels")(function (input) {
      const { owner, name } = parseRepositorySelector(input.repository);
      const operation = "listRepositoryLabels";
      return client
        .execute(RepositoryLabels, { owner, name, query: input.query ?? null })
        .pipe(
          graphql({ ...input, operation, allowReserve: true }),
          Effect.map(toRepositoryLabels),
          Effect.flatMap(found({ ...input, operation })),
        );
    }),

    setLabels: Effect.fn("GitHubPullRequestApi.setLabels")(function (input) {
      const { owner, name } = parseRepositorySelector(input.repository);
      const issue = `repos/${owner}/${name}/issues/${input.number}/labels`;
      if (input.applied) {
        return api
          .rest({
            host: input.host,
            operation: "setLabels",
            method: "POST",
            path: issue,
            body: buildLabelRequest(input.labels),
          })
          .pipe(Effect.asVoid);
      }
      return Effect.forEach(
        input.labels,
        (label) =>
          api.rest({
            host: input.host,
            operation: "setLabels",
            method: "DELETE",
            path: `${issue}/${encodeURIComponent(label)}`,
          }),
        { concurrency: 1, discard: true },
      );
    }),
  } satisfies Partial<PullRequestService>;
}

export function makeReferences({ client }: Transport) {
  return {
    searchRepositoryAuthors: Effect.fn("GitHubPullRequestApi.searchRepositoryAuthors")(
      function (input) {
        const { owner, name } = parseRepositorySelector(input.repository);
        const operation = "searchRepositoryAuthors";
        return client
          .execute(RepositoryAuthors, { owner, name, query: input.query ?? null })
          .pipe(
            graphql({ ...input, operation, allowReserve: true }),
            Effect.map(toRepositoryAuthors),
            Effect.flatMap(found({ ...input, operation })),
          );
      },
    ),

    searchRepositoryReferences: Effect.fn("GitHubPullRequestApi.searchRepositoryReferences")(
      function (input) {
        const { owner, name } = parseRepositorySelector(input.repository);
        const parsed = /^\d+$/.test(input.query ?? "") ? Number(input.query) : 0;
        // GraphQL validates `$number: Int!` even when `@include` skips the lookup.
        const exact = parsed > 0 && parsed <= 2_147_483_647;
        const search = (lookup: boolean) =>
          client.execute(RepositoryReferences, {
            owner,
            name,
            q: referenceSearchQuery(input.repository, input.query),
            number: lookup ? parsed : 0,
            exact: lookup,
          });
        return search(exact).pipe(
          // A missing number fails the whole query, which would discard the search results.
          Effect.catchIf(
            (error) => exact && isNotFoundOnly(error),
            () => search(false),
          ),
          graphql({ ...input, operation: "searchRepositoryReferences", allowReserve: true }),
          Effect.map(toRepositoryReferences),
        );
      },
    ),
  } satisfies Partial<PullRequestService>;
}
