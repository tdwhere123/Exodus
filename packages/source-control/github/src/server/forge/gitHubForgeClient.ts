import type { SourceControlRepositoryCloneUrls } from "@exodus/contracts/workspace";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as RequestResolver from "effect/RequestResolver";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { TrimmedNonEmptyString } from "@exodus/contracts/protocol/identity";
import { normalizeGitRemoteUrl } from "@exodus/shared/git";
import * as HostProcess from "@exodus/shared/HostProcess";
import { decodeJsonResult } from "@exodus/shared/schemaJson";
import * as GitHubRest from "../api/GitHubRest.ts";
import * as GitHubRequestPolicy from "../api/GitHubRequestPolicy.ts";
import * as GitHubGraphQlClient from "../api/gitHubGraphQlClient.ts";
import {
  normalizeGitHubPullRequestRecord,
  type NormalizedGitHubPullRequestRecord,
} from "./gitHubPullRequests.ts";
import {
  parseGitHubRepositorySelector,
  parsePullRequestReference,
  resolveGitHubRepository,
  type GitHubRepositoryLocator,
} from "./gitHubRepositoryResolution.ts";
import * as SourceControlProvider from "@exodus/source-control-core/server/SourceControlProvider";
import * as SourceControlHost from "@exodus/source-control-core/server/SourceControlHost";
import {
  decodePullRequestNode,
  LenientPullRequestsByHead,
  PullRequestByNumber,
  type PullRequestNode,
} from "../pull-request/gitHubPullRequestBatches.ts";
import type { PullRequestStateGql } from "../pull-request/gitHubPullRequestSchemas.ts";

export class GitHubFailure extends Schema.TaggedError<GitHubFailure>()("GitHubFailure", {
  detail: Schema.String,
  cause: Schema.Defect(),
}) {}

export const failure = (detail: string, cause?: unknown) => new GitHubFailure({ detail, cause });

const PULL_REQUEST_NOT_FOUND = "Pull request not found. Check the PR number or URL and try again.";
const REPOSITORY_NOT_FOUND = "Repository not found. Check the owner and name and try again.";

function fromGitHubApiError(
  error: GitHubRequestPolicy.GitHubApiError,
  notFound = PULL_REQUEST_NOT_FOUND,
): GitHubFailure {
  switch (error._tag) {
    case "GitHubCliMissingError":
      return failure(
        "No GitHub credential on the server. Set GH_TOKEN, or install the GitHub CLI and run `gh auth login`.",
        error,
      );
    case "GitHubNotSignedInError":
    case "GitHubHostDisabledError":
    case "SettingsSecretUnresolvedError":
      return failure(error.message, error);
    case "GitHubApiAuthenticationError":
      return failure(
        "GitHub is not authenticated. Run `gh auth login` (or set GH_TOKEN) and retry.",
        error,
      );
    case "GitHubApiRateLimitError":
    case "SourceControlRateLimitPausedError":
      return failure(
        "GitHub API rate limit exceeded. Requests resume when the limit resets.",
        error,
      );
    case "GitHubApiNotFoundError":
      return failure(notFound, error);
    case "GitHubCliFailedError":
    case "GitHubCliTimeoutError":
    case "GitHubAppSessionError":
    case "GitHubApiResponseError":
    case "GitHubApiRequestError":
      return failure(error.message.trim() || "GitHub request failed.", error);
  }
}

const notFound = (cause: string) => failure(PULL_REQUEST_NOT_FOUND, new Error(cause));

const RawRepositorySchema = Schema.Struct({
  full_name: TrimmedNonEmptyString,
  html_url: TrimmedNonEmptyString,
  ssh_url: TrimmedNonEmptyString,
  default_branch: Schema.optional(Schema.NullOr(Schema.String)),
});

export const decodeRawRepository = decodeJsonResult(RawRepositorySchema);

export function repositoryCloneUrls(
  raw: Schema.Schema.Type<typeof RawRepositorySchema>,
): SourceControlRepositoryCloneUrls {
  return { nameWithOwner: raw.full_name, url: raw.html_url, sshUrl: raw.ssh_url };
}

const decodeViewerLogin = decodeJsonResult(Schema.Struct({ login: TrimmedNonEmptyString }));

const decodeRestPullRequests = decodeJsonResult(Schema.Array(Schema.Unknown));
const decodeRestPullRequest = Schema.decodeUnknownOption(
  Schema.Struct({
    number: Schema.Number,
    title: Schema.String,
    html_url: Schema.String,
    state: Schema.String,
    draft: Schema.optional(Schema.Boolean),
    merged_at: Schema.NullOr(Schema.String),
    closed_at: Schema.NullOr(Schema.String),
    updated_at: Schema.String,
    base: Schema.Struct({ ref: Schema.String, repo: Schema.Struct({ full_name: Schema.String }) }),
    head: Schema.Struct({
      ref: Schema.String,
      sha: Schema.String,
      repo: Schema.NullOr(
        Schema.Struct({
          name: Schema.String,
          full_name: Schema.String,
          owner: Schema.Struct({ login: Schema.String, type: Schema.String }),
        }),
      ),
    }),
  }),
);

/** Reshapes a REST pull request into the GraphQL node so both decode the same way. */
function restPullRequestNode(entry: unknown) {
  const pr = Option.getOrNull(decodeRestPullRequest(entry));
  if (pr === null) return null;
  return {
    number: pr.number,
    title: pr.title,
    url: pr.html_url,
    baseRefName: pr.base.ref,
    headRefName: pr.head.ref,
    headRefOid: pr.head.sha,
    state: pr.merged_at === null ? pr.state.toUpperCase() : "MERGED",
    isDraft: pr.draft === true,
    mergedAt: pr.merged_at,
    closedAt: pr.closed_at,
    updatedAt: pr.updated_at,
    isCrossRepository: pr.head.repo?.full_name !== pr.base.repo.full_name,
    headRepository: pr.head.repo && {
      name: pr.head.repo.name,
      nameWithOwner: pr.head.repo.full_name,
    },
    headRepositoryOwner: pr.head.repo && {
      __typename: pr.head.repo.owner.type,
      login: pr.head.repo.owner.login,
    },
  };
}

type PullRequestListState = "open" | "closed" | "merged" | "all";

const GRAPHQL_STATES: Record<PullRequestListState, ReadonlyArray<PullRequestStateGql>> = {
  open: ["OPEN"],
  closed: ["CLOSED"],
  merged: ["MERGED"],
  all: ["OPEN", "CLOSED", "MERGED"],
};

/** 50 lookups keeps responses near 0.5s at the same one-point cost as 100. */
const HEAD_LOOKUPS_PER_DOCUMENT = 50;
/** Git reads stagger background lookups by ~300ms; gather batches before spending quota. */
const HEAD_LOOKUP_BATCH_WINDOW = "50 millis";
const BACKGROUND_HEAD_LOOKUP_BATCH_WINDOW = "500 millis";
/** For heads matching 100 PRs each, 50 lookups approached GitHub's ~10s limit; 25 took ~7s. */
const BACKGROUND_HEAD_LOOKUPS_PER_DOCUMENT = 25;
const HEAD_LOOKUP_MAX_RESPONSE_BYTES = 16_000_000;
const OWNER_HEAD_SCAN_LIMIT = 100;

function trimmed(value: string): string | null {
  const text = value.trim();
  return text.length > 0 ? text : null;
}

/** Null isolates unusable PRs from the rest of a listing. */
function toPullRequestRecord(node: PullRequestNode): NormalizedGitHubPullRequestRecord | null {
  const title = trimmed(node.title);
  const url = trimmed(node.url);
  const baseRefName = trimmed(node.baseRefName);
  const headRefName = trimmed(node.headRefName);
  const updatedAt = DateTime.make(node.updatedAt);
  if (node.number < 1 || !title || !url || !baseRefName || !headRefName) return null;
  if (Option.isNone(updatedAt)) return null;
  return normalizeGitHubPullRequestRecord({
    ...node,
    title,
    url,
    baseRefName,
    headRefName,
    updatedAt: Option.some(DateTime.toUtc(updatedAt.value)),
  });
}

export const contextHost = (
  context: SourceControlProvider.SourceControlProviderContext | undefined,
) => (context === undefined ? undefined : new URL(context.provider.baseUrl).host);

export const makeForgeClient = Effect.gen(function* () {
  const api = yield* GitHubRest.GitHubRest;
  const sourceControlHost = yield* SourceControlHost.SourceControlHost;
  const process = sourceControlHost.process;
  const environment = yield* HostProcess.Environment;
  const git = sourceControlHost.git;
  const fileSystem = yield* FileSystem.FileSystem;

  const gitRead = (cwd: string, args: ReadonlyArray<string>) =>
    process.run({
      operation: "GitHubSourceControlProvider.resolveRepository",
      command: "git",
      args,
      cwd,
      allowNonZeroExit: true,
      timeoutMs: 5_000,
    });

  const readRemotes = (cwd: string) =>
    Effect.all([
      gitRead(cwd, ["remote", "-v"]),
      gitRead(cwd, ["config", "--get-regexp", "^remote\\..*\\.gh-resolved$"]),
    ]).pipe(
      Effect.orElseSucceed(() => [null, null] as const),
      Effect.map(([remotes, resolved]) => ({
        remotes: remotes?.exitCode === 0 ? remotes.stdout : "",
        resolved: resolved?.exitCode === 0 ? resolved.stdout : "",
      })),
    );

  const resolveRepository = Effect.fn("GitHubSourceControlProvider.resolveRepository")(
    function* (input: {
      readonly cwd: string;
      readonly host?: string | undefined;
      readonly context?: SourceControlProvider.SourceControlProviderContext | undefined;
    }) {
      const envRepository = environment.GH_REPO?.trim();
      const hostHint = input.host ?? contextHost(input.context);
      const defaultHost = (hostHint ?? environment.GH_HOST ?? "github.com").toLowerCase();
      if (envRepository) {
        const locator = parseGitHubRepositorySelector(envRepository, defaultHost);
        if (locator !== null) return locator;
      }
      const { host, locator } = resolveGitHubRepository({
        ...(yield* readRemotes(input.cwd)),
        hostHint,
        defaultHost,
      });
      if (locator !== null) return locator;
      if (input.context) {
        const remote = normalizeGitRemoteUrl(input.context.remoteUrl);
        const fallback = parseGitHubRepositorySelector(
          `${host}/${remote.slice(remote.indexOf("/") + 1)}`,
          host,
        );
        if (fallback !== null) return fallback;
      }
      return yield* failure(
        `No GitHub repository on ${host} was found among this checkout's git remotes.`,
      );
    },
  );

  const client = yield* GitHubGraphQlClient.make;

  const graphqlRead = <A, E, R>(
    target: GitHubGraphQlClient.GitHubGraphQlTarget["Service"],
    decodeDetail: string,
    effect: Effect.Effect<A, E, R>,
  ) =>
    effect.pipe(
      GitHubGraphQlClient.call(target),
      Effect.mapError((error) =>
        GitHubGraphQlClient.isDecodeError(error)
          ? failure(decodeDetail, error)
          : fromGitHubApiError(error as GitHubRequestPolicy.GitHubApiError),
      ),
    );

  const rest = (input: GitHubRest.GitHubRestInput, notFoundDetail?: string) =>
    api.rest(input).pipe(Effect.mapError((error) => fromGitHubApiError(error, notFoundDetail)));

  return {
    api,
    environment,
    readRemotes,
    git,
    fileSystem,
    gitRead,
    resolveRepository,
    client,
    graphqlRead,
    rest,
  };
});

export type ForgeClient = Effect.Success<typeof makeForgeClient>;
export function makeHeadLookup({ resolveRepository, client, graphqlRead, rest }: ForgeClient) {
  // Batch by host/credential; isolate missing repositories and interactive/background reserves.
  const headResolver = client
    .aliased(LenientPullRequestsByHead)
    .pipe(RequestResolver.batchN(HEAD_LOOKUPS_PER_DOCUMENT));
  const interactiveHeadResolver = headResolver.pipe(
    RequestResolver.setDelay(HEAD_LOOKUP_BATCH_WINDOW),
  );
  const backgroundHeadResolver = headResolver.pipe(
    RequestResolver.batchN(BACKGROUND_HEAD_LOOKUPS_PER_DOCUMENT),
    RequestResolver.setDelay(BACKGROUND_HEAD_LOOKUP_BATCH_WINDOW),
  );

  const listByHead = Effect.fn("GitHubSourceControlProvider.listByHead")(function* (input: {
    readonly cwd: string;
    readonly headSelector: string;
    readonly state: PullRequestListState;
    readonly limit: number;
    readonly context?: SourceControlProvider.SourceControlProviderContext | undefined;
    readonly host?: string | undefined;
    readonly repository?: string | undefined;
    readonly allowReserve: boolean;
  }) {
    const base = yield* resolveRepository(input);
    const locator =
      input.repository === undefined
        ? base
        : parseGitHubRepositorySelector(input.repository, base.host);
    if (locator === null) return yield* failure(`${input.repository} is not a GitHub repository.`);
    const limit = Math.min(Math.max(Math.trunc(input.limit), 1), 100);
    const ownerMatch = /^([^:/\s]+):(.+)$/u.exec(input.headSelector.trim());
    const headRefName = ownerMatch?.[2] ?? input.headSelector.trim();
    if (ownerMatch) {
      // GraphQL cannot filter heads by owner, and names like a fork's `main` match thousands.
      const query = new URLSearchParams({
        head: `${ownerMatch[1]}:${headRefName}`,
        state: input.state === "all" || input.state === "open" ? input.state : "closed",
        sort: "created",
        direction: "desc",
        per_page: String(OWNER_HEAD_SCAN_LIMIT),
      });
      const response = yield* rest({
        host: locator.host,
        operation: "listPullRequestsByHead",
        allowReserve: input.allowReserve,
        path: `repos/${encodeURIComponent(locator.owner)}/${encodeURIComponent(locator.name)}/pulls?${query}`,
      });
      const decoded = decodeRestPullRequests(response.body);
      if (Result.isFailure(decoded)) {
        return yield* failure("GitHub returned an invalid change request list.", decoded.failure);
      }
      return decoded.success
        .flatMap((entry) => {
          const node = Option.getOrNull(decodePullRequestNode(restPullRequestNode(entry)));
          const record = node === null ? null : toPullRequestRecord(node);
          return record === null ? [] : [record];
        })
        .filter((row) => input.state === "all" || row.state === input.state)
        .slice(0, limit);
    }
    const result = yield* graphqlRead(
      {
        host: locator.host,
        operation: "listPullRequestsByHead",
        allowReserve: input.allowReserve,
        // 50 default-branch lookups can each match 100 fork PRs and exceed the usual cap.
        maxResponseBytes: HEAD_LOOKUP_MAX_RESPONSE_BYTES,
      },
      "GitHub returned an invalid change request list.",
      GitHubGraphQlClient.request(
        {
          owner: locator.owner,
          name: locator.name,
          head: headRefName,
          states: GRAPHQL_STATES[input.state],
          first: limit,
        },
        input.allowReserve ? interactiveHeadResolver : backgroundHeadResolver,
      ),
    );
    if (result.repository === null) return yield* notFound("The repository could not be read.");
    return (result.repository.pullRequests.nodes ?? []).flatMap((entry) => {
      const node = Option.getOrNull(decodePullRequestNode(entry));
      const record = node === null ? null : toPullRequestRecord(node);
      return record === null ? [] : [record];
    });
  });

  return listByHead;
}

export function makeRepositoryReads(
  { resolveRepository, client, graphqlRead, rest }: ForgeClient,
  listByHead: ReturnType<typeof makeHeadLookup>,
) {
  const readPullRequest = Effect.fn("GitHubSourceControlProvider.readPullRequest")(
    function* (input: {
      readonly cwd: string;
      readonly reference: string;
      readonly context?: SourceControlProvider.SourceControlProviderContext | undefined;
      readonly host?: string | undefined;
    }) {
      const parsed = parsePullRequestReference(input.reference);
      if (parsed.kind === "branch") {
        // `gh pr view <branch>` prefers an open pull request, then the newest of any state.
        const lookup = (state: PullRequestListState) =>
          listByHead({
            cwd: input.cwd,
            headSelector: parsed.headSelector,
            state,
            limit: 1,
            host: input.host,
            context: input.context,
            allowReserve: true,
          });
        const [open] = yield* lookup("open");
        const found = open ?? (yield* lookup("all"))[0];
        if (found === undefined) return yield* notFound("No pull request has this head branch.");
        return found;
      }
      const locator = parsed.kind === "url" ? parsed.locator : yield* resolveRepository(input);
      const decodeDetail = "GitHub returned an invalid pull request.";
      const result = yield* graphqlRead(
        { host: locator.host, operation: "getPullRequest", allowReserve: true },
        decodeDetail,
        client.execute(PullRequestByNumber, {
          owner: locator.owner,
          name: locator.name,
          number: parsed.number,
        }),
      );
      const node = result.repository?.pullRequest;
      if (node == null) return yield* notFound("The pull request does not exist.");
      const record = toPullRequestRecord(node);
      if (record === null)
        return yield* failure(decodeDetail, new Error("Malformed pull request."));
      return record;
    },
  );

  const readRepository = Effect.fn("GitHubSourceControlProvider.readRepository")(function* (
    locator: GitHubRepositoryLocator,
  ) {
    const response = yield* rest(
      {
        host: locator.host,
        operation: "getRepository",
        path: `repos/${encodeURIComponent(locator.owner)}/${encodeURIComponent(locator.name)}`,
        allowReserve: true,
      },
      REPOSITORY_NOT_FOUND,
    );
    const decoded = decodeRawRepository(response.body);
    if (Result.isFailure(decoded)) {
      return yield* failure("GitHub returned an invalid repository.", decoded.failure);
    }
    return decoded.success;
  });

  const readViewerLogin = Effect.fn("GitHubSourceControlProvider.readViewerLogin")(function* (
    host: string,
  ) {
    const response = yield* rest({
      host,
      operation: "getViewer",
      path: "user",
      allowReserve: true,
    });
    const decoded = decodeViewerLogin(response.body);
    if (Result.isFailure(decoded)) {
      return yield* failure("GitHub request failed.", decoded.failure);
    }
    return decoded.success.login;
  });

  return { readPullRequest, readRepository, readViewerLogin };
}

export type RepositoryReads = ReturnType<typeof makeRepositoryReads>;
