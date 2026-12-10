/**
 * Low-level HTTP transport, bounded body reads, redirect policy, error normalization, and
 * rate-limit classification backing `forgeHttp.ts`.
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
  cachedUnknownDecoder,
  type ForgeHeaderInput,
  GraphQlErrorEntry,
  headerValue,
} from "./forgeHttpPagination.ts";

export const DEFAULT_MAX_RESPONSE_BYTES = 8 * 1024 * 1024;

export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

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

export class ForgeHttpRedirectError extends Schema.TaggedError<
  ForgeHttpRedirectError,
  { readonly brand: unique symbol }
>()("ForgeHttpRedirectError", {
  url: Schema.String,
  location: Schema.String,
  status: Schema.Int,
  reason: Schema.String,
}) {
  override get message(): string {
    return `${this.url} redirected (${this.status}) to ${this.location}: ${this.reason}`;
  }
}

export type ForgeHttpError = ForgeHttpTransportError | ForgeHttpStatusError | ForgeHttpDecodeError;
export type ForgeGraphQlExecutionError = ForgeHttpError | ForgeGraphQlError;

export interface ForgeRedirectContext {
  readonly status: number;
  readonly location: string;
  readonly currentUrl: string;
  readonly redirectCount: number;
}

export interface ForgeRequestOptions {
  readonly url: string;
  readonly headers?: Headers.Input | undefined;
  readonly accept?: string | null | undefined;
  readonly maxResponseBytes?: number | undefined;
  readonly disableTracing?: boolean | undefined;
  readonly fetchInit?: RequestInit | undefined;
  readonly client?: HttpClient.HttpClient | undefined;
  readonly maxRedirects?: number | undefined;
  readonly resolveRedirect?:
    | ((context: ForgeRedirectContext) => string | "stop" | "reject")
    | undefined;
  readonly resetEpochMsHeaders?: ReadonlyArray<string> | undefined;
  readonly resetEpochSecondsHeaders?: ReadonlyArray<string> | undefined;
}

export interface BoundedHttpResult {
  readonly url: string;
  readonly method: string;
  readonly status: number;
  readonly headers: Record<string, string>;
  readonly bodyText: string;
  readonly truncated: boolean;
  readonly invalidUtf8: boolean;
}

export const decodeJsonUnknown = Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown));
export const decodeGraphQlRawEnvelope = Schema.decodeUnknownEffect(
  Schema.Struct({
    data: Schema.optionalKey(Schema.Unknown),
    errors: Schema.optionalKey(Schema.Array(Schema.Unknown)),
  }),
);
const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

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

export function normalizeGraphQlErrors(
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

export const failHttpStatusError = Effect.fn("forgeHttp.failHttpStatusError")(function* (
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

export const failGraphQlError = Effect.fn("forgeHttp.failGraphQlError")(function* (input: {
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

export const decodeError = (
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

export const decodeJsonWith = <A, E>(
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

export interface InternalSendInput extends ForgeRequestOptions {
  readonly method: HttpMethod;
  readonly defaultAccept: string | null;
  readonly urlParams?: UrlParams.Input | undefined;
  readonly body?: unknown;
  readonly rawBody?: string | undefined;
  readonly contentType?: string | undefined;
}

function buildHttpRequest(
  targetUrl: string,
  input: InternalSendInput,
  includeUrlParams: boolean,
): HttpClientRequest.HttpClientRequest {
  const baseHeaders = Headers.fromInput(input.headers);
  const headers =
    input.defaultAccept === null
      ? baseHeaders
      : Headers.set(baseHeaders, "accept", input.defaultAccept);
  let request = HttpClientRequest.make(input.method)(targetUrl).pipe(
    HttpClientRequest.setHeaders(headers),
  );
  if (includeUrlParams && input.urlParams !== undefined) {
    request = HttpClientRequest.appendUrlParams(request, input.urlParams);
  }
  if (input.rawBody !== undefined) {
    request = HttpClientRequest.bodyText(
      request,
      input.rawBody,
      input.contentType ?? "application/json",
    );
  } else if (input.body !== undefined) {
    request = HttpClientRequest.bodyJsonUnsafe(request, input.body);
  }
  return request;
}

function resolveNextRedirectUrl(
  context: ForgeRedirectContext,
  input: InternalSendInput,
): Effect.Effect<string | "stop", ForgeHttpRedirectError> {
  if (input.resolveRedirect !== undefined) {
    const decision = input.resolveRedirect(context);
    if (decision === "reject") {
      return Effect.fail(
        new ForgeHttpRedirectError({
          url: context.currentUrl,
          location: context.location,
          status: context.status,
          reason: "Redirect rejected by policy.",
        }),
      );
    }
    return Effect.succeed(decision);
  }
  try {
    return Effect.succeed(new URL(context.location, context.currentUrl).toString());
  } catch {
    return Effect.fail(
      new ForgeHttpRedirectError({
        url: context.currentUrl,
        location: context.location,
        status: context.status,
        reason: "Invalid redirect Location header.",
      }),
    );
  }
}

function executeRequestWithOptions(
  client: HttpClient.HttpClient,
  request: HttpClientRequest.HttpClientRequest,
  input: ForgeRequestOptions,
) {
  let execution = client.execute(request);
  if (input.disableTracing === true) {
    execution = execution.pipe(Effect.provideService(HttpClient.TracerDisabledWhen, () => true));
  }
  if (input.fetchInit !== undefined) {
    execution = execution.pipe(Effect.provideService(FetchHttpClient.RequestInit, input.fetchInit));
  }
  return execution;
}

export const sendWithClient = Effect.fn("forgeHttp.sendBoundedRequest")(function* (
  client: HttpClient.HttpClient,
  input: InternalSendInput,
): Effect.fn.Return<BoundedHttpResult, ForgeHttpTransportError> {
  const maxBytes = input.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
  const maxRedirects = Math.max(0, input.maxRedirects ?? 0);

  return yield* Effect.gen(function* () {
    let currentUrl = input.url;
    let response = yield* executeRequestWithOptions(
      client,
      buildHttpRequest(currentUrl, input, true),
      input,
    );
    for (let redirects = 0; redirects < maxRedirects; redirects++) {
      if (response.status < 300 || response.status >= 400) break;
      const location = response.headers.location;
      if (typeof location !== "string" || location.length === 0) break;
      const nextUrl = yield* resolveNextRedirectUrl(
        { status: response.status, location, currentUrl, redirectCount: redirects },
        input,
      );
      if (nextUrl === "stop") break;
      currentUrl = nextUrl;
      response = yield* executeRequestWithOptions(
        client,
        buildHttpRequest(currentUrl, input, false),
        input,
      );
    }
    const collected =
      response.status === 204 || response.status === 205
        ? { text: "", truncated: false, invalidUtf8: false }
        : yield* collectUint8StreamText({ stream: response.stream, maxBytes }).pipe(
            Effect.catchIf(
              (error) => error.reason._tag === "EmptyBodyError",
              () => Effect.succeed({ text: "", bytes: 0, truncated: false, invalidUtf8: false }),
            ),
          );
    return {
      url: currentUrl,
      method: input.method,
      status: response.status,
      headers: normalizeHeaders(response.headers),
      bodyText: collected.text,
      truncated: collected.truncated,
      invalidUtf8: collected.invalidUtf8,
    } satisfies BoundedHttpResult;
  }).pipe(
    Effect.mapError(
      (cause) =>
        new ForgeHttpTransportError({
          url: input.url,
          method: input.method,
          reason: cause instanceof Error ? cause.message : String(cause),
          cause,
        }),
    ),
  );
});
