import {
  AuthAccessTokenType,
  authScopeResponse,
  type AuthAccessTokenResult,
  type AuthBrowserSessionResult,
  type AuthClientMetadata,
  type AuthEnvironmentScope,
  type AuthSessionState,
} from "@exodus/contracts/access";
import { encodeOAuthScope } from "@exodus/shared/oauthScope";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
import {
  CLOUD_CONNECT_SUBJECT,
  EnvironmentAuth,
  ServerAuthAuthenticatedAccessTokenIssueError,
  ServerAuthAuthenticatedSessionIssueError,
  ServerAuthConnectApprovalPendingError,
  ServerAuthConnectDevicesError,
  ServerAuthInternalError,
  ServerAuthInvalidCredentialError,
  ServerAuthScopeNotGrantedError,
  ServerAuthSessionCredentialValidationError,
  isServerAuthCredentialError,
  isServerAuthInternalError,
} from "../../../protocol/auth/EnvironmentAuthTag.ts";
import * as PairingGrantStore from "../store/PairingGrantStore.ts";
import * as SessionStore from "../store/SessionStore.ts";
import { desktopBootstrapSessionOptions } from "../localDesktopOwner.ts";
import {
  type makeAuthContext,
  type makeRequestIdentity,
  mapSessionVerificationErrors,
  type BootstrapExchangeResult,
  toBootstrapExchangeError,
  toSessionVerificationError,
} from "./RequestAuthentication.ts";

// A device pairing with its DPoP key renews the session itself, so the token can be short and
// the device stays signed in while used. One idle for the whole window pairs again.
const RENEWABLE_ACCESS_TOKEN_TTL = Duration.hours(1);

const RENEWABLE_SESSION_WINDOW = Duration.days(30);

const PAIRING_LINK_SUBJECT = "one-time-token";

export const makeBrowserSessions = (
  {
    localSubjectId,
    descriptor,
    devAuth,
    sessions,
    bootstrapCredentials,
  }: Effect.Success<ReturnType<typeof makeAuthContext>>,
  { authenticateRequest }: ReturnType<typeof makeRequestIdentity>,
) => {
  const getSessionState: EnvironmentAuth["Service"]["getSessionState"] = (request) =>
    authenticateRequest(request).pipe(
      Effect.map(
        (session) =>
          ({
            authenticated: true,
            localSubjectId,
            auth: descriptor,
            ...authScopeResponse(session.scopes),
            sessionMethod: session.method,
            ...(session.expiresAt ? { expiresAt: DateTime.toUtc(session.expiresAt) } : {}),
          }) satisfies AuthSessionState,
      ),
      Effect.catchIf(isServerAuthCredentialError, () =>
        Effect.succeed({
          authenticated: false,
          auth: descriptor,
        } satisfies AuthSessionState),
      ),
      Effect.withSpan("EnvironmentAuth.getSessionState"),
    );

  const createBrowserSession: EnvironmentAuth["Service"]["createBrowserSession"] = Effect.fn(
    "EnvironmentAuth.createBrowserSession",
  )(function* (credential, requestMetadata, previousSessionToken) {
    if (devAuth?.matches(credential)) {
      return yield* sessions.verify(credential).pipe(
        mapSessionVerificationErrors,
        Effect.flatMap((session) =>
          DateTime.now.pipe(
            Effect.map(
              (now) =>
                ({
                  response: {
                    authenticated: true,
                    ...authScopeResponse(session.scopes),
                    sessionMethod: session.method,
                    expiresAt: DateTime.toUtc(DateTime.add(now, { days: 30 })),
                  } satisfies AuthBrowserSessionResult,
                  sessionToken: credential,
                  cookieName: devAuth.cookieName,
                  expireNormalCookie: true,
                }) satisfies BootstrapExchangeResult,
            ),
          ),
        ),
        Effect.withSpan("EnvironmentAuth.createBrowserSession"),
      );
    }
    const previousSession =
      previousSessionToken === undefined
        ? undefined
        : yield* sessions.verify(previousSessionToken).pipe(
            Effect.catchIf(SessionStore.isSessionCredentialInvalidError, () => Effect.void),
            Effect.mapError((cause) => new ServerAuthSessionCredentialValidationError({ cause })),
          );
    const grant = yield* bootstrapCredentials
      .consume(credential)
      .pipe(Effect.mapError(toBootstrapExchangeError));
    const session = yield* sessions
      .issue({
        method: "browser-session-cookie",
        subject: grant.subject,
        scopes: grant.scopes,
        ...(previousSession?.method === "browser-session-cookie"
          ? { replaceSessionId: previousSession.sessionId }
          : {}),
        client: {
          ...requestMetadata,
          ...(grant.label ? { label: grant.label } : {}),
        },
      })
      .pipe(Effect.mapError((cause) => new ServerAuthAuthenticatedSessionIssueError({ cause })));
    return {
      response: {
        authenticated: true,
        ...authScopeResponse(session.scopes),
        sessionMethod: session.method,
        expiresAt: DateTime.toUtc(session.expiresAt),
      } satisfies AuthBrowserSessionResult,
      sessionToken: session.token,
    } satisfies BootstrapExchangeResult;
  });
  return { getSessionState, createBrowserSession };
};

// Untraced setup runs once during service construction.
export const makeBootstrapGrants = Effect.fnUntraced(function* ({
  devAuth,
  bootstrapCredentials,
  sessions,
}: Effect.Success<ReturnType<typeof makeAuthContext>>) {
  const recordConnectRequest = (pairingLinkId: string, client: AuthClientMetadata | undefined) =>
    client === undefined
      ? Effect.void
      : bootstrapCredentials
          .recordConnectRequestClient(pairingLinkId, client)
          .pipe(Effect.mapError((cause) => new ServerAuthConnectDevicesError({ cause })));
  type ResolvedBootstrapGrant = Pick<
    PairingGrantStore.BootstrapGrant,
    "scopes" | "subject" | "label"
  > & {
    readonly method: PairingGrantStore.BootstrapGrant["method"] | "reusable-dev-token";
  };
  const resolveBootstrapGrant = (
    credential: string,
    input?: {
      readonly proofKeyThumbprint?: string;
      readonly requestedScopes?: ReadonlyArray<AuthEnvironmentScope>;
      readonly requiredScopes?: ReadonlyArray<AuthEnvironmentScope>;
      readonly allowedSubject?: string;
      /** Shown to approvers when the credential waits on T3 Connect device approval. */
      readonly requestMetadata?: AuthClientMetadata;
    },
  ): Effect.Effect<
    ResolvedBootstrapGrant,
    | ServerAuthInvalidCredentialError
    | ServerAuthInternalError
    | ServerAuthScopeNotGrantedError
    | ServerAuthConnectApprovalPendingError
  > => {
    if (!devAuth?.matches(credential)) {
      return bootstrapCredentials.consume(credential, input).pipe(
        Effect.catchTags({
          BootstrapCredentialConnectApprovalPendingError: (pending) =>
            recordConnectRequest(pending.pairingLinkId, input?.requestMetadata).pipe(
              Effect.andThen(Effect.fail(new ServerAuthConnectApprovalPendingError({}))),
            ),
        }),
        Effect.mapError((cause) =>
          cause._tag === "BootstrapCredentialScopeNotGrantedError"
            ? new ServerAuthScopeNotGrantedError({})
            : cause._tag === "ServerAuthConnectApprovalPendingError" ||
                cause._tag === "ServerAuthConnectDevicesError"
              ? cause
              : toBootstrapExchangeError(cause),
        ),
      );
    }
    return sessions.verify(credential).pipe(
      mapSessionVerificationErrors,
      Effect.filterOrFail(
        (session) =>
          input?.requiredScopes === undefined ||
          input.requiredScopes.every((scope) => session.scopes.includes(scope)),
        () => new ServerAuthScopeNotGrantedError({}),
      ),
      Effect.map(
        (session) =>
          ({
            method: "reusable-dev-token",
            scopes: session.scopes,
            subject: "reusable-dev-token-child",
          }) satisfies ResolvedBootstrapGrant,
      ),
    );
  };

  // T3 Connect credential issuance, DPoP exchanges and device revocation take turns. Two mints
  // at once would open two requests with one code, and a revoke landing between an exchange
  // spending its credential and trusting the key would be undone by that exchange.
  const connectTrustLock = yield* Semaphore.make(1);
  return { resolveBootstrapGrant, connectTrustLock };
});

export const makeAccessTokens = (
  { sessions, bootstrapCredentials, config }: Effect.Success<ReturnType<typeof makeAuthContext>>,
  {
    resolveBootstrapGrant,
    connectTrustLock,
  }: Effect.Success<ReturnType<typeof makeBootstrapGrants>>,
) => {
  const toAccessTokenResult = (session: SessionStore.IssuedSession) =>
    DateTime.now.pipe(
      Effect.map(
        (now) =>
          ({
            access_token: session.token,
            issued_token_type: AuthAccessTokenType,
            token_type: session.proofKeyThumbprint ? "DPoP" : "Bearer",
            expires_in: Math.max(
              0,
              Math.floor((session.expiresAt.epochMilliseconds - now.epochMilliseconds) / 1000),
            ),
            scope: encodeOAuthScope(session.scopes),
          }) satisfies AuthAccessTokenResult,
      ),
    );

  const renewAccessToken: EnvironmentAuth["Service"]["renewAccessToken"] = Effect.fn(
    "EnvironmentAuth.renewAccessToken",
  )(function* (accessToken, proofKeyThumbprint, consumeProof) {
    const session = yield* sessions
      .renew(accessToken, {
        proofKeyThumbprint,
        ttl: RENEWABLE_ACCESS_TOKEN_TTL,
        renewalWindow: RENEWABLE_SESSION_WINDOW,
        consumeProof,
      })
      .pipe(
        Effect.mapError((cause) =>
          isServerAuthCredentialError(cause) || isServerAuthInternalError(cause)
            ? cause
            : toSessionVerificationError(cause),
        ),
      );
    return yield* toAccessTokenResult(session);
  });

  const exchangeBootstrapCredentialForAccessToken: EnvironmentAuth["Service"]["exchangeBootstrapCredentialForAccessToken"] =
    (credential, requestedScopes, requestMetadata, input) => {
      return resolveBootstrapGrant(credential, {
        ...input,
        requestMetadata,
        ...(requestedScopes !== undefined ? { requestedScopes } : {}),
      }).pipe(
        // Every T3 Connect key that gets in is remembered, so turning approval on later
        // keeps the devices already in use and lists them for review.
        Effect.tap((grant) =>
          grant.subject === CLOUD_CONNECT_SUBJECT && input?.proofKeyThumbprint
            ? bootstrapCredentials
                .trustConnectDevice(input.proofKeyThumbprint, requestMetadata)
                .pipe(Effect.mapError((cause) => new ServerAuthConnectDevicesError({ cause })))
            : Effect.void,
        ),
        Effect.flatMap((grant) =>
          Effect.gen(function* () {
            const grantedScopes =
              requestedScopes === undefined
                ? grant.scopes
                : [...new Set(requestedScopes)].filter((scope) => grant.scopes.includes(scope));
            if (grantedScopes.length === 0) {
              return yield* new ServerAuthScopeNotGrantedError({});
            }
            // Plain DPoP pairing renews; T3 Connect, CLI, desktop and peer tokens keep their own lifetimes.
            const renewable =
              input?.proofKeyThumbprint !== undefined &&
              grant.method === "one-time-token" &&
              grant.subject === PAIRING_LINK_SUBJECT;
            return yield* sessions
              .issue({
                method: input?.proofKeyThumbprint ? "dpop-access-token" : "bearer-access-token",
                subject: grant.subject,
                scopes: grantedScopes,
                ...(input?.proofKeyThumbprint
                  ? {
                      proofKeyThumbprint: input.proofKeyThumbprint,
                      ttl: renewable ? RENEWABLE_ACCESS_TOKEN_TTL : Duration.hours(1),
                    }
                  : {}),
                ...(renewable ? { renewalWindow: RENEWABLE_SESSION_WINDOW } : {}),
                ...desktopBootstrapSessionOptions(config, grant.method, input?.proofKeyThumbprint),
                client: {
                  ...requestMetadata,
                  ...(grant.label ? { label: grant.label } : {}),
                },
              })
              .pipe(
                Effect.mapError(
                  (cause) => new ServerAuthAuthenticatedAccessTokenIssueError({ cause }),
                ),
              );
          }),
        ),
        Effect.flatMap(toAccessTokenResult),
        (exchange) =>
          input?.proofKeyThumbprint ? connectTrustLock.withPermits(1)(exchange) : exchange,
        Effect.withSpan("EnvironmentAuth.exchangeBootstrapCredentialForAccessToken"),
      );
    };
  return { exchangeBootstrapCredentialForAccessToken, renewAccessToken };
};
