import { readOpenedPullRequestPage } from "../gitHubOpenedPullRequests.ts";
import { normalizeHost } from "@exodus/source-control-core/server/pullRequestUtils";
import * as Effect from "effect/Effect";
import * as RequestResolver from "effect/RequestResolver";
import {
  resolvePullRequestAuthorFilter,
  type PullRequestInvolvement,
  type PullRequestListFilters,
  type PullRequestListState,
} from "@exodus/contracts/workspace";
import * as GitHubRequestPolicy from "../../api/GitHubRequestPolicy.ts";
import * as GitHubGraphQlClient from "../../api/gitHubGraphQlClient.ts";
import {
  LenientPullRequestList,
  LenientPullRequestSearch,
  PullRequestStackMembership,
  PullRequestStats,
} from "../gitHubPullRequestBatches.ts";
import {
  pageRows,
  pullRequestLookup,
  searchPhrase,
  toPullRequestRows,
  toStackMembership,
  PULL_REQUEST_SEARCH_MAX_ROWS,
  type GitHubPullRequestListItem,
} from "../gitHubPullRequestJson.ts";
import type { ProviderListCursor } from "@exodus/source-control-core/server/PullRequestProvider";
import {
  GitHubRepositorySelectorError,
  type GitHubPullRequestApiError,
  type GitHubPullRequestListBatch,
  type GitHubPullRequestStat,
  type PullRequestService,
} from "./contracts.ts";
import {
  isNotFoundOnly,
  isGitHubServerError,
  STAT_ALIASES_PER_REQUEST,
  parseRepositorySelector,
  readError,
  graphql,
  batchedRead,
  type Transport,
} from "./transport.ts";

const LIST_STATES: Record<PullRequestListState, ReadonlyArray<"OPEN" | "CLOSED" | "MERGED">> = {
  all: ["OPEN", "CLOSED", "MERGED"],
  open: ["OPEN"],
  closed: ["CLOSED", "MERGED"],
  merged: ["MERGED"],
};

interface GitHubPullRequestListPage<Item = GitHubPullRequestListItem> {
  readonly items: ReadonlyArray<Item>;
  readonly rawCount: number;
  readonly endCursor: string | null;
}

/**
 * Pages of up to a hundred until `rows` have arrived or GitHub has no more. Each page asks
 * for only the rows still missing, so the last one does not overshoot.
 */
const collect = Effect.fn("GitHubPullRequestApi.collect")(function* <Item, E>(
  rows: number,
  page: (after: string | null, rows: number) => Effect.Effect<GitHubPullRequestListPage<Item>, E>,
) {
  const countRows = (pages: ReadonlyArray<GitHubPullRequestListPage<Item>>) =>
    pages.reduce((total, read) => total + read.rawCount, 0);
  const pages: GitHubPullRequestListPage<Item>[] = [];
  const seen = new Set<string>();
  let after: string | null = null;
  let truncated = false;
  while (true) {
    const read: GitHubPullRequestListPage<Item> = yield* page(after, rows - countRows(pages));
    pages.push(read);
    const next = read.endCursor;
    if (next === null) break;
    // `truncated` also covers a cursor GitHub repeated before `rows` arrived.
    if (seen.has(next) || countRows(pages) >= rows) {
      truncated = true;
      break;
    }
    seen.add(next);
    after = next;
  }
  return {
    items: pages.flatMap((read) => read.items),
    rawCount: countRows(pages),
    truncated,
  };
});

const PULL_REQUEST_FALLBACK_MAX_ROWS = 1_000;

const REVIEW_QUALIFIERS = {
  approved: "approved",
  "changes-requested": "changes_requested",
  "review-required": "required",
  none: "none",
} as const;

/** Labels/logins cannot contain quotes; strip them to prevent qualifier injection. */
function qualifierValue(value: string): string {
  return `"${value.replaceAll('"', "").trim()}"`;
}

function filterQualifiers(
  filters: PullRequestListFilters | undefined,
  viewer: string,
): ReadonlyArray<string> {
  if (filters === undefined) return [];
  return [
    // Commas within a qualifier mean OR to GitHub.
    ...(filters.labels ?? []).flatMap((group) =>
      group.length === 0 ? [] : [`label:${group.map(qualifierValue).join(",")}`],
    ),
    ...(filters.excludedLabels ?? []).map((label) => `-label:${qualifierValue(label)}`),
    ...(filters.author === undefined
      ? []
      : [`author:${qualifierValue(resolvePullRequestAuthorFilter(filters.author, viewer))}`]),
    ...(filters.draft === undefined ? [] : [`draft:${filters.draft === "only"}`]),
    ...(filters.review === undefined ? [] : [`review:${REVIEW_QUALIFIERS[filters.review]}`]),
    ...(filters.checks === undefined
      ? []
      : [`status:${filters.checks === "passing" ? "success" : "failure"}`]),
  ];
}

function matchesFilters(
  item: GitHubPullRequestListItem,
  filters: PullRequestListFilters | undefined,
  viewer: string,
): boolean {
  if (filters === undefined) return true;
  const labels = new Set(item.labels.map((label) => label.name.trim().toLowerCase()));
  const holds = (label: string) => labels.has(label.trim().toLowerCase());
  return (
    (filters.draft === undefined || item.isDraft === (filters.draft === "only")) &&
    (filters.review === undefined ||
      (filters.review === "none"
        ? item.reviewDecision === null
        : item.reviewDecision === filters.review)) &&
    (filters.checks === undefined || item.checksState === filters.checks) &&
    (filters.labels === undefined || filters.labels.every((group) => group.some(holds))) &&
    (filters.excludedLabels === undefined || !filters.excludedLabels.some(holds)) &&
    (filters.author === undefined ||
      item.author?.login.toLowerCase() ===
        resolvePullRequestAuthorFilter(filters.author, viewer).toLowerCase())
  );
}

function matchesUnsortedListing(
  item: GitHubPullRequestListItem,
  input: {
    readonly state: PullRequestListState;
    readonly involvement: PullRequestInvolvement;
    readonly viewer: string;
    readonly filters?: PullRequestListFilters | undefined;
  },
): boolean {
  const matchesState = input.state === "all" || item.state === input.state;
  const viewer = input.viewer.toLowerCase();
  const matchesInvolvement =
    input.involvement === "all" ||
    (input.involvement === "authored"
      ? item.author?.login.toLowerCase() === viewer
      : item.hasTeamReviewRequest ||
        item.reviewRequestLogins.some((login) => login.toLowerCase() === viewer));
  return matchesState && matchesInvolvement && matchesFilters(item, input.filters, input.viewer);
}

const SEARCH_REPOSITORY = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;

/** Unquoted repo: values must not inject qualifiers. */
function searchQuery(input: {
  readonly repositories: ReadonlyArray<string>;
  readonly state: PullRequestListState;
  readonly involvement: PullRequestInvolvement;
  readonly viewer: string;
  readonly query?: string | undefined;
  readonly cursor?: Pick<ProviderListCursor, "updatedBefore"> | undefined;
  readonly filters?: PullRequestListFilters | undefined;
}): string | null {
  if (input.repositories.length === 0) return null;
  const repositories = input.repositories.map((repository) => repository.trim());
  if (!repositories.every((repository) => SEARCH_REPOSITORY.test(repository))) return null;
  const query = input.query?.trim() ?? "";
  return [
    "is:pr",
    ...(input.state === "open" ? ["is:open"] : []),
    ...(input.state === "closed" ? ["is:closed", "is:unmerged"] : []),
    ...(input.state === "merged" ? ["is:merged"] : []),
    ...(input.involvement === "authored" ? [`author:${input.viewer}`] : []),
    ...(input.involvement === "reviewing" ? [`review-requested:${input.viewer}`] : []),
    ...(query.length === 0 ? [] : [searchPhrase(query)]),
    ...(input.cursor === undefined ? [] : [`updated:<=${input.cursor.updatedBefore}`]),
    ...filterQualifiers(input.filters, input.viewer),
    "sort:updated-desc",
    ...repositories.map((repository) => `repo:${repository}`),
  ].join(" ");
}

// GitHub has no fast-forward-only merge; the service refuses methods a host does not advertise.
type ListInput = Parameters<PullRequestService["listPullRequests"]>[0];

function makeStackEnrichment({ client }: Transport) {
  const stackMembershipResolver = client
    .aliased(PullRequestStackMembership)
    .pipe(RequestResolver.batchN(STAT_ALIASES_PER_REQUEST));
  return (input: ListInput, batch: GitHubPullRequestListBatch) =>
    Effect.forEach(
      batch.items,
      (item) => {
        const lookup = pullRequestLookup({
          repository: input.repository,
          number: item.number,
        });
        if (lookup === null) return Effect.succeed(item);
        return GitHubGraphQlClient.request(lookup, stackMembershipResolver).pipe(
          Effect.map((result) => {
            const pullRequest = result.repository?.pullRequest;
            const stack = pullRequest == null ? undefined : toStackMembership(pullRequest);
            return stack === undefined ? item : { ...item, stack };
          }),
          Effect.catch((error) =>
            Effect.logWarning("Pull request stack membership enrichment failed", {
              operation: "listPullRequestStackMemberships",
              host: input.host,
              error: error._tag,
            }).pipe(Effect.as(item)),
          ),
        );
      },
      { concurrency: "unbounded" },
    ).pipe(
      Effect.provideService(GitHubGraphQlClient.GitHubGraphQlTarget, {
        host: input.host,
        operation: "listPullRequestStackMemberships",
      }),
      Effect.map((items) => ({ ...batch, items })),
    );
}

function pinListingCredential(
  { api }: Transport,
  input: ListInput,
  listed: ReturnType<PullRequestService["listPullRequests"]>,
) {
  // GitHub answers a private repository the token cannot see as missing, and its error names
  // the credential that request carried. A personal credential is pinned for the whole
  // read, so a token changed mid-read does not split it; the app keeps the policy's fallback.
  const host = normalizeHost(input.host);
  return api.credential(host).pipe(
    Effect.flatMap(({ token, fingerprint, source }) =>
      source === undefined || source === "app"
        ? listed
        : listed.pipe(
            Effect.provideService(GitHubRequestPolicy.PinnedGitHubCredential, {
              host,
              token,
              credentialFingerprint: fingerprint,
              source,
            }),
          ),
    ),
  );
}

export function makeListing(transport: Transport) {
  const { client } = transport;
  const enrich = makeStackEnrichment(transport);
  return {
    listPullRequests: Effect.fn("GitHubPullRequestApi.listPullRequests")(function (input) {
      const fallbackMaxRows = Math.max(input.limit + 1, PULL_REQUEST_FALLBACK_MAX_ROWS);
      const { owner, name } = parseRepositorySelector(input.repository);
      const query = searchQuery({ ...input, repositories: [input.repository] });
      if (query === null) {
        return Effect.fail(
          new GitHubRepositorySelectorError({
            cwd: input.cwd,
            operation: "listPullRequests",
          }),
        );
      }
      const target = { cwd: input.cwd, host: input.host, operation: "listPullRequests" };
      const toPage = (page: ReturnType<typeof toPullRequestRows>): GitHubPullRequestListPage => ({
        items: page.rows.map((row) => row.item),
        rawCount: page.rawCount,
        endCursor: page.endCursor,
      });
      const stacks = input.host.toLowerCase() === "github.com";
      // Search cannot exclude numbers, so the rows already delivered at the boundary come back
      // first; read past them so they do not use up the limit.
      const seenAt = new Set(input.cursor?.seenAt ?? []);
      const isSeen = (item: GitHubPullRequestListItem) =>
        item.updatedAt === input.cursor?.updatedBefore && seenAt.has(item.number);
      const read = (
        continues: boolean,
        requestedRows = input.limit + 1 + (continues ? seenAt.size : 0),
      ): Effect.Effect<GitHubPullRequestListBatch, GitHubPullRequestApiError> =>
        collect(requestedRows, (after, rows) =>
          (continues
            ? client
                .execute(LenientPullRequestSearch, {
                  q: query,
                  first: pageRows(rows),
                  after,
                  // Stack badges come from their own batched read below, for the rows that stay.
                  stacks: false,
                  stats: true,
                })
                .pipe(Effect.map((result) => toPage(toPullRequestRows(result.search))))
            : client
                .execute(LenientPullRequestList, {
                  owner,
                  name,
                  states: LIST_STATES[input.state],
                  first: pageRows(rows),
                  after,
                  stacks: false,
                  stats: true,
                })
                .pipe(
                  Effect.map((result) =>
                    toPage(toPullRequestRows(result.repository?.pullRequests)),
                  ),
                )
          ).pipe(graphql(target)),
        ).pipe(
          Effect.flatMap(({ items: rawItems, rawCount, truncated: cutShort }) => {
            const items = continues
              ? rawItems.filter((item) => !isSeen(item))
              : rawItems.filter((item) => matchesUnsortedListing(item, input));
            if (
              !continues &&
              items.length < input.limit &&
              rawCount >= requestedRows &&
              requestedRows < fallbackMaxRows
            ) {
              const nextRows = Math.min(requestedRows * 2, fallbackMaxRows);
              if (nextRows > requestedRows) return read(false, nextRows);
            }
            return Effect.succeed({
              items: items.slice(0, input.limit),
              // Probe one raw row past the limit; malformed rows must not prematurely end paging.
              truncated:
                cutShort ||
                (continues
                  ? rawCount - (rawItems.length - items.length) > input.limit
                  : items.length > input.limit || rawCount >= requestedRows),
              continues,
            });
          }),
        );
      // Unindexed repositories silently return no search rows, and search can fail while the
      // listing answers. The listing cannot apply a text query or an `updated:<=` cursor.
      const listingServes = input.cursor === undefined && (input.query?.trim().length ?? 0) === 0;
      const listed = read(true).pipe(
        Effect.matchEffect({
          onSuccess: (batch) =>
            batch.items.length > 0 || !listingServes ? Effect.succeed(batch) : read(false),
          onFailure: (error) =>
            listingServes && isGitHubServerError(error) ? read(false) : Effect.fail(error),
        }),
        Effect.filterOrElse(
          (batch) => !stacks || batch.items.length === 0,
          (batch) => enrich(input, batch),
        ),
      );
      return pinListingCredential(transport, input, listed);
    }),
  } satisfies Partial<PullRequestService>;
}

export function makeSearch({ client }: Transport) {
  return {
    listOpenedPullRequests: Effect.fn("GitHubPullRequestApi.listOpenedPullRequests")(
      function* (input) {
        const operation = "listOpenedPullRequests";
        const { owner, name } = parseRepositorySelector(input.repository);
        if (!owner || !name)
          return yield* new GitHubRepositorySelectorError({ cwd: input.cwd, operation });
        const page = yield* readOpenedPullRequestPage(client, { ...input, owner, name }).pipe(
          graphql({ ...input, operation }),
        );
        return (
          page ??
          (yield* readError(input.cwd, operation, "Incomplete creation-ordered pull request page."))
        );
      },
    ),

    searchPullRequests: Effect.fn("GitHubPullRequestApi.searchPullRequests")(function* (input) {
      const query = searchQuery(input);
      if (query === null) {
        return yield* new GitHubRepositorySelectorError({
          cwd: input.cwd,
          operation: "searchPullRequests",
        });
      }
      // Search cannot exclude numbers, so the rows already delivered at the boundary come back
      // first; read past them so they do not use up the limit.
      const seenAt = new Set(
        (input.cursor?.seenAt ?? []).map(
          ({ repository, number }) => `${repository.trim().toLowerCase()}#${number}`,
        ),
      );
      const stacks = input.host.toLowerCase() === "github.com";
      let endedShort = false;
      const {
        items: rawItems,
        rawCount,
        truncated,
      } = yield* collect(
        Math.min(input.limit + 1, PULL_REQUEST_SEARCH_MAX_ROWS) + seenAt.size,
        (after, rows) =>
          client
            .execute(LenientPullRequestSearch, {
              q: query,
              first: pageRows(rows),
              after,
              stacks,
              stats: false,
            })
            .pipe(
              graphql({ ...input, operation: "searchPullRequests" }),
              Effect.map(({ search }) => {
                const page = toPullRequestRows(search);
                // A short page that says it has more is where this read stops, not a gap to read past.
                const short = page.endCursor !== null && page.rawCount < pageRows(rows);
                if (short) endedShort = true;
                return {
                  items: page.rows.flatMap(({ item, repository }) =>
                    repository === null ? [] : [{ ...item, repository }],
                  ),
                  rawCount: page.rawCount,
                  endCursor: short ? null : page.endCursor,
                };
              }),
            ),
      );
      const items = rawItems.filter(
        (item) =>
          item.updatedAt !== input.cursor?.updatedBefore ||
          !seenAt.has(`${item.repository.trim().toLowerCase()}#${item.number}`),
      );
      return {
        items: items.slice(0, input.limit),
        truncated:
          truncated || endedShort || rawCount - (rawItems.length - items.length) > input.limit,
      };
    }),
  } satisfies Partial<PullRequestService>;
}

export function makeStatistics({ client }: Transport) {
  const statsResolver = client
    .aliased(PullRequestStats)
    .pipe(RequestResolver.batchN(STAT_ALIASES_PER_REQUEST));

  return {
    listPullRequestStats: Effect.fn("GitHubPullRequestApi.listPullRequestStats")(
      function* (input) {
        const lookups = input.changeRequests.map((changeRequest) => ({
          changeRequest,
          lookup: pullRequestLookup(changeRequest),
        }));
        if (lookups.some(({ lookup }) => lookup === null)) {
          return yield* new GitHubRepositorySelectorError({
            cwd: input.cwd,
            operation: "listPullRequestStats",
          });
        }
        const stats = yield* Effect.forEach(
          lookups,
          ({ changeRequest, lookup }) =>
            GitHubGraphQlClient.request(lookup!, statsResolver).pipe(
              Effect.map((result) => {
                const pullRequest = result.repository?.pullRequest;
                return pullRequest == null
                  ? []
                  : [{ ...changeRequest, ...pullRequest } satisfies GitHubPullRequestStat];
              }),
              Effect.catchIf(isNotFoundOnly, () => Effect.succeed([])),
            ),
          { concurrency: "unbounded" },
        );
        return stats.flat();
      },
      (effect, input) =>
        effect.pipe((effect) =>
          batchedRead({ ...input, operation: "listPullRequestStats" }, effect),
        ),
    ),
  } satisfies Partial<PullRequestService>;
}
