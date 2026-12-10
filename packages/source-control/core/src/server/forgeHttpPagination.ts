/**
 * Shared pagination, RFC 8288 Link-header, header lookup, and aliased GraphQL batching
 * helpers backing `forgeHttp.ts`.
 */
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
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

/** Parses a header text block into lower-cased header entries, ignoring HTTP status lines. */
export function parseHttpHeaders(rawHeaderBlock: string): ForgeResponseHeaders {
  const out: Record<string, string> = {};
  for (const line of rawHeaderBlock.split(/\r?\n/u)) {
    if (line === "" || /^HTTP\/\d/iu.test(line)) continue;
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    if (key.length === 0) continue;
    out[key] = line.slice(colon + 1).trim();
  }
  return out;
}

/**
 * Splits `--include` CLI output starting with `HTTP/...` headers into parsed headers and body.
 * Skips intermediate `HTTP/` header blocks such as `100 Continue` or redirects.
 */
export function splitHttpResponseHeaders(raw: string): {
  readonly hasHeaders: boolean;
  readonly headers: ForgeResponseHeaders;
  readonly body: string;
} {
  if (!raw.startsWith("HTTP/")) return { hasHeaders: false, headers: {}, body: raw };
  let remaining = raw;
  let headers: Record<string, string> = {};
  for (let block = 0; block < 5 && remaining.startsWith("HTTP/"); block++) {
    const end = /\r?\n\r?\n/u.exec(remaining);
    const headerBlock = end === null ? remaining : remaining.slice(0, end.index);
    headers = { ...parseHttpHeaders(headerBlock) };
    remaining = end === null ? "" : remaining.slice(end.index + end[0].length);
  }
  return { hasHeaders: true, headers, body: remaining };
}

/**
 * Reads an integer `x-next-page` header: returns a positive page number, `null` when the header
 * is explicitly empty/terminal, or `undefined` when the header is absent.
 */
export function parseNextPageHeader(
  headers: ForgeHeaderInput | undefined,
): number | null | undefined {
  const raw = headerValue(headers, "x-next-page");
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  return /^[1-9]\d{0,6}$/u.test(trimmed) ? Number(trimmed) : null;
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
  readonly detectCycles?: boolean | undefined;
  readonly until?: ((items: ReadonlyArray<Item>) => boolean) | undefined;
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
    if (input.until?.(items) === true) return { items, truncated: true, pagesFetched };
    if (input.detectCycles !== false && seen.has(next)) {
      return { items, truncated: true, pagesFetched };
    }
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
  readonly detectCycles?: boolean | undefined;
  readonly until?: ((items: ReadonlyArray<Item>) => boolean) | undefined;
}): Effect.Effect<PaginatedResult<Item>, E, R> {
  return paginateLoop({
    maxPages: options.maxPages,
    initialKey: options.initialCursor ?? null,
    stopWhenNull: false,
    detectCycles: options.detectCycles,
    until: options.until,
    step: (cursor) =>
      Effect.map(options.fetchPage(cursor), (page) => {
        const { items, nextCursor } = options.extract(page);
        return { items, nextKey: nextCursor };
      }),
  });
}

/** Collects sequential numbered pages up to `maxPages`, stopping when `nextPage` is `null` or non-increasing. */
export function paginatePageNumber<Page, Item, E, R>(options: {
  readonly fetchPage: (page: number) => Effect.Effect<Page, E, R>;
  readonly extract: (
    page: Page,
    pageNumber: number,
  ) => {
    readonly items: ReadonlyArray<Item>;
    readonly nextPage: number | null;
  };
  readonly initialPage?: number | undefined;
  readonly maxPages?: number | undefined;
  readonly until?: ((items: ReadonlyArray<Item>) => boolean) | undefined;
}): Effect.Effect<PaginatedResult<Item>, E, R> {
  return paginateLoop({
    maxPages: options.maxPages,
    initialKey: String(options.initialPage ?? 1),
    stopWhenNull: true,
    until: options.until,
    step: (key) => {
      const pageNumber = Number(key);
      return Effect.map(options.fetchPage(pageNumber), (page) => {
        const extracted = options.extract(page, pageNumber);
        const next =
          extracted.nextPage !== null &&
          Number.isInteger(extracted.nextPage) &&
          extracted.nextPage > pageNumber
            ? String(extracted.nextPage)
            : null;
        return { items: extracted.items, nextKey: next };
      });
    },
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
  readonly until?: ((items: ReadonlyArray<Item>) => boolean) | undefined;
}): Effect.Effect<PaginatedResult<Item>, E, R> {
  return paginateLoop({
    maxPages: options.maxPages,
    initialKey: options.initialUrl,
    stopWhenNull: true,
    until: options.until,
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

const schemaEffectCache = new WeakMap<
  object,
  (input: unknown) => Effect.Effect<unknown, Schema.SchemaError>
>();
const schemaExitCache = new WeakMap<
  object,
  (input: unknown) => Exit.Exit<unknown, Schema.SchemaError>
>();
const decodeJsonStringExit = Schema.decodeUnknownExit(Schema.fromJsonString(Schema.Unknown));
const decodeUnknownArrayExit = Schema.decodeUnknownExit(Schema.Array(Schema.Unknown));

/** Returns a memoized Effect unknown decoder for `schema`. */
export const cachedUnknownDecoder = <A, E>(schema: Schema.Codec<A, E, never, never>) => {
  let decode = schemaEffectCache.get(schema);
  if (decode === undefined) {
    decode = Schema.decodeUnknownEffect(schema);
    schemaEffectCache.set(schema, decode);
  }
  return decode as (input: unknown) => Effect.Effect<A, Schema.SchemaError>;
};

/** Returns a memoized synchronous Exit unknown decoder for `schema`. */
export const cachedUnknownExitDecoder = <A, E>(schema: Schema.Codec<A, E, never, never>) => {
  let decode = schemaExitCache.get(schema);
  if (decode === undefined) {
    decode = Schema.decodeUnknownExit(schema);
    schemaExitCache.set(schema, decode);
  }
  return decode as (input: unknown) => Exit.Exit<A, Schema.SchemaError>;
};

const parseUnknownInput = (input: string | unknown): Exit.Exit<unknown, Schema.SchemaError> =>
  typeof input === "string" ? decodeJsonStringExit(input) : Exit.succeed(input);

/** Decodes each array entry with `schema`, preserving original array indexes for valid items. */
export function collectValidItemsWithIndexes<A, E = unknown>(
  schema: Schema.Codec<A, E, never, never>,
  entries: ReadonlyArray<unknown>,
): ReadonlyArray<{ readonly item: A; readonly index: number }> {
  const decode = cachedUnknownExitDecoder(schema);
  const valid: Array<{ readonly item: A; readonly index: number }> = [];
  for (let index = 0; index < entries.length; index++) {
    const decoded = decode(entries[index]);
    if (Exit.isSuccess(decoded)) valid.push({ item: decoded.value, index });
  }
  return valid;
}

/** Decodes each array entry with `schema`, discarding malformed items without failing the list. */
export function collectValidItems<A, E = unknown>(
  schema: Schema.Codec<A, E, never, never>,
  entries: ReadonlyArray<unknown>,
): ReadonlyArray<A> {
  const decode = cachedUnknownExitDecoder(schema);
  const valid: A[] = [];
  for (const entry of entries) {
    const decoded = decode(entry);
    if (Exit.isSuccess(decoded)) valid.push(decoded.value);
  }
  return valid;
}

/** Tolerantly decodes a JSON array string or unknown array, returning `null` if the outer list fails. */
export function decodeTolerantList<A, E = unknown>(
  schema: Schema.Codec<A, E, never, never>,
  data: string | unknown,
): ReadonlyArray<A> | null {
  const parsed = parseUnknownInput(data);
  if (Exit.isFailure(parsed)) return null;
  const rows = decodeUnknownArrayExit(parsed.value);
  return Exit.isFailure(rows) ? null : collectValidItems(schema, rows.value);
}

/**
 * Tolerantly decodes an envelope object containing an entry array, dropping malformed entries
 * while keeping the parsed outer envelope fields. Returns `null` if JSON or the envelope fails.
 */
export function decodeTolerantEnvelope<Env, Item, E1 = unknown, E2 = unknown>(options: {
  readonly envelopeSchema: Schema.Codec<Env, E1, never, never>;
  readonly itemSchema: Schema.Codec<Item, E2, never, never>;
  readonly pickEntries: (envelope: Env) => ReadonlyArray<unknown>;
  readonly data: string | unknown;
}): { readonly envelope: Env; readonly items: ReadonlyArray<Item> } | null {
  const parsed = parseUnknownInput(options.data);
  if (Exit.isFailure(parsed)) return null;
  const envelope = cachedUnknownExitDecoder(options.envelopeSchema)(parsed.value);
  if (Exit.isFailure(envelope)) return null;
  return {
    envelope: envelope.value,
    items: collectValidItems(options.itemSchema, options.pickEntries(envelope.value)),
  };
}
