import { expect, it } from "@effect/vitest";
import { GMAIL_CONNECTOR_KIND, GMAIL_READONLY_SCOPE } from "@exodus/connector-mail/definition";
import type { ExternalAccountPublic } from "@exodus/contracts/observation";
import * as Effect from "effect/Effect";

import { externalAccountCredentialScopeKey } from "../../../src/access/secrets/oauthTokenManager.ts";
import {
  gmailReadUrl,
  makeGmailLabelsExchange,
  makeGmailObservationExchange,
} from "../../../src/composition/connectors/gmailObservationExchange.ts";

const config = { accountId: "fixture-mail" };
const scope = externalAccountCredentialScopeKey(GMAIL_CONNECTOR_KIND, config.accountId);
const profile = { kind: "profile" } as const;
const authorized = () => Effect.void;
const token = () => Effect.succeed("synthetic.test-token");
const reply = (
  status: number,
  body = '{"historyId":"840"}',
  headers: Record<string, string> = {},
) => Effect.succeed({ status, headers, body: new TextEncoder().encode(body) });

const labelsRequest = { ...config, gmailGrantRevision: 7 };
const mailAccount: ExternalAccountPublic = {
  ...labelsRequest,
  connectorKind: GMAIL_CONNECTOR_KIND,
  credentialScopeKey: scope,
  status: "active",
  subject: "Mail",
  scopes: [GMAIL_READONLY_SCOPE],
  createdAt: "2026-12-12T12:00:00.000Z",
  updatedAt: "2026-12-12T12:00:00.000Z",
  revokedAt: null,
};

it.effect(
  "returns only stable label IDs and names and rejects ambiguous or incomplete responses",
  () =>
    Effect.gen(function* () {
      const read = (status: number, body: unknown) =>
        makeGmailLabelsExchange((href, headers) => {
          const url = new URL(href);
          expect(url.origin + url.pathname).toBe(
            "https://gmail.googleapis.com/gmail/v1/users/me/labels",
          );
          expect([...url.searchParams]).toEqual([["fields", "labels(id,name)"]]);
          expect(headers.authorization).toBe("Bearer synthetic.test-token");
          return reply(status, JSON.stringify(body));
        })(labelsRequest, Effect.succeed(mailAccount), token());
      const label = { id: "Label_123", name: "收件箱/客户" };
      expect(yield* read(200, { labels: [{ ...label, messagesTotal: 12 }] })).toEqual({
        ...labelsRequest,
        labels: [label],
      });
      expect(yield* read(200, { labels: [] })).toEqual({ ...labelsRequest, labels: [] });
      const names = ["  客户  ", " ", "x".repeat(224) + "😀", "y".repeat(226)];
      const labels = Array.from({ length: 10_000 }, (_, i) => ({
        id: `Label_${i}`,
        name: names[i] ?? `Mailbox ${i}`,
      }));
      const result = yield* read(200, { labels });
      expect(result.labels).toHaveLength(10_000);
      expect(result.labels.slice(0, 4)).toEqual([
        { id: "Label_0", name: "客户" },
        { id: "Label_1", name: "Label_1" },
        { id: "Label_2", name: "x".repeat(224) },
        { id: "Label_3", name: "y".repeat(225) },
      ]);
      expect(result.labels.at(-1)).toEqual(labels.at(-1));
      for (const body of [
        {},
        { labels: null },
        { labels: [], error: {} },
        { labels: [], nextPageToken: "partial" },
        { labels: [label, label] },
        { labels: [label, { ...label, id: "not/a/label" }] },
        { labels: [{ ...label, id: " Label_123" }] },
        { labels: [...labels, { ...label, id: "overflow" }] },
      ])
        expect((yield* Effect.flip(read(200, body))).reason).toBe("connection_failed");
      for (const status of [404, 429, 500])
        expect((yield* Effect.flip(read(status, { labels: [] }))).reason).toBe("connection_failed");
      expect((yield* Effect.flip(read(401, {}))).reason).toBe("token_rejected");
    }),
);

it.effect(
  "checks the selected mailbox and published grant before and after obtaining a label token",
  () =>
    Effect.gen(function* () {
      let calls = 0;
      let tokens = 0;
      const read = makeGmailLabelsExchange(() => {
        calls++;
        return reply(200, '{"labels":[]}');
      });
      for (const account of [
        null,
        { ...mailAccount, accountId: "other" },
        { ...mailAccount, credentialScopeKey: "wrong" },
        { ...mailAccount, connectorKind: "other" },
        { ...mailAccount, scopes: [] },
        { ...mailAccount, gmailGrantRevision: null },
        { ...mailAccount, gmailGrantRevision: 8 },
      ]) {
        const failure = yield* Effect.flip(
          read(
            labelsRequest,
            Effect.succeed(account),
            Effect.sync(() => {
              tokens++;
              return "unused";
            }),
          ),
        );
        expect(failure.reason).toBe("token_rejected");
      }
      expect(tokens).toBe(0);
      let current = mailAccount;
      const failure = yield* Effect.flip(
        read(
          labelsRequest,
          Effect.sync(() => current),
          Effect.sync(() => {
            current = { ...mailAccount, gmailGrantRevision: 8 };
            return "old";
          }),
        ),
      );
      expect(failure.reason).toBe("token_rejected");
      expect(calls).toBe(0);
    }),
);

it("builds only fixed Gmail read paths with individually encoded parameters", () => {
  expect(gmailReadUrl(profile)?.href).toBe(
    "https://gmail.googleapis.com/gmail/v1/users/me/profile",
  );
  expect(gmailReadUrl({ kind: "message", id: "m_1" })?.href).toBe(
    "https://gmail.googleapis.com/gmail/v1/users/me/messages/m_1?format=full",
  );
  expect(gmailReadUrl({ kind: "history", start: "9007199254741000", page: "Z/+=" })?.href).toBe(
    "https://gmail.googleapis.com/gmail/v1/users/me/history?startHistoryId=9007199254741000&maxResults=64&pageToken=Z%2F%2B%3D",
  );
  expect(gmailReadUrl({ kind: "message", id: "../attachments/a" })).toBeUndefined();
  expect(gmailReadUrl({ kind: "history", start: "01", page: null })).toBeUndefined();
  expect(gmailReadUrl({ kind: "list", limit: 17 })).toBeUndefined();
  expect(gmailReadUrl({ kind: "list", limit: 2, label: "A&next=B" })).toBeUndefined();
});

it.effect("uses a credential only inside its authorized account and never follows a redirect", () =>
  Effect.gen(function* () {
    const calls: string[] = [];
    const exchange = makeGmailObservationExchange({
      authorize: authorized,
      token,
      get: (url, headers) => {
        calls.push(url);
        expect(headers.authorization).toBe("Bearer synthetic.test-token");
        return reply(307, "", { location: "https://elsewhere.invalid/" });
      },
    });
    expect(yield* Effect.flip(exchange(config, "incorrect-scope", profile))).toEqual({
      _tag: "auth_failed",
    });
    expect(calls).toEqual([]);
    expect(yield* Effect.flip(exchange(config, scope, profile))).toEqual({
      _tag: "transient_unavailable",
    });
    expect(calls).toEqual(["https://gmail.googleapis.com/gmail/v1/users/me/profile"]);
  }),
);

it.effect("discards a just-fetched response if account authorization has since been lost", () =>
  Effect.gen(function* () {
    let active = true;
    const exchange = makeGmailObservationExchange({
      authorize: () =>
        Effect.suspend(() =>
          active ? Effect.void : Effect.fail({ _tag: "auth_failed" as const }),
        ),
      token,
      get: () => {
        active = false;
        return reply(200);
      },
    });
    expect(yield* Effect.flip(exchange(config, scope, profile))).toEqual({ _tag: "auth_failed" });
  }),
);

it.effect(
  "keeps throttling, authorization failures, missing history, and malformed responses distinct",
  () =>
    Effect.gen(function* () {
      const exchange = (status: number, body?: string, headers?: Record<string, string>) =>
        makeGmailObservationExchange({
          authorize: authorized,
          token,
          get: () => reply(status, body, headers),
        });
      expect(yield* exchange(200)(config, scope, profile)).toEqual({
        status: 200,
        body: { historyId: "840" },
      });
      expect(
        yield* exchange(404)(config, scope, { kind: "history", start: "800", page: null }),
      ).toEqual({ status: 404 });
      // A 403 without a structured credential reason is not proof of an invalid grant.
      expect(yield* Effect.flip(exchange(403)(config, scope, profile))).toEqual({
        _tag: "transient_unavailable",
      });
      expect(
        yield* Effect.flip(exchange(429, "", { "retry-after": "27" })(config, scope, profile)),
      ).toEqual({
        _tag: "rate_limited",
        retryAfterMs: 27_000,
      });
      expect(yield* Effect.flip(exchange(200, "bad JSON")(config, scope, profile))).toEqual({
        _tag: "transient_unavailable",
      });
    }),
);

it.effect("never sends a request if the grant is revoked while getting a token", () =>
  Effect.gen(function* () {
    let active = true;
    let trips = 0;
    const exchange = makeGmailObservationExchange({
      authorize: () =>
        Effect.suspend(() =>
          active ? Effect.void : Effect.fail({ _tag: "auth_failed" as const }),
        ),
      token: () => {
        active = false;
        return token();
      },
      get: () => {
        trips += 1;
        return reply(200);
      },
    });
    expect(yield* Effect.flip(exchange(config, scope, profile))).toEqual({ _tag: "auth_failed" });
    expect(trips).toBe(0);
  }),
);

it.effect("reports the cap distinctly and confines metadata fallback to scoped Gmail headers", () =>
  Effect.gen(function* () {
    const requests: URL[] = [];
    const exchange = makeGmailObservationExchange({
      authorize: authorized,
      token,
      get: (raw) => {
        const url = new URL(raw);
        requests.push(url);
        return url.searchParams.get("format") === "metadata"
          ? reply(200)
          : Effect.succeed({ status: 200, headers: {}, body: new Uint8Array(2 * 1024 * 1024 + 1) });
      },
    });
    expect(yield* Effect.flip(exchange(config, scope, { kind: "message", id: "large" }))).toEqual({
      _tag: "response_too_large",
    });
    expect(yield* exchange(config, scope, { kind: "message_metadata", id: "large" })).toEqual({
      status: 200,
      body: { historyId: "840" },
    });
    expect(requests[1]?.host).toBe("gmail.googleapis.com");
    expect(requests[1]?.pathname).toBe("/gmail/v1/users/me/messages/large");
    expect(requests[1]?.searchParams.get("fields")).toBe(
      "id,threadId,internalDate,labelIds,payload(headers)",
    );
    expect(requests[1]?.searchParams.getAll("metadataHeaders")).toEqual(["From", "Subject"]);
  }),
);

const googleError = (reason: string) =>
  JSON.stringify({ error: { code: 403, errors: [{ domain: "usageLimits", reason }] } });

it.effect("treats Gmail 403 rate limits and unclear 403s as retryable, not reauthorization", () =>
  Effect.gen(function* () {
    const exchange = (status: number, body: string, headers?: Record<string, string>) =>
      makeGmailObservationExchange({
        authorize: authorized,
        token,
        get: () => reply(status, body, headers),
      });
    for (const reason of ["rateLimitExceeded", "userRateLimitExceeded", "quotaExceeded"]) {
      expect(
        yield* Effect.flip(exchange(403, googleError(reason))(config, scope, profile)),
      ).toEqual({ _tag: "rate_limited" });
    }
    expect(
      yield* Effect.flip(
        exchange(403, googleError("rateLimitExceeded"), { "retry-after": "9" })(
          config,
          scope,
          profile,
        ),
      ),
    ).toEqual({ _tag: "rate_limited", retryAfterMs: 9_000 });
    expect(yield* Effect.flip(exchange(403, "")(config, scope, profile))).toEqual({
      _tag: "transient_unavailable",
    });
    expect(yield* Effect.flip(exchange(503, "")(config, scope, profile))).toEqual({
      _tag: "transient_unavailable",
    });
  }),
);

it.effect("keeps confirmed Gmail credential and permission failures as auth_failed", () =>
  Effect.gen(function* () {
    const exchange = (status: number, body: string) =>
      makeGmailObservationExchange({
        authorize: authorized,
        token,
        get: () => reply(status, body),
      });
    expect(
      yield* Effect.flip(
        exchange(403, googleError("insufficientPermissions"))(config, scope, profile),
      ),
    ).toEqual({ _tag: "auth_failed" });
    expect(yield* Effect.flip(exchange(401, "")(config, scope, profile))).toEqual({
      _tag: "auth_failed",
    });
    const refreshDown = makeGmailObservationExchange({
      authorize: authorized,
      token: () => Effect.fail({ _tag: "transient_unavailable" as const }),
      get: () => reply(200),
    });
    expect(yield* Effect.flip(refreshDown(config, scope, profile))).toEqual({
      _tag: "transient_unavailable",
    });
  }),
);
