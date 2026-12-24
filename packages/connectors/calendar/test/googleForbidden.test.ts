import { expect, it } from "@effect/vitest";
import { PositiveInt } from "@exodus/contracts/protocol/identity";
import { ScopedObservationSubscription } from "@exodus/observation-core/collector";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";

import {
  classifyGoogleForbidden,
  makeCalendarCollectorDriver,
  type CalendarReadExchange,
} from "../src/collector.ts";
import {
  calendarSourceDefinition,
  normalizeCalendarFilterDigest,
  normalizeCalendarTarget,
} from "../src/definition.ts";

const config = { access: "google", accountId: "synthetic-only", reminderLeadMinutes: 0 } as const;
const scope = Schema.decodeSync(ScopedObservationSubscription)({
  subscriptionId: "synthetic-google-forbidden",
  sourceKind: calendarSourceDefinition.kind,
  configVersion: 1,
  trustTier: "external_untrusted",
  config,
  normalizedTarget: normalizeCalendarTarget(config),
  normalizedFilter: normalizeCalendarFilterDigest(config),
  audience: { kind: "user_private" },
  cursor: null,
  version: 1,
  hostScope: {
    owner: { kind: "user_private" },
    credentialScopeKey: "fixture-only",
    projectId: null,
    exclusiveBotId: null,
  },
});
const icsConfig = {
  access: "ics",
  feedUrl: "https://calendar.example.test/feed.ics",
  reminderLeadMinutes: 0,
} as const;
const icsScope = Schema.decodeSync(ScopedObservationSubscription)({
  subscriptionId: "synthetic-ics-rate-limit",
  sourceKind: calendarSourceDefinition.kind,
  configVersion: 1,
  trustTier: "external_untrusted",
  config: icsConfig,
  normalizedTarget: normalizeCalendarTarget(icsConfig),
  normalizedFilter: normalizeCalendarFilterDigest(icsConfig),
  audience: { kind: "user_private" },
  cursor: null,
  version: 1,
  hostScope: {
    owner: { kind: "user_private" },
    credentialScopeKey: "fixture-only",
    projectId: null,
    exclusiveBotId: null,
  },
});
const budget = { maxFacts: PositiveInt.make(20), timeoutMs: PositiveInt.make(30_000) };
const encode = (text: string) => new TextEncoder().encode(text);
const legacy = (reason: string) =>
  JSON.stringify({
    error: { code: 403, message: reason, errors: [{ domain: "usageLimits", reason }] },
  });
const errorInfo = (reason: string) =>
  JSON.stringify({
    error: {
      code: 403,
      status: "PERMISSION_DENIED",
      details: [
        {
          "@type": "type.googleapis.com/google.rpc.ErrorInfo",
          reason,
        },
      ],
    },
  });

it("classifies Google 403 bodies by structured reason", () => {
  for (const reason of [
    "rateLimitExceeded",
    "userRateLimitExceeded",
    "quotaExceeded",
    "dailyLimitExceeded",
  ]) {
    expect(classifyGoogleForbidden(encode(legacy(reason)))).toBe("rate_limited");
  }
  expect(classifyGoogleForbidden(encode(errorInfo("RATE_LIMIT_EXCEEDED")))).toBe("rate_limited");
  expect(classifyGoogleForbidden(encode(legacy("insufficientPermissions")))).toBe("auth_failed");
  expect(classifyGoogleForbidden(encode(legacy("authError")))).toBe("auth_failed");
  expect(classifyGoogleForbidden(encode(errorInfo("ACCESS_TOKEN_SCOPE_INSUFFICIENT")))).toBe(
    "auth_failed",
  );
  expect(classifyGoogleForbidden(encode(errorInfo("SERVICE_DISABLED")))).toBe("auth_failed");
  expect(classifyGoogleForbidden(encode("not json"))).toBe("unclassified");
  expect(classifyGoogleForbidden(encode("{}"))).toBe("unclassified");
  expect(classifyGoogleForbidden(encode(legacy("backendError")))).toBe("unclassified");
});

const collectFailure = (
  status: number,
  body: string,
  headers: Record<string, string> = {},
  targetScope = scope,
) => {
  const exchange: CalendarReadExchange = {
    perform: () => Effect.succeed({ status, headers, body: encode(body) }),
  };
  return makeCalendarCollectorDriver(exchange).collect(targetScope, null, budget).pipe(Effect.flip);
};

it.effect(
  "maps Google Calendar 403 rate limits and 429s to rate_limited even without Retry-After",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-12-07T08:00:00.000Z"));
      const rate403 = yield* collectFailure(403, legacy("rateLimitExceeded"));
      expect(rate403).toEqual({ _tag: "rate_limited", sourceKind: calendarSourceDefinition.kind });
      expect(
        yield* collectFailure(403, legacy("userRateLimitExceeded"), { "retry-after": "42" }),
      ).toMatchObject({ _tag: "rate_limited", retryAfterMs: 42_000 });
      expect(yield* collectFailure(403, legacy("quotaExceeded"))).toEqual({
        _tag: "rate_limited",
        sourceKind: calendarSourceDefinition.kind,
      });
      expect(yield* collectFailure(429, "")).toEqual({
        _tag: "rate_limited",
        sourceKind: calendarSourceDefinition.kind,
      });
      expect(yield* collectFailure(429, "", {}, icsScope)).toEqual({
        _tag: "rate_limited",
        sourceKind: calendarSourceDefinition.kind,
      });
      expect(yield* collectFailure(403, "")).toMatchObject({ _tag: "transient_unavailable" });
      expect(yield* collectFailure(503, "")).toMatchObject({ _tag: "transient_unavailable" });
    }),
);

it.effect("still reports confirmed Google Calendar credential failures as auth_failed", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-12-07T08:00:00.000Z"));
    expect(yield* collectFailure(403, legacy("insufficientPermissions"))).toMatchObject({
      _tag: "auth_failed",
    });
    expect(yield* collectFailure(403, errorInfo("ACCESS_TOKEN_SCOPE_INSUFFICIENT"))).toMatchObject({
      _tag: "auth_failed",
    });
    expect(yield* collectFailure(403, errorInfo("SERVICE_DISABLED"))).toMatchObject({
      _tag: "auth_failed",
    });
    expect(yield* collectFailure(401, "")).toMatchObject({ _tag: "auth_failed" });
  }),
);
