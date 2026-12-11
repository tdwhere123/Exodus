import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import {
  SourceControlProviderKind,
  type SourceControlProviderAuth,
  type SourceControlProviderInfo,
  type SourceControlRepositoryCloneUrls,
  type SourceControlRepositoryVisibility,
} from "@exodus/contracts/workspace";
import { HttpClient } from "effect/http";
import type * as UrlParams from "effect/http/UrlParams";
import { recognizeRemoteWith } from "@exodus/source-control-core/shared/definition";
import { definition } from "../shared/definition.ts";
import * as forgeHttp from "@exodus/source-control-core/server/forgeHttp";

const isForgeHttpRedirectError = Schema.is(forgeHttp.ForgeHttpRedirectError);

import {
  BitbucketPullRequestListSchema,
  BitbucketPullRequestSchema,
  normalizeBitbucketPullRequestRecord,
  type NormalizedBitbucketPullRequestRecord,
} from "./bitbucketPullRequests.ts";
import * as SourceControlProvider from "@exodus/source-control-core/server/SourceControlProvider";
import * as SourceControlHost from "@exodus/source-control-core/server/SourceControlHost";
import { readSourceControlHostSettings } from "@exodus/source-control-core/shared/definition";

import * as BitbucketClient from "../shared/definition.ts";
import * as SourceControlRateLimit from "@exodus/source-control-core/server/SourceControlRateLimit";
import {
  BitbucketApiError,
  type BitbucketApiOperation,
  BitbucketCheckoutError,
  BitbucketPullRequestBodyReadError,
  BitbucketRepositoryLocatorError,
  BitbucketRepositoryRemoteNotFoundError,
  BitbucketRepositoryRemotesListError,
  BitbucketRepositoryVcsResolveError,
  BitbucketRequestError,
  BitbucketResponseBodyReadError,
  BitbucketResponseDecodeError,
  BitbucketResponseError,
  BitbucketUntrustedUrlError,
  isBitbucketApiError,
} from "./bitbucketErrors.ts";
import {
  authFromCredential,
  BitbucketApiEnvConfig,
  type BitbucketRepositoryLocator,
  bitbucketQueryString,
  bitbucketStateFilter,
  BitbucketUserSchema,
  checkoutBranchName,
  defaultChangeRequestTargetBranch,
  nonEmpty,
  normalizeChangeRequestId,
  normalizeRepositoryCloneUrls,
  originOf,
  parseBitbucketRemoteUrl,
  parseBitbucketRepositorySlug,
  RawBitbucketBranchingModelSchema,
  RawBitbucketRepositorySchema,
  repositoryNameWithOwner,
  repositoryOwnerName,
  resolveCredential,
  selectCloneUrl,
  sourceWorkspace,
  toBitbucketStates,
} from "./bitbucketRepository.ts";

export {
  BitbucketApiError,
  BitbucketCheckoutError,
  BitbucketPullRequestBodyReadError,
  BitbucketRepositoryLocatorError,
  BitbucketRepositoryRemoteNotFoundError,
  BitbucketRepositoryRemotesListError,
  BitbucketRepositoryVcsResolveError,
  BitbucketRequestError,
  BitbucketResponseBodyReadError,
  BitbucketResponseDecodeError,
  BitbucketResponseError,
  BitbucketUntrustedUrlError,
};

const DEFAULT_MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
const MAX_REDIRECTS = 3;
const BITBUCKET_API_REQUEST_TIMEOUT = "30 seconds";
/** A sweep over many branches would otherwise reach Bitbucket as one burst of lookups. */
const CONCURRENCY = 4;

// Server and Data Center use a different API; a custom Cloud endpoint must be explicit.
export const BitbucketServesHost = Config.String("EXODUS_BITBUCKET_API_BASE_URL").pipe(
  Config.option,
  Config.map(
    (baseUrl) => (host: string) =>
      Option.isSome(baseUrl) || host === "bitbucket.org" || host.endsWith(".bitbucket.org"),
  ),
);

export class BitbucketApi extends Context.Service<
  BitbucketApi,
  {
    readonly probeAuth: Effect.Effect<SourceControlProviderAuth, never>;

    readonly request: (input: {
      readonly method: "GET" | "POST" | "PUT" | "DELETE";
      readonly url: string;
      readonly body?: string;
      readonly maxBytes?: number;
    }) => Effect.Effect<{ readonly body: string; readonly truncated: boolean }, BitbucketApiError>;
    readonly listPullRequests: (input: {
      readonly cwd: string;
      readonly context?: SourceControlProvider.SourceControlProviderContext;
      readonly headSelector: string;
      readonly source?: SourceControlProvider.SourceControlRefSelector;
      readonly state: "open" | "closed" | "merged" | "all";
      readonly limit?: number;
    }) => Effect.Effect<ReadonlyArray<NormalizedBitbucketPullRequestRecord>, BitbucketApiError>;
    readonly getPullRequest: (input: {
      readonly cwd: string;
      readonly context?: SourceControlProvider.SourceControlProviderContext;
      readonly reference: string;
    }) => Effect.Effect<NormalizedBitbucketPullRequestRecord, BitbucketApiError>;
    readonly getRepositoryCloneUrls: (input: {
      readonly cwd: string;
      readonly context?: SourceControlProvider.SourceControlProviderContext;
      readonly repository: string;
    }) => Effect.Effect<SourceControlRepositoryCloneUrls, BitbucketApiError>;
    readonly createRepository: (input: {
      readonly cwd: string;
      readonly repository: string;
      readonly visibility: SourceControlRepositoryVisibility;
    }) => Effect.Effect<SourceControlRepositoryCloneUrls, BitbucketApiError>;
    readonly createPullRequest: (input: {
      readonly cwd: string;
      readonly context?: SourceControlProvider.SourceControlProviderContext;
      readonly baseBranch: string;
      readonly headSelector: string;
      readonly source?: SourceControlProvider.SourceControlRefSelector;
      readonly target?: SourceControlProvider.SourceControlRefSelector;
      readonly title: string;
      readonly bodyFile: string;
    }) => Effect.Effect<void, BitbucketApiError>;
    readonly getDefaultBranch: (input: {
      readonly cwd: string;
      readonly context?: SourceControlProvider.SourceControlProviderContext;
    }) => Effect.Effect<string | null, BitbucketApiError>;
    readonly checkoutPullRequest: (input: {
      readonly cwd: string;
      readonly context?: SourceControlProvider.SourceControlProviderContext;
      readonly reference: string;
      readonly force?: boolean;
    }) => Effect.Effect<void, BitbucketApiError>;
  }
>()("@exodus/source-control-bitbucket/server/BitbucketApi") {}

function requireRepositoryLocator(
  repository: string,
): Effect.Effect<BitbucketRepositoryLocator, BitbucketApiError> {
  const locator = parseBitbucketRepositorySlug(repository);
  return locator
    ? Effect.succeed(locator)
    : Effect.fail(new BitbucketRepositoryLocatorError({ repository }));
}

function mapForgeHttpError(
  operation: BitbucketApiOperation,
  error: forgeHttp.ForgeHttpError,
): Effect.Effect<never, BitbucketApiError> {
  switch (error._tag) {
    case "ForgeHttpStatusError":
      return (
        error.retryAt === undefined &&
        forgeHttp.headerValue(error.headers, "retry-after") !== undefined
          ? Clock.currentTimeMillis.pipe(
              Effect.map((now) => forgeHttp.retryAtFromHeaders({ headers: error.headers, now })),
            )
          : Effect.succeed(error.retryAt)
      ).pipe(
        Effect.flatMap((retryAt) =>
          Effect.fail(
            new BitbucketResponseError({
              operation,
              status: error.status,
              responseBodyLength: error.bodyText.length,
              retryAt,
            }),
          ),
        ),
      );
    case "ForgeHttpDecodeError":
      return Effect.fail(
        new BitbucketResponseDecodeError({
          operation,
          status: error.status,
          cause: error.cause ?? error,
        }),
      );
    case "ForgeHttpTransportError":
      return isForgeHttpRedirectError(error.cause)
        ? Effect.fail(
            new BitbucketUntrustedUrlError({
              host: originOf(error.cause.location) ?? "an unreadable url",
            }),
          )
        : Effect.fail(new BitbucketRequestError({ operation, cause: error.cause }));
  }
}

/** @public */
export const make = Effect.gen(function* () {
  const config = yield* BitbucketApiEnvConfig;
  const host = yield* SourceControlHost.SourceControlHost;
  const git = host.git;
  const httpClient = yield* HttpClient.HttpClient;
  const fileSystem = yield* FileSystem.FileSystem;
  const limits = yield* SourceControlRateLimit.SourceControlRateLimit;
  const slots = yield* Semaphore.make(CONCURRENCY);
  // The repository host PullRequestService keys its own backoff under, so both share one pause.
  const rateLimitKey = {
    provider: SourceControlProviderKind.make("bitbucket"),
    host: "bitbucket.org",
  };

  const servesHost = yield* BitbucketServesHost;

  const servesProvider = (provider: SourceControlProviderInfo | null) =>
    provider?.kind === "bitbucket" && servesHost(URL.parse(provider.baseUrl)?.hostname ?? "");

  const apiUrl = (path: string) => `${config.baseUrl.replace(/\/+$/u, "")}${path}`;

  const currentCredential = host.settings.getWithSecrets(BitbucketClient.definition.kind).pipe(
    Effect.map((settings) => ({
      bitbucket: readSourceControlHostSettings(
        BitbucketClient.settings,
        settings.sourceControlHosts[BitbucketClient.definition.kind],
      ),
      secretProviders: settings.secretProviders,
    })),
    Effect.catch((error) =>
      // No cause: a settings decode error can quote a hand-edited token.
      Effect.logWarning("failed to read Bitbucket credentials from settings", {
        operation: error.operation,
      }).pipe(
        Effect.as({
          bitbucket: readSourceControlHostSettings(BitbucketClient.settings, {}),
          secretProviders: {},
        }),
      ),
    ),
    Effect.flatMap(({ bitbucket, secretProviders }) =>
      resolveCredential(bitbucket, secretProviders, config),
    ),
  );

  const authHeaders = currentCredential.pipe(
    Effect.map((credential): Record<string, string> =>
      credential === null
        ? {}
        : credential.kind === "access-token"
          ? { authorization: `Bearer ${credential.accessToken}` }
          : {
              authorization: `Basic ${Buffer.from(`${credential.email}:${credential.apiToken}`).toString("base64")}`,
            },
    ),
  );

  /**
   * Every request waits for one of the shared slots, then honors the pause a 429 starts for the
   * whole host. Each queued lookup would otherwise spend its own 429 and keep the quota exhausted.
   * Background reads fail at once while paused; a write or an interactive read has a user waiting
   * on it, so it still goes out.
   */
  const throttled = Effect.fn("BitbucketApi.throttled")(
    function* <A, R>(method: string, effect: Effect.Effect<A, BitbucketApiError, R>) {
      const interactive = yield* SourceControlRateLimit.Interactive;
      const lease = yield* limits.check(
        rateLimitKey,
        interactive || method !== "GET" ? { allowPaused: true } : undefined,
      );
      return yield* effect.pipe(
        Effect.tap(() => limits.recordSuccess({ ...rateLimitKey, lease })),
        Effect.tapError((error) =>
          (error._tag === "BitbucketResponseError" ||
            error._tag === "BitbucketResponseBodyReadError") &&
          error.status === 429
            ? limits.recordRateLimit({ ...rateLimitKey, lease, retryAt: error.retryAt })
            : Effect.void,
        ),
      );
    },
    (effect) => slots.withPermit(effect),
  );

  const apiOrigin = originOf(config.baseUrl);

  const trustedUrl = (value: string): string | null => {
    if (!/^https?:\/\//u.test(value)) return apiUrl(value);
    const origin = originOf(value);
    return origin !== null && origin === apiOrigin ? value : null;
  };

  const resolveTrustedRedirect = ({
    location,
    currentUrl,
  }: forgeHttp.ForgeRedirectContext): string | "reject" => {
    try {
      return trustedUrl(new URL(location, currentUrl).toString()) ?? "reject";
    } catch {
      return "reject";
    }
  };

  const runHttp = <A>(
    operation: BitbucketApiOperation,
    method: "GET" | "POST" | "PUT" | "DELETE",
    urlInput: string,
    call: (
      url: string,
      headers: Record<string, string>,
    ) => Effect.Effect<A, forgeHttp.ForgeHttpError>,
  ): Effect.Effect<A, BitbucketApiError> => {
    const url = trustedUrl(urlInput);
    if (url === null) {
      return Effect.fail(
        new BitbucketUntrustedUrlError({ host: originOf(urlInput) ?? "an unreadable url" }),
      );
    }
    return throttled(
      method,
      authHeaders.pipe(
        Effect.flatMap((headers) =>
          call(url, headers).pipe(Effect.catch((error) => mapForgeHttpError(operation, error))),
        ),
        Effect.timeout(BITBUCKET_API_REQUEST_TIMEOUT),
        Effect.catchTags({
          TimeoutError: (cause) => Effect.fail(new BitbucketRequestError({ operation, cause })),
        }),
      ),
    );
  };

  const executeJson = <A, E>(
    operation: BitbucketApiOperation,
    input: {
      readonly method?: "GET" | "POST";
      readonly path: string;
      readonly query?: UrlParams.Input;
      readonly body?: unknown;
    },
    schema: Schema.Codec<A, E, never, never>,
  ): Effect.Effect<A, BitbucketApiError> => {
    const method = input.method ?? "GET";
    return runHttp(operation, method, apiUrl(input.path), (url, headers) =>
      forgeHttp.executeRestJson({
        client: httpClient,
        url,
        method,
        headers,
        query: input.query,
        body: input.body,
        maxRedirects: MAX_REDIRECTS,
        resolveRedirect: resolveTrustedRedirect,
        schema,
      }),
    );
  };

  const resolveRepository = Effect.fn("BitbucketApi.resolveRepository")(function* (input: {
    readonly cwd: string;
    readonly reference?: string;
    readonly context?: SourceControlProvider.SourceControlProviderContext;
    readonly repository?: string;
  }) {
    if (input.context?.provider.kind === "bitbucket" && !servesProvider(input.context.provider)) {
      // Falling back to another remote could act on a different repository.
      return yield* new BitbucketRepositoryRemoteNotFoundError({ cwd: input.cwd });
    }
    if (input.repository !== undefined) {
      return yield* requireRepositoryLocator(input.repository);
    }

    const url = input.reference ? URL.parse(input.reference) : null;
    const link = url ? definition.parseChangeRequestUrl(url) : null;
    if (link) return yield* requireRepositoryLocator(link.repository);

    const fromContext =
      input.context?.provider.kind === "bitbucket"
        ? parseBitbucketRemoteUrl(input.context.remoteUrl)
        : null;
    if (fromContext) return fromContext;

    const listRemotes = yield* git.remotes(input.cwd).pipe(
      Effect.mapError(
        (cause) =>
          new BitbucketRepositoryVcsResolveError({
            cwd: input.cwd,
            cause,
          }),
      ),
    );
    const remotes = yield* listRemotes.pipe(
      Effect.mapError(
        (cause) =>
          new BitbucketRepositoryRemotesListError({
            cwd: input.cwd,
            cause,
          }),
      ),
    );

    for (const remote of remotes.remotes) {
      if (!servesProvider(recognizeRemoteWith(definition, remote.url))) continue;
      const parsed = parseBitbucketRemoteUrl(remote.url);
      if (parsed) return parsed;
    }

    return yield* new BitbucketRepositoryRemoteNotFoundError({
      cwd: input.cwd,
    });
  });

  const getRepositoryFromLocator = (repository: BitbucketRepositoryLocator) =>
    executeJson(
      "getRepository",
      {
        path: `/repositories/${encodeURIComponent(repository.workspace)}/${encodeURIComponent(repository.repoSlug)}`,
      },
      RawBitbucketRepositorySchema,
    );

  const getRepository = (input: {
    readonly cwd: string;
    readonly context?: SourceControlProvider.SourceControlProviderContext;
    readonly repository?: string;
  }) => resolveRepository(input).pipe(Effect.flatMap(getRepositoryFromLocator));

  const getBranchingModelFromLocator = (repository: BitbucketRepositoryLocator) =>
    executeJson(
      "getBranchingModel",
      {
        path: `/repositories/${encodeURIComponent(repository.workspace)}/${encodeURIComponent(repository.repoSlug)}/branching-model`,
      },
      RawBitbucketBranchingModelSchema,
    );

  const getRawPullRequestFromRepository = (
    repository: BitbucketRepositoryLocator,
    reference: string,
  ) =>
    executeJson(
      "getPullRequest",
      {
        path: `/repositories/${encodeURIComponent(repository.workspace)}/${encodeURIComponent(repository.repoSlug)}/pullrequests/${encodeURIComponent(normalizeChangeRequestId(reference))}`,
      },
      BitbucketPullRequestSchema,
    );

  const getRawPullRequest = (input: {
    readonly cwd: string;
    readonly context?: SourceControlProvider.SourceControlProviderContext;
    readonly reference: string;
  }) =>
    resolveRepository(input).pipe(
      Effect.flatMap((repository) => getRawPullRequestFromRepository(repository, input.reference)),
    );

  const readConfigValueNullable = (cwd: string, key: string) =>
    git.readConfigValue(cwd, key).pipe(Effect.orElseSucceed(() => null));

  const resolveCheckoutRemote = Effect.fn("BitbucketApi.resolveCheckoutRemote")(function* (input: {
    readonly cwd: string;
    readonly context?: SourceControlProvider.SourceControlProviderContext;
    readonly destinationRepository: BitbucketRepositoryLocator;
    readonly sourceRepositoryName: string;
    readonly isCrossRepository: boolean;
  }) {
    if (!input.isCrossRepository) {
      const context = input.context?.provider.kind === "bitbucket" ? input.context : undefined;
      const remoteName =
        context?.remoteName ??
        (yield* git.resolvePrimaryRemoteName(input.cwd).pipe(Effect.orElseSucceed(() => null)));
      if (remoteName) {
        const remoteUrl =
          context?.remoteUrl ??
          (yield* readConfigValueNullable(input.cwd, `remote.${remoteName}.url`));
        const repository =
          remoteUrl && (context || recognizeRemoteWith(definition, remoteUrl))
            ? parseBitbucketRemoteUrl(remoteUrl)
            : null;
        if (
          repository &&
          `${repository.workspace}/${repository.repoSlug}`.toLowerCase() ===
            input.sourceRepositoryName.toLowerCase()
        ) {
          return remoteName;
        }
      }
    }

    const cloneUrls = yield* getRepository({
      cwd: input.cwd,
      repository: input.sourceRepositoryName,
      ...(input.context ? { context: input.context } : {}),
    }).pipe(Effect.map(normalizeRepositoryCloneUrls));
    // Git fetches from a remote's first URL; `config --get` returns the last of several, and
    // `git remote -v` applies `insteadOf` rewrites.
    const originRemoteUrl = yield* git
      .execute({
        operation: "BitbucketApi.readOriginRemoteUrl",
        cwd: input.cwd,
        args: ["config", "--get-all", "remote.origin.url"],
      })
      .pipe(
        Effect.map((result) => result.stdout.split("\n", 1)[0]?.trim() || null),
        Effect.orElseSucceed(() => null),
      );
    return yield* git.ensureRemote({
      cwd: input.cwd,
      preferredName: input.isCrossRepository
        ? repositoryOwnerName(input.sourceRepositoryName)
        : input.destinationRepository.workspace,
      url: selectCloneUrl({ cloneUrls, originRemoteUrl }),
    });
  });

  const request: BitbucketApi["Service"]["request"] = (input) =>
    runHttp(
      input.method === "GET" ? "request" : "request",
      input.method,
      input.url,
      (url, headers) =>
        forgeHttp.executeRestText({
          client: httpClient,
          url,
          method: input.method,
          headers,
          rawBody: input.body,
          contentType: "application/json",
          maxResponseBytes: input.maxBytes ?? DEFAULT_MAX_RESPONSE_BYTES,
          allowTruncated: true,
          allowInvalidUtf8: true,
          maxRedirects: MAX_REDIRECTS,
          resolveRedirect: resolveTrustedRedirect,
        }),
    ).pipe(
      Effect.map((result) => ({
        body: result.bodyText,
        truncated: result.truncated,
      })),
    );

  return BitbucketApi.of({
    request,
    // Bitbucket answers anonymous /user with 401, so without a credential there is nothing to ask.
    probeAuth: currentCredential.pipe(
      Effect.flatMap((credential) =>
        credential === null
          ? Effect.succeed(authFromCredential(null))
          : executeJson("probeAuth", { path: "/user" }, BitbucketUserSchema).pipe(
              Effect.map((user) => ({
                status: "authenticated" as const,
                account: nonEmpty(user.username ?? user.display_name ?? user.account_id),
                host: Option.some("bitbucket.org"),
                detail: Option.none<string>(),
              })),
              Effect.catch(() => currentCredential.pipe(Effect.map(authFromCredential))),
            ),
      ),
      Effect.catchTags({
        SettingsSecretUnresolvedError: (error) =>
          Effect.succeed<SourceControlProviderAuth>({
            status: "unauthenticated",
            account: Option.none(),
            host: Option.some("bitbucket.org"),
            detail: Option.some(error.message),
          }),
      }),
    ),
    listPullRequests: Effect.fn("BitbucketApi.listPullRequests")(function (input) {
      return resolveRepository(input).pipe(
        Effect.flatMap((repository) => {
          const states = toBitbucketStates(input.state);
          const query: Record<string, string | ReadonlyArray<string>> = {
            pagelen: String(Math.max(1, Math.min(input.limit ?? 20, 50))),
            sort: "-updated_on",
            q: bitbucketQueryString([
              `source.branch.name = "${SourceControlProvider.sourceBranch(input).replaceAll('"', '\\"')}"`,
              bitbucketStateFilter(states),
            ]),
            state: states,
          };

          return executeJson(
            "listPullRequests",
            {
              path: `/repositories/${encodeURIComponent(repository.workspace)}/${encodeURIComponent(repository.repoSlug)}/pullrequests`,
              query,
            },
            BitbucketPullRequestListSchema,
          );
        }),
        Effect.map((list) => list.values.map(normalizeBitbucketPullRequestRecord)),
      );
    }),
    getPullRequest: Effect.fn("BitbucketApi.getPullRequest")(function (input) {
      return getRawPullRequest(input).pipe(Effect.map(normalizeBitbucketPullRequestRecord));
    }),
    getRepositoryCloneUrls: Effect.fn("BitbucketApi.getRepositoryCloneUrls")(function (input) {
      return getRepository(input).pipe(Effect.map(normalizeRepositoryCloneUrls));
    }),
    createRepository: Effect.fn("BitbucketApi.createRepository")(function (input) {
      return requireRepositoryLocator(input.repository).pipe(
        Effect.flatMap((repository) =>
          executeJson(
            "createRepository",
            {
              method: "POST",
              path: `/repositories/${encodeURIComponent(repository.workspace)}/${encodeURIComponent(repository.repoSlug)}`,
              body: {
                scm: "git",
                is_private: input.visibility === "private",
              },
            },
            RawBitbucketRepositorySchema,
          ),
        ),
        Effect.map(normalizeRepositoryCloneUrls),
      );
    }),
    createPullRequest: Effect.fn("BitbucketApi.createPullRequest")(function* (input) {
      const repository = yield* resolveRepository(input);
      const description = yield* fileSystem.readFileString(input.bodyFile).pipe(
        Effect.mapError(
          (cause) =>
            new BitbucketPullRequestBodyReadError({
              cwd: input.cwd,
              bodyFile: input.bodyFile,
              cause,
            }),
        ),
      );
      const sourceOwner = sourceWorkspace(input);
      const body = {
        title: input.title,
        description,
        source: {
          branch: {
            name: SourceControlProvider.sourceBranch(input),
          },
          ...(sourceOwner
            ? {
                repository: {
                  full_name: `${sourceOwner}/${input.source?.repository ?? repository.repoSlug}`,
                },
              }
            : {}),
        },
        destination: {
          branch: {
            name: input.target?.refName ?? input.baseBranch,
          },
        },
      };

      yield* executeJson(
        "createPullRequest",
        {
          method: "POST",
          path: `/repositories/${encodeURIComponent(repository.workspace)}/${encodeURIComponent(repository.repoSlug)}/pullrequests`,
          body,
        },
        BitbucketPullRequestSchema,
      );
    }),
    getDefaultBranch: Effect.fn("BitbucketApi.getDefaultBranch")(function (input) {
      return resolveRepository(input).pipe(
        Effect.flatMap((locator) =>
          Effect.all(
            {
              repository: getRepositoryFromLocator(locator),
              branchingModel: getBranchingModelFromLocator(locator).pipe(
                Effect.orElseSucceed(
                  (): typeof RawBitbucketBranchingModelSchema.Type | null => null,
                ),
              ),
            },
            { concurrency: "unbounded" },
          ),
        ),
        Effect.map(defaultChangeRequestTargetBranch),
      );
    }),
    checkoutPullRequest: Effect.fn("BitbucketApi.checkoutPullRequest")(
      function* (input) {
        const destinationRepository = yield* resolveRepository(input);
        const pullRequest = yield* getRawPullRequestFromRepository(
          destinationRepository,
          input.reference,
        );
        const destinationRepositoryName =
          repositoryNameWithOwner(pullRequest.destination.repository) ??
          `${destinationRepository.workspace}/${destinationRepository.repoSlug}`;
        const sourceRepositoryName =
          repositoryNameWithOwner(pullRequest.source.repository) ?? destinationRepositoryName;
        const isCrossRepository = sourceRepositoryName !== destinationRepositoryName;
        const remoteName = yield* resolveCheckoutRemote({
          cwd: input.cwd,
          destinationRepository,
          sourceRepositoryName,
          isCrossRepository,
          ...(input.context ? { context: input.context } : {}),
        });
        const remoteBranch = pullRequest.source.branch.name;
        const localBranch = checkoutBranchName({
          pullRequestId: pullRequest.id,
          headBranch: remoteBranch,
          isCrossRepository,
        });
        const localBranchNames = yield* git.listLocalBranchNames(input.cwd);
        const localBranchExists = localBranchNames.includes(localBranch);

        if (input.force === true || !localBranchExists) {
          yield* git.fetchRemoteBranch({
            cwd: input.cwd,
            remoteName,
            remoteBranch,
            localBranch,
          });
        } else {
          yield* git.fetchRemoteTrackingBranch({
            cwd: input.cwd,
            remoteName,
            remoteBranch,
          });
        }

        yield* git.setBranchUpstream({
          cwd: input.cwd,
          branch: localBranch,
          remoteName,
          remoteBranch,
        });
        yield* Effect.scoped(git.switchRef({ cwd: input.cwd, refName: localBranch }));
      },
      (effect, input) =>
        effect.pipe(
          Effect.mapError((cause) =>
            isBitbucketApiError(cause)
              ? cause
              : new BitbucketCheckoutError({
                  cwd: input.cwd,
                  reference: input.reference,
                  cause,
                }),
          ),
        ),
    ),
  });
});

export const layer = Layer.effect(BitbucketApi, make);
