import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import { EnvironmentAuth } from "../../../access/session/EnvironmentAuth.ts";
import { verifyHumanReadPrincipal } from "../../../access/session/HumanPrincipal.ts";
import { makeWorkLocationCommands } from "../../../conversation/location/workLocationCommands.ts";

export const layerWorkLocationRoute = Layer.unwrap(
  Effect.gen(function* () {
    const commands = yield* makeWorkLocationCommands();
    const auth = yield* EnvironmentAuth;
    return HttpRouter.add(
      "POST",
      "/api/work-location",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const session = yield* auth.authenticateHttpRequest(request);
        const result = yield* commands(yield* request.json, verifyHumanReadPrincipal(session));
        return yield* HttpServerResponse.json(result, { headers: { "cache-control": "no-store" } });
      }).pipe(
        Effect.catch((error) => {
          const tag = "_tag" in error ? error._tag : "unknown";
          return HttpServerResponse.json(
            { error: tag },
            {
              status: tag === "permission_denied" ? 403 : tag === "version_conflict" ? 409 : 400,
              headers: { "cache-control": "no-store" },
            },
          );
        }),
      ),
    );
  }),
);
