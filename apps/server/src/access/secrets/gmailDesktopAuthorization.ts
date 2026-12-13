import {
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
type Attempt = { readonly accountId: string; readonly cancel: Deferred.Deferred<void> };
const rejected = (reason: ExternalAccountRejected["reason"]) =>
  new ExternalAccountRejected({ reason });

const receiveGmailCallback = Effect.fn("GmailDesktop.receive")(function* (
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
  if (!code || code.length > 2048) {
    respondToGoogleCallback(
      response,
      400,
      "Gmail authorization was declined. Return to Exodus to try again.",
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
      ? "Gmail connected. You can close this tab and return to Exodus."
      : "Gmail could not be connected. Return to Exodus to try again.",
  );
});

const isDesktopClient = (id: string | undefined): id is string =>
  id !== undefined && id.length <= 256 && /^[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/.test(id);

/** OAuth client IDs identify apps, not users. Never reuse a Personal Center client, scope or token. */
export const makeGmailDesktopAuthorization = Effect.fn("GmailDesktop.make")(function* (
  tokens: OAuthTokenManager["Service"],
  get: (id: string) => Effect.Effect<ExternalAccountPublic | null, ExternalAccountRejected>,
) {
  const configured = Option.getOrUndefined(
    yield* Config.option(Config.String("EXODUS_GMAIL_OAUTH_CLIENT_ID")).pipe(
      Effect.orElseSucceed(() => Option.none<string>()),
    ),
  )?.trim();
  const scope = yield* Effect.scope;
  const lock = yield* Semaphore.make(1);
  let active: Attempt | undefined;
  const beginAuthorization = Effect.fn("GmailDesktop.begin")(function* (request: Request) {
    const { accountId } = request;
    if (active?.accountId === accountId) return yield* rejected("conflict");
    if (!("callback" in request)) return yield* tokens.beginAuthorization(request);
    if (active) return yield* rejected("conflict");
    const clientId = request.clientId ?? configured;
    if (!isDesktopClient(clientId)) return yield* rejected("invalid_request");
    const account = yield* get(accountId);
    if (
      !account ||
      account.connectorKind !== GMAIL_CONNECTOR_KIND ||
      account.status !== "pending" ||
      account.scopes.length !== 1 ||
      account.scopes[0] !== GMAIL_READONLY_SCOPE
    )
      return yield* rejected("invalid_request");

    const ready = yield* Deferred.make<
      typeof ExternalAccountBeginAuthorizationResponse.Type,
      ExternalAccountRejected
    >();
    const attempt = { accountId, cancel: yield* Deferred.make<void>() };
    let state: string | undefined;
    const flow = Effect.gen(function* () {
      const callback = yield* Deferred.make<GoogleCallback>();
      const redirectUri = yield* listenGoogleCallback(() => state, callback).pipe(
        Effect.mapError(() => rejected("connection_failed")),
      );
      const started = yield* tokens.beginAuthorization({
        accountId,
        clientId,
        redirectUri,
        authorizeUrl: GOOGLE_AUTHORIZE_URL,
        tokenUrl: GOOGLE_TOKEN_URL,
        scopes: [GMAIL_READONLY_SCOPE],
      });
      state = started.state;
      yield* Deferred.succeed(ready, started);
      yield* receiveGmailCallback(attempt, state, callback, tokens);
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
    status: Effect.sync(() => ({
      configured: isDesktopClient(configured),
      waitingFor: active?.accountId ?? null,
    })),
    beginAuthorization,
    cancel: Effect.fn("GmailDesktop.cancel")(function* (accountId: string) {
      if (active?.accountId === accountId) yield* Deferred.succeed(active.cancel, undefined);
    }),
  };
});
