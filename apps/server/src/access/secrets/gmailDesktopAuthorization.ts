import {
  CALENDAR_GOOGLE_CONNECTOR_KIND,
  CALENDAR_GOOGLE_READONLY_SCOPE,
  ExternalAccountRejected,
  GMAIL_CONNECTOR_KIND,
  GMAIL_READONLY_SCOPE,
  type ExternalAccountBeginAuthorizationRequest,
  type ExternalAccountBeginAuthorizationResponse,
  type ExternalAccountPublic,
} from "@exodus/contracts/observation";
import * as Config from "effect/Config";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";

import {
  GOOGLE_AUTHORIZE_URL,
  GOOGLE_TOKEN_URL,
  type GoogleCallback,
  listenGoogleCallback,
  respondToGoogleCallback,
} from "../../platform/http/googleOAuthLoopback.ts";
import type { OAuthTokenManager } from "./oauthTokenManager.ts";

type Request = typeof ExternalAccountBeginAuthorizationRequest.Type;
type Attempt = {
  readonly calendar: boolean;
  readonly accountId: string;
  readonly cancel: Deferred.Deferred<void>;
};
const rejected = (reason: ExternalAccountRejected["reason"]) =>
  new ExternalAccountRejected({ reason });

const receiveGoogleCallback = Effect.fn("GoogleConnectorDesktop.receive")(function* (
  attempt: Attempt,
  state: string,
  callback: Deferred.Deferred<GoogleCallback>,
  tokens: OAuthTokenManager["Service"],
) {
  const received = yield* Deferred.await(callback).pipe(
    Effect.timeoutOption("10 minutes"),
    Effect.raceFirst(Deferred.await(attempt.cancel).pipe(Effect.as(Option.none<GoogleCallback>()))),
  );
  if (Option.isNone(received)) return;
  const { code, response } = received.value;
  const name = attempt.calendar ? "Google Calendar" : "Gmail";
  if (!code || code.length > 2048) {
    respondToGoogleCallback(
      response,
      400,
      `${name} authorization was declined. Return to Exodus to try again.`,
    );
    return;
  }
  const connected = yield* tokens
    .completeAuthorization({ accountId: attempt.accountId, state, code })
    .pipe(Effect.isSuccess);
  respondToGoogleCallback(
    response,
    connected ? 200 : 502,
    connected
      ? `${name} connected. You can close this tab and return to Exodus.`
      : `${name} could not be connected. Return to Exodus to try again.`,
  );
});

const isDesktopClient = (id: string | undefined): id is string =>
  id !== undefined && id.length <= 256 && /^[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/.test(id);

/** OAuth client IDs identify apps, not users. Never reuse a Personal Center client, scope or token. */
export const makeGoogleConnectorAuthorization = Effect.fn("GoogleConnectorDesktop.make")(function* (
  tokens: OAuthTokenManager["Service"],
  get: (id: string) => Effect.Effect<ExternalAccountPublic | null, ExternalAccountRejected>,
) {
  const client = (key: string) =>
    Config.option(Config.String(key)).pipe(
      Effect.orElseSucceed(() => Option.none<string>()),
      Effect.map((value) => Option.getOrUndefined(value)?.trim()),
    );
  const gmailClient = yield* client("EXODUS_GMAIL_OAUTH_CLIENT_ID");
  const calendarClient = yield* client("EXODUS_CALENDAR_OAUTH_CLIENT_ID");
  const scope = yield* Effect.scope;
  const lock = yield* Semaphore.make(1);
  let active: Attempt | undefined;
  const beginAuthorization = Effect.fn("GoogleConnectorDesktop.begin")(function* (
    request: Request,
  ) {
    const { accountId } = request;
    if (active?.accountId === accountId) return yield* rejected("conflict");
    if (!("callback" in request)) return yield* tokens.beginAuthorization(request);
    if (active) return yield* rejected("conflict");
    const calendar = request.callback === "calendar_desktop";
    const clientId = request.clientId ?? (calendar ? calendarClient : gmailClient);
    const expectedScope = calendar ? CALENDAR_GOOGLE_READONLY_SCOPE : GMAIL_READONLY_SCOPE;
    if (!isDesktopClient(clientId)) return yield* rejected("invalid_request");
    const account = yield* get(accountId);
    if (
      !account ||
      account.connectorKind !==
        (calendar ? CALENDAR_GOOGLE_CONNECTOR_KIND : GMAIL_CONNECTOR_KIND) ||
      (calendar && account.status !== "pending") ||
      account.status === "revoked" ||
      account.scopes.length !== 1 ||
      account.scopes[0] !== expectedScope
    )
      return yield* rejected("invalid_request");

    const ready = yield* Deferred.make<
      typeof ExternalAccountBeginAuthorizationResponse.Type,
      ExternalAccountRejected
    >();
    const attempt = { calendar, accountId, cancel: yield* Deferred.make<void>() };
    let state: string | undefined;
    const flow = Effect.gen(function* () {
      const callback = yield* Deferred.make<GoogleCallback>();
      const { redirectUri, bindState } = yield* listenGoogleCallback(() => state, callback).pipe(
        Effect.mapError(() => rejected("connection_failed")),
      );
      const started = yield* tokens.beginAuthorization({
        accountId,
        clientId,
        redirectUri,
        authorizeUrl: GOOGLE_AUTHORIZE_URL,
        tokenUrl: GOOGLE_TOKEN_URL,
        scopes: [expectedScope],
      });
      state = started.state;
      yield* bindState(state).pipe(Effect.mapError(() => rejected("connection_failed")));
      yield* Deferred.succeed(ready, started);
      yield* receiveGoogleCallback(attempt, state, callback, tokens);
    }).pipe(
      Effect.scoped,
      Effect.interruptible,
      Effect.catchTags({ external_account_rejected: (error) => Deferred.fail(ready, error) }),
      Effect.ensuring(
        Effect.gen(function* () {
          Deferred.doneUnsafe(ready, Effect.fail(rejected("connection_failed")));
          if (active === attempt) active = undefined;
          if (state)
            yield* tokens.discardPendingAuthorization(accountId, state).pipe(Effect.ignore);
        }),
      ),
    );
    yield* Effect.uninterruptible(
      Effect.suspend(() => {
        active = attempt;
        return Effect.forkIn(flow, scope);
      }),
    );
    return yield* Deferred.await(ready);
  }, lock.withPermits(1));
  return {
    gmailDesktop: Effect.sync(() => ({
      configured: isDesktopClient(gmailClient),
      waitingFor: active && !active.calendar ? active.accountId : null,
    })),
    calendarDesktop: Effect.sync(() => ({
      configured: isDesktopClient(calendarClient),
      waitingFor: active?.calendar ? active.accountId : null,
    })),
    isWaiting: (id: string) => active?.accountId === id,
    beginAuthorization,
    cancel: Effect.fn("GoogleConnectorDesktop.cancel")(function* (accountId: string) {
      if (active?.accountId === accountId) yield* Deferred.succeed(active.cancel, undefined);
    }),
  };
});
