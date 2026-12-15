import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as ServerSecretStoreLayer from "../../../src/access/secrets/ServerSecretStore.ts";
import * as ServerConfig from "../../../src/platform/config/ServerConfig.ts";
import { OutboundDnsLookup } from "../../../src/platform/http/outboundUrlGuard.ts";
import * as SqlitePersistence from "../../../src/platform/sqlite/Sqlite.ts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { CALENDAR_GOOGLE_READONLY_SCOPE } from "@exodus/connector-calendar/definition";
import { layer as externalAccountLayer } from "../../../src/access/secrets/externalAccountRegistry.ts";
import {
  ExternalAccountHttp,
  layer as tokenLayer,
} from "../../../src/access/secrets/oauthTokenManager.ts";

export const oauthHttp = ExternalAccountHttp.of({
  postForm: () =>
    Effect.succeed({
      status: 200,
      bodyText: JSON.stringify({
        access_token: "access-1",
        refresh_token: "refresh-1",
        scope: CALENDAR_GOOGLE_READONLY_SCOPE,
        expires_in: 7200,
        token_type: "Bearer",
      }),
    }),
  get: () => Effect.succeed({ status: 204, bodyText: "" }),
});
const oauthDns = Layer.succeed(OutboundDnsLookup, {
  resolve: () => Effect.succeed(["1.1.1.1"]),
});
const oauthConfig = ServerConfig.layerTest(process.cwd(), { prefix: "be17-calendar-" }).pipe(
  Layer.provide(NodeServices.layer),
);
const oauthSecrets = ServerSecretStoreLayer.layer.pipe(
  Layer.provide(oauthConfig),
  Layer.provide(NodeServices.layer),
);
export const oauthRuntime = (http = oauthHttp) =>
  externalAccountLayer.pipe(
    Layer.provideMerge(
      tokenLayer.pipe(
        Layer.provide(Layer.succeed(ExternalAccountHttp, http)),
        Layer.provide(oauthDns),
      ),
    ),
    Layer.provide(oauthDns),
    Layer.provideMerge(oauthSecrets),
    Layer.provideMerge(SqlitePersistence.layerMemory),
    Layer.provide(NodeServices.layer),
    Layer.provide(NodeCrypto.layer),
  );
