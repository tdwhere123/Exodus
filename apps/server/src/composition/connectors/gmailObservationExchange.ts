import { GMAIL_CONNECTOR_KIND, GMAIL_READONLY_SCOPE } from "@exodus/connector-mail/definition";
import { classifyGoogleForbidden } from "@exodus/connector-calendar/collector";
import { gmailMessageId, gmailPageToken, historyId } from "@exodus/connector-mail/gmail";
import type { GmailExchange, GmailOperation } from "@exodus/connector-mail/gmail-sync";
import {
  ExternalAccountListGmailLabelsResponse,
  ExternalAccountRejected,
} from "@exodus/contracts/observation";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import {
  ExternalAccountRegistry,
  type GmailLabelsExchange,
} from "../../access/secrets/externalAccountRegistry.ts";
import {
  externalAccountCredentialScopeKey,
  OAuthTokenManager,
} from "../../access/secrets/oauthTokenManager.ts";
import {
  guardOutboundUrl,
  nodeOutboundLookup,
  pinnedOutboundFetch,
} from "../../platform/http/outboundUrlGuard.ts";

const origin = "https://gmail.googleapis.com";
const root = "/gmail/v1/users/me";
const authError = { _tag: "auth_failed" } as const;
const transient = { _tag: "transient_unavailable" } as const;
const tooLarge = { _tag: "response_too_large" } as const;
const maxResponseBytes = 2 * 1024 * 1024;
const deadlineMs = 5_000;

export function gmailReadUrl(operation: GmailOperation): URL | undefined {
  switch (operation.kind) {
    case "profile":
      return new URL(root + "/profile", origin);
    case "message":
    case "message_metadata": {
      if (!gmailMessageId(operation.id)) return undefined;
      const url = new URL(root + "/messages/" + encodeURIComponent(operation.id), origin);
      if (operation.kind === "message_metadata") {
        url.searchParams.set("format", "metadata");
        url.searchParams.set("fields", "id,threadId,internalDate,labelIds,payload(headers)");
        for (const name of ["From", "Subject"]) url.searchParams.append("metadataHeaders", name);
      } else {
        url.searchParams.set("format", "full");
      }
      return url;
    }
    case "list": {
      if (
        !Number.isInteger(operation.limit) ||
        operation.limit < 1 ||
        operation.limit > 16 ||
        (operation.label !== undefined && !/^[A-Za-z0-9_-]{1,100}$/.test(operation.label))
      ) {
        return undefined;
      }
      const url = new URL(root + "/messages", origin);
      url.searchParams.set("maxResults", String(operation.limit));
      if (operation.label !== undefined) url.searchParams.set("labelIds", operation.label);
      return url;
    }
    case "history": {
      if (
        !historyId(operation.start) ||
        (operation.page !== null && !gmailPageToken(operation.page))
      ) {
        return undefined;
      }
      const url = new URL(root + "/history", origin);
      url.searchParams.set("startHistoryId", operation.start);
      url.searchParams.set("maxResults", "64");
      if (operation.page !== null) url.searchParams.set("pageToken", operation.page);
      return url;
    }
  }
}

const authorizeGmailAccount = Effect.fn("GmailObservation.authorize")(function* (
  accountId: string,
  readAccount: ReturnType<ExternalAccountRegistry["Service"]["get"]>,
  expectedRevision?: number,
) {
  const account = yield* readAccount.pipe(Effect.mapError(() => authError));
  if (
    !account ||
    account.accountId !== accountId ||
    (expectedRevision !== undefined && account.gmailGrantRevision !== expectedRevision) ||
    account.status !== "active" ||
    account.connectorKind !== GMAIL_CONNECTOR_KIND ||
    account.credentialScopeKey !==
      externalAccountCredentialScopeKey(GMAIL_CONNECTOR_KIND, accountId) ||
    !account.scopes.includes(GMAIL_READONLY_SCOPE)
  ) {
    return yield* Effect.fail(authError);
  }
});

const authorizeGmailObservationAccount = Effect.fn("GmailObservation.authorizeObservation")(
  function* (accountId: string) {
    const accounts = Option.getOrUndefined(yield* Effect.serviceOption(ExternalAccountRegistry));
    if (!accounts) return yield* Effect.fail(authError);
    yield* authorizeGmailAccount(accountId, accounts.get(accountId));
  },
);

const tokenFailure = (error: ExternalAccountRejected) =>
  error.reason === "connection_failed" ? transient : authError;

const getToken = Effect.fn("GmailObservation.accessToken")(function* (accountId: string) {
  const tokens = Option.getOrUndefined(yield* Effect.serviceOption(OAuthTokenManager));
  if (!tokens) return yield* Effect.fail(authError);
  return yield* tokens.accessToken(accountId).pipe(Effect.mapError(tokenFailure));
});

type HttpResponse = {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Uint8Array;
};
interface ExchangeDependencies {
  readonly authorize: (accountId: string) => Effect.Effect<void, typeof authError>;
  readonly token: (accountId: string) => Effect.Effect<string, typeof authError | typeof transient>;
  readonly get: (
    url: string,
    headers: Readonly<Record<string, string>>,
  ) => Effect.Effect<HttpResponse, typeof transient | typeof tooLarge>;
}
const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));
const dependencies: ExchangeDependencies = {
  authorize: authorizeGmailObservationAccount,
  token: getToken,
  get: Effect.fn("GmailObservation.get")(
    function* (url: string, headers: Readonly<Record<string, string>>) {
      const guarded = yield* guardOutboundUrl(url, nodeOutboundLookup);
      return yield* pinnedOutboundFetch({
        url: guarded.url.href,
        addresses: guarded.addresses,
        method: "GET",
        headers,
        maxBytes: maxResponseBytes,
        deadlineMs,
      });
    },
    Effect.mapError((error) => (error.reason === "body" ? tooLarge : transient)),
  ),
};

export function makeGmailObservationExchange(
  deps: ExchangeDependencies = dependencies,
): GmailExchange {
  return Effect.fn("GmailObservation.exchange")(function* (config, credentialScopeKey, operation) {
    if (
      credentialScopeKey !==
      externalAccountCredentialScopeKey(GMAIL_CONNECTOR_KIND, config.accountId)
    ) {
      return yield* Effect.fail(authError);
    }
    const url = gmailReadUrl(operation);
    if (!url) return yield* Effect.fail(transient);
    return yield* readGmail(deps, config.accountId, url);
  });
}

const readGmail = Effect.fn("GmailObservation.read")(function* (
  deps: ExchangeDependencies,
  accountId: string,
  url: URL,
) {
  yield* deps.authorize(accountId);
  const token = yield* deps.token(accountId);
  if (!/^[A-Za-z0-9._~+/=-]+$/.test(token) || token.length > 8_192) {
    return yield* Effect.fail(authError);
  }
  // Refresh may have taken time; this check is also needed before using the refreshed token.
  yield* deps.authorize(accountId);
  const response = yield* deps.get(url.href, {
    accept: "application/json",
    authorization: "Bearer " + token,
  });
  yield* deps.authorize(accountId);
  if (response.status === 401) return yield* Effect.fail(authError);
  // Google also answers 403 for quota limits; only a structured credential reason is auth_failed.
  const forbidden = response.status === 403 ? classifyGoogleForbidden(response.body) : undefined;
  if (forbidden === "auth_failed") return yield* Effect.fail(authError);
  if (response.status === 429 || forbidden === "rate_limited") {
    const raw = response.headers["retry-after"];
    const retryAfterMs =
      raw && /^\d{1,8}$/.test(raw) ? Math.min(Number(raw), 86_400) * 1_000 : undefined;
    return yield* Effect.fail({
      _tag: "rate_limited" as const,
      ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
    });
  }
  if (response.status === 404) return { status: 404 as const };
  // Includes all redirects; never send the bearer credential to another URL.
  // Includes an unclassified 403, which is retried instead of demanding reauthorization.
  if (response.status !== 200) return yield* Effect.fail(transient);
  if (response.body.length > maxResponseBytes) return yield* Effect.fail(tooLarge);
  const decoded = yield* Effect.try({
    try: () => new TextDecoder("utf-8", { fatal: true }).decode(response.body),
    catch: () => transient,
  });
  const body = yield* decodeJson(decoded).pipe(Effect.mapError(() => transient));
  return { status: 200 as const, body };
});

const decodeLabels = Schema.decodeUnknownEffect(ExternalAccountListGmailLabelsResponse);

export function makeGmailLabelsExchange(get = dependencies.get): GmailLabelsExchange {
  return Effect.fn("GmailObservation.listLabels")(function* (request, account, token) {
    const url = new URL(root + "/labels", origin);
    url.searchParams.set("fields", "labels(id,name)");
    const unavailable = new ExternalAccountRejected({ reason: "connection_failed" });
    const response = yield* readGmail(
      {
        authorize: (id) => authorizeGmailAccount(id, account, request.gmailGrantRevision),
        token: () => token.pipe(Effect.mapError(tokenFailure)),
        get,
      },
      request.accountId,
      url,
    ).pipe(
      Effect.mapError((error) =>
        error._tag === "auth_failed"
          ? new ExternalAccountRejected({ reason: "token_rejected" })
          : unavailable,
      ),
    );
    if (response.status !== 200) return yield* unavailable;
    const body = response.body;
    if (
      !body ||
      typeof body !== "object" ||
      !("labels" in body) ||
      !Array.isArray(body.labels) ||
      body.labels.length > 10_000 ||
      "error" in body ||
      "nextPageToken" in body
    )
      return yield* unavailable;
    const labels = [];
    const ids = new Set<string>();
    for (const label of body.labels) {
      // Names are display text. Never normalize an identifier into a different mailbox filter.
      if (typeof label?.id !== "string" || label.id.trim() !== label.id || ids.has(label.id))
        return yield* unavailable;
      ids.add(label.id);
      const name =
        typeof label.name === "string"
          ? label.name
              .trim()
              .slice(0, 225)
              .replace(/[\uD800-\uDBFF]$/, "")
              .trimEnd()
          : "";
      labels.push({ id: label.id, name: name || label.id });
    }
    return yield* decodeLabels({ ...request, labels }).pipe(Effect.mapError(() => unavailable));
  });
}
