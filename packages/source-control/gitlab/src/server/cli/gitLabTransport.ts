/**
 * Shared `forgeHttp` adapter over `GitLabCli.execute` (`glab api`) for both GitLab issue and
 * merge-request services. Preserves exact `glab api` flags, stdin payloads, `--include` headers,
 * binary/truncation checks, and native `GitLabCliError` propagation.
 */
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { HttpClient, HttpClientError, HttpClientResponse } from "effect/http";
import * as forgeHttp from "@exodus/source-control-core/server/forgeHttp";

import type * as GitLabCli from "./GitLabCli.ts";

const GLAB_BASE_URL = "https://glab.local/";
const encodeBody = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

export interface GlabApiCallInput {
  readonly cwd: string;
  readonly host?: string | undefined;
  readonly path: string;
  readonly method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | undefined;
  readonly stdin?: string | undefined;
  readonly body?: unknown;
  readonly headers?: ReadonlyArray<string> | undefined;
  readonly includeHeaders?: boolean | undefined;
  readonly maxOutputBytes?: number | undefined;
  readonly timeoutMs?: number | undefined;
}

export interface GlabTransportOptions<E> {
  readonly execute: GitLabCli.GitLabCli["Service"]["execute"];
  readonly mapCliError: (operation: string, error: GitLabCli.GitLabCliError) => E;
  readonly mapDecodeError: (operation: string, cause: unknown, cwd: string) => E;
}

function requestBodyText(body: unknown): string | undefined {
  if (typeof body !== "object" || body === null || !("_tag" in body)) return undefined;
  if (body._tag === "Uint8Array" && "body" in body && body.body instanceof Uint8Array) {
    return new TextDecoder().decode(body.body);
  }
  return undefined;
}

function executeClient<E>(
  options: GlabTransportOptions<E>,
  input: GlabApiCallInput,
  operation: string,
) {
  let cliFailure: GitLabCli.GitLabCliError | undefined;
  let truncatedByCli = false;
  const stdin = input.stdin ?? (input.body === undefined ? undefined : encodeBody(input.body));
  const client = HttpClient.make((request) => {
    const endpoint = request.url.startsWith(GLAB_BASE_URL)
      ? request.url.slice(GLAB_BASE_URL.length)
      : request.url;
    const payload = stdin ?? requestBodyText(request.body);
    return options
      .execute({
        cwd: input.cwd,
        host: input.host,
        args: [
          "api",
          endpoint,
          ...(input.includeHeaders === true ? ["--include"] : []),
          ...(input.method === undefined ? [] : ["--method", input.method]),
          // glab --input keeps payloads out of argv/logs but omits GitLab's required Content-Type.
          ...(payload === undefined
            ? []
            : ["--input", "-", "--header", "Content-Type: application/json"]),
          ...(input.headers ?? []).flatMap((header) => ["--header", header]),
        ],
        ...(payload === undefined ? {} : { stdin: payload }),
        ...(input.maxOutputBytes === undefined ? {} : { maxOutputBytes: input.maxOutputBytes }),
        ...(input.timeoutMs === undefined ? {} : { timeoutMs: input.timeoutMs }),
      })
      .pipe(
        Effect.map((result) => {
          if (result.stdoutTruncated) truncatedByCli = true;
          if (input.includeHeaders === true) {
            const split = forgeHttp.splitHttpResponseHeaders(result.stdout);
            return HttpClientResponse.fromWeb(
              request,
              new Response(split.body, { status: 200, headers: split.headers }),
            );
          }
          return HttpClientResponse.fromWeb(request, new Response(result.stdout, { status: 200 }));
        }),
        Effect.catch((cliError) => {
          cliFailure = cliError;
          return Effect.fail(
            new HttpClientError.HttpClientError({
              reason: new HttpClientError.TransportError({
                request,
                cause: new Error(cliError.message),
              }),
            }),
          );
        }),
      );
  });

  const unwrapError = (error: forgeHttp.ForgeHttpError | forgeHttp.ForgeGraphQlError): E => {
    if (cliFailure !== undefined) return options.mapCliError(operation, cliFailure);
    const cause =
      error._tag === "ForgeHttpTransportError" || error._tag === "ForgeHttpDecodeError"
        ? (error.cause ?? error)
        : error;
    return options.mapDecodeError(operation, cause, input.cwd);
  };

  const wasTruncated = () => truncatedByCli;
  return { client, stdin, unwrapError, wasTruncated };
}

export function createGlabTransport<E>(options: GlabTransportOptions<E>) {
  const requestText = (
    input: GlabApiCallInput,
    operation: string,
  ): Effect.Effect<forgeHttp.ExecuteRestTextResult, E> => {
    const { client, stdin, unwrapError } = executeClient(options, input, operation);
    return forgeHttp
      .executeRestText({
        client,
        url: `${GLAB_BASE_URL}${input.path}`,
        method: input.method ?? "GET",
        ...(stdin === undefined ? {} : { rawBody: stdin, contentType: "application/json" }),
        allowTruncated: true,
        allowInvalidUtf8: true,
      })
      .pipe(Effect.mapError(unwrapError));
  };

  const readDecoded = <A>(
    input: GlabApiCallInput & {
      readonly operation: string;
      readonly decode: (
        raw: string,
        headers: forgeHttp.ForgeResponseHeaders,
      ) => Result.Result<A, unknown>;
      readonly allowTruncated?: boolean | undefined;
    },
  ): Effect.Effect<A, E> => {
    const { client, stdin, unwrapError, wasTruncated } = executeClient(
      options,
      input,
      input.operation,
    );
    return forgeHttp
      .executeRestText({
        client,
        url: `${GLAB_BASE_URL}${input.path}`,
        method: input.method ?? "GET",
        ...(stdin === undefined ? {} : { rawBody: stdin, contentType: "application/json" }),
        allowTruncated: true,
        allowInvalidUtf8: true,
      })
      .pipe(
        Effect.mapError(unwrapError),
        Effect.flatMap((res) => {
          if (wasTruncated() && input.allowTruncated !== true) {
            return Effect.fail(
              options.mapDecodeError(
                input.operation,
                new Error(`GitLab response in ${input.operation} was truncated.`),
                input.cwd,
              ),
            );
          }
          const decoded = input.decode(res.bodyText.trim(), res.headers);
          return Result.isSuccess(decoded)
            ? Effect.succeed(decoded.success)
            : Effect.fail(options.mapDecodeError(input.operation, decoded.failure, input.cwd));
        }),
      );
  };

  const graphql = <A>(input: {
    readonly cwd: string;
    readonly host?: string | undefined;
    readonly operation: string;
    readonly query: string;
    readonly variables: Record<string, unknown>;
    readonly decode: (raw: string) => Result.Result<A, unknown>;
    readonly allowTruncated?: boolean | undefined;
  }): Effect.Effect<A, E> =>
    readDecoded({
      cwd: input.cwd,
      host: input.host,
      operation: input.operation,
      path: "graphql",
      method: "POST",
      body: { query: input.query, variables: input.variables },
      ...(input.allowTruncated === undefined ? {} : { allowTruncated: input.allowTruncated }),
      decode: (raw) => input.decode(raw),
    });

  const write = (
    input: GlabApiCallInput & { readonly operation: string },
  ): Effect.Effect<void, E> => requestText(input, input.operation).pipe(Effect.asVoid);

  return { requestText, readDecoded, graphql, write };
}

export type GlabTransport<E> = ReturnType<typeof createGlabTransport<E>>;
