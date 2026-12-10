import * as forgeHttp from "@exodus/source-control-core/server/forgeHttp";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import type {
  PullRequestInvolvement,
  PullRequestListFilters,
  PullRequestListState,
} from "@exodus/contracts/workspace";
import type { ProviderListCursor } from "@exodus/source-control-core/server/PullRequestProvider";

import type { GlabTransport } from "../cli/gitLabTransport.ts";
import {
  isOptionalReadFailure,
  MAX_PAGE_SIZE,
  MERGE_REQUEST_LIST_MAX_OUTPUT_BYTES,
  type GitLabMergeRequestListBatch,
  type GitLabPullRequestCliError,
} from "./gitLabMergeRequestErrors.ts";
import {
  filterParams,
  graphqlListQuery,
  involvementParams,
  projectPath,
  query,
  RESUME_AFTER_PATTERN,
  searchParams,
  stateParam,
} from "./gitLabMergeRequestFilters.ts";
import {
  decodeMergeRequestListJson,
  type GitLabMergeRequestListItem,
} from "./gitLabMergeRequestJson.ts";
import {
  decodeGraphqlListSupportJson,
  decodeListStatesJson,
  decodeMergeRequestGraphqlListJson,
  decodeMergeRequestStatsJson,
  decodeMergeRequestWatchFingerprintJson,
  LIST_STATES_GRAPHQL_QUERY,
  MERGE_REQUEST_STATS_GRAPHQL_QUERY,
  MERGE_REQUEST_WATCH_FINGERPRINT_GRAPHQL_QUERY,
  SERVER_VERSION_GRAPHQL_QUERY,
  type GitLabMergeRequestListState,
} from "./gitLabMergeRequestListGraphQl.ts";

/** The stats connection hands back one page, so a repository's rows are asked for 100 at a time. */
const STAT_IIDS_PER_REQUEST = 100;
const STAT_REQUEST_CONCURRENCY = 4;

interface ExtractedRestListPage {
  readonly empty: boolean;
  readonly items: ReadonlyArray<GitLabMergeRequestListItem>;
  readonly rawIndexes: ReadonlyArray<number>;
  readonly rawCount: number;
  readonly skip: number;
}

function reduceRestListPages(
  pages: ReadonlyArray<ExtractedRestListPage>,
  limit: number,
  perPage: number,
): GitLabMergeRequestListBatch {
  const collected: GitLabMergeRequestListItem[] = [];
  let cursorAdvance = 0;
  let exhaustedByEmptyOrShort = false;
  for (const page of pages) {
    if (page.empty) {
      exhaustedByEmptyOrShort = true;
      break;
    }
    const remaining = limit - collected.length;
    const lastItemRawIndex = page.rawIndexes[remaining - 1];
    if (lastItemRawIndex !== undefined) {
      return {
        items: [...collected, ...page.items.slice(0, remaining)],
        truncated: lastItemRawIndex + 1 < page.rawCount || page.rawCount === perPage,
        cursorAdvance: cursorAdvance + (lastItemRawIndex + 1 - page.skip),
      };
    }
    collected.push(...page.items);
    cursorAdvance += Math.max(0, page.rawCount - page.skip);
    if (page.rawCount < perPage) exhaustedByEmptyOrShort = true;
  }
  return {
    items: collected,
    truncated: !exhaustedByEmptyOrShort,
    cursorAdvance,
  };
}

function listRestMergeRequests(
  transport: GlabTransport<GitLabPullRequestCliError>,
  input: {
    readonly cwd: string;
    readonly host?: string | undefined;
    readonly repository: string;
    readonly state: PullRequestListState;
    readonly involvement: PullRequestInvolvement;
    readonly viewer: string;
    readonly limit: number;
    readonly query?: string | undefined;
    readonly cursor?: ProviderListCursor | undefined;
    readonly filters?: PullRequestListFilters | undefined;
  },
): Effect.Effect<GitLabMergeRequestListBatch, GitLabPullRequestCliError> {
  // GitLab's timestamp filter can repeat equal-time pages forever; use offsets.
  const delivered = input.cursor?.delivered ?? 0;
  const perPage = Math.min(input.limit + 1, MAX_PAGE_SIZE);
  const firstPage = Math.floor(delivered / perPage) + 1;
  // Bound raw pages to stop recursion on entirely malformed results.
  const lastPage = Math.floor((delivered + input.limit) / perPage) + 1;

  return Effect.suspend(() => {
    let accumulatedCount = 0;
    return forgeHttp
      .paginatePageNumber({
        initialPage: firstPage,
        maxPages: lastPage - firstPage + 1,
        fetchPage: (page) =>
          transport.readDecoded({
            cwd: input.cwd,
            host: input.host,
            path: `projects/${projectPath(input.repository)}/merge_requests?${query([
              ["state", stateParam(input.state)],
              ...involvementParams(input),
              ...searchParams(input.query),
              ...filterParams(input),
              ["order_by", "updated_at"],
              ["sort", "desc"],
              ["with_labels_details", "true"],
              ["per_page", String(perPage)],
              ["page", String(page)],
            ])}`,
            maxOutputBytes: MERGE_REQUEST_LIST_MAX_OUTPUT_BYTES,
            operation: "listMergeRequests",
            allowTruncated: true,
            decode: (
              raw,
            ): Result.Result<
              | { readonly empty: true }
              | {
                  readonly empty: false;
                  readonly items: ReadonlyArray<GitLabMergeRequestListItem>;
                  readonly rawIndexes: ReadonlyArray<number>;
                  readonly rawCount: number;
                },
              unknown
            > =>
              raw.length === 0
                ? Result.succeed({ empty: true })
                : Result.map(decodeMergeRequestListJson(raw), (batch) => ({
                    empty: false,
                    ...batch,
                  })),
          }),
        extract: (
          page,
          pageNumber,
        ): { items: ReadonlyArray<ExtractedRestListPage>; nextPage: number | null } => {
          if (page.empty) {
            return {
              items: [{ empty: true, items: [], rawIndexes: [], rawCount: 0, skip: 0 }],
              nextPage: null,
            };
          }
          const skip = pageNumber === firstPage ? delivered % perPage : 0;
          const keptItems: GitLabMergeRequestListItem[] = [];
          const keptIndexes: number[] = [];
          for (const [index, item] of page.items.entries()) {
            const rawIndex = page.rawIndexes[index]!;
            if (rawIndex < skip) continue;
            keptItems.push(item);
            keptIndexes.push(rawIndex);
          }
          accumulatedCount += keptItems.length;
          // Count malformed rows to avoid ending pagination early.
          const done = page.rawCount < perPage || accumulatedCount >= input.limit;
          return {
            items: [
              {
                empty: false,
                items: keptItems,
                rawIndexes: keptIndexes,
                rawCount: page.rawCount,
                skip,
              },
            ],
            nextPage: done ? null : pageNumber + 1,
          };
        },
      })
      .pipe(Effect.map((result) => reduceRestListPages(result.items, input.limit, perPage)));
  });
}

function listGraphqlMergeRequests(
  transport: GlabTransport<GitLabPullRequestCliError>,
  input: {
    readonly cwd: string;
    readonly host?: string | undefined;
    readonly repository: string;
    readonly state: PullRequestListState;
    readonly involvement: PullRequestInvolvement;
    readonly viewer: string;
    readonly limit: number;
    readonly query?: string | undefined;
    readonly filters?: PullRequestListFilters | undefined;
    readonly after: string | undefined;
  },
): Effect.Effect<GitLabMergeRequestListBatch, GitLabPullRequestCliError> {
  return Effect.suspend(() => {
    let totalItems = 0;
    return forgeHttp
      .paginateCursor({
        maxPages: Math.ceil(input.limit / MAX_PAGE_SIZE) + 1,
        initialCursor: input.after ?? null,
        detectCycles: false,
        fetchPage: (cursor) =>
          transport.graphql({
            cwd: input.cwd,
            host: input.host,
            operation: "listMergeRequests",
            ...graphqlListQuery({
              ...input,
              after: cursor ?? undefined,
              first: Math.max(1, Math.min(input.limit - totalItems, MAX_PAGE_SIZE)),
            }),
            decode: decodeMergeRequestGraphqlListJson,
            allowTruncated: true,
          }),
        extract: (page) => {
          totalItems += page.items.length;
          const resumeAfter =
            page.endCursor !== null && RESUME_AFTER_PATTERN.test(page.endCursor)
              ? page.endCursor
              : undefined;
          const shouldContinue =
            page.hasNextPage && resumeAfter !== undefined && totalItems < input.limit;
          return {
            items: [{ ...page, resumeAfter }],
            nextCursor: shouldContinue ? resumeAfter : null,
          };
        },
      })
      .pipe(
        Effect.map((result) => {
          const items: GitLabMergeRequestListItem[] = [];
          const states = new Map<number, GitLabMergeRequestListState>();
          let cursorAdvance = 0;
          for (const page of result.items) {
            items.push(...page.items);
            for (const [number, state] of page.states) states.set(number, state);
            cursorAdvance += page.rawCount;
          }
          const last = result.items.at(-1);
          return {
            items,
            truncated: last?.hasNextPage ?? false,
            cursorAdvance,
            ...(last?.resumeAfter === undefined ? {} : { resumeAfter: last.resumeAfter }),
            listStates: states,
          };
        }),
      );
  });
}

export const listMergeRequestsHandler = (transport: GlabTransport<GitLabPullRequestCliError>) =>
  Effect.fn("GitLabPullRequestCli.listMergeRequests")(function (input: {
    readonly cwd: string;
    readonly host?: string | undefined;
    readonly repository: string;
    readonly state: PullRequestListState;
    readonly involvement: PullRequestInvolvement;
    readonly viewer: string;
    readonly limit: number;
    readonly query?: string | undefined;
    readonly cursor?: ProviderListCursor | undefined;
    readonly filters?: PullRequestListFilters | undefined;
    readonly graphql?: boolean;
  }) {
    const rest = listRestMergeRequests(transport, input);
    // A cursor's offset means something only to the API that handed it out.
    const viaGraphql =
      input.cursor === undefined ? input.graphql === true : input.cursor.resumeAfter !== undefined;
    if (!viaGraphql) return rest;
    const graphql = listGraphqlMergeRequests(transport, {
      ...input,
      after: input.cursor?.resumeAfter,
    });
    // GraphQL counts only filtered rows, so its `delivered` is no REST offset once resumed.
    if (input.cursor !== undefined) return graphql;
    return graphql.pipe(
      Effect.catchIf(isOptionalReadFailure, (cause) =>
        Effect.logWarning("GitLab GraphQL merge request list failed; reading REST instead", {
          repository: input.repository,
          reason: cause._tag,
        }).pipe(Effect.andThen(rest)),
      ),
    );
  });

export const supportsGraphqlListHandler = (transport: GlabTransport<GitLabPullRequestCliError>) =>
  Effect.fn("GitLabPullRequestCli.supportsGraphqlList")(
    (input: { readonly cwd: string; readonly host?: string | undefined }) =>
      transport.graphql({
        cwd: input.cwd,
        host: input.host,
        operation: "supportsGraphqlList",
        query: SERVER_VERSION_GRAPHQL_QUERY,
        variables: {},
        decode: decodeGraphqlListSupportJson,
        allowTruncated: true,
      }),
  );

export const getListStatesHandler = (transport: GlabTransport<GitLabPullRequestCliError>) =>
  Effect.fn("GitLabPullRequestCli.getListStates")(function (input: {
    readonly cwd: string;
    readonly host?: string | undefined;
    readonly repository: string;
    readonly numbers: ReadonlyArray<number>;
  }) {
    const batches: Array<ReadonlyArray<number>> = [];
    for (let at = 0; at < input.numbers.length; at += MAX_PAGE_SIZE) {
      batches.push(input.numbers.slice(at, at + MAX_PAGE_SIZE));
    }
    return Effect.forEach(
      batches,
      (numbers) =>
        transport.graphql({
          cwd: input.cwd,
          host: input.host,
          operation: "getListStates",
          query: LIST_STATES_GRAPHQL_QUERY,
          variables: { fullPath: input.repository, iids: numbers.map(String) },
          decode: decodeListStatesJson,
          allowTruncated: true,
        }),
      { concurrency: 2 },
    ).pipe(Effect.map((pages) => new Map(pages.flatMap((page) => [...page]))));
  });

export function listMergeRequestStatsHandler(
  transport: GlabTransport<GitLabPullRequestCliError>,
  input: {
    readonly cwd: string;
    readonly host?: string | undefined;
    readonly changeRequests: ReadonlyArray<{
      readonly repository: string;
      readonly number: number;
    }>;
  },
) {
  const byRepository = new Map<string, Set<number>>();
  for (const { repository, number } of input.changeRequests) {
    const numbers = byRepository.get(repository) ?? new Set<number>();
    numbers.add(number);
    byRepository.set(repository, numbers);
  }
  const reads: Array<{ readonly repository: string; readonly numbers: ReadonlyArray<number> }> = [];
  for (const [repository, numberSet] of byRepository) {
    const numbers = [...numberSet];
    for (let start = 0; start < numbers.length; start += STAT_IIDS_PER_REQUEST) {
      reads.push({ repository, numbers: numbers.slice(start, start + STAT_IIDS_PER_REQUEST) });
    }
  }
  return Effect.forEach(
    reads,
    (read) =>
      transport
        .graphql({
          cwd: input.cwd,
          host: input.host,
          operation: "listMergeRequestStats",
          query: MERGE_REQUEST_STATS_GRAPHQL_QUERY,
          variables: { fullPath: read.repository, iids: read.numbers.map(String) },
          decode: decodeMergeRequestStatsJson,
          allowTruncated: true,
        })
        .pipe(
          Effect.map((stats) =>
            read.numbers.flatMap((number) => {
              const stat = stats.get(number);
              return stat === undefined ? [] : [{ repository: read.repository, number, ...stat }];
            }),
          ),
          // One failed read costs its own rows their counts, not every other read's on the page.
          Effect.catchIf(isOptionalReadFailure, (cause) =>
            Effect.logWarning("GitLab merge request line count read failed", {
              repository: read.repository,
              reason: cause._tag,
            }).pipe(Effect.as([])),
          ),
        ),
    { concurrency: STAT_REQUEST_CONCURRENCY },
  ).pipe(Effect.map((results) => results.flat()));
}

export const getMergeRequestWatchFingerprintHandler = (
  transport: GlabTransport<GitLabPullRequestCliError>,
) =>
  Effect.fn("GitLabPullRequestCli.getMergeRequestWatchFingerprint")(
    (input: {
      readonly cwd: string;
      readonly host?: string | undefined;
      readonly repository: string;
      readonly number: number;
    }) =>
      transport.graphql({
        cwd: input.cwd,
        host: input.host,
        operation: "getMergeRequestWatchFingerprint",
        query: MERGE_REQUEST_WATCH_FINGERPRINT_GRAPHQL_QUERY,
        variables: { fullPath: input.repository, iid: String(input.number) },
        decode: decodeMergeRequestWatchFingerprintJson,
        allowTruncated: true,
      }),
  );
