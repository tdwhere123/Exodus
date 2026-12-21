import { makeChecksRevalidator } from "../gitHubConditionalChecks.ts";
import { normalizeHost } from "@exodus/source-control-core/server/pullRequestUtils";
import * as Cache from "effect/Cache";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import { HttpClient } from "effect/http";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as forgeHttp from "@exodus/source-control-core/server/forgeHttp";
import * as GitHubAppAccess from "../../api/GitHubAppAccess.ts";
import * as GitHubRest from "../../api/GitHubRest.ts";
import * as GitHubRequestPolicy from "../../api/GitHubRequestPolicy.ts";
import * as GitHubGraphQlClient from "../../api/gitHubGraphQlClient.ts";
import { PullRequestNodeId, PullRequestSubject } from "../gitHubPullRequestQueries.ts";
import * as SourceControlHost from "@exodus/source-control-core/server/SourceControlHost";
import { isSubjectOfPullRequest, toPullRequestNodeId } from "../gitHubPullRequestJson.ts";
import { GitHubPullRequestReadError, type GitHubPullRequestApiError } from "./contracts.ts";

export const isDecodeError = GitHubGraphQlClient.isDecodeError;
export const isNotFoundOnly = GitHubGraphQlClient.isNotFoundOnly;
const isGitHubApiResponseError = Schema.is(GitHubRequestPolicy.GitHubApiResponseError);

export const isGitHubServerError = (error: unknown): boolean =>
  isGitHubApiResponseError(error) && error.status >= 500;

const isMissingPullRefEntry = ({ path, type }: forgeHttp.GraphQlErrorEntry): boolean =>
  type === "NOT_FOUND" && path?.join(".") === "repository.pullRequest.baseRef.compare";

export const tolerateMissingPullRef = (errors: ReadonlyArray<forgeHttp.GraphQlErrorEntry>) =>
  errors.every(isMissingPullRefEntry);

const REFUSED_REQUESTED_REVIEWER_SUFFIX =
  / \(at repository\.pullRequest\.reviewRequests\.nodes\.\d+\.requestedReviewer\)$/;

const isRefusedRequestedReviewersOnly = (error: unknown): boolean =>
  isGitHubApiResponseError(error) &&
  error.status === 200 &&
  error.githubErrors !== undefined &&
  error.githubErrors.length > 0 &&
  // A missing pull ref can come along; the retried read tolerates it.
  error.githubErrors.every((message, index) => {
    const type = error.githubErrorTypes?.[index] ?? null;
    return (
      (type === "NOT_FOUND" && message.endsWith(" (at repository.pullRequest.baseRef.compare)")) ||
      (type === "FORBIDDEN" && REFUSED_REQUESTED_REVIEWER_SUFFIX.test(message))
    );
  });

export const STAT_ALIASES_PER_REQUEST = 25;
// Cache checks stagger reads across scheduler ticks; allow time to batch.
export const REVIEW_THREAD_PAGES = 10;

export const NODE_ID_CACHE_CAPACITY = 128;

export function parseRepositorySelector(value: string): {
  readonly owner: string;
  readonly name: string;
} {
  const parts = value.trim().split("/").filter(Boolean);
  return { name: parts.at(-1) ?? "", owner: parts.at(-2) ?? "" };
}

/** Bound decimal length to prevent exponential notation in request paths. */
interface RestReadInput<A> {
  readonly cwd: string;
  readonly host: string;
  readonly operation: string;
  readonly path: string;
  readonly decode: (raw: string) => Result.Result<A, unknown>;
}

export const readError = (cwd: string, operation: string, cause: unknown) =>
  new GitHubPullRequestReadError({ cwd, operation, cause });

export const graphql =
  (input: {
    readonly cwd: string;
    readonly host: string;
    readonly operation: string;
    readonly allowReserve?: boolean | undefined;
  }) =>
  <A, E, R>(
    effect: Effect.Effect<A, E, R>,
  ): Effect.Effect<
    A,
    | Exclude<E, forgeHttp.ForgeHttpDecodeError>
    | GitHubRequestPolicy.GitHubApiNotFoundError
    | GitHubRequestPolicy.GitHubApiResponseError
    | GitHubPullRequestReadError,
    Exclude<R, GitHubGraphQlClient.GitHubGraphQlTarget>
  > =>
    effect.pipe(
      GitHubGraphQlClient.call({
        host: input.host,
        operation: input.operation,
        ...(input.allowReserve === true ? { allowReserve: true } : {}),
      }),
      Effect.mapError((error) =>
        isDecodeError(error)
          ? readError(input.cwd, input.operation, error)
          : (error as Exclude<typeof error, forgeHttp.ForgeHttpDecodeError>),
      ),
    );

export const found =
  (input: { readonly host: string; readonly operation: string }) =>
  <A>(value: A | null): Effect.Effect<A, GitHubRequestPolicy.GitHubApiNotFoundError> =>
    value === null
      ? Effect.fail(
          new GitHubRequestPolicy.GitHubApiNotFoundError({
            host: normalizeHost(input.host),
            operation: input.operation,
          }),
        )
      : Effect.succeed(value);

/**
 * The pages of a cursor connection, read one after another until GitHub has no more,
 * `maxPages` have been read, or `until` is satisfied. `truncated` says pages remained when
 * reading stopped; a cursor GitHub hands back a second time stops the read as truncated too.
 */
export const readCursorPages = Effect.fn("GitHubPullRequestApi.readPages")(function* <Page, E, R>(
  fetchPage: (cursor: string | null) => Effect.Effect<Page, E, R>,
  options: {
    readonly hasNextPage: (page: NoInfer<Page>) => boolean;
    readonly endCursor: (page: NoInfer<Page>) => string | null;
    readonly maxPages?: number;
    readonly until?: (pages: ReadonlyArray<NoInfer<Page>>) => boolean;
  },
) {
  const pages: Page[] = [];
  const seen = new Set<string>();
  let cursor: string | null = null;
  let repeated = false;
  while (true) {
    if (cursor !== null) seen.add(cursor);
    const page = yield* fetchPage(cursor);
    pages.push(page);
    if (
      !options.hasNextPage(page) ||
      pages.length >= (options.maxPages ?? Infinity) ||
      options.until?.(pages) === true
    ) {
      break;
    }
    const next = options.endCursor(page);
    if (next === null || next.length === 0) break;
    if (seen.has(next)) {
      repeated = true;
      break;
    }
    cursor = next;
  }
  const last = pages.at(-1);
  return { pages, truncated: repeated || (last !== undefined && options.hasNextPage(last)) };
});

export const decodeWith = <A>(
  cwd: string,
  operation: string,
  decode: (raw: string) => Result.Result<A, unknown>,
  raw: string,
): Effect.Effect<A, GitHubPullRequestReadError> => {
  const decoded = decode(raw.trim());
  return Result.isSuccess(decoded)
    ? Effect.succeed(decoded.success)
    : Effect.fail(readError(cwd, operation, decoded.failure));
};

/** A REST read whose JSON answer is decoded the same way. */
/** Preserve policy errors; map not-found per lookup and other failures to read errors. */
export const batchedRead = <A, E, R>(
  input: { readonly cwd: string; readonly host: string; readonly operation: string },
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<
  A,
  | Exclude<E, forgeHttp.ForgeHttpDecodeError>
  | GitHubPullRequestReadError
  | GitHubRequestPolicy.GitHubApiNotFoundError,
  Exclude<R, GitHubGraphQlClient.GitHubGraphQlTarget>
> =>
  effect.pipe(
    Effect.provideService(GitHubGraphQlClient.GitHubGraphQlTarget, {
      host: input.host,
      operation: input.operation,
    }),
    Effect.mapError((error) =>
      isDecodeError(error)
        ? readError(input.cwd, input.operation, error)
        : (error as Exclude<E, forgeHttp.ForgeHttpDecodeError>),
    ),
  );

const makeClients = Effect.gen(function* () {
  const api = yield* GitHubRest.GitHubRest;
  const appAccess = yield* GitHubAppAccess.GitHubAppAccess;
  const policy = yield* GitHubRequestPolicy.GitHubRequestPolicy;
  const httpClient = yield* HttpClient.HttpClient;
  const sourceControlHost = yield* SourceControlHost.SourceControlHost;
  const fileSystem = yield* FileSystem.FileSystem;
  const revalidateChecks = yield* makeChecksRevalidator;
  const client = yield* GitHubGraphQlClient.make;
  return {
    api,
    appAccess,
    policy,
    httpClient,
    sourceControlHost,
    fileSystem,
    revalidateChecks,
    client,
  };
});

type Clients = Effect.Success<typeof makeClients>;

function makeNodeLookups({ client }: Clients) {
  // Immutable PR node IDs can be cached across viewed-file toggles.
  const nodeIds = new Map<string, string>();

  const pullRequestNodeId = (input: {
    readonly cwd: string;
    readonly repository: string;
    readonly host: string;
    readonly number: number;
    readonly operation: string;
  }): Effect.Effect<string, GitHubPullRequestApiError> => {
    const { owner, name } = parseRepositorySelector(input.repository);
    const key = `${input.host} ${owner}/${name} ${input.number}`;
    const held = nodeIds.get(key);
    if (held !== undefined) {
      nodeIds.delete(key);
      nodeIds.set(key, held);
      return Effect.succeed(held);
    }
    return client.execute(PullRequestNodeId, { owner, name, number: input.number }).pipe(
      graphql({ ...input, allowReserve: true }),
      Effect.map(toPullRequestNodeId),
      Effect.flatMap(found(input)),
      Effect.tap((nodeId) =>
        Effect.sync(() => {
          if (nodeIds.size >= NODE_ID_CACHE_CAPACITY) {
            const oldest = nodeIds.keys().next().value;
            if (oldest !== undefined) nodeIds.delete(oldest);
          }
          nodeIds.set(key, nodeId);
        }),
      ),
    );
  };

  /** Mutations follow node IDs; reject IDs from other PRs. */
  const subjectBelongsToPullRequest = (input: {
    readonly cwd: string;
    readonly repository: string;
    readonly host: string;
    readonly number: number;
    readonly subjectId: string;
    readonly operation: string;
  }) => {
    const { owner, name } = parseRepositorySelector(input.repository);
    return client
      .execute(PullRequestSubject, {
        owner,
        name,
        number: input.number,
        subjectId: input.subjectId,
      })
      .pipe(graphql({ ...input, allowReserve: true }), Effect.map(isSubjectOfPullRequest));
  };

  return { pullRequestNodeId, subjectBelongsToPullRequest };
}

export const makeTransport = Effect.gen(function* () {
  const clients = yield* makeClients;
  const { api } = clients;
  const restRead = <A>(input: RestReadInput<A>): Effect.Effect<A, GitHubPullRequestApiError> =>
    api
      .rest({ host: input.host, operation: input.operation, path: input.path })
      .pipe(
        Effect.flatMap((response) =>
          decodeWith(input.cwd, input.operation, input.decode, response.body),
        ),
      );

  // The last ETag and body of each polled REST read, so an unchanged answer comes back as a
  // 304, which GitHub does not charge. Keyed by the credential the request is pinned to, so a
  // validator never revalidates another account's body. A 304 writes the entry back, so one
  // that is still polled outlives its time to live.
  const validators = yield* Cache.make({
    capacity: 512,
    timeToLive: "1 hour",
    lookup: (_key: string) =>
      Effect.succeed(Option.none<{ readonly etag: string; readonly body: string }>()),
  });
  const revalidatedRestRead = Effect.fn("GitHubPullRequestApi.revalidatedRestRead")(function* <A>(
    input: RestReadInput<A>,
  ) {
    const host = normalizeHost(input.host);
    const { token, fingerprint } = yield* api.credential(host);
    const key = `${fingerprint}\0${host}\0${input.path}`;
    const previous = yield* Cache.get(validators, key);
    const response = yield* api
      .rest({
        host,
        operation: input.operation,
        path: input.path,
        ...(Option.isSome(previous) ? { ifNoneMatch: previous.value.etag } : {}),
      })
      .pipe(
        Effect.provideService(GitHubRequestPolicy.PinnedGitHubCredential, {
          host,
          token,
          credentialFingerprint: fingerprint,
        }),
      );
    if (response.status === 304 && Option.isSome(previous)) {
      yield* Cache.set(validators, key, previous);
      return yield* decodeWith(input.cwd, input.operation, input.decode, previous.value.body);
    }
    const decoded = yield* decodeWith(input.cwd, input.operation, input.decode, response.body);
    const etag = response.headers["etag"]?.trim();
    yield* etag
      ? Cache.set(validators, key, Option.some({ etag, body: response.body }))
      : Cache.invalidate(validators, key);
    return decoded;
  });

  // GitHub refuses a requested-reviewer list holding a team the viewer cannot see. Remember the
  // refusal so later reads of that pull request skip straight to the read without reviewers.
  const refusedReviewers = yield* Cache.make({
    capacity: 512,
    timeToLive: "10 minutes",
    lookup: (_key: string) => Effect.void,
  });
  const readRequestedReviewers = Effect.fn("GitHubPullRequestApi.readRequestedReviewers")(
    function* <A, E, R>(
      input: { readonly host: string; readonly repository: string; readonly number: number },
      wanted: number,
      read: (requestedReviewers: number) => Effect.Effect<A, E, R>,
    ) {
      const host = normalizeHost(input.host);
      const { fingerprint } = yield* api.credential(host);
      const key = `${fingerprint}\0${host}\0${input.repository.toLowerCase()}\0${input.number}`;
      if (yield* Cache.has(refusedReviewers, key)) return yield* read(0);
      return yield* read(wanted).pipe(
        Effect.catchIf(isRefusedRequestedReviewersOnly, () =>
          Cache.set(refusedReviewers, key, undefined).pipe(Effect.andThen(read(0))),
        ),
      );
    },
  );

  return {
    ...clients,
    ...makeNodeLookups(clients),
    restRead,
    revalidatedRestRead,
    readRequestedReviewers,
  };
});

export type Transport = Effect.Success<typeof makeTransport>;
