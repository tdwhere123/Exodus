// @effect-diagnostics nodeBuiltinImport:off - This private loopback listener never logs OAuth callback URLs.
import * as NodeHttp from "node:http";

import {
  GoogleProfileAuthError,
  type GoogleProfile,
  type GoogleSignInInput,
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

import { ServerSecretStore } from "../../../platform/secrets/ServerSecretStoreTag.ts";

const CLIENT_ID_KEY = "google-profile-client-id";
const PROFILE_KEY = "google-profile";
const CALLBACK_HOST = "127.0.0.1";
const CALLBACK_PATH = "/callback";
const GOOGLE_ENDPOINTS = {
  tokenUrl: "https://oauth2.googleapis.com/token",
  userInfoUrl: "https://openidconnect.googleapis.com/v1/userinfo",
};
const encoder = new TextEncoder();
const decoder = new TextDecoder();

const StoredProfile = Schema.Struct({
  email: Schema.String.check(Schema.isNonEmpty()),
  displayName: Schema.optionalKey(Schema.String),
  photoUrl: Schema.optionalKey(Schema.String),
});
type StoredProfile = typeof StoredProfile.Type;
const storedProfileJson = Schema.fromJsonString(StoredProfile);
const decodeStoredProfile = Schema.decodeUnknownEffect(storedProfileJson);
const encodeStoredProfile = Schema.encodeEffect(storedProfileJson);

const GoogleUserInfo = Schema.Struct({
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

type Callback = {
  readonly code: string | null;
  readonly response: NodeHttp.ServerResponse;
};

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

function respond(response: NodeHttp.ServerResponse, status: number, body: string) {
  if (response.destroyed || response.writableEnded) return;
  response
    .writeHead(status, {
      "Cache-Control": "no-store",
      "Content-Type": "text/plain; charset=utf-8",
      "Referrer-Policy": "no-referrer",
      Connection: "close",
    })
    .end(body);
}

const listen = Effect.fn("GoogleProfileAuth.listen")(function* (
  state: string,
  callback: Deferred.Deferred<Callback>,
) {
  let accepted: NodeHttp.ServerResponse | undefined;
  const server = yield* Effect.acquireRelease(
    Effect.sync(() =>
      NodeHttp.createServer((request, response) => {
        const address = server.address();
        if (
          !address ||
          typeof address === "string" ||
          request.headers.host !== `${CALLBACK_HOST}:${address.port}` ||
          request.method !== "GET" ||
          !request.url?.startsWith(`${CALLBACK_PATH}?`)
        ) {
          respond(response, 404, "Unknown Google sign-in callback.");
          return;
        }
        const params = new URLSearchParams(request.url.slice(CALLBACK_PATH.length + 1));
        const code = params.get("code");
        const denied = params.has("error");
        if (
          params.getAll("state").length !== 1 ||
          params.get("state") !== state ||
          params.getAll("code").length > 1 ||
          (denied ? code !== null : !code)
        ) {
          respond(response, 400, "Invalid Google sign-in callback.");
          return;
        }
        if (Deferred.doneUnsafe(callback, Effect.succeed({ code, response }))) {
          accepted = response;
        } else {
          respond(response, 409, "This Google sign-in callback was already used.");
        }
      }),
    ),
    (server) =>
      Effect.sync(() => {
        if (accepted)
          respond(accepted, 409, "Google sign-in was canceled. Return to Exodus to try again.");
        server.close();
        server.closeIdleConnections();
      }),
  );
  server.setTimeout(15_000, (socket) => socket.destroy());
  return yield* Effect.callback<string, GoogleProfileAuthError>((resume) => {
    const onError = () => resume(Effect.fail(listenerError()));
    server.once("error", onError);
    server.listen(0, CALLBACK_HOST, () => {
      const address = server.address();
      resume(
        address && typeof address !== "string"
          ? Effect.succeed(`http://${CALLBACK_HOST}:${address.port}${CALLBACK_PATH}`)
          : Effect.fail(listenerError()),
      );
    });
    return Effect.sync(() => server.off("error", onError)).pipe(Effect.asVoid);
  });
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
    );
    return {
      email: user.email,
      ...(user.name ? { displayName: user.name } : {}),
      ...(user.picture && URL.canParse(user.picture) && new URL(user.picture).protocol === "https:"
        ? { photoUrl: user.picture }
        : {}),
    } satisfies StoredProfile;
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
  const secrets = yield* ServerSecretStore;
  const httpClient = yield* HttpClient.HttpClient;
  const random = yield* SecureRandom.SecureRandom;
  const digest = yield* Digest.Digest;
  const lock = yield* Semaphore.make(1);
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
    Effect.map((saved) => config.clientId || Option.getOrUndefined(saved)),
  );
  const cancelPending = Effect.sync(() => {
    if (pending) Deferred.doneUnsafe(pending.cancel, Effect.void);
    pending = null;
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
      signedIn: Boolean(profile),
      ...profile,
    };
  }, lock.withPermits(1));

  const startSignIn = Effect.fn("GoogleProfileAuth.startSignIn")(function* (
    input: GoogleSignInInput,
  ) {
    const clientId = input.clientId ?? (yield* readClientId);
    if (!clientId) {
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
    const callback = yield* Deferred.make<Callback>();
    const cancel = yield* Deferred.make<void>();
    const ready = yield* Deferred.make<GoogleSignInResult, GoogleProfileAuthError>();
    if (input.clientId !== undefined) yield* write(CLIENT_ID_KEY, input.clientId);
    yield* cancelPending;
    pending = { id: sessionId, cancel };

    const flow = Effect.gen(function* () {
      const redirectUri = yield* listen(state, callback);
      const authUrl = new URL("https://accounts.google.com/o/oauth2/v2/auth");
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
      const received = yield* Deferred.await(callback).pipe(Effect.timeoutOption("10 minutes"));
      if (Option.isNone(received)) return;
      const { code, response } = received.value;
      if (!code) {
        yield* Effect.sync(() =>
          respond(response, 400, "Google sign-in was declined. Return to Exodus to try again."),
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
              yield* write(PROFILE_KEY, yield* encodeStoredProfile(profile));
              return true;
            }),
          ),
        ),
        Effect.orElseSucceed(() => false),
      );
      yield* Effect.sync(() =>
        respond(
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
