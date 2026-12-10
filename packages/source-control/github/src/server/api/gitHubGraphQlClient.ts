/**
 * GitHub GraphQL client built over the shared `forgeHttp` transport and `RequestResolver`.
 * Reuses `GitHubRequestPolicy` for credentials, concurrency, quota reserve, pause windows,
 * App-to-user fallback on withheld lookups, and single-span sanitized telemetry.
 */
import { normalizeHost } from "@exodus/source-control-core/server/pullRequestUtils";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { dual } from "effect/Function";
import * as Request from "effect/Request";
import * as RequestResolver from "effect/RequestResolver";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SchemaGetter from "effect/SchemaGetter";
import { HttpClient } from "effect/http";
import * as Headers from "effect/http/Headers";
import * as SourceControlRateLimit from "@exodus/source-control-core/server/SourceControlRateLimit";
import * as forgeHttp from "@exodus/source-control-core/server/forgeHttp";

import * as GitHubCredentials from "../auth/GitHubCredentials.ts";
import * as GitHubRequestPolicy from "./GitHubRequestPolicy.ts";

const DEFAULT_MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
const DEFAULT_BATCH_SIZE = 10;

/** One client serves all hosts; each call must supply its target. */
export class GitHubGraphQlTarget extends Context.Service<
  GitHubGraphQlTarget,
  {
    readonly host: string;
    readonly operation: string;
    /** Overrides `SourceControlRateLimit.Interactive` for this one call. */
    readonly allowReserve?: boolean | undefined;
    /** A longer answer fails as a `GitHubApiResponseError`. Defaults to 8 MB. */
    readonly maxResponseBytes?: number | undefined;
  }
>()("@exodus/source-control-github/server/api/gitHubGraphQlClient/GitHubGraphQlTarget") {}

export interface GraphQlOperation<Vars extends Readonly<Record<string, unknown>>, A, E = unknown> {
  readonly kind: "query" | "mutation";
  readonly operationName: string;
  readonly document: string;
  readonly schema: Schema.Codec<A, E, never, never>;
  readonly decode: (input: unknown) => Effect.Effect<A, Schema.SchemaError>;
  readonly allowEmptyData?: boolean | undefined;
  readonly _vars?: Vars | undefined;
}

export interface AliasedGraphQlOperation<
  Vars extends Readonly<Record<string, unknown>>,
  A,
  E = unknown,
> extends GraphQlOperation<Vars, A, E> {
  readonly rootField: string;
  readonly rootFields?: ReadonlyArray<string> | undefined;
  readonly variableTypes: Readonly<Record<string, string>>;
  readonly renderSelection: (
    varRef: (name: string) => string,
    aliasField: (field: string) => string,
  ) => string;
  readonly decodeExit: (input: unknown) => Exit.Exit<A, Schema.SchemaError>;
}

export function defineGraphQlQuery<Vars extends Readonly<Record<string, unknown>>>() {
  return <A, E>(spec: {
    readonly operationName: string;
    readonly document: string;
    readonly schema: Schema.Codec<A, E, never, never>;
    readonly allowEmptyData?: boolean | undefined;
  }): GraphQlOperation<Vars, A, E> => ({
    kind: "query",
    decode: Schema.decodeUnknownEffect(spec.schema),
    ...spec,
  });
}

export function defineGraphQlMutation<Vars extends Readonly<Record<string, unknown>>>() {
  return <A, E>(spec: {
    readonly operationName: string;
    readonly document: string;
    readonly schema: Schema.Codec<A, E, never, never>;
    readonly allowEmptyData?: boolean | undefined;
  }): GraphQlOperation<Vars, A, E> => ({
    kind: "mutation",
    decode: Schema.decodeUnknownEffect(spec.schema),
    ...spec,
  });
}

export function defineAliasedOperation<Vars extends Readonly<Record<string, unknown>>>() {
  return <A, E>(spec: {
    readonly kind?: "query" | "mutation" | undefined;
    readonly operationName: string;
    readonly document: string;
    readonly rootField: string;
    readonly rootFields?: ReadonlyArray<string> | undefined;
    readonly variableTypes: Readonly<Record<string, string>>;
    readonly renderSelection: (
      varRef: (name: string) => string,
      aliasField: (field: string) => string,
    ) => string;
    readonly schema: Schema.Codec<A, E, never, never>;
    readonly allowEmptyData?: boolean | undefined;
  }): AliasedGraphQlOperation<Vars, A, E> => ({
    kind: spec.kind ?? "query",
    operationName: spec.operationName,
    document: spec.document,
    rootField: spec.rootField,
    ...(spec.rootFields === undefined ? {} : { rootFields: spec.rootFields }),
    variableTypes: spec.variableTypes,
    renderSelection: spec.renderSelection,
    schema: spec.schema,
    decode: Schema.decodeUnknownEffect(spec.schema),
    decodeExit: Schema.decodeUnknownExit(spec.schema),
    ...(spec.allowEmptyData === undefined ? {} : { allowEmptyData: spec.allowEmptyData }),
  });
}

// Group traces by query without exposing query text.
function queryHash(query: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < query.length; index++) {
    hash ^= query.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function isNotFoundPath(path: ReadonlyArray<string | number> | undefined): boolean {
  return (
    path === undefined ||
    path.slice(1).every((segment) => typeof segment === "number") ||
    (path.length === 2 &&
      path[0] === "repository" &&
      (path[1] === "pullRequest" || path[1] === "issueOrPullRequest"))
  );
}

function isNotFoundEntries(errors: ReadonlyArray<forgeHttp.GraphQlErrorEntry>): boolean {
  return errors.every(({ type, path }) => type === "NOT_FOUND" && isNotFoundPath(path));
}

const isGitHubApiNotFoundError = Schema.is(GitHubRequestPolicy.GitHubApiNotFoundError);
const isForgeGraphQlError = Schema.is(forgeHttp.ForgeGraphQlError);
export const isDecodeError = Schema.is(forgeHttp.ForgeHttpDecodeError);

/** Lenient fallback typename schema that decodes unselected union members into a literal tag for TS narrowing. */
export const otherTypename = <const Excluded extends ReadonlyArray<string>>(
  ...excluded: Excluded
) => {
  const rejected = new Set<string>(excluded);
  return Schema.String.pipe(
    Schema.refine((name): name is string => !rejected.has(name)),
    Schema.decodeTo(Schema.Literal("__Other__"), {
      decode: SchemaGetter.transform(() => "__Other__" as const),
      encode: SchemaGetter.transform((value) => value as string),
    }),
  );
};

/**
 * Whether every error is a NOT_FOUND on a lookup: a root field (with its list items),
 * `repository.pullRequest`, `repository.issueOrPullRequest`, or an already-mapped
 * `GitHubApiNotFoundError`.
 */
export const isNotFoundOnly = (error: unknown): boolean => {
  if (isGitHubApiNotFoundError(error)) return true;
  if (isForgeGraphQlError(error)) {
    return isNotFoundEntries(error.errors);
  }
  return false;
};

const toResponseFailure = (
  target: {
    readonly host: string;
    readonly operation: string;
    readonly credentialSource?: GitHubCredentials.GitHubCredentialSource | undefined;
  },
  answer: {
    readonly status: number;
    readonly errors: ReadonlyArray<forgeHttp.GraphQlErrorEntry>;
  },
): GitHubRequestPolicy.GitHubApiNotFoundError | GitHubRequestPolicy.GitHubApiResponseError => {
  const context = {
    host: normalizeHost(target.host),
    operation: target.operation,
    githubErrors: [...forgeHttp.describeGraphQlErrors(answer.errors)],
  };
  if (isNotFoundEntries(answer.errors)) {
    return new GitHubRequestPolicy.GitHubApiNotFoundError({
      ...context,
      ...(target.credentialSource === undefined ? {} : { credential: target.credentialSource }),
    });
  }
  return new GitHubRequestPolicy.GitHubApiResponseError({
    ...context,
    status: answer.status,
    githubErrorTypes: answer.errors.map((graphQlError) =>
      typeof graphQlError.type === "string" ? graphQlError.type : null,
    ),
  });
};

function canonicalVariablesKey(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalVariablesKey).join(",")}]`;
  const entries = Object.entries(value)
    .filter(([, entryValue]) => entryValue !== undefined)
    .toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, entryValue]) => `${JSON.stringify(key)}:${canonicalVariablesKey(entryValue)}`);
  return `{${entries.join(",")}}`;
}

/** Isolate hosts, credentials, rate-limit scopes, and reserve access across aliased batches. */
const batchKey = (context: Context.Context<GitHubGraphQlTarget>) => {
  const target = Context.getUnsafe(context, GitHubGraphQlTarget);
  return JSON.stringify([
    normalizeHost(target.host),
    Context.getOrElse(context, GitHubRequestPolicy.PinnedGitHubCredential, () => null)
      ?.credentialFingerprint ?? null,
    Context.getOrElse(context, SourceControlRateLimit.CredentialScope, () => ""),
    Boolean(target.allowReserve ?? Context.get(context, SourceControlRateLimit.Interactive)),
  ]);
};

export interface AliasedRequest<
  Vars extends Readonly<Record<string, unknown>>,
  A,
> extends Request.Request<
  A,
  GitHubRequestPolicy.GitHubApiError | forgeHttp.ForgeHttpDecodeError,
  GitHubGraphQlTarget
> {
  readonly variables: Vars;
}

const makeAliasedRequest = <Vars extends Readonly<Record<string, unknown>>, A>(variables: Vars) =>
  Request.of<AliasedRequest<Vars, A>>()({ variables });

export const request: {
  <Vars extends Readonly<Record<string, unknown>>, A>(
    resolver: RequestResolver.RequestResolver<AliasedRequest<Vars, A>>,
  ): (
    variables: Vars,
  ) => Effect.Effect<
    A,
    GitHubRequestPolicy.GitHubApiError | forgeHttp.ForgeHttpDecodeError,
    GitHubGraphQlTarget
  >;
  <Vars extends Readonly<Record<string, unknown>>, A>(
    variables: Vars,
    resolver: RequestResolver.RequestResolver<AliasedRequest<Vars, A>>,
  ): Effect.Effect<
    A,
    GitHubRequestPolicy.GitHubApiError | forgeHttp.ForgeHttpDecodeError,
    GitHubGraphQlTarget
  >;
} = dual(
  2,
  <Vars extends Readonly<Record<string, unknown>>, A>(
    variables: Vars,
    resolver: RequestResolver.RequestResolver<AliasedRequest<Vars, A>>,
  ) => Effect.request(makeAliasedRequest<Vars, A>(variables), resolver),
);

interface GitHubGraphQlEnvelope {
  readonly data: unknown;
  readonly errors: ReadonlyArray<forgeHttp.GraphQlErrorEntry>;
  readonly status: number;
  readonly headers: forgeHttp.ForgeResponseHeaders;
  readonly credentialSource: GitHubCredentials.GitHubCredentialSource | undefined;
}

export const make = Effect.gen(function* () {
  const policy = yield* GitHubRequestPolicy.GitHubRequestPolicy;
  const httpClient = yield* HttpClient.HttpClient;

  const executeEnvelope = Effect.fn("GitHubGraphQlAuth.execute")(function* (input: {
    readonly query: string;
    readonly variables?: Readonly<Record<string, unknown>> | undefined;
    readonly operationName?: string | undefined;
  }): Effect.fn.Return<
    GitHubGraphQlEnvelope,
    GitHubRequestPolicy.GitHubApiError,
    GitHubGraphQlTarget
  > {
    const target = yield* GitHubGraphQlTarget;
    const host = normalizeHost(target.host);
    const url = GitHubRequestPolicy.gitHubApiUrls(host).graphql;
    yield* Effect.annotateCurrentSpan({
      "github.kind": "graphql",
      "github.graphql.query_hash": queryHash(input.query),
    });
    return yield* policy.request(
      {
        host,
        operation: target.operation,
        resource: "graphql",
        allowReserve: target.allowReserve ?? (yield* SourceControlRateLimit.Interactive),
      },
      (headers, source) =>
        forgeHttp
          .executeGraphQlEnvelope({
            url,
            client: httpClient,
            disableTracing: true,
            headers,
            query: input.query,
            ...(input.variables === undefined ? {} : { variables: input.variables }),
            ...(input.operationName === undefined ? {} : { operationName: input.operationName }),
            maxResponseBytes: target.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES,
          })
          .pipe(
            Effect.map((answer) => {
              const rateLimited = forgeHttp.isRateLimitedResponse({
                status: answer.status,
                headers: answer.headers,
                graphqlErrors: answer.errors,
              });
              const withheld = answer.errors.some(
                (error) => error.type === "NOT_FOUND" || error.type === "FORBIDDEN",
              );
              return rateLimited
                ? ({ _tag: "RateLimited", status: answer.status, headers: answer.headers } as const)
                : ({
                    _tag: "Ok",
                    value: { ...answer, credentialSource: source },
                    withheld,
                    status: answer.status,
                    headers: answer.headers,
                  } as const);
            }),
            Effect.catchTags({
              ForgeHttpTransportError: (error) =>
                Effect.fail(
                  new GitHubRequestPolicy.GitHubApiRequestError({
                    host,
                    operation: target.operation,
                    cause: error.cause,
                  }),
                ),
              ForgeHttpDecodeError: (error) =>
                Effect.succeed({
                  _tag: "Failed",
                  status: error.status,
                  headers: Headers.empty,
                  messages: [error.reason],
                } as const),
              ForgeHttpStatusError: (error) =>
                Effect.succeed(
                  toFailedPolicyOutcome(error.status, error.headers, error.rateLimited, [
                    error.bodyText,
                  ]),
                ),
              ForgeGraphQlError: (error) =>
                Effect.succeed(
                  toFailedPolicyOutcome(
                    error.status,
                    error.headers,
                    error.rateLimited,
                    forgeHttp.describeGraphQlErrors(error.errors),
                  ),
                ),
            }),
          ),
    );
  });

  const execute = Effect.fn("GitHubGraphQlClient.execute")(function* <
    Vars extends Readonly<Record<string, unknown>>,
    A,
    E,
  >(
    operation: GraphQlOperation<Vars, A, E>,
    variables: Vars,
    options?: {
      readonly tolerateErrors?: (errors: ReadonlyArray<forgeHttp.GraphQlErrorEntry>) => boolean;
    },
  ): Effect.fn.Return<
    A,
    GitHubRequestPolicy.GitHubApiError | forgeHttp.ForgeHttpDecodeError,
    GitHubGraphQlTarget
  > {
    const target = yield* GitHubGraphQlTarget;
    const url = GitHubRequestPolicy.gitHubApiUrls(normalizeHost(target.host)).graphql;
    const envelope = yield* executeEnvelope({
      operationName: operation.operationName,
      query: operation.document,
      variables,
    });
    if (envelope.errors.length > 0 && options?.tolerateErrors?.(envelope.errors) !== true) {
      return yield* toResponseFailure(
        { ...target, credentialSource: envelope.credentialSource },
        envelope,
      );
    }
    const rawData =
      envelope.data === undefined && operation.allowEmptyData === true ? {} : envelope.data;
    if (rawData === undefined || rawData === null) {
      return yield* new forgeHttp.ForgeHttpDecodeError({
        url,
        method: "POST",
        status: envelope.status,
        reason: "GraphQL response omitted `data`.",
      });
    }
    return yield* operation.decode(rawData).pipe(
      Effect.mapError(
        (cause) =>
          new forgeHttp.ForgeHttpDecodeError({
            url,
            method: "POST",
            status: envelope.status,
            reason: cause.message,
            cause,
          }),
      ),
    );
  });

  const aliased = <Vars extends Readonly<Record<string, unknown>>, A, E>(
    operation: AliasedGraphQlOperation<Vars, A, E>,
  ): RequestResolver.RequestResolver<AliasedRequest<Vars, A>> =>
    RequestResolver.makeGrouped<AliasedRequest<Vars, A>, string>({
      key: (entry) => batchKey(entry.context),
      // Enclosing `GitHubGraphQlAuth.execute` provides the span for each aliased batch.
      resolver: Effect.fnUntraced(function* (entries) {
        const firstContext = entries[0].context as Context.Context<GitHubGraphQlTarget>;
        const target = Context.getUnsafe(firstContext, GitHubGraphQlTarget);
        const url = GitHubRequestPolicy.gitHubApiUrls(normalizeHost(target.host)).graphql;

        const slices: forgeHttp.AliasedGraphQlSlice[] = [];
        const groups: Request.Entry<AliasedRequest<Vars, A>>[][] = [];
        const byVarKey = new Map<string, number>();

        for (const entry of entries) {
          const varKey = canonicalVariablesKey(entry.request.variables);
          const existing = byVarKey.get(varKey);
          if (existing !== undefined) {
            groups[existing]!.push(entry);
            continue;
          }
          byVarKey.set(varKey, slices.length);
          groups.push([entry]);
          slices.push({
            rootField: operation.rootField,
            ...(operation.rootFields === undefined ? {} : { rootFields: operation.rootFields }),
            variables: entry.request.variables,
            variableTypes: operation.variableTypes,
            renderSelection: operation.renderSelection,
          });
        }

        const rendered = forgeHttp.renderAliasedGraphQl(slices, {
          operationKind: operation.kind,
          operationName: operation.operationName,
        });

        const envelopeResult = yield* Effect.result(
          executeEnvelope({
            operationName: operation.operationName,
            query: rendered.query,
            variables: rendered.variables,
          }),
        ).pipe(Effect.provide(firstContext));

        if (Result.isFailure(envelopeResult)) {
          const failExit = Exit.fail(envelopeResult.failure);
          for (const group of groups) {
            for (const entry of group) entry.completeUnsafe(failExit);
          }
          return;
        }

        const envelope = envelopeResult.success;
        const slots = forgeHttp.splitAliasedGraphQlResponse(envelope.data, envelope.errors, slices);
        for (let index = 0; index < slices.length; index++) {
          const slot = slots[index]!;
          let outcome: Exit.Exit<
            A,
            GitHubRequestPolicy.GitHubApiError | forgeHttp.ForgeHttpDecodeError
          >;
          if (slot.errors.length > 0) {
            outcome = Exit.fail(
              toResponseFailure(
                { ...target, credentialSource: envelope.credentialSource },
                { status: envelope.status, errors: slot.errors },
              ),
            );
          } else {
            const decoded = operation.decodeExit(
              operation.allowEmptyData === true && slot.data === null ? {} : slot.data,
            );
            outcome = Exit.isSuccess(decoded)
              ? Exit.succeed(decoded.value)
              : Exit.fail(
                  new forgeHttp.ForgeHttpDecodeError({
                    url,
                    method: "POST",
                    status: envelope.status,
                    reason: "GraphQL response failed schema validation.",
                    cause: decoded.cause,
                  }),
                );
          }
          for (const entry of groups[index]!) entry.completeUnsafe(outcome);
        }
      }),
    }).pipe(RequestResolver.batchN(DEFAULT_BATCH_SIZE));

  return { execute, aliased };
});

function toFailedPolicyOutcome(
  status: number,
  headers: forgeHttp.ForgeResponseHeaders,
  rateLimited: boolean,
  messages: ReadonlyArray<string>,
) {
  const responseHeaders = Headers.fromInput(headers);
  if (rateLimited) {
    return { _tag: "RateLimited", status, headers: responseHeaders } as const;
  }
  if (status === 401) {
    return { _tag: "Unauthorized", status: 401, headers: responseHeaders } as const;
  }
  if (status === 404) {
    return { _tag: "NotFound", status: 404, headers: responseHeaders } as const;
  }
  return { _tag: "Failed", status, headers: responseHeaders, messages } as const;
}

/** Provide target host and operation name to a GitHub GraphQL effect. */
export const call: {
  (
    target: GitHubGraphQlTarget["Service"],
  ): <A, E, R>(
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E, Exclude<R, GitHubGraphQlTarget>>;
  <A, E, R>(
    effect: Effect.Effect<A, E, R>,
    target: GitHubGraphQlTarget["Service"],
  ): Effect.Effect<A, E, Exclude<R, GitHubGraphQlTarget>>;
} = dual(2, <A, E, R>(effect: Effect.Effect<A, E, R>, target: GitHubGraphQlTarget["Service"]) =>
  Effect.provideService(effect, GitHubGraphQlTarget, target),
);
