// @effect-diagnostics nodeBuiltinImport:off - Local loopback callback server for desktop OAuth.
import type * as NodeHttp from "node:http";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import {
  callbackUri,
  normalizeCallbackPath,
  openOAuthLoopback,
  respond,
} from "@exodus/shared/desktopGoogleCallback";
import { DesktopGoogleCallbacks } from "./desktopGoogleCallbacks.ts";

export const GOOGLE_AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";

export type OAuthCallback = {
  readonly code: string | null;
  readonly iss?: string;
  readonly response: NodeHttp.ServerResponse | ((status: number) => void);
};

export type GoogleCallback = OAuthCallback;

export function respondToOAuthCallback(
  response: OAuthCallback["response"],
  status: number,
  body: string,
  title?: string,
) {
  if (typeof response === "function") return response(status);
  respond(response, status, body, title);
}

export function respondToGoogleCallback(
  response: GoogleCallback["response"],
  status: number,
  body: string,
) {
  respondToOAuthCallback(response, status, body);
}

export const listenOAuthCallback = Effect.fn("OAuth.listen")(function* (options: {
  readonly provider?: string;
  readonly callbackPath?: string;
  readonly timeoutMs?: number;
  readonly state: () => string | undefined;
  readonly callback: Deferred.Deferred<OAuthCallback>;
}) {
  const callbackPath = normalizeCallbackPath(options.callbackPath);
  if (!callbackPath) return yield* Effect.fail("callback_unavailable" as const);
  const accept = (
    delivery: { readonly code: string | null; readonly iss?: string },
    response: OAuthCallback["response"],
  ) => {
    const payload: OAuthCallback = {
      code: delivery.code,
      ...(delivery.iss !== undefined ? { iss: delivery.iss } : {}),
      response,
    };
    if (!Deferred.doneUnsafe(options.callback, Effect.succeed(payload))) {
      respondToOAuthCallback(response, 409, "This authorization callback was already used.");
    }
  };
  const desktop = yield* DesktopGoogleCallbacks;
  if (desktop) {
    return yield* desktop({
      ...(options.provider !== undefined ? { provider: options.provider } : {}),
      callbackPath,
      currentState: options.state,
      accept,
    });
  }

  const opened = yield* Deferred.make<number, "callback_unavailable">();
  yield* Effect.acquireRelease(
    Effect.sync(() =>
      openOAuthLoopback({
        ...(options.provider !== undefined ? { provider: options.provider } : {}),
        callbackPath,
        ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
        validState: (value) => value === options.state(),
        receive: ({ code, iss, response }) =>
          accept({ code, ...(iss !== undefined ? { iss } : {}) }, response),
        ready: (port) => Deferred.doneUnsafe(opened, Effect.succeed(port)),
        failed: () => Deferred.doneUnsafe(opened, Effect.fail("callback_unavailable" as const)),
      }),
    ),
    (close) => Effect.sync(() => close()),
  );
  return {
    redirectUri: callbackUri(yield* Deferred.await(opened), callbackPath),
    bindState: (value: string) =>
      value && value === options.state()
        ? Effect.void
        : Effect.fail("callback_unavailable" as const),
  };
});

export const listenGoogleCallback = Effect.fn("GoogleOAuth.listen")(function* (
  state: () => string | undefined,
  callback: Deferred.Deferred<GoogleCallback>,
) {
  return yield* listenOAuthCallback({
    provider: "Google",
    state,
    callback,
  });
});
