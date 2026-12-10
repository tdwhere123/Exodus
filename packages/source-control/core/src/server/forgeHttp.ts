/**
 * Shared Effect HttpClient transport primitives for Forge GraphQL and REST APIs.
 * Keeps bounded reads, rate-limit normalization, Schema decoding, cursor/Link
 * pagination, and aliased GraphQL batching consistent across providers.
 */
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import * as Headers from "effect/http/Headers";
import type * as UrlParams from "effect/http/UrlParams";
import { collectUint8StreamText } from "@exodus/shared/collectStreamText";

import { retryAtFromHeader } from "./SourceControlRateLimit.ts";
import {
  type ForgeHeaderInput,
  type ForgeResponseHeaders,
  GraphQlErrorEntry,
  headerValue,
} from "./forgeHttpPagination.ts";

export {
  type AliasedGraphQlSlice,
  type AliasedGraphQlSlotResult,
  type ForgeHeaderInput,
  type ForgeResponseHeaders,
  GraphQlErrorEntry,
  GraphQlErrorPathSegment,
  headerValue,
  paginateCursor,
  type PaginatedResult,
  paginateLinkHeader,
  parseNextLink,
  renderAliasedGraphQl,
  type RenderedAliasedGraphQl,
  splitAliasedGraphQlResponse,
} from "./forgeHttpPagination.ts";

const DEFAULT_MAX_RESPONSE_BYTES = 8 * 1024 * 1024;

export class ForgeHttpTransportError extends Schema.TaggedError<
  ForgeHttpTransportError,
  { readonly brand: unique symbol }
>()("ForgeHttpTransportError", {
  url: Schema.String,
  method: Schema.String,
  reason: Schema.String,
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return `${this.method} ${this.url} failed: ${this.reason}`;
  }
}

export class ForgeHttpStatusError extends Schema.TaggedError<
  ForgeHttpStatusError,
  { readonly brand: unique symbol }
>()("ForgeHttpStatusError", {
  url: Schema.String,
  method: Schema.String,
  status: Schema.Int,
  headers: Schema.Record(Schema.String, Schema.String),
  bodyText: Schema.String,
  truncated: Schema.Boolean,
  rateLimited: Schema.Boolean,
  retryAt: Schema.optionalKey(Schema.Finite),
}) {
  override get message(): string {
    return `${this.method} ${this.url} returned HTTP ${this.status}.`;
  }
}

export class ForgeHttpDecodeError extends Schema.TaggedError<
  ForgeHttpDecodeError,
  { readonly brand: unique symbol }
>()("ForgeHttpDecodeError", {
  url: Schema.String,
  method: Schema.String,
  status: Schema.Int,
  reason: Schema.String,
  cause: Schema.optionalKey(Schema.Defect()),
}) {
  override get message(): string {
    return `${this.method} ${this.url} returned an invalid response: ${this.reason}`;
  }
}

export class ForgeGraphQlError extends Schema.TaggedError<
  ForgeGraphQlError,
  { readonly brand: unique symbol }
>()("ForgeGraphQlError", {
  url: Schema.String,
  operationName: Schema.optionalKey(Schema.String),
  status: Schema.Int,
  headers: Schema.Record(Schema.String, Schema.String),
  errors: Schema.Array(GraphQlErrorEntry),
  rateLimited: Schema.Boolean,
  retryAt: Schema.optionalKey(Schema.Finite),
  data: Schema.optionalKey(Schema.Unknown),
}) {
  override get message(): string {
    const label = this.operationName ?? "GraphQL";
    const summary = describeGraphQlErrors(this.errors).join("; ");
    return summary.length > 0 ? `${label} failed: ${summary}` : `${label} failed.`;
  }
}

export type ForgeHttpError = ForgeHttpTransportError | ForgeHttpStatusError | ForgeHttpDecodeError;
export type ForgeGraphQlExecutionError = ForgeHttpError | ForgeGraphQlError;

const decodeJsonUnknown = Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown));
const decodeGraphQlRawEnvelope = Schema.decodeUnknownEffect(
  Schema.Struct({
    data: Schema.optionalKey(Schema.Unknown),
    errors: Schema.optionalKey(Schema.Array(Schema.Unknown)),
  }),
);
const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const schemaDecoderCache = new WeakMap<
  object,
  (input: unknown) => Effect.Effect<unknown, Schema.SchemaError>
>();
const cachedUnknownDecoder = <A, E>(schema: Schema.Codec<A, E, never, never>) => {
  let decode = schemaDecoderCache.get(schema);
  if (decode === undefined) {
    decode = Schema.decodeUnknownEffect(schema);
    schemaDecoderCache.set(schema, decode);
  }
  return decode as (input: unknown) => Effect.Effect<A, Schema.SchemaError>;
};

function normalizeHeaders(headers: ForgeHeaderInput | undefined): Record<string, string> {
  if (headers === undefined) return {};
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (typeof value === "string") out[key.toLowerCase()] = value;
  }
  return out;
}

function parsePositiveIntegerHeader(value: string | undefined): number | undefined {
  const trimmed = value?.trim() ?? "";
  if (!/^\d+$/u.test(trimmed)) return undefined;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
}

/** Resolves rate-limit retry epoch ms from `Retry-After` and provider reset headers. */
export function retryAtFromHeaders(input: {
  readonly headers: ForgeHeaderInput | undefined;
  readonly now: number;
  readonly resetEpochMsHeaders?: ReadonlyArray<string> | undefined;
  readonly resetEpochSecondsHeaders?: ReadonlyArray<string> | undefined;
}): number | undefined {
  const retryAfter = retryAtFromHeader(headerValue(input.headers, "retry-after"), input.now);
  if (retryAfter !== undefined) return retryAfter;
  for (const name of input.resetEpochMsHeaders ?? []) {
    const resetAt = parsePositiveIntegerHeader(headerValue(input.headers, name));
    if (resetAt !== undefined && resetAt > input.now) return resetAt;
  }
  for (const name of input.resetEpochSecondsHeaders ?? []) {
    const resetSeconds = parsePositiveIntegerHeader(headerValue(input.headers, name));
    if (resetSeconds !== undefined && resetSeconds * 1000 > input.now) return resetSeconds * 1000;
  }
  return undefined;
}

/** Detects primary and secondary rate limits across HTTP status, headers, body, and GraphQL errors. */
export function isRateLimitedResponse(input: {
  readonly status: number;
  readonly headers?: ForgeHeaderInput | undefined;
  readonly bodyText?: string | undefined;
  readonly graphqlErrors?: ReadonlyArray<GraphQlErrorEntry> | undefined;
}): boolean {
  if (input.status === 429) return true;
  if (
    input.graphqlErrors?.some(
      (entry) =>
        entry.type === "RATE_LIMITED" ||
        entry.extensions?.["code"] === "RATELIMITED" ||
        /rate limit (?:already )?exceeded/i.test(entry.message),
    )
  ) {
    return true;
  }
  if (input.status === 403) {
    if (headerValue(input.headers, "x-ratelimit-remaining") === "0") return true;
    if (input.bodyText !== undefined && /rate limit|abuse detection/i.test(input.bodyText))
      return true;
    if (input.graphqlErrors?.some((entry) => /rate limit|abuse detection/i.test(entry.message)))
      return true;
  }
  return (
    input.status === 400 && input.bodyText !== undefined && /\bRATELIMITED\b/i.test(input.bodyText)
  );
}

function normalizeGraphQlErrors(
  rawErrors: ReadonlyArray<unknown>,
): ReadonlyArray<GraphQlErrorEntry> {
  const normalized: GraphQlErrorEntry[] = [];
  for (const item of rawErrors) {
    if (!isPlainRecord(item)) continue;
    const path = Array.isArray(item["path"])
      ? item["path"].filter(
          (s): s is string | number =>
            typeof s === "string" || (typeof s === "number" && Number.isFinite(s)),
        )
      : undefined;
    const extensions = isPlainRecord(item["extensions"]) ? item["extensions"] : undefined;
    normalized.push({
      message: typeof item["message"] === "string" ? item["message"] : "GraphQL error",
      ...(typeof item["type"] === "string" ? { type: item["type"] } : {}),
      ...(path !== undefined ? { path } : {}),
      ...(extensions !== undefined ? { extensions } : {}),
    });
  }
  return normalized;
}

export function describeGraphQlErrors(
  errors: ReadonlyArray<GraphQlErrorEntry>,
): ReadonlyArray<string> {
  return errors.map(({ message, path }) =>
    path === undefined || path.length === 0 ? message : `${message} (at ${path.join(".")})`,
  );
}

interface BoundedHttpResult {
  readonly url: string;
  readonly method: string;
  readonly status: number;
  readonly headers: Record<string, string>;
  readonly bodyText: string;
  readonly truncated: boolean;
}

export interface ForgeRequestOptions {
  readonly url: string;
  readonly headers?: Headers.Input | undefined;
  readonly maxResponseBytes?: number | undefined;
  readonly disableTracing?: boolean | undefined;
  readonly fetchInit?: RequestInit | undefined;
  readonly client?: HttpClient.HttpClient | undefined;
  readonly resetEpochMsHeaders?: ReadonlyArray<string> | undefined;
  readonly resetEpochSecondsHeaders?: ReadonlyArray<string> | undefined;
}

const resolveRateLimit = Effect.fn("forgeHttp.resolveRateLimit")(function* (input: {
  readonly status: number;
  readonly headers: Record<string, string>;
  readonly bodyText?: string | undefined;
  readonly graphqlErrors?: ReadonlyArray<GraphQlErrorEntry> | undefined;
  readonly resetEpochMsHeaders?: ReadonlyArray<string> | undefined;
  readonly resetEpochSecondsHeaders?: ReadonlyArray<string> | undefined;
}) {
  const rateLimited = isRateLimitedResponse(input);
  if (!rateLimited) return { rateLimited: false, retryAt: undefined };
  const now = yield* Clock.currentTimeMillis;
  const retryAt = retryAtFromHeaders({
    headers: input.headers,
    now,
    resetEpochMsHeaders: input.resetEpochMsHeaders ?? [
      "x-ratelimit-requests-reset",
      "x-ratelimit-complexity-reset",
    ],
    resetEpochSecondsHeaders:
      input.resetEpochSecondsHeaders ??
      (headerValue(input.headers, "x-ratelimit-remaining") === "0" ? ["x-ratelimit-reset"] : []),
  });
  return { rateLimited: true, retryAt };
});

const failHttpStatusError = Effect.fn("forgeHttp.failHttpStatusError")(function* (
  raw: BoundedHttpResult,
  options: ForgeRequestOptions,
): Effect.fn.Return<never, ForgeHttpStatusError> {
  const rate = yield* resolveRateLimit({
    ...raw,
    resetEpochMsHeaders: options.resetEpochMsHeaders,
    resetEpochSecondsHeaders: options.resetEpochSecondsHeaders,
  });
  return yield* new ForgeHttpStatusError({
    ...raw,
    rateLimited: rate.rateLimited,
    ...(rate.retryAt === undefined ? {} : { retryAt: rate.retryAt }),
  });
});

const failGraphQlError = Effect.fn("forgeHttp.failGraphQlError")(function* (input: {
  readonly url: string;
  readonly operationName?: string | undefined;
  readonly status: number;
  readonly headers: Record<string, string>;
  readonly bodyText?: string | undefined;
  readonly errors: ReadonlyArray<GraphQlErrorEntry>;
  readonly data?: unknown;
  readonly resetEpochMsHeaders?: ReadonlyArray<string> | undefined;
  readonly resetEpochSecondsHeaders?: ReadonlyArray<string> | undefined;
}): Effect.fn.Return<never, ForgeGraphQlError> {
  const rate = yield* resolveRateLimit({
    status: input.status,
    headers: input.headers,
    bodyText: input.bodyText,
    graphqlErrors: input.errors,
    resetEpochMsHeaders: input.resetEpochMsHeaders,
    resetEpochSecondsHeaders: input.resetEpochSecondsHeaders,
  });
  return yield* new ForgeGraphQlError({
    url: input.url,
    ...(input.operationName === undefined ? {} : { operationName: input.operationName }),
    status: input.status,
    headers: input.headers,
    errors: [...input.errors],
    rateLimited: rate.rateLimited,
    ...(rate.retryAt === undefined ? {} : { retryAt: rate.retryAt }),
    ...(input.data === undefined ? {} : { data: input.data }),
  });
});

const decodeError = (
  url: string,
  method: string,
  status: number,
  reason: string,
  cause?: unknown,
) =>
  new ForgeHttpDecodeError({
    url,
    method,
    status,
    reason,
    ...(cause === undefined ? {} : { cause }),
  });

const sendWithClient = Effect.fn("forgeHttp.sendBoundedRequest")(function* (
  client: HttpClient.HttpClient,
  input: ForgeRequestOptions & {
    readonly method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
    readonly defaultAccept: string;
    readonly urlParams?: UrlParams.Input | undefined;
    readonly body?: unknown;
  },
): Effect.fn.Return<BoundedHttpResult, ForgeHttpTransportError> {
  const maxBytes = input.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
  let request = HttpClientRequest.make(input.method)(input.url).pipe(
    HttpClientRequest.setHeaders(
      Headers.set(Headers.fromInput(input.headers), "accept", input.defaultAccept),
    ),
  );
  if (input.urlParams !== undefined)
    request = HttpClientRequest.appendUrlParams(request, input.urlParams);
  if (input.body !== undefined) request = HttpClientRequest.bodyJsonUnsafe(request, input.body);

  let execution = client.execute(request);
  if (input.disableTracing === true) {
    execution = execution.pipe(Effect.provideService(HttpClient.TracerDisabledWhen, () => true));
  }
  if (input.fetchInit !== undefined) {
    execution = execution.pipe(Effect.provideService(FetchHttpClient.RequestInit, input.fetchInit));
  }

  return yield* execution.pipe(
    Effect.flatMap((response) =>
      collectUint8StreamText({ stream: response.stream, maxBytes }).pipe(
        Effect.catchIf(
          (error) => error.reason._tag === "EmptyBodyError",
          () => Effect.succeed({ text: "", bytes: 0, truncated: false, invalidUtf8: false }),
        ),
        Effect.map((collected): BoundedHttpResult => ({
          url: input.url,
          method: input.method,
          status: response.status,
          headers: normalizeHeaders(response.headers),
          bodyText: collected.text,
          truncated: collected.truncated,
        })),
      ),
    ),
    Effect.mapError(
      (cause) =>
        new ForgeHttpTransportError({
          url: input.url,
          method: input.method,
          reason: cause.message,
          cause,
        }),
    ),
  );
});

const decodeJsonWith = <A, E>(
  schema: Schema.Codec<A, E, never, never>,
  bodyText: string,
  ctx: { readonly url: string; readonly method: string; readonly status: number },
): Effect.Effect<A, ForgeHttpDecodeError> =>
  decodeJsonUnknown(bodyText).pipe(
    Effect.mapError((cause) =>
      decodeError(ctx.url, ctx.method, ctx.status, "Response body is not valid JSON.", cause),
    ),
    Effect.flatMap((parsed) =>
      cachedUnknownDecoder(schema)(parsed).pipe(
        Effect.mapError((cause) =>
          decodeError(ctx.url, ctx.method, ctx.status, cause.message, cause),
        ),
      ),
    ),
  );

export interface ExecuteRestOptions<A, E = unknown> extends ForgeRequestOptions {
  readonly method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | undefined;
  readonly query?: UrlParams.Input | undefined;
  readonly body?: unknown;
  readonly accept?: string | undefined;
  readonly acceptStatuses?: ReadonlyArray<number> | undefined;
  readonly schema: Schema.Codec<A, E, never, never>;
}

export interface ExecuteRestResult<A> {
  readonly data: A;
  readonly status: number;
  readonly headers: ForgeResponseHeaders;
}

const runRestWithClient = Effect.fn("forgeHttp.executeRestJsonResponse")(function* <A, E>(
  client: HttpClient.HttpClient,
  options: ExecuteRestOptions<A, E>,
): Effect.fn.Return<ExecuteRestResult<A>, ForgeHttpError> {
  const method = options.method ?? "GET";
  const raw = yield* sendWithClient(client, {
    url: options.url,
    headers: options.headers,
    maxResponseBytes: options.maxResponseBytes,
    disableTracing: options.disableTracing,
    fetchInit: options.fetchInit,
    urlParams: options.query,
    body: options.body,
    method,
    defaultAccept: options.accept ?? "application/json",
  });

  const accepted =
    (raw.status >= 200 && raw.status < 300) ||
    (options.acceptStatuses?.includes(raw.status) ?? false);
  if (!accepted) return yield* failHttpStatusError(raw, options);
  if (raw.truncated) {
    return yield* decodeError(
      raw.url,
      raw.method,
      raw.status,
      `Response exceeded max byte limit (${options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES}).`,
    );
  }
  return {
    data: yield* decodeJsonWith(options.schema, raw.bodyText, raw),
    status: raw.status,
    headers: raw.headers,
  };
});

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
    method: "POST",
    defaultAccept: "application/json",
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
