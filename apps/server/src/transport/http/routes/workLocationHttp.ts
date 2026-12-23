import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import * as EnvironmentAuth from "../../../access/session/EnvironmentAuth.ts";
import { verifyHumanReadPrincipal } from "../../../access/session/HumanPrincipal.ts";
import { makeWorkLocationCommands } from "../../../conversation/location/workLocationCommands.ts";

const NO_STORE_HEADERS = { "cache-control": "no-store" } as const;

export const layerWorkLocationRoute = Layer.unwrap(
  Effect.gen(function* () {
    const commands = yield* makeWorkLocationCommands();
    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    return HttpRouter.add(
      "POST",
      "/api/work-location",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const session = yield* auth.authenticateHttpRequest(request);
        const body = yield* request.json.pipe(
          Effect.mapError(() => ({ _tag: "invalid_request" as const })),
        );
        const result = yield* commands(body, verifyHumanReadPrincipal(session));
        return yield* HttpServerResponse.json(result, { headers: NO_STORE_HEADERS });
      }).pipe(
        Effect.catch((error) => {
          if (EnvironmentAuth.isServerAuthCredentialError(error)) {
            return HttpServerResponse.json(
              {
                error: "auth_invalid",
                reason: EnvironmentAuth.serverAuthCredentialReason(error),
              },
              {
                status: 401,
                headers: {
                  ...NO_STORE_HEADERS,
                  "www-authenticate": 'Bearer realm="exodus"',
                },
              },
            );
          }
          if (EnvironmentAuth.isServerAuthInternalError(error)) {
            return HttpServerResponse.json(
              { error: "internal_error" },
              { status: 500, headers: NO_STORE_HEADERS },
            );
          }
          const tag = "_tag" in error ? error._tag : "unknown";
          if (tag === "permission_denied") {
            return HttpServerResponse.json(
              { error: "permission_denied" },
              { status: 403, headers: NO_STORE_HEADERS },
            );
          }
          if (tag === "version_conflict") {
            return HttpServerResponse.json(
              { error: "version_conflict" },
              { status: 409, headers: NO_STORE_HEADERS },
            );
          }
          if (tag === "target_invalidated" || tag === "invalid_request") {
            return HttpServerResponse.json(
              { error: tag },
              { status: 400, headers: NO_STORE_HEADERS },
            );
          }
          return HttpServerResponse.json(
            { error: "internal_error" },
            { status: 500, headers: NO_STORE_HEADERS },
          );
        }),
      ),
    );
  }),
);
