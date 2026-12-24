import type { SecretReference } from "@exodus/contracts/access";
import { PositiveInt } from "@exodus/contracts/protocol/identity";
import { ObservationCollectorError } from "@exodus/observation-core/collector";
import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { calendarSourceDefinition } from "./definition.ts";

const MAX_RETRY_AFTER_MS = 24 * 60 * 60 * 1_000;
const decodeCollectorError = Schema.decodeUnknownSync(ObservationCollectorError, {
  onExcessProperty: "error",
});

export const CalendarExchangeError = Schema.Union([
  Schema.TaggedStruct("transport", {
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
  }),
  Schema.TaggedStruct("auth_failed", {
    reason: Schema.String.check(Schema.isMaxLength(256)),
  }),
]);
export type CalendarExchangeError = typeof CalendarExchangeError.Type;

export interface CalendarHttpResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Uint8Array;
}

export type CalendarReadRequest =
  | {
      readonly kind: "google";
      readonly accountId: string;
      readonly calendarId: string;
      readonly credentialScopeKey: string;
      readonly query: Readonly<Record<string, string>>;
    }
  | {
      readonly kind: "webdav";
      readonly url: string;
      readonly method: "GET" | "PROPFIND" | "REPORT";
      readonly username: string;
      readonly credential: SecretReference;
      readonly body?: string;
      readonly headers: Readonly<Record<string, string>>;
    }
  | {
      readonly kind: "ics";
      readonly url: string;
      readonly headers: Readonly<Record<string, string>>;
    };

export interface CalendarReadExchange {
  readonly perform: (
    request: CalendarReadRequest,
  ) => Effect.Effect<CalendarHttpResponse, CalendarExchangeError>;
}

export function header(
  headers: Readonly<Record<string, string>>,
  name: string,
): string | undefined {
  const lower = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lower) return value;
  }
  return undefined;
}

export function validator(value: string | undefined, maxLength: number): string | null {
  if (value === undefined) return null;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > maxLength || /[^\t\x20-\x7e]/.test(trimmed))
    return null;
  return trimmed;
}

export function retryAfterMs(headerValue: string | undefined, nowMs: number): number | undefined {
  if (headerValue === undefined) return undefined;
  const trimmed = headerValue.trim();
  if (/^\d+$/.test(trimmed)) return Math.min(MAX_RETRY_AFTER_MS, Number(trimmed) * 1_000);
  const millis = Date.parse(trimmed);
  if (!Number.isFinite(millis)) return undefined;
  return Math.min(MAX_RETRY_AFTER_MS, Math.max(0, millis - nowMs));
}

export function invalidConfig(field: string) {
  return decodeCollectorError({
    _tag: "invalid_config",
    sourceKind: calendarSourceDefinition.kind,
    configVersion: PositiveInt.make(calendarSourceDefinition.configVersion),
    field,
  });
}

export function authFailed(reason: string) {
  return decodeCollectorError({
    _tag: "auth_failed",
    sourceKind: calendarSourceDefinition.kind,
    reason: reason.slice(0, 256),
  });
}

export function rateLimited(retryAfter?: number) {
  return decodeCollectorError({
    _tag: "rate_limited",
    sourceKind: calendarSourceDefinition.kind,
    ...(retryAfter === undefined ? {} : { retryAfterMs: retryAfter }),
  });
}

export function transient(retryAfter?: number) {
  return decodeCollectorError({
    _tag: "transient_unavailable",
    sourceKind: calendarSourceDefinition.kind,
    ...(retryAfter === undefined ? {} : { retryAfterMs: retryAfter }),
  });
}

export function transportError(error: CalendarExchangeError, field: string) {
  if (error._tag === "auth_failed") return authFailed(error.reason);
  if (
    error.reason === "address" ||
    error.reason === "host" ||
    error.reason === "scheme" ||
    error.reason === "credentials" ||
    error.reason === "redirect"
  ) {
    return invalidConfig(field);
  }
  return transient();
}

/** Classifies a Google API HTTP 403 by its structured error reasons. Google answers 403 both for
 * quota/rate limits and for credential or permission failures, so the status alone proves neither. */
export type GoogleForbidden = "rate_limited" | "auth_failed" | "unclassified";

const RATE_REASONS = new Set([
  "ratelimitexceeded",
  "userratelimitexceeded",
  "quotaexceeded",
  "dailylimitexceeded",
]);
const CREDENTIAL_REASONS = new Set([
  "insufficientpermissions",
  "autherror",
  "forbidden",
  "accessdenied",
  "accessnotconfigured",
  "domainpolicy",
  "accesstokenscopeinsufficient",
  "servicedisabled",
]);

function reasons(body: Uint8Array): string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
  } catch {
    return [];
  }
  if (typeof parsed !== "object" || parsed === null) return [];
  const error = (parsed as { error?: unknown }).error;
  if (typeof error !== "object" || error === null) return [];
  const found: string[] = [];
  for (const key of ["errors", "details"]) {
    const list = (error as Record<string, unknown>)[key];
    if (!Array.isArray(list)) continue;
    for (const entry of list) {
      const reason = (entry as { reason?: unknown } | null)?.reason;
      if (typeof reason === "string") found.push(reason.toLowerCase().replaceAll("_", ""));
    }
  }
  return found;
}

export function classifyGoogleForbidden(body: Uint8Array): GoogleForbidden {
  const found = reasons(body);
  // A quota reason wins: Google reports rate limits with status PERMISSION_DENIED as well.
  if (found.some((reason) => RATE_REASONS.has(reason))) return "rate_limited";
  if (found.some((reason) => CREDENTIAL_REASONS.has(reason))) return "auth_failed";
  return "unclassified";
}
