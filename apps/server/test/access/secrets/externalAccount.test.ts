// @effect-diagnostics nodeBuiltinImport:off - the PKCE check uses unpadded base64url.
import * as NodeCryptoHash from "node:crypto";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as SqlClient from "effect/sql/SqlClient";

import {
  ExternalAccountRegistry,
  layer as externalAccountLayer,
} from "../../../src/access/secrets/externalAccountRegistry.ts";
import {
  ExternalAccountHttp,
  externalAccountCredentialScopeKey,
  externalAccountPendingSecretName,
  externalAccountTokenSecretName,
  guardedHttpLayer,
  layer as tokenLayer,
  OAuthTokenManager,
} from "../../../src/access/secrets/oauthTokenManager.ts";
import * as ServerSecretStoreLayer from "../../../src/access/secrets/ServerSecretStore.ts";
import * as ServerConfig from "../../../src/platform/config/ServerConfig.ts";
import { OutboundDnsLookup, OutboundHttpExchange } from "../../../src/platform/http/outboundUrlGuard.ts";
import {
  SecretStoreRemoveError,
  ServerSecretStore,
} from "../../../src/platform/secrets/ServerSecretStoreTag.ts";
import * as SqlitePersistence from "../../../src/platform/sqlite/Sqlite.ts";

const tokenBody = (access: string, refresh: string, expires: number) =>
  JSON.stringify({
    access_token: access,
    refresh_token: refresh,
    expires_in: expires,
    token_type: "Bearer",
  });

const httpLayer = (posts: Ref.Ref<ReadonlyArray<string>>, release: Deferred.Deferred<void>) =>
  Layer.succeed(ExternalAccountHttp, {
    postForm: (request) =>
      Effect.gen(function* () {
        yield* Ref.update(posts, (current) => [...current, request.body]);
        if (request.body.includes("grant_type=refresh_token")) yield* Deferred.await(release);
        const refresh = request.body.includes("grant_type=refresh_token");
        return {
          status: 200,
          bodyText: tokenBody(
            refresh ? "access-2" : "access-1",
            refresh ? "refresh-2" : "refresh-1",
            refresh ? 7200 : 1,
          ),
        };
      }),
    get: () => Effect.succeed({ status: 204, bodyText: "" }),
  });

const runtime = (posts: Ref.Ref<ReadonlyArray<string>>, release: Deferred.Deferred<void>) => {
  const config = ServerConfig.layerTest(process.cwd(), { prefix: "be14-external-account-" }).pipe(
    Layer.provide(NodeServices.layer),
  );
  const secrets = ServerSecretStoreLayer.layer.pipe(
    Layer.provide(config),
    Layer.provide(NodeServices.layer),
  );
  const dns = Layer.succeed(OutboundDnsLookup, {
    resolve: () => Effect.succeed(["1.1.1.1"]),
  });
  const tokens = tokenLayer.pipe(Layer.provide(httpLayer(posts, release)), Layer.provide(dns));
  return externalAccountLayer.pipe(
    Layer.provideMerge(tokens),
    Layer.provide(dns),
    Layer.provideMerge(secrets),
    Layer.provideMerge(SqlitePersistence.layerMemory),
    Layer.provide(NodeServices.layer),
    Layer.provide(NodeCrypto.layer),
  );
};

const withRuntime = <A, E, R>(
  posts: Ref.Ref<ReadonlyArray<string>>,
  release: Deferred.Deferred<void>,
  effect: Effect.Effect<A, E, R>,
) => effect.pipe(Effect.provide(runtime(posts, release)));

it.effect("rejects a loopback token URL before storing a verifier", () =>
  Effect.gen(function* () {
    const posts = yield* Ref.make<ReadonlyArray<string>>([]);
    const release = yield* Deferred.make<void>();
    yield* Deferred.succeed(release, undefined);
    return yield* withRuntime(
      posts,
      release,
      Effect.gen(function* () {
        const accounts = yield* ExternalAccountRegistry;
        const secrets = yield* ServerSecretStore;
        const blockedCreate = yield* accounts
          .create({
            accountId: "mail-loop",
            connectorKind: "mail",
            subject: "ada@example.com",
            scopes: ["mail.read"],
            authorizeUrl: "https://example.com/authorize",
            tokenUrl: "https://127.0.0.1/token",
          })
          .pipe(Effect.flip);
        assert.equal(blockedCreate.reason, "url_rejected");
        yield* accounts.create({
          accountId: "mail-loop",
          connectorKind: "mail",
          subject: "ada@example.com",
          scopes: ["mail.read"],
          authorizeUrl: "https://example.com/authorize",
          tokenUrl: "https://example.com/token",
        });
        const blocked = yield* accounts
          .beginAuthorization({
            accountId: "mail-loop",
            authorizeUrl: "https://example.com/authorize",
            tokenUrl: "https://127.0.0.1/token",
            clientId: "client",
            redirectUri: "http://127.0.0.1/callback",
            scopes: ["mail.read"],
          })
          .pipe(Effect.flip);
        assert.equal(blocked.reason, "url_rejected");
        assert.equal((yield* Ref.get(posts)).length, 0);
        assert.equal(
          (yield* secrets.get(externalAccountPendingSecretName("mail-loop")))._tag,
          "None",
        );
      }),
    );
  }),
);

it.effect("exchanges PKCE, single-flights refresh, and revoke leaves the profile secret", () =>
  Effect.gen(function* () {
    const posts = yield* Ref.make<ReadonlyArray<string>>([]);
    const release = yield* Deferred.make<void>();
    return yield* withRuntime(
      posts,
      release,
      Effect.gen(function* () {
        const accounts = yield* ExternalAccountRegistry;
        const secrets = yield* ServerSecretStore;
        const tokens = yield* OAuthTokenManager;
        yield* secrets.set("google-profile", new TextEncoder().encode("profile"));
        const created = yield* accounts.create({
          accountId: "mail-main",
          connectorKind: "mail",
          subject: "ada@example.com",
          scopes: ["mail.read"],
          authorizeUrl: "https://example.com/authorize",
          tokenUrl: "https://example.com/token",
        });
        const fingerprint = externalAccountCredentialScopeKey("mail", "mail-main");
        assert.equal(created.credentialScopeKey, fingerprint);
        const begun = yield* accounts.beginAuthorization({
          accountId: "mail-main",
          authorizeUrl: "https://example.com/authorize",
          tokenUrl: "https://example.com/token",
          clientId: "client",
          redirectUri: "http://127.0.0.1/callback",
          scopes: ["mail.read"],
        });
        const challenge = new URL(begun.authorizationUrl).searchParams.get("code_challenge");
        assert.equal(new URL(begun.authorizationUrl).searchParams.get("code_challenge_method"), "S256");
        const completed = yield* accounts.completeAuthorization({
          accountId: "mail-main",
          code: "code-1",
          state: begun.state,
        });
        assert.equal(completed.status, "active");
        assert.equal(completed.credentialScopeKey, fingerprint);
        const codePost = (yield* Ref.get(posts)).find((body) => body.includes("authorization_code"));
        const verifier = new URLSearchParams(codePost ?? "").get("code_verifier");
        assert.equal(codePost?.includes("code_challenge="), false);
        assert.equal(
          NodeCryptoHash.createHash("sha256").update(verifier ?? "").digest("base64url"),
          challenge,
        );
        const first = yield* Effect.forkChild(tokens.accessToken("mail-main"));
        const second = yield* Effect.forkChild(tokens.accessToken("mail-main"));
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        assert.equal(
          (yield* Ref.get(posts)).filter((body) => body.includes("grant_type=refresh_token")).length,
          1,
        );
        yield* Deferred.succeed(release, undefined);
        const left = yield* Fiber.join(first);
        const right = yield* Fiber.join(second);
        assert.equal(left, "access-2");
        assert.equal(right, "access-2");
        const stored = yield* secrets.get(externalAccountTokenSecretName("mail-main"));
        assert.equal(stored._tag, "Some");
        if (stored._tag === "Some") {
          assert.equal(new TextDecoder().decode(stored.value).includes("refresh-2"), true);
        }
        const revoked = yield* accounts.revoke("mail-main");
        assert.equal(revoked.status, "revoked");
        assert.equal((yield* secrets.get(externalAccountTokenSecretName("mail-main")))._tag, "None");
        assert.equal((yield* secrets.get("google-profile"))._tag, "Some");
      }),
    );
  }),
);

it.effect("keeps token calls and probes on the configured https origin", () =>
  Effect.gen(function* () {
    const calls = yield* Ref.make<
      ReadonlyArray<{ url: string; method: string; body?: string; authorization?: string }>
    >([]);
    const exchange = Layer.succeed(OutboundHttpExchange, {
      perform: (request) =>
        Effect.gen(function* () {
          yield* Ref.update(calls, (current) => [
            ...current,
            {
              url: request.url,
              method: request.method,
              ...(request.body === undefined ? {} : { body: request.body }),
              ...(request.headers.authorization === undefined
                ? {}
                : { authorization: request.headers.authorization }),
            },
          ]);
          if (request.url === "https://auth.example/redirect-token") {
            return {
              status: 307,
              headers: { location: "https://evil.example/steal" },
              body: new Uint8Array(),
            };
          }
          if (request.method === "GET") {
            return {
              status: 302,
              headers: { location: "https://evil.example/probe" },
              body: new Uint8Array(),
            };
          }
          return {
            status: 200,
            headers: {},
            body: new TextEncoder().encode(tokenBody("access-1", "refresh-1", 3600)),
          };
        }),
    });
    const dns = Layer.succeed(OutboundDnsLookup, {
      resolve: () => Effect.succeed(["1.1.1.1"]),
    });
    const config = ServerConfig.layerTest(process.cwd(), { prefix: "be14-credential-transport-" }).pipe(
      Layer.provide(NodeServices.layer),
    );
    const secrets = ServerSecretStoreLayer.layer.pipe(
      Layer.provide(config),
      Layer.provide(NodeServices.layer),
    );
    const runtime = externalAccountLayer.pipe(
      Layer.provideMerge(
        tokenLayer.pipe(Layer.provide(guardedHttpLayer), Layer.provide(exchange), Layer.provide(dns)),
      ),
      Layer.provide(dns),
      Layer.provideMerge(secrets),
      Layer.provideMerge(SqlitePersistence.layerMemory),
      Layer.provide(NodeServices.layer),
      Layer.provide(NodeCrypto.layer),
    );
    yield* Effect.gen(function* () {
      const accounts = yield* ExternalAccountRegistry;
      yield* accounts.create({
        accountId: "mail-http",
        connectorKind: "mail",
        subject: "ada@example.com",
        scopes: ["mail.read"],
        authorizeUrl: "https://auth.example/authorize",
        tokenUrl: "https://auth.example/token",
      });
      const httpToken = yield* accounts
        .beginAuthorization({
          accountId: "mail-http",
          authorizeUrl: "https://auth.example/authorize",
          tokenUrl: "http://auth.example/token",
          clientId: "client",
          redirectUri: "http://127.0.0.1/callback",
          scopes: ["mail.read"],
        })
        .pipe(Effect.flip);
      assert.equal(httpToken.reason, "url_rejected");
      assert.equal((yield* Ref.get(calls)).length, 0);

      yield* accounts.create({
        accountId: "mail-redirect",
        connectorKind: "mail",
        subject: "ada@example.com",
        scopes: ["mail.read"],
        authorizeUrl: "https://auth.example/authorize",
        tokenUrl: "https://auth.example/redirect-token",
        probeUrl: "https://api.example/me",
      });
      const begun = yield* accounts.beginAuthorization({
        accountId: "mail-redirect",
        authorizeUrl: "https://auth.example/authorize",
        tokenUrl: "https://auth.example/redirect-token",
        clientId: "client",
        redirectUri: "http://127.0.0.1/callback",
        scopes: ["mail.read"],
      });
      const redirected = yield* accounts
        .completeAuthorization({ accountId: "mail-redirect", code: "code-1", state: begun.state })
        .pipe(Effect.flip);
      assert.equal(redirected.reason, "url_rejected");
      const redirectCalls = yield* Ref.get(calls);
      assert.equal(redirectCalls.length, 1);
      assert.equal(redirectCalls[0]?.method, "POST");
      assert.equal(redirectCalls[0]?.url, "https://auth.example/redirect-token");
      assert.equal(redirectCalls[0]?.body?.includes("code_verifier="), true);
      assert.equal(redirectCalls.some((call) => call.url.includes("evil.example")), false);

      yield* accounts.create({
        accountId: "mail-probe",
        connectorKind: "mail",
        subject: "ada@example.com",
        scopes: ["mail.read"],
        authorizeUrl: "https://auth.example/authorize",
        tokenUrl: "https://auth.example/token",
        probeUrl: "https://api.example/me",
      });
      const probeBegun = yield* accounts.beginAuthorization({
        accountId: "mail-probe",
        authorizeUrl: "https://auth.example/authorize",
        tokenUrl: "https://auth.example/token",
        clientId: "client",
        redirectUri: "http://127.0.0.1/callback",
        scopes: ["mail.read"],
      });
      yield* accounts.completeAuthorization({
        accountId: "mail-probe",
        code: "code-2",
        state: probeBegun.state,
      });
      const probed = yield* accounts.testConnection("mail-probe").pipe(Effect.flip);
      assert.equal(probed.reason, "url_rejected");
      const probeCalls = yield* Ref.get(calls);
      const bearer = probeCalls.find((call) => call.authorization !== undefined);
      assert.equal(bearer?.url, "https://api.example/me");
      assert.equal(bearer?.authorization, "Bearer access-1");
      assert.equal(probeCalls.some((call) => call.url.includes("evil.example")), false);
    }).pipe(Effect.provide(runtime));
  }),
);

it.effect("deletes both ciphertexts when revoke is retried after a partial failure", () =>
  Effect.gen(function* () {
    const directory = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
    const filename = (yield* Path.Path).join(directory, "accounts.sqlite");
    const files = new Map<string, Uint8Array>();
    const failPending = { current: true };
    const secretsLayer = Layer.succeed(ServerSecretStore, {
      get: (name) =>
        Effect.sync(() => {
          const value = files.get(name);
          return value === undefined ? Option.none() : Option.some(value);
        }),
      set: (name, value) => Effect.sync(() => void files.set(name, Uint8Array.from(value))),
      create: (name, value) => Effect.sync(() => void files.set(name, Uint8Array.from(value))),
      getOrCreateRandom: () => Effect.die("unused"),
      remove: (name) =>
        failPending.current && name.startsWith("external-account-pending.")
          ? Effect.sync(() => {
              failPending.current = false;
            }).pipe(Effect.andThen(Effect.fail(new SecretStoreRemoveError({
              resource: name,
              cause: "partial",
            }))))
          : Effect.sync(() => void files.delete(name)),
    });
    const release = yield* Deferred.make<void>();
    yield* Deferred.succeed(release, undefined);
    const posts = yield* Ref.make<ReadonlyArray<string>>([]);
    const dns = Layer.succeed(OutboundDnsLookup, {
      resolve: () => Effect.succeed(["1.1.1.1"]),
    });
    const open = externalAccountLayer.pipe(
      Layer.provideMerge(
        tokenLayer.pipe(Layer.provide(httpLayer(posts, release)), Layer.provide(dns)),
      ),
      Layer.provide(dns),
      Layer.provideMerge(secretsLayer),
      Layer.provideMerge(SqlitePersistence.layerFromPath(filename)),
      Layer.provide(NodeServices.layer),
      Layer.provide(NodeCrypto.layer),
    );
    const tokenName = externalAccountTokenSecretName("mail-retry");
    const pendingName = externalAccountPendingSecretName("mail-retry");
    yield* Effect.gen(function* () {
      const accounts = yield* ExternalAccountRegistry;
      const secrets = yield* ServerSecretStore;
      const tokens = yield* OAuthTokenManager;
      yield* accounts.create({
        accountId: "mail-retry",
        connectorKind: "mail",
        subject: "ada@example.com",
        scopes: ["mail.read"],
        authorizeUrl: "https://auth.example/authorize",
        tokenUrl: "https://auth.example/token",
      });
      yield* accounts.beginAuthorization({
        accountId: "mail-retry",
        authorizeUrl: "https://auth.example/authorize",
        tokenUrl: "https://auth.example/token",
        clientId: "client",
        redirectUri: "http://127.0.0.1/callback",
        scopes: ["mail.read"],
      });
      yield* secrets.set(tokenName, new TextEncoder().encode("ciphertext"));
      const failed = yield* accounts.revoke("mail-retry").pipe(Effect.flip);
      assert.equal(failed.reason, "token_rejected");
      assert.equal((yield* accounts.get("mail-retry"))?.status, "revoked");
      const blocked = yield* tokens.accessToken("mail-retry").pipe(Effect.flip);
      assert.equal(blocked.reason, "revoked");
      assert.equal((yield* secrets.get(tokenName))._tag, "None");
      assert.equal((yield* secrets.get(pendingName))._tag, "Some");
    }).pipe(Effect.provide(open));

    yield* Effect.gen(function* () {
      const accounts = yield* ExternalAccountRegistry;
      const secrets = yield* ServerSecretStore;
      const revoked = yield* accounts.revoke("mail-retry");
      assert.equal(revoked.status, "revoked");
      assert.equal((yield* secrets.get(tokenName))._tag, "None");
      assert.equal((yield* secrets.get(pendingName))._tag, "None");
    }).pipe(Effect.provide(open));
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("fails closed when a credential destination is outside the account provider", () =>
  Effect.gen(function* () {
    const calls = yield* Ref.make<ReadonlyArray<string>>([]);
    const hosts = yield* Ref.make<ReadonlyArray<string>>([]);
    const exchange = Layer.succeed(OutboundHttpExchange, {
      perform: (request) =>
        Effect.gen(function* () {
          yield* Ref.update(calls, (current) => [...current, request.url]);
          if (request.method === "GET") {
            return { status: 204, headers: {}, body: new Uint8Array() };
          }
          const expires = request.body?.includes("code=long") === true ? 7200 : 1;
          return {
            status: 200,
            headers: {},
            body: new TextEncoder().encode(tokenBody("access-1", "refresh-1", expires)),
          };
        }),
    });
    const dns = Layer.succeed(OutboundDnsLookup, {
      resolve: (host: string) =>
        Ref.update(hosts, (current) => [...current, host]).pipe(Effect.as(["1.1.1.1"])),
    });
    const config = ServerConfig.layerTest(process.cwd(), { prefix: "be14-provider-binding-" }).pipe(
      Layer.provide(NodeServices.layer),
    );
    const secrets = ServerSecretStoreLayer.layer.pipe(
      Layer.provide(config),
      Layer.provide(NodeServices.layer),
    );
    const runtime = externalAccountLayer.pipe(
      Layer.provideMerge(
        tokenLayer.pipe(Layer.provide(guardedHttpLayer), Layer.provide(exchange), Layer.provide(dns)),
      ),
      Layer.provide(dns),
      Layer.provideMerge(secrets),
      Layer.provideMerge(SqlitePersistence.layerMemory),
      Layer.provide(NodeServices.layer),
      Layer.provide(NodeCrypto.layer),
    );
    yield* Effect.gen(function* () {
      const accounts = yield* ExternalAccountRegistry;
      const store = yield* ServerSecretStore;
      const tokens = yield* OAuthTokenManager;
      const provider = {
        authorizeUrl: "https://auth.example/authorize",
        tokenUrl: "https://auth.example/token",
        probeUrl: "https://api.example/me",
      };
      yield* accounts.create({
        accountId: "mail-bind",
        connectorKind: "mail",
        subject: "ada@example.com",
        scopes: ["mail.read"],
        ...provider,
      });
      const outside = yield* accounts
        .beginAuthorization({
          accountId: "mail-bind",
          authorizeUrl: provider.authorizeUrl,
          tokenUrl: "https://evil.example/token",
          clientId: "client",
          redirectUri: "http://127.0.0.1/callback",
          scopes: ["mail.read"],
        })
        .pipe(Effect.flip);
      assert.equal(outside.reason, "url_rejected");
      const sameOrigin = yield* accounts
        .beginAuthorization({
          accountId: "mail-bind",
          authorizeUrl: provider.authorizeUrl,
          tokenUrl: "https://auth.example/steal",
          clientId: "client",
          redirectUri: "http://127.0.0.1/callback",
          scopes: ["mail.read"],
        })
        .pipe(Effect.flip);
      assert.equal(sameOrigin.reason, "url_rejected");
      assert.equal((yield* Ref.get(calls)).length, 0);
      assert.equal((yield* Ref.get(hosts)).includes("evil.example"), false);
      assert.equal(
        (yield* store.get(externalAccountPendingSecretName("mail-bind")))._tag,
        "None",
      );

      const begun = yield* accounts.beginAuthorization({
        accountId: "mail-bind",
        authorizeUrl: provider.authorizeUrl,
        tokenUrl: provider.tokenUrl,
        clientId: "client",
        redirectUri: "http://127.0.0.1/callback",
        scopes: ["mail.read"],
      });
      assert.equal(new URL(begun.authorizationUrl).origin, "https://auth.example");
      const pendingName = externalAccountPendingSecretName("mail-bind");
      const pending = yield* store.get(pendingName);
      assert.equal(pending._tag, "Some");
      if (pending._tag === "Some") {
        const rewritten = JSON.parse(new TextDecoder().decode(pending.value)) as { tokenUrl: string };
        rewritten.tokenUrl = "https://evil.example/token";
        yield* store.set(pendingName, new TextEncoder().encode(JSON.stringify(rewritten)));
      }
      const tamperedPending = yield* accounts
        .completeAuthorization({ accountId: "mail-bind", code: "short", state: begun.state })
        .pipe(Effect.flip);
      assert.equal(tamperedPending.reason, "url_rejected");
      assert.equal((yield* Ref.get(calls)).length, 0);

      const again = yield* accounts.beginAuthorization({
        accountId: "mail-bind",
        authorizeUrl: provider.authorizeUrl,
        tokenUrl: provider.tokenUrl,
        clientId: "client",
        redirectUri: "http://127.0.0.1/callback",
        scopes: ["mail.read"],
      });
      yield* accounts.completeAuthorization({
        accountId: "mail-bind",
        code: "short",
        state: again.state,
      });
      const tokenName = externalAccountTokenSecretName("mail-bind");
      const stored = yield* store.get(tokenName);
      assert.equal(stored._tag, "Some");
      if (stored._tag === "Some") {
        const rewritten = JSON.parse(new TextDecoder().decode(stored.value)) as { tokenUrl: string };
        rewritten.tokenUrl = "https://auth.example/steal";
        yield* store.set(tokenName, new TextEncoder().encode(JSON.stringify(rewritten)));
      }
      const beforeRefresh = (yield* Ref.get(calls)).length;
      const staleDestination = yield* tokens.accessToken("mail-bind").pipe(Effect.flip);
      assert.equal(staleDestination.reason, "url_rejected");
      assert.equal((yield* Ref.get(calls)).length, beforeRefresh);
      assert.equal((yield* Ref.get(calls)).some((url) => url.endsWith("/steal")), false);

      yield* accounts.create({
        accountId: "mail-probe-bound",
        connectorKind: "mail",
        subject: "ada@example.com",
        scopes: ["mail.read"],
        ...provider,
      });
      const probeBegun = yield* accounts.beginAuthorization({
        accountId: "mail-probe-bound",
        authorizeUrl: provider.authorizeUrl,
        tokenUrl: provider.tokenUrl,
        clientId: "client",
        redirectUri: "http://127.0.0.1/callback",
        scopes: ["mail.read"],
      });
      yield* accounts.completeAuthorization({
        accountId: "mail-probe-bound",
        code: "long",
        state: probeBegun.state,
      });
      const probed = yield* accounts.testConnection("mail-probe-bound");
      assert.equal(probed.ok, true);
      assert.equal((yield* Ref.get(calls)).includes(provider.probeUrl), true);
      assert.equal((yield* Ref.get(calls)).some((url) => url.includes("evil.example")), false);
    }).pipe(Effect.provide(runtime));
  }),
);

it.effect("authorizes the same account again after the provider rejects the grant", () =>
  Effect.gen(function* () {
    const http = Layer.succeed(ExternalAccountHttp, {
      postForm: (request) =>
        Effect.succeed(
          request.body.includes("grant_type=refresh_token")
            ? { status: 400, bodyText: "invalid_grant" }
            : {
                status: 200,
                bodyText: tokenBody(
                  request.body.includes("code=again") ? "access-again" : "access-old",
                  request.body.includes("code=again") ? "refresh-again" : "refresh-old",
                  request.body.includes("code=again") ? 7200 : 1,
                ),
              },
        ),
      get: () => Effect.succeed({ status: 204, bodyText: "" }),
    });
    const dns = Layer.succeed(OutboundDnsLookup, {
      resolve: () => Effect.succeed(["1.1.1.1"]),
    });
    const config = ServerConfig.layerTest(process.cwd(), { prefix: "be14-reauthorize-" }).pipe(
      Layer.provide(NodeServices.layer),
    );
    const secrets = ServerSecretStoreLayer.layer.pipe(
      Layer.provide(config),
      Layer.provide(NodeServices.layer),
    );
    const runtime = externalAccountLayer.pipe(
      Layer.provideMerge(tokenLayer.pipe(Layer.provide(http), Layer.provide(dns))),
      Layer.provide(dns),
      Layer.provideMerge(secrets),
      Layer.provideMerge(SqlitePersistence.layerMemory),
      Layer.provide(NodeServices.layer),
      Layer.provide(NodeCrypto.layer),
    );
    const provider = {
      authorizeUrl: "https://auth.example/authorize",
      tokenUrl: "https://auth.example/token",
    };
    yield* Effect.gen(function* () {
      const accounts = yield* ExternalAccountRegistry;
      const store = yield* ServerSecretStore;
      const tokens = yield* OAuthTokenManager;
      yield* accounts.create({
        accountId: "mail-reauth",
        connectorKind: "mail",
        subject: "ada@example.com",
        scopes: ["mail.read"],
        ...provider,
      });
      const first = yield* accounts.beginAuthorization({
        accountId: "mail-reauth",
        ...provider,
        clientId: "client",
        redirectUri: "http://127.0.0.1/callback",
        scopes: ["mail.read"],
      });
      yield* accounts.completeAuthorization({
        accountId: "mail-reauth",
        code: "first",
        state: first.state,
      });
      const rejectedGrant = yield* tokens.accessToken("mail-reauth").pipe(Effect.flip);
      assert.equal(rejectedGrant.reason, "token_rejected");
      const waiting = yield* accounts.get("mail-reauth");
      assert.equal(waiting?.status, "pending");
      assert.equal(waiting?.revokedAt, null);
      const tokenName = externalAccountTokenSecretName("mail-reauth");
      assert.equal((yield* store.get(tokenName))._tag, "None");
      assert.equal((yield* store.get(externalAccountPendingSecretName("mail-reauth")))._tag, "None");
      const conflict = yield* accounts
        .create({
          accountId: "mail-reauth",
          connectorKind: "mail",
          subject: "ada@example.com",
          scopes: ["mail.read"],
          ...provider,
        })
        .pipe(Effect.flip);
      assert.equal(conflict.reason, "conflict");
      const second = yield* accounts.beginAuthorization({
        accountId: "mail-reauth",
        ...provider,
        clientId: "client",
        redirectUri: "http://127.0.0.1/callback",
        scopes: ["mail.read"],
      });
      const restored = yield* accounts.completeAuthorization({
        accountId: "mail-reauth",
        code: "again",
        state: second.state,
      });
      assert.equal(restored.status, "active");
      assert.equal(yield* tokens.accessToken("mail-reauth"), "access-again");
      const replacement = yield* store.get(tokenName);
      assert.equal(replacement._tag, "Some");
      if (replacement._tag === "Some") {
        const text = new TextDecoder().decode(replacement.value);
        assert.equal(text.includes("refresh-again"), true);
        assert.equal(text.includes("refresh-old"), false);
      }
      const revoked = yield* accounts.revoke("mail-reauth");
      assert.equal(revoked.status, "revoked");
      const blocked = yield* accounts
        .beginAuthorization({
          accountId: "mail-reauth",
          ...provider,
          clientId: "client",
          redirectUri: "http://127.0.0.1/callback",
          scopes: ["mail.read"],
        })
        .pipe(Effect.flip);
      assert.equal(blocked.reason, "revoked");
    }).pipe(Effect.provide(runtime));
  }),
);

it.effect("drops an old refresh that tries to write credentials after reauthorization", () =>
  Effect.gen(function* () {
    const http = Layer.effect(
      ExternalAccountHttp,
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        let grants = 0;
        return ExternalAccountHttp.of({
          postForm: (request) =>
            Effect.gen(function* () {
              if (request.body.includes("grant_type=refresh_token")) {
                yield* sql`
                  UPDATE exodus_external_accounts
                  SET status = 'pending', secret_generation = secret_generation + 1, revoked_at = NULL
                  WHERE account_id = 'mail-stale' AND status <> 'revoked'
                `;
                return { status: 200, bodyText: tokenBody("stale-access", "stale-refresh", 3600) };
              }
              grants += 1;
              return {
                status: 200,
                bodyText: tokenBody(
                  grants === 1 ? "access-1" : "access-2",
                  grants === 1 ? "refresh-1" : "refresh-2",
                  grants === 1 ? 1 : 7200,
                ),
              };
            }),
          get: () => Effect.succeed({ status: 204, bodyText: "" }),
        });
      }),
    );
    const dns = Layer.succeed(OutboundDnsLookup, {
      resolve: () => Effect.succeed(["1.1.1.1"]),
    });
    const config = ServerConfig.layerTest(process.cwd(), { prefix: "be14-stale-refresh-" }).pipe(
      Layer.provide(NodeServices.layer),
    );
    const secrets = ServerSecretStoreLayer.layer.pipe(
      Layer.provide(config),
      Layer.provide(NodeServices.layer),
    );
    const runtime = externalAccountLayer.pipe(
      Layer.provideMerge(tokenLayer.pipe(Layer.provide(http), Layer.provide(dns))),
      Layer.provide(dns),
      Layer.provideMerge(secrets),
      Layer.provideMerge(SqlitePersistence.layerMemory),
      Layer.provide(NodeServices.layer),
      Layer.provide(NodeCrypto.layer),
    );
    const provider = {
      authorizeUrl: "https://auth.example/authorize",
      tokenUrl: "https://auth.example/token",
    };
    yield* Effect.gen(function* () {
      const accounts = yield* ExternalAccountRegistry;
      const store = yield* ServerSecretStore;
      const tokens = yield* OAuthTokenManager;
      yield* accounts.create({
        accountId: "mail-stale",
        connectorKind: "mail",
        subject: "ada@example.com",
        scopes: ["mail.read"],
        ...provider,
      });
      const begun = yield* accounts.beginAuthorization({
        accountId: "mail-stale",
        ...provider,
        clientId: "client",
        redirectUri: "http://127.0.0.1/callback",
        scopes: ["mail.read"],
      });
      yield* accounts.completeAuthorization({
        accountId: "mail-stale",
        code: "first",
        state: begun.state,
      });
      const dropped = yield* tokens.accessToken("mail-stale").pipe(Effect.flip);
      assert.equal(dropped.reason, "token_rejected");
      assert.equal((yield* accounts.get("mail-stale"))?.status, "pending");
      const tokenName = externalAccountTokenSecretName("mail-stale");
      assert.equal((yield* store.get(tokenName))._tag, "None");
      yield* store.set(
        tokenName,
        new TextEncoder().encode(
          JSON.stringify({
            accessToken: "access-1",
            refreshToken: "refresh-1",
            expiresAtEpochMs: Date.now() + 3_600_000,
            tokenType: "Bearer",
            scopes: ["mail.read"],
            tokenUrl: provider.tokenUrl,
            clientId: "client",
          }),
        ),
      );
      const resurrected = yield* tokens.accessToken("mail-stale").pipe(Effect.flip);
      assert.equal(resurrected.reason, "token_rejected");
      const next = yield* accounts.beginAuthorization({
        accountId: "mail-stale",
        ...provider,
        clientId: "client",
        redirectUri: "http://127.0.0.1/callback",
        scopes: ["mail.read"],
      });
      yield* accounts.completeAuthorization({
        accountId: "mail-stale",
        code: "second",
        state: next.state,
      });
      assert.equal(yield* tokens.accessToken("mail-stale"), "access-2");
      const stored = yield* store.get(tokenName);
      assert.equal(stored._tag, "Some");
      if (stored._tag === "Some") {
        const text = new TextDecoder().decode(stored.value);
        assert.equal(text.includes("stale-access"), false);
        assert.equal(text.includes("access-2"), true);
      }
    }).pipe(Effect.provide(runtime));
  }),
);
