import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpRouter, HttpServerRequest } from "effect/http";

import * as EnvironmentAuth from "../../../../src/access/session/EnvironmentAuth.ts";
import * as CommandAdmission from "../../../../src/execution/binding/CommandAdmission.ts";
import * as ServerConfig from "../../../../src/platform/config/ServerConfig.ts";
import { layerWorkLocationRoute } from "../../../../src/transport/http/routes/workLocationHttp.ts";
import { layerMemory } from "../../../../src/platform/sqlite/Sqlite.ts";

const makeWorkLocationHandler = () => {
  const config = ServerConfig.layerTest(process.cwd(), { prefix: "exodus-work-location-http-" });
  const authLayer = EnvironmentAuth.layerRuntime.pipe(
    Layer.provide(config),
    Layer.provide(layerMemory),
    Layer.provide(NodeCrypto.layer),
    Layer.provide(NodeServices.layer),
  );
  const routeLayer = layerWorkLocationRoute.pipe(
    Layer.provide(authLayer),
    Layer.provide(Layer.mock(CommandAdmission.CommandAdmission)({})),
    Layer.provide(layerMemory),
    Layer.provide(NodeServices.layer),
  );
  return HttpRouter.toWebHandler(routeLayer);
};

it.effect(
  "returns 401 with WWW-Authenticate for unauthenticated /api/work-location requests without leaking internal tags",
  () =>
    Effect.gen(function* () {
      const { handler, dispose } = makeWorkLocationHandler();
      try {
        const response = yield* Effect.promise(() =>
          handler(
            new Request("http://127.0.0.1/api/work-location", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({}),
            }),
          ),
        );
        expect(response.status).toBe(401);
        expect(response.headers.get("www-authenticate")).toContain("Bearer");
        expect(response.headers.get("cache-control")).toBe("no-store");
        const body = (yield* Effect.promise(() => response.json())) as Record<string, unknown>;
        expect(body).toMatchObject({ error: "auth_invalid" });
        expect(typeof body.reason).toBe("string");
        expect(JSON.stringify(body)).not.toContain("ServerAuthCredentialError");
      } finally {
        yield* Effect.promise(() => dispose());
      }
    }),
);

it.effect("returns 500 without leaking internal error tags when auth fails internally", () =>
  Effect.gen(function* () {
    const failingAuth = Layer.mock(EnvironmentAuth.EnvironmentAuth)({
      authenticateHttpRequest: (_request: HttpServerRequest.HttpServerRequest) =>
        Effect.fail(
          new EnvironmentAuth.ServerAuthSessionTokenIssueError({
            cause: "database unavailable",
          }),
        ),
    });
    const routeLayer = layerWorkLocationRoute.pipe(
      Layer.provide(failingAuth),
      Layer.provide(Layer.mock(CommandAdmission.CommandAdmission)({})),
      Layer.provide(layerMemory),
      Layer.provide(NodeServices.layer),
    );
    const { handler, dispose } = HttpRouter.toWebHandler(routeLayer);
    try {
      const response = yield* Effect.promise(() =>
        handler(
          new Request("http://127.0.0.1/api/work-location", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({}),
          }),
        ),
      );
      expect(response.status).toBe(500);
      expect(response.headers.get("cache-control")).toBe("no-store");
      const body = (yield* Effect.promise(() => response.json())) as Record<string, unknown>;
      expect(body).toEqual({ error: "internal_error" });
    } finally {
      yield* Effect.promise(() => dispose());
    }
  }),
);
