/**
 * Shared pagination, RFC 8288 Link-header, header lookup, and aliased GraphQL batching
 * helpers backing `forgeHttp.ts`.
 */
import * as Effect from "effect/Effect";
import type * as Headers from "effect/http/Headers";
import * as Schema from "effect/Schema";

const DEFAULT_MAX_PAGES = 20;

export const GraphQlErrorPathSegment = Schema.Union([Schema.String, Schema.Number]);
export const GraphQlErrorEntry = Schema.Struct({
  message: Schema.String,
  type: Schema.optionalKey(Schema.String),
  path: Schema.optionalKey(Schema.Array(GraphQlErrorPathSegment)),
  extensions: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
});
export type GraphQlErrorEntry = typeof GraphQlErrorEntry.Type;

export type ForgeResponseHeaders = Readonly<Record<string, string>>;
export type ForgeHeaderInput = Headers.Headers | Readonly<Record<string, string | undefined>>;

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function headerValue(
  headers: ForgeHeaderInput | undefined,
  name: string,
): string | undefined {
  if (headers === undefined) return undefined;
  const lower = name.toLowerCase();
  const direct = headers[lower] ?? headers[name];
  if (direct !== undefined) return direct;
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lower && value !== undefined) return value;
  }
  return undefined;
}

/** Extracts `rel="next"` URL from an RFC 8288 `Link` header, ignoring unrelated relations. */
export function parseNextLink(linkHeader: string | undefined): string | null {
  if (!linkHeader || linkHeader.trim() === "") return null;
  for (let i = 0; i < linkHeader.length;) {
    const start = linkHeader.indexOf("<", i);
    if (start < 0) return null;
    const end = linkHeader.indexOf(">", start + 1);
    if (end < 0) return null;
    const targetUrl = linkHeader.slice(start + 1, end).trim();
    i = end + 1;
    let inQuotes = false;
    let escaped = false;
    const paramStart = i;
    for (; i < linkHeader.length; i++) {
      const ch = linkHeader[i]!;
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inQuotes = !inQuotes;
      else if (ch === "," && !inQuotes) break;
    }
    const hasNext = linkHeader
      .slice(paramStart, i)
      .split(";")
      .some((part) => {
        const match = /^rel\s*=\s*(?:"([^"]*)"|([^\s;]+))/iu.exec(part.trim());
        return (match?.[1] ?? match?.[2] ?? "")
          .trim()
          .split(/\s+/u)
          .some((t) => t.toLowerCase() === "next");
      });
    if (hasNext) return targetUrl.length > 0 ? targetUrl : null;
  }
  return null;
}

export interface PaginatedResult<Item> {
  readonly items: ReadonlyArray<Item>;
  readonly truncated: boolean;
  readonly pagesFetched: number;
}

const paginateLoop = Effect.fn("forgeHttp.paginateLoop")(function* <Item, E, R>(input: {
  readonly maxPages?: number | undefined;
  readonly initialKey: string | null;
  readonly stopWhenNull: boolean;
  readonly step: (
    key: string | null,
  ) => Effect.Effect<
    { readonly items: ReadonlyArray<Item>; readonly nextKey: string | null },
    E,
    R
  >;
}): Effect.fn.Return<PaginatedResult<Item>, E, R> {
  const maxPages = Math.max(1, input.maxPages ?? DEFAULT_MAX_PAGES);
  const items: Item[] = [];
  const seen = new Set<string>();
  let key = input.initialKey;
  let pagesFetched = 0;
  while ((!input.stopWhenNull || key !== null) && pagesFetched < maxPages) {
    if (key !== null) seen.add(key);
    const { items: pageItems, nextKey } = yield* input.step(key);
    pagesFetched++;
    items.push(...pageItems);
    const next = nextKey !== null && nextKey.length > 0 ? nextKey : null;
    if (next === null) return { items, truncated: false, pagesFetched };
    if (seen.has(next)) return { items, truncated: true, pagesFetched };
    key = next;
  }
  return { items, truncated: !input.stopWhenNull || key !== null, pagesFetched };
});

/** Collects cursor-paginated pages up to `maxPages`, halting with `truncated: true` on cycles or overflow. */
export function paginateCursor<Page, Item, E, R>(options: {
  readonly fetchPage: (cursor: string | null) => Effect.Effect<Page, E, R>;
  readonly extract: (page: Page) => {
    readonly items: ReadonlyArray<Item>;
    readonly nextCursor: string | null;
  };
  readonly maxPages?: number | undefined;
  readonly initialCursor?: string | null | undefined;
}): Effect.Effect<PaginatedResult<Item>, E, R> {
  return paginateLoop({
    maxPages: options.maxPages,
    initialKey: options.initialCursor ?? null,
    stopWhenNull: false,
    step: (cursor) =>
      Effect.map(options.fetchPage(cursor), (page) => {
        const { items, nextCursor } = options.extract(page);
        return { items, nextKey: nextCursor };
      }),
  });
}

/** Collects REST pages linked via RFC 8288 `Link: <url>; rel="next"` headers up to `maxPages`. */
export function paginateLinkHeader<Page, Item, E, R>(options: {
  readonly initialUrl: string;
  readonly fetchUrl: (
    url: string,
  ) => Effect.Effect<{ readonly data: Page; readonly headers: ForgeHeaderInput }, E, R>;
  readonly extractItems: (page: Page) => ReadonlyArray<Item>;
  readonly maxPages?: number | undefined;
}): Effect.Effect<PaginatedResult<Item>, E, R> {
  return paginateLoop({
    maxPages: options.maxPages,
    initialKey: options.initialUrl,
    stopWhenNull: true,
    step: (url) =>
      Effect.map(options.fetchUrl(url!), (response) => ({
        items: options.extractItems(response.data),
        nextKey: parseNextLink(headerValue(response.headers, "link")),
      })),
  });
}

export interface AliasedGraphQlSlice {
  readonly rootField: string;
  readonly rootFields?: ReadonlyArray<string> | undefined;
  readonly variables: Readonly<Record<string, unknown>>;
  readonly variableTypes: Readonly<Record<string, string>>;
  readonly renderSelection: (
    varRef: (name: string) => string,
    aliasField: (field: string) => string,
  ) => string;
}

export interface RenderedAliasedGraphQl {
  readonly query: string;
  readonly variables: Record<string, unknown>;
}

/** Combines multiple GraphQL selections into one aliased operation (`_${i}_${field}`). */
export function renderAliasedGraphQl(
  slices: ReadonlyArray<AliasedGraphQlSlice>,
  options: {
    readonly operationKind?: "query" | "mutation" | undefined;
    readonly operationName?: string | undefined;
  } = {},
): RenderedAliasedGraphQl {
  const kind = options.operationKind ?? "query";
  const namePart = options.operationName ? ` ${options.operationName}` : "";
  const variableDefs: string[] = [];
  const selections: string[] = [];
  const variables: Record<string, unknown> = {};
  for (let index = 0; index < slices.length; index++) {
    const slice = slices[index]!;
    const prefix = `_${index}_`;
    for (const [name, gqlType] of Object.entries(slice.variableTypes)) {
      const prefixedName = `${prefix}${name}`;
      variableDefs.push(`$${prefixedName}:${gqlType}`);
      const value = slice.variables[name];
      if (value !== undefined) variables[prefixedName] = value;
    }
    const rendered = slice.renderSelection(
      (name) => `$${prefix}${name}`,
      (field) => `${prefix}${field}`,
    );
    selections.push(
      slice.rootFields !== undefined ? rendered : `${prefix}${slice.rootField}:${rendered}`,
    );
  }
  const varList =
    variableDefs.length > 0
      ? `${kind === "mutation" && namePart === "" ? " " : ""}(${variableDefs.join(" ")})`
      : "";
  return { query: `${kind}${namePart}${varList}{${selections.join(" ")}}`, variables };
}

export interface AliasedGraphQlSlotResult {
  readonly data: unknown;
  readonly errors: ReadonlyArray<GraphQlErrorEntry>;
}

/** Splits an aliased GraphQL response envelope back into per-slice `{ data, errors }`. */
export function splitAliasedGraphQlResponse(
  data: unknown,
  errors: ReadonlyArray<GraphQlErrorEntry>,
  slices: ReadonlyArray<Pick<AliasedGraphQlSlice, "rootField" | "rootFields">>,
): ReadonlyArray<AliasedGraphQlSlotResult> {
  const dataRecord = isPlainRecord(data) ? data : undefined;
  const aliasToSlot = new Map<string, { readonly slot: number; readonly field: string }>();
  slices.forEach((slice, index) => {
    for (const field of slice.rootFields ?? [slice.rootField]) {
      aliasToSlot.set(`_${index}_${field}`, { slot: index, field });
    }
  });
  const perSlotErrors: GraphQlErrorEntry[][] = slices.map(() => []);
  for (const error of errors) {
    const head = error.path?.[0];
    if (typeof head === "string") {
      const mapped = aliasToSlot.get(head);
      if (mapped !== undefined) {
        perSlotErrors[mapped.slot]!.push({
          ...error,
          path: [mapped.field, ...(error.path?.slice(1) ?? [])],
        });
        continue;
      }
      if (/^_\d+_/u.test(head)) continue;
    }
    for (const bucket of perSlotErrors) bucket.push(error);
  }
  return slices.map((slice, index) => {
    const errorsForSlot = perSlotErrors[index]!;
    if (slice.rootFields === undefined) {
      const aliasKey = `_${index}_${slice.rootField}`;
      const slotValue =
        dataRecord !== undefined && aliasKey in dataRecord ? dataRecord[aliasKey] : undefined;
      return {
        data: slotValue === undefined ? null : { [slice.rootField]: slotValue },
        errors: errorsForSlot,
      };
    }
    const slotObject: Record<string, unknown> = {};
    for (const field of slice.rootFields) {
      const aliasKey = `_${index}_${field}`;
      if (dataRecord !== undefined && aliasKey in dataRecord)
        slotObject[field] = dataRecord[aliasKey];
    }
    return { data: slotObject, errors: errorsForSlot };
  });
}
