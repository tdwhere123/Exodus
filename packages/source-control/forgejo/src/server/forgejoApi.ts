/**
 * Shared JSON/pagination/header adapter over `ForgejoCli.api` built on `forgeHttp`.
 */
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { decodeJsonResult } from "@exodus/shared/schemaJson";
import * as forgeHttp from "@exodus/source-control-core/server/forgeHttp";

import type * as ForgejoCli from "./ForgejoCli.ts";

export const FORGEJO_PAGE_SIZE = 50;

function hasForgejoNextLinkHeader(stderr: string): boolean {
  const links = forgeHttp.headerValue(forgeHttp.parseHttpHeaders(stderr), "link");
  return links !== undefined && forgeHttp.parseNextLink(links) !== null;
}

function hasForgejoNextPage(stderr: string, rowsLength: number): boolean {
  if (rowsLength <= 0) return false;
  const links = forgeHttp.headerValue(forgeHttp.parseHttpHeaders(stderr), "link");
  return links === undefined || forgeHttp.parseNextLink(links) !== null;
}

export function createForgejoApiClient<E>(options: {
  readonly call: (
    input: ForgejoCli.ForgejoApiInput,
    operation: string,
  ) => Effect.Effect<
    {
      readonly stdout: string;
      readonly stderr: string;
      readonly stdoutTruncated: boolean;
    },
    E
  >;
  readonly truncatedError: (operation: string) => E;
  readonly invalidError: (operation: string, cause: unknown) => E;
}) {
  const readLinked = <A>(
    input: ForgejoCli.ForgejoApiInput,
    schema: Schema.Codec<A, unknown, never, never>,
    operation = input.path,
  ): Effect.Effect<{ readonly value: A; readonly next: boolean }, E> =>
    options.call(input, operation).pipe(
      Effect.flatMap((result) => {
        if (result.stdoutTruncated) return Effect.fail(options.truncatedError(operation));
        const decoded = decodeJsonResult(schema)(result.stdout);
        if (Result.isFailure(decoded)) {
          return Effect.fail(options.invalidError(operation, decoded.failure));
        }
        return Effect.succeed({
          value: decoded.success,
          next: hasForgejoNextLinkHeader(result.stderr),
        });
      }),
    );

  const read = <A>(
    input: ForgejoCli.ForgejoApiInput,
    schema: Schema.Codec<A, unknown, never, never>,
    operation = input.path,
  ): Effect.Effect<A, E> =>
    readLinked(input, schema, operation).pipe(Effect.map(({ value }) => value));

  const readArray = <A>(
    input: ForgejoCli.ForgejoApiInput,
    schema: Schema.Codec<A, unknown, never, never>,
    operation = input.path,
  ): Effect.Effect<ReadonlyArray<A>, E> =>
    read(input, Schema.NullOr(Schema.Array(schema)), operation).pipe(
      Effect.map((rows) => rows ?? []),
    );

  const readPage = <A>(
    input: ForgejoCli.ForgejoApiInput,
    schema: Schema.Codec<A, unknown, never, never>,
    page: number,
    operation = input.path,
  ): Effect.Effect<{ readonly rows: ReadonlyArray<A>; readonly more: boolean }, E> =>
    options
      .call(
        {
          ...input,
          path: `${input.path}${input.path.includes("?") ? "&" : "?"}limit=${FORGEJO_PAGE_SIZE}&page=${page}`,
        },
        operation,
      )
      .pipe(
        Effect.flatMap((result) => {
          if (result.stdoutTruncated) return Effect.fail(options.truncatedError(operation));
          const decoded = decodeJsonResult(Schema.NullOr(Schema.Array(schema)))(result.stdout);
          if (Result.isFailure(decoded)) {
            return Effect.fail(options.invalidError(operation, decoded.failure));
          }
          const rows = decoded.success ?? [];
          return Effect.succeed({
            rows,
            more: hasForgejoNextPage(result.stderr, rows.length),
          });
        }),
      );

  const paginateAll = <A>(
    input: ForgejoCli.ForgejoApiInput,
    schema: Schema.Codec<A, unknown, never, never>,
    config: {
      readonly operation?: string | undefined;
      readonly limit?: number | undefined;
      readonly maxPages?: number | undefined;
    } = {},
  ): Effect.Effect<{ readonly items: ReadonlyArray<A>; readonly truncated: boolean }, E> => {
    const operation = config.operation ?? input.path;
    const limit = config.limit;
    const maxPages = config.maxPages ?? (limit !== undefined ? Math.max(10, Math.ceil(limit)) : 20);
    return forgeHttp
      .paginatePageNumber({
        maxPages,
        ...(limit === undefined
          ? {}
          : { until: (items: ReadonlyArray<A>) => items.length >= limit }),
        fetchPage: (page) => readPage(input, schema, page, operation),
        extract: ({ rows, more }, pageNumber) => ({
          items: rows,
          nextPage: more ? pageNumber + 1 : null,
        }),
      })
      .pipe(
        Effect.map((result) => ({
          items: result.items,
          truncated: result.truncated,
        })),
      );
  };

  return { readLinked, read, readArray, readPage, paginateAll };
}
