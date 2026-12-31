// @effect-diagnostics nodeBuiltinImport:off - test helper generates Ed25519 keypairs.
import {
  ORCHESTRATION_PROTOCOL_VERSION,
  ORCHESTRATION_SCHEMA_FINGERPRINT,
  type ExecutionEnvironmentDescriptor,
} from "@exodus/contracts/host";
import { EnvironmentId } from "@exodus/contracts/protocol/identity";
import {
  buildHostChallengeMessage,
  bytesToBase64Url,
  bytesToHex,
  encodeExodusPairingKey,
} from "@exodus/shared/remote";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Scope from "effect/Scope";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as NodeCrypto from "node:crypto";
import { describe } from "vite-plus/test";

import { preparePairingRegistration } from "../../../src/host/connection/lifecycle/onboarding.ts";
import {
  BearerConnectionProfile,
  type ConnectionCatalogEntry,
  type ConnectionRoute,
} from "../../../src/host/connection/model/catalog.ts";
import { isHostCredentialRefusal } from "../../../src/host/connection/model/errors.ts";
import { entryWithRoutes } from "../../../src/host/connection/model/routes.ts";
import {
  BearerConnectionTarget,
  ConnectionBlockedError,
  ConnectionTransientError,
} from "../../../src/host/connection/model/model.ts";
import * as ClientCapabilities from "../../../src/host/connection/platform/capabilities.ts";
import { connectOverRoutes } from "../../../src/host/connection/supervisor/driver.ts";
import * as EnvironmentRegistry from "../../../src/host/connection/supervisor/registry.ts";

function makeTestHostKey() {
  const { publicKey, privateKey } = NodeCrypto.generateKeyPairSync("ed25519");
  const spki = publicKey.export({ type: "spki", format: "der" });
  return {
    publicKey: bytesToBase64Url(spki),
    fingerprint: bytesToHex(NodeCrypto.createHash("sha256").update(spki).digest()),
    sign: (envId: string, nonce: string) =>
      bytesToBase64Url(
        NodeCrypto.sign(null, Buffer.from(buildHostChallengeMessage(envId, nonce)), privateKey),
      ),
  };
}

describe("Unified pairing pre-flight & T3Code steady reconnect", () => {
  it.effect(
    "aborts pairing without consuming the one-time code when Ed25519 verification fails",
    () => {
      const envId = EnvironmentId.make("env-verify-fail");
      const realHost = makeTestHostKey();
      const attackerHost = makeTestHostKey();
      let tokenRedemptions = 0;

      const pairingKey = encodeExodusPairingKey({
        v: 1,
        mode: "client",
        envId,
        primaryUrl: "https://host.local/",
        fp: realHost.fingerprint,
        code: "one-time-code-unspent",
      });

      const descriptor: ExecutionEnvironmentDescriptor = {
        environmentId: envId,
        label: "Test Host",
        platform: { os: "linux", arch: "x64" },
        serverVersion: "0.71.0",
        orchestrationProtocolVersion: ORCHESTRATION_PROTOCOL_VERSION,
        schemaFingerprint: ORCHESTRATION_SCHEMA_FINGERPRINT,
        hostPublicKey: attackerHost.publicKey,
        hostKeyFingerprint: attackerHost.fingerprint,
        capabilities: { repositoryIdentity: true },
      };

      const httpClient = HttpClient.make((request) => {
        const url = new URL(request.url);
        if (url.pathname === "/.well-known/t3/environment") {
          return Effect.succeed(
            HttpClientResponse.fromWeb(
              request,
              new Response(JSON.stringify(descriptor), {
                status: 200,
                headers: { "content-type": "application/json" },
              }),
            ),
          );
        }
        if (url.pathname === "/.well-known/t3/host-challenge") {
          const body =
            request.body._tag === "Uint8Array"
              ? (JSON.parse(new TextDecoder().decode(request.body.body)) as { nonce: string })
              : { nonce: "" };
          return Effect.succeed(
            HttpClientResponse.fromWeb(
              request,
              new Response(
                JSON.stringify({
                  environmentId: envId,
                  publicKey: attackerHost.publicKey,
                  fingerprint: attackerHost.fingerprint,
                  nonce: body.nonce,
                  signature: attackerHost.sign(envId, body.nonce),
                }),
                { status: 200, headers: { "content-type": "application/json" } },
              ),
            ),
          );
        }
        if (url.pathname === "/oauth/token" || url.pathname === "/api/auth/browser-session") {
          tokenRedemptions += 1;
        }
        return Effect.fail(
          new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({ request, cause: new Error("unexpected") }),
          }),
        );
      });

      const layer = Layer.mergeAll(
        Layer.succeed(HttpClient.HttpClient, httpClient),
        Layer.succeed(ClientCapabilities.ClientPresentation, { metadata: {} }),
        Layer.mock(EnvironmentRegistry.EnvironmentRegistry)({
          assertKnownAddress: () => Effect.void,
        } as never),
      );

      return Effect.gen(function* () {
        const exit = yield* Effect.exit(preparePairingRegistration({ pairingUrl: pairingKey }));
        assert.equal(exit._tag, "Failure");
        assert.equal(tokenRedemptions, 0);
      }).pipe(Effect.provide(layer));
    },
  );

  it.effect(
    "falls back to reachable route, verifies Ed25519 silently, and redeems code once",
    () => {
      const envId = EnvironmentId.make("env-verify-ok");
      const host = makeTestHostKey();
      let tokenRedemptions = 0;

      const pairingKey = encodeExodusPairingKey({
        v: 1,
        mode: "client",
        envId,
        primaryUrl: "http://192.168.1.99:3773/",
        fallbackUrls: ["https://tunnel.example.com/"],
        fp: host.fingerprint,
        code: "one-time-code-valid",
      });

      const descriptor: ExecutionEnvironmentDescriptor = {
        environmentId: envId,
        label: "MacBook",
        platform: { os: "darwin", arch: "arm64" },
        serverVersion: "0.71.0",
        orchestrationProtocolVersion: ORCHESTRATION_PROTOCOL_VERSION,
        schemaFingerprint: ORCHESTRATION_SCHEMA_FINGERPRINT,
        hostPublicKey: host.publicKey,
        hostKeyFingerprint: host.fingerprint,
        capabilities: { repositoryIdentity: true },
      };

      const httpClient = HttpClient.make((request) => {
        const url = new URL(request.url);
        if (url.origin === "http://192.168.1.99:3773") {
          return Effect.fail(
            new HttpClientError.HttpClientError({
              reason: new HttpClientError.TransportError({
                request,
                cause: new Error("EHOSTUNREACH"),
              }),
            }),
          );
        }
        if (url.pathname === "/.well-known/t3/environment") {
          return Effect.succeed(
            HttpClientResponse.fromWeb(
              request,
              new Response(JSON.stringify(descriptor), {
                status: 200,
                headers: { "content-type": "application/json" },
              }),
            ),
          );
        }
        if (url.pathname === "/.well-known/t3/host-challenge") {
          const body =
            request.body._tag === "Uint8Array"
              ? (JSON.parse(new TextDecoder().decode(request.body.body)) as { nonce: string })
              : { nonce: "" };
          return Effect.succeed(
            HttpClientResponse.fromWeb(
              request,
              new Response(
                JSON.stringify({
                  environmentId: envId,
                  publicKey: host.publicKey,
                  fingerprint: host.fingerprint,
                  nonce: body.nonce,
                  signature: host.sign(envId, body.nonce),
                }),
                { status: 200, headers: { "content-type": "application/json" } },
              ),
            ),
          );
        }
        if (url.pathname === "/oauth/token" || url.pathname === "/api/auth/browser-session") {
          tokenRedemptions += 1;
          return Effect.succeed(
            HttpClientResponse.fromWeb(
              request,
              new Response(
                JSON.stringify({
                  access_token: "session-token-abc",
                  issued_token_type: "urn:ietf:params:oauth:token-type:access_token",
                  token_type: "Bearer",
                  expires_in: 3600,
                  scope: "environment:read environment:write",
                  role: "client",
                  session_id: "sess-1",
                }),
                { status: 200, headers: { "content-type": "application/json" } },
              ),
            ),
          );
        }
        return Effect.fail(
          new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({ request, cause: new Error("unexpected") }),
          }),
        );
      });

      const layer = Layer.mergeAll(
        Layer.succeed(HttpClient.HttpClient, httpClient),
        Layer.succeed(ClientCapabilities.ClientPresentation, { metadata: {} }),
        Layer.mock(EnvironmentRegistry.EnvironmentRegistry)({
          assertKnownAddress: () => Effect.void,
        } as never),
      );

      return Effect.gen(function* () {
        const reg = yield* preparePairingRegistration({ pairingUrl: pairingKey });
        assert.equal(tokenRedemptions, 1);
        assert.equal(reg.profile.httpBaseUrl, "https://tunnel.example.com/");
        assert.equal(reg.target.environmentId, envId);
      }).pipe(Effect.provide(layer));
    },
  );

  it.effect(
    "retains credentials on transient network/5xx errors and fails over across routes",
    () => {
      const transient = new ConnectionTransientError({
        reason: "transport",
        detail: "502 Bad Gateway during tunnel restart",
      });
      assert.isFalse(isHostCredentialRefusal(transient));

      const clockSkewAuth = new ConnectionBlockedError({
        reason: "authentication",
        detail: "Clock skew",
        hop: "server",
        failureCause: "clock_skew",
      });
      assert.isFalse(isHostCredentialRefusal(clockSkewAuth));

      const realRevoked = new ConnectionBlockedError({
        reason: "authentication",
        detail: "Revoked",
        hop: "server",
      });
      assert.isTrue(isHostCredentialRefusal(realRevoked));

      const envId = EnvironmentId.make("env-multi-route");
      const lanTarget = new BearerConnectionTarget({
        environmentId: envId,
        label: "MacBook",
        connectionId: "bearer:lan",
      });
      const httpsTarget = new BearerConnectionTarget({
        environmentId: envId,
        label: "MacBook",
        connectionId: "bearer:https",
      });
      const lanRoute: ConnectionRoute = {
        target: lanTarget,
        profile: Option.some(
          new BearerConnectionProfile({
            connectionId: "bearer:lan",
            environmentId: envId,
            label: "MacBook",
            httpBaseUrl: "http://192.168.1.10:3773/",
            wsBaseUrl: "ws://192.168.1.10:3773/",
          }),
        ),
      };
      const httpsRoute: ConnectionRoute = {
        target: httpsTarget,
        profile: Option.some(
          new BearerConnectionProfile({
            connectionId: "bearer:https",
            environmentId: envId,
            label: "MacBook",
            httpBaseUrl: "https://tunnel.example.com/",
            wsBaseUrl: "wss://tunnel.example.com/",
          }),
        ),
      };
      const baseEntry: ConnectionCatalogEntry = {
        target: lanTarget,
        profile: lanRoute.profile,
        enabled: true,
        compatibility: null,
        addedAt: 0,
      } as ConnectionCatalogEntry;
      const entry = entryWithRoutes(baseEntry, [lanRoute, httpsRoute]);

      return Effect.gen(function* () {
        const scope = yield* Scope.make();
        const lease = yield* connectOverRoutes(
          entry,
          (route) =>
            Effect.succeed(
              route.target._tag === "BearerConnectionTarget" &&
                route.target.connectionId === "bearer:lan"
                ? "silent"
                : "answered",
            ),
          (route) =>
            route.target._tag === "BearerConnectionTarget" &&
            route.target.connectionId === "bearer:https"
              ? Effect.succeed({
                  prepared: { target: route.target } as never,
                  session: {} as never,
                })
              : Effect.fail(transient),
        ).pipe(Scope.provide(scope));
        assert.equal(lease.prepared.target._tag, "BearerConnectionTarget");
        if (lease.prepared.target._tag === "BearerConnectionTarget") {
          assert.equal(lease.prepared.target.connectionId, "bearer:https");
        }
        assert.equal(lease.refusedRouteIds.length, 0);
        yield* Scope.close(scope, Effect.void as never);
      });
    },
  );
});
