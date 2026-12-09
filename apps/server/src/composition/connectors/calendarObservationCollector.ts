// @effect-diagnostics nodeBuiltinImport:off -- Read-only WebDAV pins DNS to the guarded address.
import * as NodeHttp from "node:http";
import * as NodeHttps from "node:https";
import * as NodeNet from "node:net";

import {
  makeCalendarCollectorDriver,
  type CalendarExchangeError,
  type CalendarHttpResponse,
  type CalendarReadExchange,
  type CalendarReadRequest,
} from "@exodus/connector-calendar/collector";
import {
  CALENDAR_GOOGLE_CONNECTOR_KIND,
  CALENDAR_GOOGLE_ORIGIN,
  CALENDAR_GOOGLE_READONLY_SCOPE,
  CALENDAR_MAX_RESPONSE_BYTES,
  calendarConfigFromRecord,
  calendarSubscriptionAdmitted,
  canonicalCalDavUrl,
  CalDavCredentialReference,
  calendarSourceDefinition,
  resolveCalendarPollIntervalMs,
  type CalendarSubscriptionConfig,
} from "@exodus/connector-calendar/definition";
import type { ObservationSubscription } from "@exodus/contracts/observation";
import {
  defineObservationCollectorDriver,
  type ObservationCollectorError,
} from "@exodus/observation-core/collector";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SecretResolver from "@exodus/secret-provider-core/server/SecretResolver";

import { requireSettingsSecret } from "../../access/secrets/settingsSecretValue.ts";
import { ExternalAccountRegistry } from "../../access/secrets/externalAccountRegistry.ts";
import {
  externalAccountCredentialScopeKey,
  OAuthTokenManager,
} from "../../access/secrets/oauthTokenManager.ts";
import {
  DEFAULT_MAX_OUTBOUND_REDIRECTS,
  DEFAULT_OUTBOUND_DEADLINE_MS,
  guardOutboundUrl,
  nodeOutboundLookup,
  OutboundUrlRejected,
  pinnedOutboundFetch,
} from "../../platform/http/outboundUrlGuard.ts";

const isOutboundUrlRejected = Schema.is(OutboundUrlRejected);
const READ_METHODS = new Set(["GET", "PROPFIND", "REPORT"]);
const GOOGLE_QUERY_KEYS = new Set([
  "maxResults",
  "pageToken",
  "showDeleted",
  "singleEvents",
  "syncToken",
  "timeMax",
  "timeMin",
]);
const rateLimitUntil = new Map<string, number>();

function wallClockMs(): number {
  // The poll interval is compared with the scheduler's wall clock.
  // @effect-diagnostics-next-line globalDate:off
  return Date.now();
}

export function calendarCollectionConfig(
  subscription: ObservationSubscription,
): CalendarSubscriptionConfig | undefined {
  return calendarSubscriptionAdmitted(subscription)
    ? calendarConfigFromRecord(subscription)
    : undefined;
}

function rememberCalendarBackoff(
  subscriptionId: string,
  retryAfterMs: number,
  nowMs = wallClockMs(),
): void {
  const until = nowMs + retryAfterMs;
  const current = rateLimitUntil.get(subscriptionId) ?? 0;
  if (until > current) rateLimitUntil.set(subscriptionId, until);
}

export function calendarPollIntervalMs(subscription: ObservationSubscription): number | undefined {
  const config = calendarCollectionConfig(subscription);
  if (config === undefined) return undefined;
  const poll = resolveCalendarPollIntervalMs(config);
  const remaining = (rateLimitUntil.get(subscription.subscriptionId) ?? 0) - wallClockMs();
  return remaining > poll ? remaining : poll;
}

function isLiteralLoopback(url: URL): boolean {
  const host = url.hostname.toLowerCase();
  if (host === "::1") return true;
  if (NodeNet.isIP(host) !== 4) return false;
  return host.split(".")[0] === "127";
}

function exchangeFailure(
  error: OutboundUrlRejected | { readonly _tag: "auth_failed"; readonly reason: string },
): CalendarExchangeError {
  if (error._tag === "auth_failed")
    return { _tag: "auth_failed", reason: error.reason.slice(0, 256) };
  return { _tag: "transport", reason: error.reason };
}

function authFailed(reason: string) {
  return Effect.fail(exchangeFailure({ _tag: "auth_failed", reason }));
}

function headerMap(headers: NodeHttp.IncomingHttpHeaders): Record<string, string> {
  const record: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (typeof value === "string") record[key.toLowerCase()] = value;
    else if (Array.isArray(value)) record[key.toLowerCase()] = value.join(", ");
  }
  return record;
}

function pinnedLookup(hostname: string, addresses: ReadonlyArray<string>) {
  const records = addresses.map((address) => ({
    address,
    family: NodeNet.isIP(address) === 6 ? 6 : 4,
  }));
  return (
    asked: string,
    options: { readonly all?: boolean },
    callback: (
      error: Error | null,
      address: string | ReadonlyArray<{ readonly address: string; readonly family: number }>,
      family?: number,
    ) => void,
  ) => {
    const first = records[0];
    if (asked !== hostname || first === undefined) {
      callback(new Error("unpinned outbound host"), "");
      return;
    }
    if (options.all === true) {
      callback(null, records);
      return;
    }
    callback(null, first.address, first.family);
  };
}

/**
 * PROPFIND and REPORT are the read methods pinned fetch does not offer.
 * PUT, POST, and DELETE never leave this process.
 */
const pinnedRead = (request: {
  readonly url: string;
  readonly method: "GET" | "PROPFIND" | "REPORT";
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: string;
  readonly addresses: ReadonlyArray<string>;
}) => {
  if (!READ_METHODS.has(request.method)) {
    return Effect.fail(new OutboundUrlRejected({ reason: "scheme" }));
  }
  if (request.method === "GET") {
    return pinnedOutboundFetch({
      url: request.url,
      method: "GET",
      headers: request.headers,
      addresses: request.addresses,
      maxBytes: CALENDAR_MAX_RESPONSE_BYTES,
      deadlineMs: DEFAULT_OUTBOUND_DEADLINE_MS,
    });
  }
  return Effect.tryPromise({
    try: () =>
      new Promise<CalendarHttpResponse>((resolve, reject) => {
        const url = new URL(request.url);
        const transport = url.protocol === "https:" ? NodeHttps : NodeHttp;
        const req = transport.request(
          {
            protocol: url.protocol,
            hostname: url.hostname,
            port: url.port.length === 0 ? undefined : url.port,
            path: `${url.pathname}${url.search}`,
            method: request.method,
            headers: request.headers,
            lookup: pinnedLookup(url.hostname, request.addresses) as NonNullable<
              NodeHttp.RequestOptions["lookup"]
            >,
            timeout: DEFAULT_OUTBOUND_DEADLINE_MS,
          },
          (response) => {
            const chunks: Buffer[] = [];
            let total = 0;
            response.on("data", (chunk: Buffer) => {
              total += chunk.byteLength;
              if (total > CALENDAR_MAX_RESPONSE_BYTES) {
                req.destroy();
                reject(new OutboundUrlRejected({ reason: "body" }));
                return;
              }
              chunks.push(chunk);
            });
            response.on("end", () => {
              resolve({
                status: response.statusCode ?? 0,
                headers: headerMap(response.headers),
                body: Buffer.concat(chunks),
              });
            });
          },
        );
        req.on("timeout", () => {
          req.destroy();
          reject(new OutboundUrlRejected({ reason: "deadline" }));
        });
        req.on("error", (error) => {
          reject(isOutboundUrlRejected(error) ? error : new OutboundUrlRejected({ reason: "dns" }));
        });
        if (request.body !== undefined) req.write(request.body);
        req.end();
      }),
    catch: (error) =>
      isOutboundUrlRejected(error) ? error : new OutboundUrlRejected({ reason: "dns" }),
  });
};

const guardedCalendarAddresses = Effect.fn("CalendarObservation.guardedAddresses")(function* (
  url: string,
  permitLoopback: boolean,
) {
  const parsed = new URL(url);
  if (permitLoopback && isLiteralLoopback(parsed)) return [parsed.hostname];
  const guarded = yield* guardOutboundUrl(url, nodeOutboundLookup);
  return guarded.addresses;
});

const guardedRead = Effect.fn("CalendarObservation.guardedRead")(function* (request: {
  readonly url: string;
  readonly method: "GET" | "PROPFIND" | "REPORT";
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: string;
  readonly permitLoopback: boolean;
}) {
  const addresses = yield* guardedCalendarAddresses(request.url, request.permitLoopback);
  return yield* pinnedRead({ ...request, addresses });
});

const decodeCalDavReference = Schema.decodeUnknownOption(CalDavCredentialReference, {
  onExcessProperty: "error",
});
const resolveCredential = Effect.fn("CalendarObservation.resolveCredential")(function* (
  reference: typeof CalDavCredentialReference.Type,
) {
  const resolver = Option.getOrUndefined(
    yield* Effect.serviceOption(SecretResolver.SecretResolver),
  );
  if (resolver === undefined) return yield* authFailed("credential_unavailable");
  const password = yield* requireSettingsSecret(resolver, reference).pipe(
    Effect.mapError(() =>
      exchangeFailure({ _tag: "auth_failed", reason: "credential_unavailable" }),
    ),
  );
  if (password.length > 4096 || /[\r\n\x00]/.test(password))
    return yield* authFailed("credential_unavailable");
  return password;
});

const googleToken = Effect.fn("CalendarObservation.googleToken")(function* (input: {
  readonly accountId: string;
  readonly credentialScopeKey: string;
}) {
  const accounts = Option.getOrUndefined(yield* Effect.serviceOption(ExternalAccountRegistry));
  const tokens = Option.getOrUndefined(yield* Effect.serviceOption(OAuthTokenManager));
  if (accounts === undefined || tokens === undefined) return yield* authFailed("oauth_unavailable");
  const expected = externalAccountCredentialScopeKey(
    CALENDAR_GOOGLE_CONNECTOR_KIND,
    input.accountId,
  );
  if (input.credentialScopeKey !== expected) return yield* authFailed("credential_scope");
  const account = yield* accounts
    .get(input.accountId)
    .pipe(
      Effect.mapError(() => exchangeFailure({ _tag: "auth_failed", reason: "oauth_unavailable" })),
    );
  if (
    account === null ||
    account.status !== "active" ||
    account.connectorKind !== CALENDAR_GOOGLE_CONNECTOR_KIND ||
    !account.scopes.includes(CALENDAR_GOOGLE_READONLY_SCOPE)
  ) {
    return yield* authFailed(account?.status === "revoked" ? "revoked" : "oauth_unavailable");
  }
  return yield* tokens.accessToken(input.accountId).pipe(
    Effect.mapError((error) =>
      exchangeFailure({
        _tag: "auth_failed",
        reason: error.reason === "revoked" ? "revoked" : "oauth_unavailable",
      }),
    ),
  );
});

function googleEventsUrl(
  base: string,
  calendarId: string,
  query: Readonly<Record<string, string>>,
): string {
  const root = base.endsWith("/") ? base.slice(0, -1) : base;
  const url = new URL(`${root}/calendars/${encodeURIComponent(calendarId)}/events`);
  for (const [key, value] of Object.entries(query)) {
    if (!GOOGLE_QUERY_KEYS.has(key) || /[\r\n]/.test(value) || value.length > 2048) continue;
    url.searchParams.set(key, value);
  }
  return url.toString();
}

function allowHeader(
  headers: Readonly<Record<string, string>>,
  names: ReadonlyArray<string>,
): Record<string, string> {
  const next: Record<string, string> = {};
  for (const name of names) {
    const value = headers[name] ?? headers[name.toLowerCase()];
    if (value === undefined || /[\r\n]/.test(value) || value.length > 512) continue;
    next[name] = value;
  }
  return next;
}

/** Real Google Calendar, iCloud and Fastmail accounts are unverified. An existing account token is required; no OAuth client ID is embedded.
 * Loopback and origin overrides are test-only. Production blocks loopback, private and metadata addresses. */
export function makeCalendarObservationDriver(options?: {
  readonly permitLoopback?: boolean;
  readonly googleOrigin?: string;
}) {
  const permitLoopback = options?.permitLoopback === true;
  const googleOrigin = options?.googleOrigin ?? CALENDAR_GOOGLE_ORIGIN;
  const perform = Effect.fn("CalendarObservation.perform")(function* (
    request: CalendarReadRequest,
  ) {
    if (request.kind === "google") {
      const token = yield* googleToken({
        accountId: request.accountId,
        credentialScopeKey: request.credentialScopeKey,
      });
      const url = googleEventsUrl(googleOrigin, request.calendarId, request.query);
      const response = yield* guardedRead({
        url,
        method: "GET",
        headers: {
          accept: "application/json",
          authorization: `Bearer ${token}`,
          "user-agent": "Exodus-calendar",
        },
        permitLoopback,
      });
      if (response.status >= 300 && response.status < 400) {
        return yield* new OutboundUrlRejected({ reason: "redirect" });
      }
      return { status: response.status, headers: response.headers, body: response.body };
    }
    if (request.kind === "ics") {
      let current = request.url;
      const seen = new Set<string>();
      for (let redirect = 0; redirect <= DEFAULT_MAX_OUTBOUND_REDIRECTS; redirect += 1) {
        if (seen.has(current)) return yield* new OutboundUrlRejected({ reason: "redirect" });
        seen.add(current);
        const response = yield* guardedRead({
          url: current,
          method: "GET",
          headers: {
            ...allowHeader(request.headers, [
              "accept",
              "if-none-match",
              "if-modified-since",
              "user-agent",
            ]),
            "user-agent": "Exodus-calendar",
          },
          permitLoopback,
        });
        if (response.status === 304 || response.status < 300 || response.status >= 400) {
          return { status: response.status, headers: response.headers, body: response.body };
        }
        const location = response.headers.location;
        if (location === undefined || redirect === DEFAULT_MAX_OUTBOUND_REDIRECTS) {
          return yield* new OutboundUrlRejected({ reason: "redirect" });
        }
        const next = yield* Effect.try({
          try: () => new URL(location, current),
          catch: () => new OutboundUrlRejected({ reason: "redirect" }),
        });
        if (new URL(current).protocol === "https:" && next.protocol === "http:") {
          return yield* new OutboundUrlRejected({ reason: "redirect" });
        }
        current = next.toString();
      }
      return yield* new OutboundUrlRejected({ reason: "redirect" });
    }
    if (!READ_METHODS.has(request.method) || /[\r\n:]/.test(request.username)) {
      return yield* authFailed("credential_unavailable");
    }
    const url = canonicalCalDavUrl(request.url);
    if (url === undefined) return yield* new OutboundUrlRejected({ reason: "scheme" });
    const reference = decodeCalDavReference(request.credential);
    if (Option.isNone(reference)) return yield* authFailed("credential_unavailable");
    const addresses = yield* guardedCalendarAddresses(url, permitLoopback);
    const password = yield* resolveCredential(reference.value);
    const response = yield* pinnedRead({
      url,
      method: request.method,
      headers: {
        ...allowHeader(request.headers, ["accept", "content-type", "depth"]),
        authorization: `Basic ${Buffer.from(`${request.username}:${password}`, "utf8").toString("base64")}`,
        "user-agent": "Exodus-calendar",
      },
      ...(request.body === undefined ? {} : { body: request.body }),
      addresses,
    });
    if (response.status >= 300 && response.status < 400) {
      return yield* new OutboundUrlRejected({ reason: "redirect" });
    }
    return { status: response.status, headers: response.headers, body: response.body };
  });
  const exchange: CalendarReadExchange = {
    perform: (request) =>
      perform(request).pipe(
        Effect.mapError((error) =>
          isOutboundUrlRejected(error)
            ? exchangeFailure(error)
            : error._tag === "auth_failed" || error._tag === "transport"
              ? error
              : { _tag: "transport" as const, reason: "dns" as const },
        ),
      ),
  };
  const inner = makeCalendarCollectorDriver(exchange);
  const rememberBackoff = (subscriptionId: string) => (error: ObservationCollectorError) =>
    Effect.sync(() => {
      if (error._tag === "rate_limited" && error.retryAfterMs !== undefined) {
        rememberCalendarBackoff(subscriptionId, error.retryAfterMs);
      }
    });
  return {
    ...defineObservationCollectorDriver({
      definition: calendarSourceDefinition,
      collect: (subscription, cursor, budget) =>
        inner
          .collect(subscription, cursor, budget)
          .pipe(Effect.tapError(rememberBackoff(subscription.subscriptionId))),
    }),
    collectCheckpoint: (...args: Parameters<typeof inner.collectCheckpoint>) =>
      inner
        .collectCheckpoint(...args)
        .pipe(Effect.tapError(rememberBackoff(args[0].subscriptionId))),
  };
}

export const calendarCollectorDriver = makeCalendarObservationDriver();

export class CalendarObservationTransport extends Context.Reference<typeof calendarCollectorDriver>(
  "@exodus/server/composition/CalendarObservationTransport",
  { defaultValue: () => calendarCollectorDriver },
) {}
