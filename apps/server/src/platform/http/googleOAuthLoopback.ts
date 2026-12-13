// @effect-diagnostics nodeBuiltinImport:off - This private loopback listener never logs OAuth callback URLs.
import * as NodeHttp from "node:http";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";

export const GOOGLE_AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const CALLBACK_HOST = "127.0.0.1";
const CALLBACK_PATH = "/callback";

export type GoogleCallback = {
  readonly code: string | null;
  readonly response: NodeHttp.ServerResponse;
};

export function respondToGoogleCallback(
  response: NodeHttp.ServerResponse,
  status: number,
  body: string,
) {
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

export const listenGoogleCallback = Effect.fn("GoogleOAuth.listen")(function* (
  state: () => string | undefined,
  callback: Deferred.Deferred<GoogleCallback>,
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
          respondToGoogleCallback(response, 404, "Unknown Google sign-in callback.");
          return;
        }
        const params = new URLSearchParams(request.url.slice(CALLBACK_PATH.length + 1));
        const code = params.get("code");
        const denied = params.has("error");
        const expectedState = state();
        if (
          params.getAll("state").length !== 1 ||
          !expectedState ||
          params.get("state") !== expectedState ||
          params.getAll("code").length > 1 ||
          (denied ? code !== null : !code)
        ) {
          respondToGoogleCallback(response, 400, "Invalid Google sign-in callback.");
          return;
        }
        if (Deferred.doneUnsafe(callback, Effect.succeed({ code, response }))) {
          accepted = response;
        } else {
          respondToGoogleCallback(response, 409, "This Google sign-in callback was already used.");
        }
      }),
    ),
    (server) =>
      Effect.sync(() => {
        if (accepted)
          respondToGoogleCallback(
            accepted,
            409,
            "Google sign-in was canceled. Return to Exodus to try again.",
          );
        server.close();
        server.closeIdleConnections();
      }),
  );
  server.setTimeout(15_000, (socket) => socket.destroy());
  return yield* Effect.callback<string, "callback_unavailable">((resume) => {
    const onError = () => resume(Effect.fail("callback_unavailable" as const));
    server.once("error", onError);
    server.listen(0, CALLBACK_HOST, () => {
      const address = server.address();
      resume(
        address && typeof address !== "string"
          ? Effect.succeed(`http://${CALLBACK_HOST}:${address.port}${CALLBACK_PATH}`)
          : Effect.fail("callback_unavailable" as const),
      );
    });
    return Effect.sync(() => server.off("error", onError)).pipe(Effect.asVoid);
  });
});
