import * as NodeDnsPromises from "node:dns/promises";
import * as NodeModule from "node:module";
import * as NodeNet from "node:net";

import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

const requireUndici = NodeModule.createRequire(import.meta.url);

export const DEFAULT_MAX_OUTBOUND_REDIRECTS = 5;
const DEFAULT_MAX_OUTBOUND_BYTES = 1_048_576;
export const DEFAULT_OUTBOUND_DEADLINE_MS = 10_000;

const blockedAddresses = new NodeNet.BlockList();
blockedAddresses.addSubnet("0.0.0.0", 8, "ipv4");
blockedAddresses.addSubnet("10.0.0.0", 8, "ipv4");
blockedAddresses.addSubnet("100.64.0.0", 10, "ipv4");
blockedAddresses.addSubnet("127.0.0.0", 8, "ipv4");
blockedAddresses.addSubnet("169.254.0.0", 16, "ipv4");
blockedAddresses.addSubnet("172.16.0.0", 12, "ipv4");
blockedAddresses.addSubnet("192.168.0.0", 16, "ipv4");
blockedAddresses.addSubnet("224.0.0.0", 4, "ipv4");
blockedAddresses.addAddress("255.255.255.255", "ipv4");
blockedAddresses.addAddress("::", "ipv6");
blockedAddresses.addAddress("::1", "ipv6");
blockedAddresses.addSubnet("fc00::", 7, "ipv6");
blockedAddresses.addSubnet("fe80::", 10, "ipv6");
blockedAddresses.addSubnet("ff00::", 8, "ipv6");

const blockedHostNames = new Set(["localhost", "metadata.google.internal", "metadata.google.com"]);

export class OutboundUrlRejected extends Schema.TaggedError<OutboundUrlRejected>()(
  "OutboundUrlRejected",
  {
    reason: Schema.Literals([
      "scheme",
      "credentials",
      "host",
      "address",
      "dns",
      "redirect",
      "body",
      "deadline",
    ]),
  },
) {
  override get message(): string {
    return `Outbound URL rejected (${this.reason}).`;
  }
}

export type OutboundLookup = (
  hostname: string,
) => Effect.Effect<ReadonlyArray<string>, OutboundUrlRejected>;

export class OutboundDnsLookup extends Context.Service<
  OutboundDnsLookup,
  { readonly resolve: OutboundLookup }
>()("@exodus/server/platform/http/outboundUrlGuard/OutboundDnsLookup") {}

export const nodeOutboundLookup: OutboundLookup = (hostname) =>
  Effect.tryPromise({
    try: () => NodeDnsPromises.lookup(hostname, { all: true, verbatim: true }),
    catch: () => new OutboundUrlRejected({ reason: "dns" }),
  }).pipe(
    Effect.flatMap((records) =>
      records.length === 0
        ? Effect.fail(new OutboundUrlRejected({ reason: "dns" }))
        : Effect.succeed(records.map((record) => record.address)),
    ),
  );

function isBlockedIpAddress(address: string): boolean {
  const normalized = address.toLowerCase().startsWith("::ffff:")
    ? address.slice("::ffff:".length)
    : address;
  const family = NodeNet.isIP(normalized);
  if (family === 0) return true;
  return blockedAddresses.check(normalized, family === 4 ? "ipv4" : "ipv6");
}

function blockedHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  if (host.length === 0 || host.includes("%")) return true;
  if (blockedHostNames.has(host)) return true;
  return host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal");
}

/** Decimal, hex, and octal spellings of an IPv4 address are rejected rather than resolved. */
function obfuscatedIpv4(hostname: string): string | null {
  if (/^\d+$/.test(hostname)) {
    const value = Number(hostname);
    if (!Number.isSafeInteger(value) || value < 0 || value > 0xff_ff_ff_ff) return null;
    return [24, 16, 8, 0].map((shift) => String((value >> shift) & 0xff)).join(".");
  }
  const parts = hostname.split(".");
  if (parts.length < 2 || parts.length > 4) return null;
  if (!parts.every((part) => /^(0x[0-9a-f]+|\d+)$/i.test(part))) return null;
  const numbers = parts.map((part) =>
    part.toLowerCase().startsWith("0x") ? Number.parseInt(part, 16) : Number(part),
  );
  if (numbers.some((part) => !Number.isInteger(part) || part < 0)) return null;
  if (numbers.length === 4) {
    return numbers.every((part) => part <= 0xff) ? numbers.join(".") : null;
  }
  return "blocked";
}

const parseUrl = (input: string, base: string | undefined, reason: "host" | "redirect") =>
  Effect.try({
    try: () => (base === undefined ? new URL(input) : new URL(input, base)),
    catch: () => new OutboundUrlRejected({ reason }),
  });

const guardResolvedAddresses = (addresses: ReadonlyArray<string>) =>
  addresses.some((address) => NodeNet.isIP(address) === 0 || isBlockedIpAddress(address))
    ? Effect.fail(new OutboundUrlRejected({ reason: "address" }))
    : Effect.void;

export const guardOutboundUrl = Effect.fn("OutboundUrlGuard.guard")(function* (
  input: string,
  lookup: OutboundLookup,
) {
  const url = yield* parseUrl(input, undefined, "host");
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return yield* new OutboundUrlRejected({ reason: "scheme" });
  }
  if (url.username !== "" || url.password !== "") {
    return yield* new OutboundUrlRejected({ reason: "credentials" });
  }
  const hostname = url.hostname;
  if (blockedHostname(hostname)) return yield* new OutboundUrlRejected({ reason: "host" });
  const disguised = obfuscatedIpv4(hostname);
  if (disguised !== null) {
    if (disguised === "blocked" || isBlockedIpAddress(disguised)) {
      return yield* new OutboundUrlRejected({ reason: "address" });
    }
    return { url, addresses: [disguised] as const };
  }
  const literalFamily = NodeNet.isIP(hostname);
  if (literalFamily !== 0) {
    yield* guardResolvedAddresses([hostname]);
    return { url, addresses: [hostname] as const };
  }
  const addresses = yield* lookup(hostname);
  yield* guardResolvedAddresses(addresses);
  return { url, addresses };
});

export interface GuardedHttpResult {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Uint8Array;
  readonly finalUrl: string;
}

export interface GuardedHttpRequest {
  readonly url: string;
  readonly method?: "GET" | "POST";
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string;
  readonly maxRedirects?: number;
  readonly maxBytes?: number;
  readonly deadlineMs?: number;
  readonly lookup: OutboundLookup;
  readonly fetchImpl?: (request: {
    readonly url: string;
    readonly method: "GET" | "POST";
    readonly headers: Readonly<Record<string, string>>;
    readonly body?: string;
    readonly addresses: ReadonlyArray<string>;
    readonly maxBytes: number;
    readonly deadlineMs: number;
  }) => Effect.Effect<
    {
      readonly status: number;
      readonly headers: Readonly<Record<string, string>>;
      readonly body: Uint8Array;
    },
    OutboundUrlRejected
  >;
}

const headerMap = (headers: Headers) => {
  const record: Record<string, string> = {};
  headers.forEach((value, key) => {
    record[key.toLowerCase()] = value;
  });
  return record;
};

const isOutboundRejection = Schema.is(OutboundUrlRejected);

const readBoundedBody = (body: Uint8Array, maxBytes: number) =>
  body.byteLength > maxBytes
    ? Effect.fail(new OutboundUrlRejected({ reason: "body" }))
    : Effect.succeed(body);

function pinnedLookup(hostname: string, addresses: ReadonlyArray<string>) {
  const records = addresses.map((address) => ({
    address,
    family: NodeNet.isIP(address) === 6 ? 6 : 4,
  }));
  return (
    asked: string,
    options: { readonly all?: boolean },
    callback: (error: Error | null, address: unknown, family?: number) => void,
  ) => {
    if (asked !== hostname || records.length === 0) {
      callback(new Error("unpinned outbound host"), "");
      return;
    }
    const [first] = records;
    if (first === undefined) {
      callback(new Error("unpinned outbound host"), "");
      return;
    }
    if (options.all) {
      callback(null, records);
      return;
    }
    callback(null, first.address, first.family);
  };
}

const readCappedBody = async (
  stream: ReadableStream<Uint8Array> | null,
  maxBytes: number,
  signal: AbortSignal,
) => {
  if (stream === null) return new Uint8Array();
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      if (signal.aborted) throw new OutboundUrlRejected({ reason: "deadline" });
      const { done, value } = await reader.read();
      if (done) break;
      if (total + value.byteLength > maxBytes) {
        await reader.cancel();
        throw new OutboundUrlRejected({ reason: "body" });
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
};

export interface PinnedOutboundRequest {
  /** A finite response may arrive on a persistent SSE stream. The caller stops at its protocol boundary. */
  readonly consumeEvents?: (body: ReadableStream<Uint8Array>) => Promise<void>;
  readonly url: string;
  readonly method: "GET" | "POST" | "DELETE";
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: string;
  readonly addresses: ReadonlyArray<string>;
  readonly maxBytes?: number;
  readonly deadlineMs?: number;
}

/**
 * Reads the response as a stream and closes the per-request dispatcher on every exit.
 * The byte cap is applied before a chunk is retained.
 */
export const pinnedOutboundFetch = (request: PinnedOutboundRequest) =>
  Effect.tryPromise({
    try: async (cancel) => {
      const undici = requireUndici("undici") as {
        Agent: new (options: { connect: { lookup: ReturnType<typeof pinnedLookup> } }) => {
          close: () => Promise<void>;
        };
        fetch: (
          url: string,
          init: {
            method: string;
            headers: Readonly<Record<string, string>>;
            body?: string;
            redirect: "manual";
            dispatcher: { close: () => Promise<void> };
            signal: AbortSignal;
          },
        ) => Promise<{
          status: number;
          headers: Headers;
          body: ReadableStream<Uint8Array> | null;
        }>;
      };
      const hostname = new URL(request.url).hostname;
      const dispatcher = new undici.Agent({
        connect: { lookup: pinnedLookup(hostname, request.addresses) },
      });
      const deadline = AbortSignal.timeout(request.deadlineMs ?? DEFAULT_OUTBOUND_DEADLINE_MS);
      const stop = new AbortController();
      const signal = AbortSignal.any([deadline, stop.signal, cancel]);
      try {
        const response = await undici.fetch(request.url, {
          method: request.method,
          headers: request.headers,
          ...(request.body === undefined ? {} : { body: request.body }),
          redirect: "manual",
          dispatcher,
          signal,
        });
        if (
          request.consumeEvents &&
          response.status === 200 &&
          response.body &&
          response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ===
            "text/event-stream"
        ) {
          let remaining = request.maxBytes ?? DEFAULT_MAX_OUTBOUND_BYTES;
          const limited = response.body.pipeThrough(
            new TransformStream<Uint8Array, Uint8Array>({
              transform(chunk, controller) {
                remaining -= chunk.byteLength;
                if (remaining < 0) throw new OutboundUrlRejected({ reason: "body" });
                controller.enqueue(chunk);
              },
            }),
          );
          await request.consumeEvents(limited);
          return {
            status: response.status,
            headers: headerMap(response.headers),
            body: new Uint8Array(),
          };
        }
        const body = await readCappedBody(
          response.body,
          request.maxBytes ?? DEFAULT_MAX_OUTBOUND_BYTES,
          signal,
        );
        return { status: response.status, headers: headerMap(response.headers), body };
      } catch (error) {
        if (isOutboundRejection(error)) throw error;
        if (deadline.aborted) throw new OutboundUrlRejected({ reason: "deadline" });
        throw error;
      } finally {
        stop.abort();
        await dispatcher.close().catch(() => undefined);
      }
    },
    catch: (error) =>
      isOutboundRejection(error) ? error : new OutboundUrlRejected({ reason: "dns" }),
  });

export class OutboundHttpExchange extends Context.Service<
  OutboundHttpExchange,
  { readonly perform: NonNullable<GuardedHttpRequest["fetchImpl"]> }
>()("@exodus/server/platform/http/outboundUrlGuard/OutboundHttpExchange") {}

export const layerPinnedExchange = Layer.succeed(OutboundHttpExchange, {
  perform: Effect.fn("OutboundHttpExchange.perform")(function* (request) {
    return yield* pinnedOutboundFetch({
      url: request.url,
      method: request.method,
      headers: request.headers,
      ...(request.body === undefined ? {} : { body: request.body }),
      addresses: request.addresses,
      maxBytes: request.maxBytes,
      deadlineMs: request.deadlineMs,
    });
  }),
});

export const guardedOutboundFetch = Effect.fn("OutboundUrlGuard.fetch")(function* (
  request: GuardedHttpRequest,
) {
  const maxRedirects = request.maxRedirects ?? DEFAULT_MAX_OUTBOUND_REDIRECTS;
  const maxBytes = request.maxBytes ?? DEFAULT_MAX_OUTBOUND_BYTES;
  let current = request.url;
  let method = request.method ?? "GET";
  let body = request.body;
  const seen = new Set<string>();
  for (let redirect = 0; redirect <= maxRedirects; redirect++) {
    if (seen.has(current)) return yield* new OutboundUrlRejected({ reason: "redirect" });
    seen.add(current);
    const guarded = yield* guardOutboundUrl(current, request.lookup);
    if (method === "GET") body = undefined;
    const headers = request.headers ?? {};
    const response =
      request.fetchImpl === undefined
        ? yield* pinnedOutboundFetch({
            url: current,
            method,
            headers,
            ...(body === undefined ? {} : { body }),
            addresses: guarded.addresses,
            maxBytes,
            deadlineMs: request.deadlineMs ?? DEFAULT_OUTBOUND_DEADLINE_MS,
          })
        : yield* request.fetchImpl({
            url: current,
            method,
            headers,
            ...(body === undefined ? {} : { body }),
            addresses: guarded.addresses,
            maxBytes,
            deadlineMs: request.deadlineMs ?? DEFAULT_OUTBOUND_DEADLINE_MS,
          });
    yield* readBoundedBody(response.body, maxBytes);
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.location;
      if (location === undefined || redirect === maxRedirects) {
        return yield* new OutboundUrlRejected({ reason: "redirect" });
      }
      const next = yield* parseUrl(location, current, "redirect");
      if (guarded.url.protocol === "https:" && next.protocol === "http:") {
        return yield* new OutboundUrlRejected({ reason: "redirect" });
      }
      current = next.toString();
      if (response.status === 303) method = "GET";
      continue;
    }
    return {
      status: response.status,
      headers: response.headers,
      body: response.body,
      finalUrl: current,
    } satisfies GuardedHttpResult;
  }
  return yield* new OutboundUrlRejected({ reason: "redirect" });
});

/** HTTPS plus the shared address check. Credential calls use this before any token or probe leaves the process. */
export const guardCredentialEndpoint = Effect.fn("OutboundUrlGuard.credentialEndpoint")(function* (
  input: string,
  lookup: OutboundLookup,
) {
  const url = yield* parseUrl(input, undefined, "host");
  if (url.protocol !== "https:") return yield* new OutboundUrlRejected({ reason: "scheme" });
  return yield* guardOutboundUrl(input, lookup);
});

/**
 * Credential-bearing requests stay on the configured provider origin.
 * They do not follow redirects, so Authorization and a token POST body cannot move to another origin.
 */
export const credentialOutboundFetch = Effect.fn("OutboundUrlGuard.credentialFetch")(function* (
  request: GuardedHttpRequest & { readonly configuredUrl: string },
) {
  const configured = yield* guardCredentialEndpoint(request.configuredUrl, request.lookup);
  const target = yield* parseUrl(request.url, undefined, "host");
  if (target.protocol !== "https:") return yield* new OutboundUrlRejected({ reason: "scheme" });
  if (target.origin !== configured.url.origin)
    return yield* new OutboundUrlRejected({ reason: "host" });
  return yield* guardedOutboundFetch({
    url: request.url,
    ...(request.method === undefined ? {} : { method: request.method }),
    ...(request.headers === undefined ? {} : { headers: request.headers }),
    ...(request.body === undefined ? {} : { body: request.body }),
    maxRedirects: 0,
    ...(request.maxBytes === undefined ? {} : { maxBytes: request.maxBytes }),
    ...(request.deadlineMs === undefined ? {} : { deadlineMs: request.deadlineMs }),
    lookup: request.lookup,
    ...(request.fetchImpl === undefined ? {} : { fetchImpl: request.fetchImpl }),
  });
});
