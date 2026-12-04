// @effect-diagnostics nodeBuiltinImport:off - the PKCE check uses unpadded base64url.
import * as NodeCryptoHash from "node:crypto";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";

import {
  ExternalAccountRegistry,
  layer as externalAccountLayer,
} from "../../../src/access/secrets/externalAccountRegistry.ts";
import {
  ExternalAccountHttp,
  externalAccountCredentialScopeKey,
  externalAccountTokenSecretName,
  layer as tokenLayer,
  OAuthTokenManager,
} from "../../../src/access/secrets/oauthTokenManager.ts";
import * as ServerSecretStoreLayer from "../../../src/access/secrets/ServerSecretStore.ts";
import * as ServerConfig from "../../../src/platform/config/ServerConfig.ts";
import { OutboundDnsLookup } from "../../../src/platform/http/outboundUrlGuard.ts";
import { ServerSecretStore } from "../../../src/platform/secrets/ServerSecretStoreTag.ts";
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
    postForm: (_url, body) =>
      Effect.gen(function* () {
        yield* Ref.update(posts, (current) => [...current, body]);
        if (body.includes("grant_type=refresh_token")) yield* Deferred.await(release);
        const refresh = body.includes("grant_type=refresh_token");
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
        yield* accounts.create({
          accountId: "mail-loop",
          connectorKind: "mail",
          subject: "ada@example.com",
          scopes: ["mail.read"],
        });
        const blocked = yield* accounts
          .beginAuthorization({
            accountId: "mail-loop",
            authorizeUrl: "https://example.com/authorize",
            tokenUrl: "http://127.0.0.1/token",
            clientId: "client",
            redirectUri: "http://127.0.0.1/callback",
            scopes: ["mail.read"],
          })
          .pipe(Effect.flip);
        assert.equal(blocked.reason, "url_rejected");
        assert.equal((yield* Ref.get(posts)).length, 0);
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
