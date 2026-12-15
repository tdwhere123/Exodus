// @effect-diagnostics nodeBuiltinImport:off - Native callback response type.
import type * as NodeHttp from "node:http";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import { callbackUri, openGoogleLoopback, respond } from "@exodus/shared/desktopGoogleCallback";
import { DesktopGoogleCallbacks } from "./desktopGoogleCallbacks.ts";

export const GOOGLE_AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";

export type GoogleCallback = {
  readonly code: string | null;
  readonly response: NodeHttp.ServerResponse | ((status: number) => void);
};

export function respondToGoogleCallback(
  response: GoogleCallback["response"],
  status: number,
  body: string,
) {
  if (typeof response === "function") return response(status);
  respond(response, status, body);
}

export const listenGoogleCallback = Effect.fn("GoogleOAuth.listen")(function* (
  state: () => string | undefined,
  callback: Deferred.Deferred<GoogleCallback>,
) {
  const accept = (code: string | null, response: GoogleCallback["response"]) => {
    if (!Deferred.doneUnsafe(callback, Effect.succeed({ code, response }))) {
      respondToGoogleCallback(response, 409, "This Google sign-in callback was already used.");
    }
  };
  const desktop = yield* DesktopGoogleCallbacks;
  if (desktop) return yield* desktop(state, accept);

  const opened = yield* Deferred.make<number, "callback_unavailable">();
  yield* Effect.acquireRelease(
    Effect.sync(() =>
      openGoogleLoopback({
        validState: (value) => value === state(),
        receive: (_, code, response) => accept(code, response),
        ready: (port) => Deferred.doneUnsafe(opened, Effect.succeed(port)),
        failed: () => Deferred.doneUnsafe(opened, Effect.fail("callback_unavailable" as const)),
      }),
    ),
    (close) => Effect.sync(() => close()),
  );
  return {
    redirectUri: callbackUri(yield* Deferred.await(opened)),
    bindState: (value: string) =>
      value && value === state() ? Effect.void : Effect.fail("callback_unavailable" as const),
  };
});
