import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  AuthAccessTokenType,
  AuthEnvironmentBootstrapTokenType,
  AuthTokenExchangeGrantType,
} from "@exodus/contracts/access";
import { EnvironmentHttpApi } from "@exodus/contracts/host";
import type { RelayLinkProofRequest } from "@exodus/contracts/host/relay";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Etag from "effect/http/Etag";
import * as HttpPlatform from "effect/http/HttpPlatform";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import * as EnvironmentAuth from "../../../../src/access/session/EnvironmentAuth.ts";
import * as AuthHttp from "../../../../src/transport/http/auth/authHttp.ts";
import * as ServerSecretStore from "../../../../src/access/secrets/ServerSecretStore.ts";
import * as ServerConfig from "../../../../src/platform/config/ServerConfig.ts";
import * as ServerEnvironment from "../../../../src/host/connection/endpoints/ServerEnvironment.ts";
import * as SqlitePersistence from "../../../../src/platform/sqlite/Sqlite.ts";
import * as RelayTransportPort from "../../../../src/host/connection/relay/RelayTransportPort.ts";
import * as ConnectHttp from "../../../../src/transport/http/routes/cloudHttp.ts";

const DESKTOP_BOOTSTRAP_TOKEN = "test-desktop-bootstrap-token";
const NON_LOOPBACK_ORIGIN = "http://172.24.162.233:3773";
const proofRequest: RelayLinkProofRequest = {
  challenge: "test-challenge",
  relayIssuer: "https://relay.example.test",
  endpoint: {
    providerKind: "cloudflare_tunnel",
    httpBaseUrl: "https://environment.example.test",
    wsBaseUrl: "wss://environment.example.test",
  },
  origin: { localHttpHost: "127.0.0.1", localHttpPort: 3773 },
};

class ConnectTestApi extends HttpApi.make("environment").add(
  EnvironmentHttpApi.groups.auth,
  EnvironmentHttpApi.groups.connect,
) {}

const layerConfig = Layer.effect(
  ServerConfig.ServerConfig,
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    return {
      ...config,
      mode: "desktop" as const,
      host: "0.0.0.0",
      port: 3773,
      desktopBootstrapToken: DESKTOP_BOOTSTRAP_TOKEN,
    };
  }),
).pipe(Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-connect-http-test-" })));

const layerConnectRoutes = HttpApiBuilder.layer(ConnectTestApi).pipe(
  Layer.provide([AuthHttp.layer, ConnectHttp.layer]),
  Layer.provide(AuthHttp.layerAuthenticatedAuth),
  Layer.provide(RelayTransportPort.layerDisabled),
  Layer.provide(EnvironmentAuth.layer),
  Layer.provide([SqlitePersistence.layerMemory, ServerEnvironment.layerIdentity]),
  Layer.provideMerge(ServerSecretStore.layer),
  Layer.provide(layerConfig),
  Layer.provideMerge(HttpPlatform.layer.pipe(Layer.provideMerge(Etag.layerWeak))),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const responseJson = (response: Response) => Effect.promise(() => response.json());

const connectClient = Effect.gen(function* () {
  const { handler } = yield* Effect.acquireRelease(
    Effect.sync(() => HttpRouter.toWebHandler(layerConnectRoutes, { disableLogger: true })),
    (web) => Effect.promise(() => web.dispose()),
  );
  const post = (path: string, payload: unknown, headers?: Record<string, string>) =>
    Effect.promise(() =>
      handler(
        new Request(`${NON_LOOPBACK_ORIGIN}${path}`, {
          method: "POST",
          headers: { "content-type": "application/json", ...headers },
          body: JSON.stringify(payload),
        }),
      ),
    );
  const get = (path: string, headers?: Record<string, string>) =>
    Effect.promise(() =>
      handler(
        new Request(`${NON_LOOPBACK_ORIGIN}${path}`, {
          headers: { ...headers },
        }),
      ),
    );
  const exchange = Effect.fnUntraced(function* (credential: string, scope?: string) {
    const response = yield* Effect.promise(() =>
      handler(
        new Request(`${NON_LOOPBACK_ORIGIN}/oauth/token`, {
          method: "POST",
          body: new URLSearchParams({
            grant_type: AuthTokenExchangeGrantType,
            subject_token: credential,
            subject_token_type: AuthEnvironmentBootstrapTokenType,
            requested_token_type: AuthAccessTokenType,
            ...(scope ? { scope } : {}),
          }),
        }),
      ),
    );
    expect(response.status).toBe(200);
    const payload = (yield* responseJson(response)) as { access_token: string };
    return payload.access_token;
  });
  return { post, get, exchange };
});

describe("connect HTTP routes through RelayTransportPort", () => {
  it.effect("enforces relay scopes and reports disabled linkState and reachability", () =>
    Effect.gen(function* () {
      const { get, post, exchange } = yield* connectClient;
      const desktop = yield* exchange(DESKTOP_BOOTSTRAP_TOKEN);
      const pair = (scopes: ReadonlyArray<string>) =>
        post("/api/auth/pairing-token", { scopes }, { authorization: `Bearer ${desktop}` }).pipe(
          Effect.flatMap(responseJson),
          Effect.flatMap((paired) => exchange((paired as { credential: string }).credential)),
        );

      const linkableState = yield* get("/api/connect/link-state", {
        authorization: `Bearer ${desktop}`,
      });
      expect(linkableState.status).toBe(200);
      expect(yield* responseJson(linkableState)).toMatchObject({
        linked: false,
        linkableHere: true,
      });

      const partialToken = yield* pair(["relay:read", "relay:write"]);
      const partialState = yield* get("/api/connect/link-state", {
        authorization: `Bearer ${partialToken}`,
      });
      expect(partialState.status).toBe(200);
      expect(yield* responseJson(partialState)).toMatchObject({
        linked: false,
        linkableHere: false,
      });

      const reachability = yield* post(
        "/api/connect/reachability",
        {},
        { authorization: `Bearer ${partialToken}` },
      );
      expect(reachability.status).toBe(200);
      expect(yield* responseJson(reachability)).toMatchObject({
        status: "unreachable",
        cause: "not_linked",
      });

      const liveActivity = yield* post(
        "/api/connect/live-activity-preference",
        { liveActivitiesEnabled: true },
        { authorization: `Bearer ${partialToken}` },
      );
      expect(liveActivity.status).toBe(200);
      expect(yield* responseJson(liveActivity)).toEqual({ ok: false });

      const unauthenticated = yield* post("/api/connect/link-proof", proofRequest);
      expect(unauthenticated.status).toBe(401);

      const forbiddenProof = yield* post("/api/connect/link-proof", proofRequest, {
        authorization: `Bearer ${partialToken}`,
      });
      expect(forbiddenProof.status).toBe(403);
    }),
  );
});
