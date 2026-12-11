/**
 * Shared Effect HttpClient transport primitives for Forge GraphQL and REST APIs.
 * Keeps bounded reads, rate-limit normalization, Schema decoding, cursor/page/Link
 * pagination, tolerant item collection, and aliased GraphQL batching consistent across providers.
 */
import * as Effect from "effect/Effect";
import type * as Schema from "effect/Schema";
import { HttpClient } from "effect/http";
import type * as UrlParams from "effect/http/UrlParams";

import {
  cachedUnknownDecoder,
  type ForgeResponseHeaders,
  type GraphQlErrorEntry,
} from "./forgeHttpPagination.ts";
import {
  type BoundedHttpResult,
  decodeError,
  decodeGraphQlRawEnvelope,
  decodeJsonUnknown,
  decodeJsonWith,
  DEFAULT_MAX_RESPONSE_BYTES,
  failGraphQlError,
  failHttpStatusError,
  type ForgeGraphQlExecutionError,
  type ForgeHttpError,
  type ForgeRequestOptions,
  type HttpMethod,
  normalizeGraphQlErrors,
  sendWithClient,
} from "./forgeHttpTransport.ts";

export {
  type AliasedGraphQlSlice,
  type AliasedGraphQlSlotResult,
  cachedUnknownExitDecoder,
  collectValidItems,
  collectValidItemsWithIndexes,
  decodeTolerantEnvelope,
  decodeTolerantList,
  type ForgeHeaderInput,
  type ForgeResponseHeaders,
  GraphQlErrorEntry,
  GraphQlErrorPathSegment,
  headerValue,
  paginateCursor,
  type PaginatedResult,
  paginateLinkHeader,
  paginatePageNumber,
  parseHttpHeaders,
  parseNextLink,
  parseNextPageHeader,
  renderAliasedGraphQl,
  type RenderedAliasedGraphQl,
  splitAliasedGraphQlResponse,
  splitHttpResponseHeaders,
} from "./forgeHttpPagination.ts";
export {
  describeGraphQlErrors,
  ForgeGraphQlError,
  type ForgeGraphQlExecutionError,
  ForgeHttpDecodeError,
  type ForgeHttpError,
  ForgeHttpRedirectError,
  ForgeHttpStatusError,
  ForgeHttpTransportError,
  type ForgeRedirectContext,
  type ForgeRequestOptions,
  isRateLimitedResponse,
  retryAtFromHeaders,
} from "./forgeHttpTransport.ts";

export interface ExecuteRestTextOptions extends ForgeRequestOptions {
  readonly method?: HttpMethod | undefined;
  readonly query?: UrlParams.Input | undefined;
  readonly body?: unknown;
  readonly rawBody?: string | undefined;
  readonly contentType?: string | undefined;
  readonly acceptStatuses?: ReadonlyArray<number> | undefined;
  readonly allowTruncated?: boolean | undefined;
  readonly allowInvalidUtf8?: boolean | undefined;
}

export interface ExecuteRestTextResult {
  readonly bodyText: string;
  readonly status: number;
  readonly headers: ForgeResponseHeaders;
  readonly truncated: boolean;
  readonly invalidUtf8: boolean;
}

export interface ExecuteRestOptions<A, E = unknown> extends ForgeRequestOptions {
  readonly method?: HttpMethod | undefined;
  readonly query?: UrlParams.Input | undefined;
  readonly body?: unknown;
  readonly rawBody?: string | undefined;
  readonly contentType?: string | undefined;
  readonly acceptStatuses?: ReadonlyArray<number> | undefined;
  readonly schema: Schema.Codec<A, E, never, never>;
}

export interface ExecuteRestResult<A> {
  readonly data: A;
  readonly status: number;
  readonly headers: ForgeResponseHeaders;
}

const runRestRawWithClient = Effect.fn("forgeHttp.runRestRaw")(function* (
  client: HttpClient.HttpClient,
  options: ExecuteRestTextOptions & { readonly defaultAccept: string | null },
): Effect.fn.Return<BoundedHttpResult, ForgeHttpError> {
  const raw = yield* sendWithClient(client, {
    url: options.url,
    headers: options.headers,
    accept: options.accept,
    maxResponseBytes: options.maxResponseBytes,
    disableTracing: options.disableTracing,
    fetchInit: options.fetchInit,
    maxRedirects: options.maxRedirects,
    resolveRedirect: options.resolveRedirect,
    urlParams: options.query,
    body: options.body,
    rawBody: options.rawBody,
    contentType: options.contentType,
    method: options.method ?? "GET",
    defaultAccept: options.accept === undefined ? options.defaultAccept : options.accept,
  });

  const accepted =
    (raw.status >= 200 && raw.status < 300) ||
    (options.acceptStatuses?.includes(raw.status) ?? false);
  if (!accepted) return yield* failHttpStatusError(raw, options);
  if (raw.truncated && options.allowTruncated !== true) {
    return yield* decodeError(
      raw.url,
      raw.method,
      raw.status,
      `Response exceeded max byte limit (${options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES}).`,
    );
  }
  if (raw.invalidUtf8 && options.allowInvalidUtf8 !== true) {
    return yield* decodeError(raw.url, raw.method, raw.status, "Response body is not valid UTF-8.");
  }
  return raw;
});

const runRestWithClient = Effect.fn("forgeHttp.executeRestJsonResponse")(function* <A, E>(
  client: HttpClient.HttpClient,
  options: ExecuteRestOptions<A, E>,
): Effect.fn.Return<ExecuteRestResult<A>, ForgeHttpError> {
  const raw = yield* runRestRawWithClient(client, {
    ...options,
    defaultAccept: "application/json",
    allowTruncated: false,
    allowInvalidUtf8: true,
  });
  return {
    data: yield* decodeJsonWith(options.schema, raw.bodyText, raw),
    status: raw.status,
    headers: raw.headers,
  };
});

export function executeRestText(
  options: ExecuteRestTextOptions & { readonly client: HttpClient.HttpClient },
): Effect.Effect<ExecuteRestTextResult, ForgeHttpError>;
export function executeRestText(
  options: ExecuteRestTextOptions,
): Effect.Effect<ExecuteRestTextResult, ForgeHttpError, HttpClient.HttpClient>;
export function executeRestText(
  options: ExecuteRestTextOptions,
): Effect.Effect<ExecuteRestTextResult, ForgeHttpError, HttpClient.HttpClient> {
  const run = (client: HttpClient.HttpClient) =>
    runRestRawWithClient(client, {
      ...options,
      defaultAccept: options.accept ?? null,
    }).pipe(
      Effect.map((raw): ExecuteRestTextResult => ({
        bodyText: raw.bodyText,
        status: raw.status,
        headers: raw.headers,
        truncated: raw.truncated,
        invalidUtf8: raw.invalidUtf8,
      })),
    );
  return options.client !== undefined
    ? run(options.client)
    : Effect.flatMap(HttpClient.HttpClient, run);
}

export function executeRestJsonResponse<A, E>(
  options: ExecuteRestOptions<A, E> & { readonly client: HttpClient.HttpClient },
): Effect.Effect<ExecuteRestResult<A>, ForgeHttpError>;
export function executeRestJsonResponse<A, E>(
  options: ExecuteRestOptions<A, E>,
): Effect.Effect<ExecuteRestResult<A>, ForgeHttpError, HttpClient.HttpClient>;
export function executeRestJsonResponse<A, E>(
  options: ExecuteRestOptions<A, E>,
): Effect.Effect<ExecuteRestResult<A>, ForgeHttpError, HttpClient.HttpClient> {
  return options.client !== undefined
    ? runRestWithClient(options.client, options)
    : Effect.flatMap(HttpClient.HttpClient, (client) => runRestWithClient(client, options));
}

export function executeRestJson<A, E>(
  options: ExecuteRestOptions<A, E> & { readonly client: HttpClient.HttpClient },
): Effect.Effect<A, ForgeHttpError>;
export function executeRestJson<A, E>(
  options: ExecuteRestOptions<A, E>,
): Effect.Effect<A, ForgeHttpError, HttpClient.HttpClient>;
export function executeRestJson<A, E>(
  options: ExecuteRestOptions<A, E>,
): Effect.Effect<A, ForgeHttpError, HttpClient.HttpClient> {
  return Effect.map(executeRestJsonResponse(options), (result) => result.data);
}

export interface ExecuteGraphQlEnvelopeOptions extends ForgeRequestOptions {
  readonly query: string;
  readonly variables?: Readonly<Record<string, unknown>> | undefined;
  readonly operationName?: string | undefined;
}

export interface GraphQlEnvelopeResult {
  readonly data: unknown;
  readonly errors: ReadonlyArray<GraphQlErrorEntry>;
  readonly status: number;
  readonly headers: ForgeResponseHeaders;
}

const runGraphQlEnvelopeWithClient = Effect.fn("forgeHttp.executeGraphQlEnvelope")(function* (
  client: HttpClient.HttpClient,
  options: ExecuteGraphQlEnvelopeOptions,
): Effect.fn.Return<GraphQlEnvelopeResult, ForgeGraphQlExecutionError> {
  const raw = yield* sendWithClient(client, {
    url: options.url,
    headers: options.headers,
    maxResponseBytes: options.maxResponseBytes,
    disableTracing: options.disableTracing,
    fetchInit: options.fetchInit,
    maxRedirects: options.maxRedirects,
    resolveRedirect: options.resolveRedirect,
    method: "POST",
    defaultAccept: options.accept === undefined ? "application/json" : options.accept,
    body: {
      query: options.query,
      ...(options.variables === undefined ? {} : { variables: options.variables }),
      ...(options.operationName === undefined ? {} : { operationName: options.operationName }),
    },
  });

  if (raw.truncated) {
    return yield* decodeError(
      raw.url,
      raw.method,
      raw.status,
      `Response exceeded max byte limit (${options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES}).`,
    );
  }

  const parsedJson = yield* decodeJsonUnknown(raw.bodyText).pipe(Effect.option);
  const envelopeOpt =
    parsedJson._tag === "Some"
      ? yield* decodeGraphQlRawEnvelope(parsedJson.value).pipe(Effect.option)
      : parsedJson;
  const graphqlErrors =
    envelopeOpt._tag === "Some" && envelopeOpt.value.errors !== undefined
      ? normalizeGraphQlErrors(envelopeOpt.value.errors)
      : [];

  if (raw.status < 200 || raw.status >= 300) {
    if (graphqlErrors.length > 0) {
      return yield* failGraphQlError({
        url: raw.url,
        operationName: options.operationName,
        status: raw.status,
        headers: raw.headers,
        bodyText: raw.bodyText,
        errors: graphqlErrors,
        resetEpochMsHeaders: options.resetEpochMsHeaders,
        resetEpochSecondsHeaders: options.resetEpochSecondsHeaders,
        ...(envelopeOpt._tag === "Some" && envelopeOpt.value.data !== undefined
          ? { data: envelopeOpt.value.data }
          : {}),
      });
    }
    return yield* failHttpStatusError(raw, options);
  }

  if (parsedJson._tag === "None" || envelopeOpt._tag === "None") {
    return yield* decodeError(
      raw.url,
      raw.method,
      raw.status,
      "GraphQL response is not a valid JSON envelope.",
    );
  }
  return {
    data: envelopeOpt.value.data,
    errors: graphqlErrors,
    status: raw.status,
    headers: raw.headers,
  };
});

export function executeGraphQlEnvelope(
  options: ExecuteGraphQlEnvelopeOptions & { readonly client: HttpClient.HttpClient },
): Effect.Effect<GraphQlEnvelopeResult, ForgeGraphQlExecutionError>;
export function executeGraphQlEnvelope(
  options: ExecuteGraphQlEnvelopeOptions,
): Effect.Effect<GraphQlEnvelopeResult, ForgeGraphQlExecutionError, HttpClient.HttpClient>;
export function executeGraphQlEnvelope(
  options: ExecuteGraphQlEnvelopeOptions,
): Effect.Effect<GraphQlEnvelopeResult, ForgeGraphQlExecutionError, HttpClient.HttpClient> {
  return options.client !== undefined
    ? runGraphQlEnvelopeWithClient(options.client, options)
    : Effect.flatMap(HttpClient.HttpClient, (client) =>
        runGraphQlEnvelopeWithClient(client, options),
      );
}

export interface ExecuteGraphQlOptions<A, E = unknown> extends ExecuteGraphQlEnvelopeOptions {
  readonly schema: Schema.Codec<A, E, never, never>;
  readonly tolerateErrors?:
    | boolean
    | ((
        errors: ReadonlyArray<GraphQlErrorEntry>,
        context: {
          readonly status: number;
          readonly headers: ForgeResponseHeaders;
          readonly data: unknown;
        },
      ) => boolean)
    | undefined;
}

export interface ExecuteGraphQlResult<A> {
  readonly data: A;
  readonly errors: ReadonlyArray<GraphQlErrorEntry>;
  readonly status: number;
  readonly headers: ForgeResponseHeaders;
}

const runGraphQlResponseWithClient = Effect.fn("forgeHttp.executeGraphQlResponse")(function* <A, E>(
  client: HttpClient.HttpClient,
  options: ExecuteGraphQlOptions<A, E>,
): Effect.fn.Return<ExecuteGraphQlResult<A>, ForgeGraphQlExecutionError> {
  const envelope = yield* runGraphQlEnvelopeWithClient(client, options);
  if (envelope.errors.length > 0) {
    const tolerated =
      typeof options.tolerateErrors === "function"
        ? options.tolerateErrors(envelope.errors, {
            status: envelope.status,
            headers: envelope.headers,
            data: envelope.data,
          })
        : options.tolerateErrors === true;
    if (!tolerated || envelope.data === undefined || envelope.data === null) {
      return yield* failGraphQlError({
        url: options.url,
        operationName: options.operationName,
        status: envelope.status,
        headers: envelope.headers,
        errors: envelope.errors,
        data: envelope.data,
        resetEpochMsHeaders: options.resetEpochMsHeaders,
        resetEpochSecondsHeaders: options.resetEpochSecondsHeaders,
      });
    }
  }
  if (envelope.data === undefined || envelope.data === null) {
    return yield* decodeError(
      options.url,
      "POST",
      envelope.status,
      "GraphQL response omitted `data`.",
    );
  }
  const data = yield* cachedUnknownDecoder(options.schema)(envelope.data).pipe(
    Effect.mapError((cause) =>
      decodeError(options.url, "POST", envelope.status, cause.message, cause),
    ),
  );
  return { data, errors: envelope.errors, status: envelope.status, headers: envelope.headers };
});

export function executeGraphQlResponse<A, E>(
  options: ExecuteGraphQlOptions<A, E> & { readonly client: HttpClient.HttpClient },
): Effect.Effect<ExecuteGraphQlResult<A>, ForgeGraphQlExecutionError>;
export function executeGraphQlResponse<A, E>(
  options: ExecuteGraphQlOptions<A, E>,
): Effect.Effect<ExecuteGraphQlResult<A>, ForgeGraphQlExecutionError, HttpClient.HttpClient>;
export function executeGraphQlResponse<A, E>(
  options: ExecuteGraphQlOptions<A, E>,
): Effect.Effect<ExecuteGraphQlResult<A>, ForgeGraphQlExecutionError, HttpClient.HttpClient> {
  return options.client !== undefined
    ? runGraphQlResponseWithClient(options.client, options)
    : Effect.flatMap(HttpClient.HttpClient, (client) =>
        runGraphQlResponseWithClient(client, options),
      );
}

export function executeGraphQl<A, E>(
  options: ExecuteGraphQlOptions<A, E> & { readonly client: HttpClient.HttpClient },
): Effect.Effect<A, ForgeGraphQlExecutionError>;
export function executeGraphQl<A, E>(
  options: ExecuteGraphQlOptions<A, E>,
): Effect.Effect<A, ForgeGraphQlExecutionError, HttpClient.HttpClient>;
export function executeGraphQl<A, E>(
  options: ExecuteGraphQlOptions<A, E>,
): Effect.Effect<A, ForgeGraphQlExecutionError, HttpClient.HttpClient> {
  return Effect.map(executeGraphQlResponse(options), (result) => result.data);
}
