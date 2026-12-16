import * as SqlClient from "effect/sql/SqlClient";
import {
  GoogleProfileAuthError,
  type GoogleProfile,
  GoogleSignInInput,
  type GoogleSignInResult,
  type GoogleSignOutResult,
} from "@exodus/contracts/host";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Base64Url from "effect/encoding/Base64Url";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import {
  GOOGLE_AUTHORIZE_URL,
  GOOGLE_TOKEN_URL,
  type GoogleCallback,
  listenGoogleCallback,
  respondToGoogleCallback,
} from "../../../platform/http/googleOAuthLoopback.ts";
import { ServerSecretStore } from "../../../platform/secrets/ServerSecretStoreTag.ts";

const isGoogleInput = Schema.is(GoogleSignInInput);
const CLIENT_ID_KEY = "google-profile-client-id";
const PROFILE_KEY = "google-profile";

const GOOGLE_ENDPOINTS = {
  tokenUrl: GOOGLE_TOKEN_URL,
  userInfoUrl: "https://openidconnect.googleapis.com/v1/userinfo",
};
const encoder = new TextEncoder();
const decoder = new TextDecoder();

const StoredProfile = Schema.Struct({
  binding: Schema.optionalKey(
    Schema.Struct({ localSubjectId: Schema.NonEmptyString, sub: Schema.NonEmptyString }),
  ),
  email: Schema.String.check(Schema.isNonEmpty()),
  displayName: Schema.optionalKey(Schema.String),
  photoUrl: Schema.optionalKey(Schema.String),
});
type StoredProfile = typeof StoredProfile.Type;
const storedProfileJson = Schema.fromJsonString(StoredProfile);
const decodeStoredProfile = Schema.decodeUnknownEffect(storedProfileJson);
const encodeStoredProfile = Schema.encodeEffect(storedProfileJson);

const GoogleUserInfo = Schema.Struct({
  sub: Schema.NonEmptyString,
  email: StoredProfile.fields.email,
  name: Schema.optionalKey(Schema.String),
  picture: Schema.optionalKey(Schema.String),
});
const GoogleToken = Schema.Struct({
  access_token: Schema.String.check(Schema.isNonEmpty()),
});

export class GoogleProfileAuth extends Context.Service<
  GoogleProfileAuth,
  {
    readonly getProfile: () => Effect.Effect<GoogleProfile, GoogleProfileAuthError>;
    readonly startSignIn: (
      input: GoogleSignInInput,
    ) => Effect.Effect<GoogleSignInResult, GoogleProfileAuthError>;
    readonly signOut: () => Effect.Effect<GoogleSignOutResult, GoogleProfileAuthError>;
  }
>()("@exodus/server/host/connection/auth/GoogleProfileAuth") {}

const listenerError = () =>
  new GoogleProfileAuthError({
    reason: "listener",
    detail: "Could not start the Google sign-in callback listener. Try signing in again.",
  });
const storageError = () =>
  new GoogleProfileAuthError({
    reason: "storage",
    detail: "Could not access the saved Google account on this host.",
  });

class GoogleExchangeError extends Schema.TaggedError<
  GoogleExchangeError,
  { readonly brand: unique symbol }
>()("GoogleExchangeError", {}) {}

const requestJson = Effect.fn("GoogleProfileAuth.requestJson")(function* (
  client: HttpClient.HttpClient,
  request: HttpClientRequest.HttpClientRequest,
) {
  return yield* client.execute(request).pipe(
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.flatMap((response) => response.json),
    Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
    Effect.withTracerEnabled(false),
    Effect.timeout("10 seconds"),
    Effect.mapError(() => new GoogleExchangeError()),
  );
});

const decodeGoogleToken = Schema.decodeUnknownEffect(GoogleToken);
const decodeGoogleUserInfo = Schema.decodeUnknownEffect(GoogleUserInfo);

const exchangeProfile = Effect.fn("GoogleProfileAuth.exchangeProfile")(
  function* (
    client: HttpClient.HttpClient,
    endpoints: typeof GOOGLE_ENDPOINTS,
    fields: Record<string, string>,
  ) {
    const tokenRequest = HttpClientRequest.post(endpoints.tokenUrl).pipe(
      HttpClientRequest.bodyUrlParams({ ...fields, grant_type: "authorization_code" }),
    );
    const token = yield* requestJson(client, tokenRequest).pipe(Effect.flatMap(decodeGoogleToken));
    const userInfoRequest = HttpClientRequest.get(endpoints.userInfoUrl, {
      headers: { Authorization: `Bearer ${token.access_token}` },
    });
    const user = yield* requestJson(client, userInfoRequest).pipe(
      Effect.flatMap(decodeGoogleUserInfo),
      Effect.mapError(() => new GoogleExchangeError()),
    );
    return {
      email: user.email,
      ...(user.name ? { displayName: user.name } : {}),
      ...(user.picture && URL.canParse(user.picture) && new URL(user.picture).protocol === "https:"
        ? { photoUrl: user.picture }
        : {}),
      sub: user.sub,
    };
  },
  Effect.mapError(() => new GoogleExchangeError()),
);

interface OAuthConfig {
  readonly clientId?: string;
  readonly clientSecret?: Redacted.Redacted<string>;
  readonly endpoints: typeof GOOGLE_ENDPOINTS;
}

const make = Effect.fn("GoogleProfileAuth.make")(function* (config: OAuthConfig) {
  const scope = yield* Effect.scope;
  const sql = yield* SqlClient.SqlClient;
  const [owner] = yield* sql<{
    id: string;
  }>`SELECT subject_id AS id FROM exodus_local_subject WHERE owner='user'`;
  if (!owner) return yield* storageError();
  const localSubjectId = owner.id;
  const secrets = yield* ServerSecretStore;
  const httpClient = yield* HttpClient.HttpClient;
  const random = yield* SecureRandom.SecureRandom;
  const digest = yield* Digest.Digest;
  const lock = yield* Semaphore.make(1);
  let signInFailure: GoogleProfile["signInFailure"];
  let pending: { readonly id: string; readonly cancel: Deferred.Deferred<void> } | null = null;

  const read = (key: string) =>
    secrets
      .get(key)
      .pipe(
        Effect.map(Option.map((bytes) => decoder.decode(bytes))),
        Effect.mapError(storageError),
      );
  const write = (key: string, value: string) =>
    secrets.set(key, encoder.encode(value)).pipe(Effect.mapError(storageError));
  const readClientId = read(CLIENT_ID_KEY).pipe(
    Effect.map((saved) => {
      const clientId = config.clientId ?? Option.getOrUndefined(saved);
      return clientId && isGoogleInput({ clientId }) ? clientId : undefined;
    }),
  );
  const cancelPending = Effect.sync(() => {
    if (pending) Deferred.doneUnsafe(pending.cancel, Effect.void);
    pending = null;
    signInFailure = undefined;
  });

  const getProfile = Effect.fn("GoogleProfileAuth.getProfile")(function* () {
    const clientId = yield* readClientId;
    const saved = yield* read(PROFILE_KEY);
    const profile = Option.isSome(saved)
      ? yield* decodeStoredProfile(saved.value).pipe(Effect.mapError(storageError))
      : undefined;
    return {
      configured: Boolean(clientId),
      clientIdConfigured: Boolean(clientId),
      localSubjectId,
      signedIn: profile?.binding?.localSubjectId === localSubjectId,
      linkState: !profile
        ? ("unlinked" as const)
        : profile.binding?.localSubjectId === localSubjectId
          ? ("linked" as const)
          : ("profile_only" as const),
      ...(signInFailure ? { signInFailure } : {}),
      ...(profile && (!profile.binding || profile.binding.localSubjectId === localSubjectId)
        ? {
            email: profile.email,
            ...(profile.displayName ? { displayName: profile.displayName } : {}),
            ...(profile.photoUrl ? { photoUrl: profile.photoUrl } : {}),
          }
        : {}),
    };
  }, lock.withPermits(1));

  const startSignIn = Effect.fn("GoogleProfileAuth.startSignIn")(function* (
    input: GoogleSignInInput,
  ) {
    const clientId = input.clientId ?? (yield* readClientId);
    if (!clientId || !isGoogleInput({ clientId })) {
      return yield* new GoogleProfileAuthError({
        reason: "unconfigured",
        detail:
          "Provide a Google OAuth Desktop client ID or set EXODUS_GOOGLE_OAUTH_CLIENT_ID on this host.",
      });
    }

    const sessionId = yield* random.uuidV4();
    const state = Base64Url.encode(yield* random.randomBytes(32));
    const verifier = Base64Url.encode(yield* random.randomBytes(32));
    const challenge = Base64Url.encode(
      yield* digest.digest(Digest.sha256, encoder.encode(verifier)),
    );
    const callback = yield* Deferred.make<GoogleCallback>();
    const cancel = yield* Deferred.make<void>();
    const ready = yield* Deferred.make<GoogleSignInResult, GoogleProfileAuthError>();
    if (input.clientId !== undefined) yield* write(CLIENT_ID_KEY, input.clientId);
    yield* cancelPending;
    pending = { id: sessionId, cancel };

    const failAttempt = (reason: NonNullable<GoogleProfile["signInFailure"]>["reason"]) => {
      if (pending?.id === sessionId) signInFailure = { sessionId, reason };
    };
    const flow = Effect.gen(function* () {
      const { redirectUri, bindState } = yield* listenGoogleCallback(() => state, callback).pipe(
        Effect.mapError(listenerError),
      );
      yield* bindState(state).pipe(Effect.mapError(listenerError));
      const authUrl = new URL(GOOGLE_AUTHORIZE_URL);
      authUrl.search = new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri,
        response_type: "code",
        scope: "openid email profile",
        code_challenge: challenge,
        code_challenge_method: "S256",
        state,
      }).toString();
      yield* Deferred.succeed(ready, { authUrl: authUrl.href, sessionId, redirectUri });
      const received = yield* Deferred.await(callback).pipe(Effect.timeoutOption("3 minutes"));
      if (Option.isNone(received)) return failAttempt("timeout");
      const { code, response } = received.value;
      if (!code) {
        failAttempt("declined");
        yield* Effect.sync(() =>
          respondToGoogleCallback(
            response,
            400,
            "Google sign-in was declined. Return to Exodus to try again.",
          ),
        );
        return;
      }
      const result = yield* exchangeProfile(httpClient, config.endpoints, {
        code,
        client_id: clientId,
        redirect_uri: redirectUri,
        code_verifier: verifier,
        ...(clientId === config.clientId && config.clientSecret
          ? { client_secret: Redacted.value(config.clientSecret) }
          : {}),
      }).pipe(
        Effect.flatMap((profile) =>
          lock.withPermits(1)(
            Effect.gen(function* () {
              if (pending?.id !== sessionId) return false;
              // The access token is used once for userinfo. Only the profile is durable.
              const { sub, ...display } = profile;
              yield* write(
                PROFILE_KEY,
                yield* encodeStoredProfile({ ...display, binding: { localSubjectId, sub } }),
              );
              return true;
            }),
          ),
        ),
        Effect.catch((error) =>
          Effect.sync(() => {
            failAttempt(error._tag === "GoogleExchangeError" ? "exchange" : "storage");
            return false;
          }),
        ),
      );
      yield* Effect.sync(() =>
        respondToGoogleCallback(
          response,
          result ? 200 : 502,
          result
            ? "Google account connected. You can close this tab and return to Exodus."
            : "Google sign-in could not be completed. Return to Exodus to try again.",
        ),
      );
    }).pipe(
      Effect.scoped,
      Effect.interruptible,
      Effect.raceFirst(Deferred.await(cancel)),
      Effect.catchTags({ GoogleProfileAuthError: (error) => Deferred.fail(ready, error) }),
      Effect.ensuring(
        Effect.sync(() => {
          Deferred.doneUnsafe(ready, Effect.fail(listenerError()));
          if (pending?.id === sessionId) pending = null;
        }),
      ),
    );

    yield* Effect.forkIn(flow, scope);
    return yield* Deferred.await(ready);
  }, lock.withPermits(1));

  const signOut = Effect.fn("GoogleProfileAuth.signOut")(function* () {
    yield* cancelPending;
    yield* secrets.remove(PROFILE_KEY).pipe(Effect.mapError(storageError));
    return { signedIn: false } as const;
  }, lock.withPermits(1));

  return GoogleProfileAuth.of({ getProfile, startSignIn, signOut });
});

export const layer = (testConfig?: OAuthConfig) =>
  Layer.effect(
    GoogleProfileAuth,
    testConfig
      ? make(testConfig)
      : Effect.gen(function* () {
          const clientId = Option.getOrUndefined(
            yield* Config.option(Config.String("EXODUS_GOOGLE_OAUTH_CLIENT_ID")),
          )?.trim();
          const clientSecret = Option.getOrUndefined(
            yield* Config.option(Config.Redacted("EXODUS_GOOGLE_OAUTH_CLIENT_SECRET")),
          );
          return yield* make({
            ...(clientId ? { clientId } : {}),
            ...(clientSecret ? { clientSecret } : {}),
            endpoints: GOOGLE_ENDPOINTS,
          });
        }),
  );
