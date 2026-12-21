import {
  SourceControlProviderKind,
  SourceControlProviderError,
  type ChangeRequest,
} from "@exodus/contracts/workspace";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as GitHubChangeRequestTemplate from "./gitHubChangeRequestTemplate.ts";
import type { NormalizedGitHubPullRequestRecord } from "./gitHubPullRequests.ts";
import {
  gitHubApiHostForRemote,
  parseGitHubRepositorySelector,
  resolveGitHubRepository,
} from "./gitHubRepositoryResolution.ts";
import * as SourceControlRateLimit from "@exodus/source-control-core/server/SourceControlRateLimit";
import * as SourceControlProvider from "@exodus/source-control-core/server/SourceControlProvider";
import {
  parseGitRemoteHost,
  unknownRemoteProvider,
} from "@exodus/source-control-core/shared/definition";
import {
  GitHubFailure,
  failure,
  decodeRawRepository,
  repositoryCloneUrls,
  contextHost,
  makeForgeClient,
  type ForgeClient,
  makeHeadLookup,
  makeRepositoryReads,
} from "./gitHubForgeClient.ts";
import { makePullRequestCheckout } from "./gitHubCheckout.ts";

export { parseGitHubAuth, discovery, makeDiscovery } from "./gitHubDiscovery.ts";
export { pullRequestCheckoutBranchName } from "./gitHubCheckout.ts";

const decodeLinkSubject = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({ title: Schema.String, body: Schema.optional(Schema.NullOr(Schema.String)) }),
  ),
);

function toChangeRequest(record: NormalizedGitHubPullRequestRecord): ChangeRequest {
  return { provider: SourceControlProviderKind.make("github"), ...record };
}

// A gh login confirms a GitHub Enterprise Server whose hostname does not identify its provider.
const refineRepositoryIdentity: NonNullable<
  SourceControlProvider.SourceControlProvider["Service"]["refineRepositoryIdentity"]
> = Effect.fn("GitHubSourceControlProvider.refineRepositoryIdentity")(function* ({
  identity,
  resolveContext,
}) {
  if (!identity.rootPath || (identity.provider !== undefined && identity.provider !== "unknown"))
    return identity;
  const remote = parseGitRemoteHost(identity.locator.remoteUrl);
  if (remote === null) return identity;
  const context = yield* resolveContext({
    cwd: identity.rootPath,
    context: {
      provider: unknownRemoteProvider(remote),
      remoteName: identity.locator.remoteName,
      remoteUrl: identity.locator.remoteUrl,
    },
  });
  return context?.provider.kind === "github"
    ? { ...identity, provider: SourceControlProviderKind.make("github") }
    : identity;
});

const providerError =
  (
    operation: string,
    cwd: string,
    context?: { readonly reference?: string; readonly repository?: string },
  ) =>
  (error: GitHubFailure) =>
    new SourceControlProviderError({
      provider: SourceControlProviderKind.make("github"),
      operation,
      cwd,
      ...(context?.reference === undefined
        ? {}
        : {
            reference: SourceControlProvider.transportSafeSourceControlErrorValue(
              context.reference,
            ),
          }),
      ...(context?.repository === undefined
        ? {}
        : {
            repository: SourceControlProvider.transportSafeSourceControlErrorValue(
              context.repository,
            ),
          }),
      detail: error.detail,
      cause: error.cause,
    });

function makeLinkReader({ api }: ForgeClient) {
  const readLinkSubject = Effect.fn("GitHubSourceControlProvider.readLinkSubject")(function* (
    input: { readonly cwd: string; readonly url: URL },
    endpoint: string,
  ) {
    const result = yield* api
      .rest({
        host: input.url.host,
        operation: "resolveLink",
        path: endpoint,
        maxResponseBytes: 1_000_000,
      })
      .pipe(
        Effect.timeout("3 seconds"),
        Effect.mapError(
          (cause) =>
            new SourceControlProviderError({
              provider: SourceControlProviderKind.make("github"),
              operation: "resolveLink",
              cwd: input.cwd,
              detail: "The linked subject could not be read.",
              cause,
            }),
        ),
      );
    const subject = yield* decodeLinkSubject(result.body).pipe(
      Effect.mapError(
        (cause) =>
          new SourceControlProviderError({
            provider: SourceControlProviderKind.make("github"),
            operation: "resolveLink.decode",
            cwd: input.cwd,
            detail: "The linked subject could not be read.",
            cause,
          }),
      ),
    );
    return { title: subject.title, body: subject.body ?? null };
  });

  return readLinkSubject;
}

const makeProviderContext = Effect.gen(function* () {
  const forge = yield* makeForgeClient;
  const listByHead = makeHeadLookup(forge);
  const reads = makeRepositoryReads(forge, listByHead);
  return {
    ...forge,
    ...reads,
    listByHead,
    checkoutPullRequest: makePullRequestCheckout({ ...forge, ...reads }),
    readLinkSubject: makeLinkReader(forge),
  };
});

type ProviderContext = Effect.Success<typeof makeProviderContext>;

function repositoryOperations({ environment, git, readRemotes, readLinkSubject }: ProviderContext) {
  return {
    kind: SourceControlProviderKind.make("github"),
    refineRepositoryIdentity,
    resolveRemoteWebHost: Effect.fn("GitHubSourceControlProvider.resolveRemoteWebHost")(
      ({ context }) => Effect.succeed(gitHubApiHostForRemote(context.remoteUrl)),
    ),
    // GitHub matches bare heads; read a full page to disambiguate forks by owner. A default branch
    // collides with most forks, so its owner-qualified lookup has GitHub filter by owner instead.
    headBranchProbe: ({ headSelectors, ownerHeadSelector }) => ({
      headSelectors: ownerHeadSelector
        ? [ownerHeadSelector]
        : headSelectors.filter((selector) => !selector.includes(":")),
      limit: 100,
    }),
    readChangeRequestTemplate: Effect.fn("GitHubSourceControlProvider.readChangeRequestTemplate")(
      function ({ cwd, treeish }) {
        return GitHubChangeRequestTemplate.detect(cwd, treeish, git.execute);
      },
    ),
    // `createChangeRequest` targets what `resolveRepository` picks: GH_REPO when it parses, else
    // gh's pick among the checkout's remotes, led by the one `gh repo set-default` marked
    // (`gh-resolved`). An HTTPS remote keeps a non-default port in the context's host, and the
    // mark is then ignored.
    createsChangeRequestsIn: Effect.fn("GitHubSourceControlProvider.createsChangeRequestsIn")(
      function* ({ cwd, context, repository }) {
        const host = URL.canParse(context.provider.baseUrl)
          ? new URL(context.provider.baseUrl).host
          : null;
        const target = repository?.toLowerCase();
        const fromEnvironment = parseGitHubRepositorySelector(
          environment.GH_REPO ?? "",
          host ?? "",
        );
        if (fromEnvironment !== null) {
          const { host: targetHost, owner, name } = fromEnvironment;
          return (
            host !== null &&
            URL.canParse(`https://${targetHost}`) &&
            new URL(`https://${targetHost}`).host === host &&
            `${owner}/${name}`.toLowerCase() === target
          );
        }
        const { locator } = resolveGitHubRepository({
          ...(yield* readRemotes(cwd)),
          hostHint: host ?? undefined,
          defaultHost: host ?? "github.com",
        });
        return locator === null || `${locator.owner}/${locator.name}`.toLowerCase() === target;
      },
    ),
    // `gh pr create` run in the checkout, as an agent in a T3 worktree often does, takes its base
    // from this key.
    recordBranchBase: Effect.fn("GitHubSourceControlProvider.recordBranchBase")(function ({
      cwd,
      branch,
      baseBranch,
    }) {
      return git
        .writeConfigValue({ cwd, key: `branch.${branch}.gh-merge-base`, value: baseBranch })
        .pipe(
          Effect.catch((cause) =>
            Effect.logWarning("Could not record the branch base for gh", { cause }),
          ),
        );
    }),
    resolveLink: (input) => {
      // Automatic enrichment must not send ambient CLI credentials to a host from message text.
      if (input.url.host !== "github.com") return undefined;
      const match = /^\/([\w.-]+)\/([\w.-]+)\/(?:pull|issues)\/([1-9]\d*)(?:\/.*)?$/.exec(
        input.url.pathname,
      );
      if (!match) return undefined;
      return readLinkSubject(input, `repos/${match[1]}/${match[2]}/issues/${match[3]}`);
    },
  } satisfies Partial<SourceControlProvider.SourceControlProvider["Service"]>;
}

function changeRequests({
  fileSystem,
  resolveRepository,
  rest,
  readPullRequest,
  listByHead,
}: ProviderContext) {
  return {
    listChangeRequests: Effect.fn("GitHubSourceControlProvider.listChangeRequests")(
      function (input) {
        return (
          input.state === "open" ? Effect.succeed(true) : SourceControlRateLimit.Interactive
        ).pipe(
          Effect.flatMap((allowReserve) =>
            listByHead({
              cwd: input.cwd,
              headSelector: input.headSelector,
              state: input.state,
              limit: input.limit ?? (input.state === "open" ? 1 : 20),
              host: contextHost(input.context),
              context: input.context,
              repository: input.repository,
              allowReserve,
            }),
          ),
          Effect.map((records) => records.map(toChangeRequest)),
          Effect.mapError(
            providerError("listChangeRequests", input.cwd, { reference: input.headSelector }),
          ),
        );
      },
    ),
    getChangeRequest: Effect.fn("GitHubSourceControlProvider.getChangeRequest")(function (input) {
      return readPullRequest({ ...input, host: contextHost(input.context) }).pipe(
        Effect.map(toChangeRequest),
        Effect.mapError(
          providerError("getChangeRequest", input.cwd, { reference: input.reference }),
        ),
      );
    }),
    createsDraftChangeRequests: true,
    createChangeRequest: Effect.fn("GitHubSourceControlProvider.createChangeRequest")(
      function* (input) {
        const locator = yield* resolveRepository(input);
        const body = yield* fileSystem
          .readFileString(input.bodyFile)
          .pipe(
            Effect.mapError((cause) =>
              failure("The pull request description could not be read.", cause),
            ),
          );
        yield* rest({
          host: locator.host,
          operation: "createPullRequest",
          method: "POST",
          allowReserve: true,
          path: `repos/${encodeURIComponent(locator.owner)}/${encodeURIComponent(locator.name)}/pulls`,
          // Explicitly allow maintainer edits to match gh; the API default is undocumented.
          body: {
            base: input.baseRefName,
            head: input.headSelector,
            title: input.title,
            body,
            maintainer_can_modify: true,
            ...(input.draft === true ? { draft: true } : {}),
          },
        });
      },
      (effect, input) =>
        effect.pipe(
          Effect.mapError(
            providerError("createChangeRequest", input.cwd, { reference: input.headSelector }),
          ),
        ),
    ),
  } satisfies Partial<SourceControlProvider.SourceControlProvider["Service"]>;
}

function repositoryManagement({
  environment,
  resolveRepository,
  rest,
  readRepository,
  readViewerLogin,
  checkoutPullRequest,
}: ProviderContext) {
  return {
    getRepositoryCloneUrls: Effect.fn("GitHubSourceControlProvider.getRepositoryCloneUrls")(
      function* (input) {
        const fallbackHost = (
          input.host ??
          (yield* resolveRepository(input).pipe(
            Effect.map((locator) => locator.host),
            Effect.orElseSucceed(() => environment.GH_HOST ?? "github.com"),
          ))
        ).toLowerCase();
        const bareName = input.repository.trim().replace(/\.git$/i, "");
        const locator =
          parseGitHubRepositorySelector(input.repository, fallbackHost) ??
          (/^[^/\s]+$/.test(bareName)
            ? {
                host: fallbackHost,
                owner: yield* readViewerLogin(fallbackHost),
                name: bareName,
              }
            : null);
        if (locator === null) return yield* failure("Repositories are named owner/name.");
        return repositoryCloneUrls(yield* readRepository(locator));
      },
      (effect, input) =>
        effect.pipe(
          Effect.mapError(
            providerError("getRepositoryCloneUrls", input.cwd, {
              repository: input.repository,
            }),
          ),
        ),
    ),
    createRepository: Effect.fn("GitHubSourceControlProvider.createRepository")(
      function* (input) {
        const locator = parseGitHubRepositorySelector(
          input.repository,
          (environment.GH_HOST ?? "github.com").toLowerCase(),
        );
        const viewer = locator === null ? null : yield* readViewerLogin(locator.host);
        const owner = locator?.owner ?? viewer;
        const name = locator?.name ?? input.repository.trim();
        const host = locator?.host ?? (environment.GH_HOST?.trim().toLowerCase() || "github.com");
        const isViewer = viewer !== null && owner?.toLowerCase() === viewer.toLowerCase();
        const response = yield* rest(
          {
            host,
            operation: "createRepository",
            method: "POST",
            allowReserve: true,
            path:
              isViewer || owner === null ? "user/repos" : `orgs/${encodeURIComponent(owner)}/repos`,
            body: { name, private: input.visibility === "private" },
          },
          `No organization named ${owner ?? "that"} that this account can create repositories in.`,
        );
        const decoded = decodeRawRepository(response.body);
        if (Result.isFailure(decoded)) {
          return yield* failure("GitHub returned an invalid repository.", decoded.failure);
        }
        return repositoryCloneUrls(decoded.success);
      },
      (effect, input) =>
        effect.pipe(
          Effect.mapError(
            providerError("createRepository", input.cwd, { repository: input.repository }),
          ),
        ),
    ),
    getDefaultBranch: Effect.fn("GitHubSourceControlProvider.getDefaultBranch")(
      function* (input) {
        const locator = yield* resolveRepository({
          cwd: input.cwd,
          host: contextHost(input.context),
          context: input.context,
        });
        const repository = yield* readRepository(locator);
        const branch = repository.default_branch?.trim() ?? "";
        return branch.length > 0 ? branch : null;
      },
      (effect, input) => effect.pipe(Effect.mapError(providerError("getDefaultBranch", input.cwd))),
    ),
    checkoutChangeRequest: Effect.fn("GitHubSourceControlProvider.checkoutChangeRequest")(
      function (input) {
        return checkoutPullRequest(input).pipe(
          Effect.mapError(
            providerError("checkoutChangeRequest", input.cwd, { reference: input.reference }),
          ),
        );
      },
    ),
  } satisfies Partial<SourceControlProvider.SourceControlProvider["Service"]>;
}

export const make = Effect.gen(function* () {
  const context = yield* makeProviderContext;
  return SourceControlProvider.SourceControlProvider.of({
    ...repositoryOperations(context),
    ...changeRequests(context),
    ...repositoryManagement(context),
  });
});
