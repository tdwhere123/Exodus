// @effect-diagnostics nodeBuiltinImport:off - the PKCE check uses unpadded base64url.
import * as NodeCrypto from "node:crypto";

import * as EffectNodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as ConfigProvider from "effect/ConfigProvider";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as TestClock from "effect/testing/TestClock";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
} from "@exodus/contracts/access";
import { EXODUS_EXTERNAL_ACCOUNT_METHODS as methods } from "@exodus/contracts/protocol/rpc";
import { makeExternalAccountHandlers } from "../../../src/transport/ws/handlers/externalAccountHandlers.ts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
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
  layerWithGmailLabels,
} from "../../../src/access/secrets/externalAccountRegistry.ts";
import {
  ExternalAccountHttp,
  externalAccountCredentialScopeKey,
  authorizationAttemptGeneration,
  externalAccountCredentialSecretName,
  externalAccountPendingSecretName,
  externalAccountTokenSecretName,
  guardedHttpLayer,
  layer as tokenLayer,
  OAuthTokenManager,
} from "../../../src/access/secrets/oauthTokenManager.ts";
import { publishLegacyExternalAccountCredentials } from "../../../src/access/secrets/legacyExternalAccountCredentials.ts";
import * as ServerSecretStoreLayer from "../../../src/access/secrets/ServerSecretStore.ts";
import * as ServerConfig from "../../../src/platform/config/ServerConfig.ts";
import {
  CALENDAR_GOOGLE_CONNECTOR_KIND,
  CALENDAR_GOOGLE_READONLY_SCOPE,
  calendarSourceDefinition,
  normalizeCalendarFilterDigest,
  normalizeCalendarTarget,
} from "@exodus/connector-calendar/definition";
import { GMAIL_CONNECTOR_KIND, GMAIL_READONLY_SCOPE } from "@exodus/connector-mail/definition";
import { AuthSessionId, PositiveInt } from "@exodus/contracts/protocol/identity";
import { ScopedObservationSubscription } from "@exodus/observation-core/collector";
import * as Schema from "effect/Schema";

const decodeScopedSubscription = Schema.decodeSync(ScopedObservationSubscription);
import { makeCalendarObservationDriver } from "../../../src/composition/connectors/calendarObservationCollector.ts";
import {
  makeGmailLabelsExchange,
  makeGmailObservationExchange,
} from "../../../src/composition/connectors/gmailObservationExchange.ts";
import {
  OutboundDnsLookup,
  OutboundHttpExchange,
  OutboundUrlRejected,
} from "../../../src/platform/http/outboundUrlGuard.ts";
import {
  SecretStorePersistError,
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

const httpLayer = (
  posts: Ref.Ref<ReadonlyArray<string>>,
  release: Deferred.Deferred<void>,
  onRefresh: Effect.Effect<void> = Effect.void,
) =>
  Layer.succeed(ExternalAccountHttp, {
    postForm: (request) =>
      Effect.gen(function* () {
        yield* Ref.update(posts, (current) => [...current, request.body]);
        const refresh = request.body.includes("grant_type=refresh_token");
        if (refresh) {
          yield* onRefresh;
          yield* Deferred.await(release);
        }
        return {
          status: 200,
          bodyText: tokenBody(
            refresh ? "access-2" : "access-1",
            refresh ? "refresh-2" : "refresh-1",
            refresh ? 7200 : 1,
          ),
        };
      }),
    get: (request) =>
      request.url === gmailIdentityUrl
        ? Effect.succeed({ status: 200, bodyText: '{"emailAddress":"primary@example.test"}' })
        : Effect.succeed({ status: 204, bodyText: "" }),
  });

const runtime = (
  posts: Ref.Ref<ReadonlyArray<string>>,
  release: Deferred.Deferred<void>,
  onRefresh?: Effect.Effect<void>,
) => {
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
  const tokens = tokenLayer.pipe(
    Layer.provide(httpLayer(posts, release, onRefresh)),
    Layer.provide(dns),
  );
  return externalAccountLayer.pipe(
    Layer.provideMerge(tokens),
    Layer.provide(dns),
    Layer.provideMerge(secrets),
    Layer.provideMerge(SqlitePersistence.layerMemory),
    Layer.provide(NodeServices.layer),
    Layer.provide(EffectNodeCrypto.layer),
  );
};

const withRuntime = <A, E, R>(
  posts: Ref.Ref<ReadonlyArray<string>>,
  release: Deferred.Deferred<void>,
  effect: Effect.Effect<A, E, R>,
  onRefresh?: Effect.Effect<void>,
) => effect.pipe(Effect.provide(runtime(posts, release, onRefresh)));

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
          (yield* secrets.get(externalAccountPendingSecretName("mail-loop", 2)))._tag,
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
    const refreshEntered = yield* Deferred.make<void>();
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
        assert.equal(
          new URL(begun.authorizationUrl).searchParams.get("code_challenge_method"),
          "S256",
        );
        const completed = yield* accounts.completeAuthorization({
          accountId: "mail-main",
          code: "code-1",
          state: begun.state,
        });
        assert.equal(completed.status, "active");
        assert.equal(completed.credentialScopeKey, fingerprint);
        const codePost = (yield* Ref.get(posts)).find((body) =>
          body.includes("authorization_code"),
        );
        const verifier = new URLSearchParams(codePost ?? "").get("code_verifier");
        assert.equal(codePost?.includes("code_challenge="), false);
        assert.equal(
          NodeCrypto.createHash("sha256")
            .update(verifier ?? "")
            .digest("base64url"),
          challenge,
        );
        const first = yield* Effect.forkChild(tokens.accessToken("mail-main"));
        const second = yield* Effect.forkChild(tokens.accessToken("mail-main"));
        yield* Deferred.await(refreshEntered);
        yield* Deferred.succeed(release, undefined);
        const left = yield* Fiber.join(first);
        const right = yield* Fiber.join(second);
        assert.equal(left, "access-2");
        assert.equal(right, "access-2");
        assert.equal(
          (yield* Ref.get(posts)).filter((body) => body.includes("grant_type=refresh_token"))
            .length,
          1,
        );
        const stored = yield* secrets.get(credentialForAttempt("mail-main", begun.state));
        assert.equal(stored._tag, "Some");
        if (stored._tag === "Some") {
          assert.equal(new TextDecoder().decode(stored.value).includes("refresh-2"), true);
        }
        const revoked = yield* accounts.revoke("mail-main");
        assert.equal(revoked.status, "revoked");
        assert.equal(
          (yield* secrets.get(credentialForAttempt("mail-main", begun.state)))._tag,
          "None",
        );
        assert.equal(
          (yield* secrets.get(externalAccountTokenSecretName("mail-main")))._tag,
          "None",
        );
        assert.equal((yield* secrets.get("google-profile"))._tag, "Some");
      }),
      Deferred.succeed(refreshEntered, undefined).pipe(Effect.asVoid),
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
    const config = ServerConfig.layerTest(process.cwd(), {
      prefix: "be14-credential-transport-",
    }).pipe(Layer.provide(NodeServices.layer));
    const secrets = ServerSecretStoreLayer.layer.pipe(
      Layer.provide(config),
      Layer.provide(NodeServices.layer),
    );
    const runtime = externalAccountLayer.pipe(
      Layer.provideMerge(
        tokenLayer.pipe(
          Layer.provide(guardedHttpLayer),
          Layer.provide(exchange),
          Layer.provide(dns),
        ),
      ),
      Layer.provide(dns),
      Layer.provideMerge(secrets),
      Layer.provideMerge(SqlitePersistence.layerMemory),
      Layer.provide(NodeServices.layer),
      Layer.provide(EffectNodeCrypto.layer),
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
      assert.equal(
        redirectCalls.some((call) => call.url.includes("evil.example")),
        false,
      );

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
      assert.equal(
        probeCalls.some((call) => call.url.includes("evil.example")),
        false,
      );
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
            }).pipe(
              Effect.andThen(
                Effect.fail(
                  new SecretStoreRemoveError({
                    resource: name,
                    cause: "partial",
                  }),
                ),
              ),
            )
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
      Layer.provide(EffectNodeCrypto.layer),
    );
    const tokenName = externalAccountTokenSecretName("mail-retry");
    const pendingName = externalAccountPendingSecretName("mail-retry", 2);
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
        tokenLayer.pipe(
          Layer.provide(guardedHttpLayer),
          Layer.provide(exchange),
          Layer.provide(dns),
        ),
      ),
      Layer.provide(dns),
      Layer.provideMerge(secrets),
      Layer.provideMerge(SqlitePersistence.layerMemory),
      Layer.provide(NodeServices.layer),
      Layer.provide(EffectNodeCrypto.layer),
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
        (yield* store.get(externalAccountPendingSecretName("mail-bind", 2)))._tag,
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
      const pendingName = externalAccountPendingSecretName(
        "mail-bind",
        authorizationAttemptGeneration(begun.state) ?? 0,
      );
      const pending = yield* store.get(pendingName);
      assert.equal(pending._tag, "Some");
      if (pending._tag === "Some") {
        const rewritten = JSON.parse(new TextDecoder().decode(pending.value)) as {
          tokenUrl: string;
        };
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
      const tokenName = credentialForAttempt("mail-bind", again.state);
      const stored = yield* store.get(tokenName);
      assert.equal(stored._tag, "Some");
      if (stored._tag === "Some") {
        const rewritten = JSON.parse(new TextDecoder().decode(stored.value)) as {
          tokenUrl: string;
        };
        rewritten.tokenUrl = "https://auth.example/steal";
        yield* store.set(tokenName, new TextEncoder().encode(JSON.stringify(rewritten)));
      }
      const beforeRefresh = (yield* Ref.get(calls)).length;
      const staleDestination = yield* tokens.accessToken("mail-bind").pipe(Effect.flip);
      assert.equal(staleDestination.reason, "url_rejected");
      assert.equal((yield* Ref.get(calls)).length, beforeRefresh);
      assert.equal(
        (yield* Ref.get(calls)).some((url) => url.endsWith("/steal")),
        false,
      );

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
      assert.equal(
        (yield* Ref.get(calls)).some((url) => url.includes("evil.example")),
        false,
      );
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
      Layer.provide(EffectNodeCrypto.layer),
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
      const tokenName = credentialForAttempt("mail-reauth", first.state);
      assert.equal((yield* store.get(tokenName))._tag, "None");
      assert.equal(
        (yield* store.get(
          externalAccountPendingSecretName(
            "mail-reauth",
            authorizationAttemptGeneration(first.state) ?? 0,
          ),
        ))._tag,
        "None",
      );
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
      assert.equal((yield* store.get(tokenName))._tag, "None");
      const replacement = yield* store.get(credentialForAttempt("mail-reauth", second.state));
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

const overlapRuntime = (
  http: Layer.Layer<ExternalAccountHttp>,
  prefix: string,
  registry = externalAccountLayer,
) => {
  const dns = Layer.succeed(OutboundDnsLookup, {
    resolve: () => Effect.succeed(["1.1.1.1"]),
  });
  const config = ServerConfig.layerTest(process.cwd(), { prefix }).pipe(
    Layer.provide(NodeServices.layer),
  );
  const secrets = ServerSecretStoreLayer.layer.pipe(
    Layer.provide(config),
    Layer.provide(NodeServices.layer),
  );
  return registry.pipe(
    Layer.provideMerge(tokenLayer.pipe(Layer.provide(http), Layer.provide(dns))),
    Layer.provide(dns),
    Layer.provideMerge(secrets),
    Layer.provideMerge(SqlitePersistence.layerMemory),
    Layer.provide(NodeServices.layer),
    Layer.provide(EffectNodeCrypto.layer),
  );
};

const providerEndpoints = {
  authorizeUrl: "https://auth.example/authorize",
  tokenUrl: "https://auth.example/token",
  probeUrl: "https://api.example/me",
};

const credentialForAttempt = (accountId: string, state: string) =>
  externalAccountCredentialSecretName(accountId, (authorizationAttemptGeneration(state) ?? 0) + 1);

const authorize = (accounts: ExternalAccountRegistry["Service"], accountId: string) =>
  Effect.gen(function* () {
    const begun = yield* accounts.beginAuthorization({
      accountId,
      authorizeUrl: providerEndpoints.authorizeUrl,
      tokenUrl: providerEndpoints.tokenUrl,
      clientId: "client",
      redirectUri: "http://127.0.0.1/callback",
      scopes: ["mail.read"],
    });
    return yield* accounts.completeAuthorization({
      accountId,
      code: "grant",
      state: begun.state,
    });
  });

it.effect(
  "settles joined token reads when their owner is cancelled and permits a fresh refresh",
  () =>
    Effect.gen(function* () {
      const posts = yield* Ref.make<ReadonlyArray<string>>([]);
      const entered = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      yield* Effect.gen(function* () {
        const accounts = yield* ExternalAccountRegistry;
        const tokens = yield* OAuthTokenManager;
        const accountId = "mail-cancel-refresh";
        yield* accounts.create({
          accountId,
          connectorKind: "mail",
          subject: "ada@example.com",
          scopes: ["mail.read"],
          ...providerEndpoints,
        });
        yield* authorize(accounts, accountId);
        const read = tokens
          .accessToken(accountId)
          .pipe(Effect.forkChild({ startImmediately: true }));
        const owner = yield* read;
        yield* Deferred.await(entered);
        const abandoned = yield* read;
        const remaining = yield* read;
        yield* Fiber.interrupt(abandoned);
        yield* Fiber.interrupt(owner);
        const joined = yield* Fiber.await(remaining);
        assert.isTrue(Exit.isFailure(joined) && Cause.hasInterruptsOnly(joined.cause));
        yield* Deferred.succeed(release, undefined);
        assert.equal(yield* tokens.accessToken(accountId), "access-2");
        assert.equal(
          (yield* Ref.get(posts)).filter((body) => body.includes("grant_type=refresh_token"))
            .length,
          2,
        );
      }).pipe(
        Effect.provide(
          runtime(posts, release, Deferred.succeed(entered, undefined).pipe(Effect.asVoid)),
        ),
      );
    }),
);

it.effect("keeps a newer grant when an older refresh finishes after reconnect", () =>
  Effect.gen(function* () {
    const refreshEntered = yield* Deferred.make<void>();
    const releaseRefresh = yield* Deferred.make<void>();
    let grants = 0;
    const http = Layer.succeed(ExternalAccountHttp, {
      postForm: (request) =>
        Effect.gen(function* () {
          if (request.body.includes("grant_type=refresh_token")) {
            yield* Deferred.succeed(refreshEntered, undefined);
            yield* Deferred.await(releaseRefresh);
            return { status: 200, bodyText: tokenBody("stale-access", "stale-refresh", 3600) };
          }
          grants += 1;
          return {
            status: 200,
            bodyText: tokenBody(
              grants === 1 ? "access-1" : "access-grant",
              grants === 1 ? "refresh-1" : "refresh-grant",
              grants === 1 ? 1 : 7200,
            ),
          };
        }),
      get: () => Effect.succeed({ status: 204, bodyText: "" }),
    });
    yield* Effect.gen(function* () {
      const accounts = yield* ExternalAccountRegistry;
      const store = yield* ServerSecretStore;
      const tokens = yield* OAuthTokenManager;
      const sql = yield* SqlClient.SqlClient;
      const accountId = "mail-overlap";
      yield* accounts.create({
        accountId,
        connectorKind: "mail",
        subject: "ada@example.com",
        scopes: ["mail.read"],
        ...providerEndpoints,
      });
      yield* authorize(accounts, accountId);
      const generation = yield* sql<{ secretGeneration: number }>`
        SELECT secret_generation AS secretGeneration
        FROM exodus_external_accounts WHERE account_id = ${accountId}
      `;
      assert.equal(generation[0]?.secretGeneration, 3);
      const refresh = yield* Effect.forkChild(tokens.accessToken(accountId));
      yield* Deferred.await(refreshEntered);
      const duringRefresh = yield* sql<{ status: string; secretGeneration: number }>`
        SELECT status, secret_generation AS secretGeneration
        FROM exodus_external_accounts WHERE account_id = ${accountId}
      `;
      assert.deepStrictEqual(duringRefresh, [{ status: "active", secretGeneration: 3 }]);
      const restored = yield* authorize(accounts, accountId);
      assert.equal(restored.status, "active");
      yield* Deferred.succeed(releaseRefresh, undefined);
      const dropped = yield* Fiber.join(refresh).pipe(Effect.flip);
      assert.equal(dropped.reason, "token_rejected");
      assert.equal((yield* accounts.get(accountId))?.status, "active");
      assert.equal(yield* tokens.accessToken(accountId), "access-grant");
      const [published] = yield* sql<{ publishedGeneration: number | null }>`
        SELECT published_generation AS publishedGeneration
        FROM exodus_external_accounts WHERE account_id = ${accountId}
      `;
      const stored = yield* store.get(
        externalAccountCredentialSecretName(accountId, published?.publishedGeneration ?? 0),
      );
      assert.equal(stored._tag, "Some");
      if (stored._tag === "Some") {
        const text = new TextDecoder().decode(stored.value);
        assert.equal(text.includes("access-grant"), true);
        assert.equal(text.includes("stale-access"), false);
      }
    }).pipe(Effect.provide(overlapRuntime(http, "be14-overlap-refresh-")));
  }),
);

it.effect("a rejected refresh does not clear a reconnect that started while it was in flight", () =>
  Effect.gen(function* () {
    const refreshEntered = yield* Deferred.make<void>();
    const releaseRefresh = yield* Deferred.make<void>();
    let grants = 0;
    const http = Layer.succeed(ExternalAccountHttp, {
      postForm: (request) =>
        Effect.gen(function* () {
          if (request.body.includes("grant_type=refresh_token")) {
            yield* Deferred.succeed(refreshEntered, undefined);
            yield* Deferred.await(releaseRefresh);
            return { status: 401, bodyText: "rejected" };
          }
          grants += 1;
          return {
            status: 200,
            bodyText: tokenBody(
              grants === 1 ? "access-1" : "access-grant",
              grants === 1 ? "refresh-1" : "refresh-grant",
              grants === 1 ? 1 : 7200,
            ),
          };
        }),
      get: () => Effect.succeed({ status: 204, bodyText: "" }),
    });
    yield* Effect.gen(function* () {
      const accounts = yield* ExternalAccountRegistry;
      const store = yield* ServerSecretStore;
      const tokens = yield* OAuthTokenManager;
      const sql = yield* SqlClient.SqlClient;
      const accountId = "mail-rejected";
      yield* accounts.create({
        accountId,
        connectorKind: "mail",
        subject: "ada@example.com",
        scopes: ["mail.read"],
        ...providerEndpoints,
      });
      yield* authorize(accounts, accountId);
      const refresh = yield* Effect.forkChild(tokens.accessToken(accountId));
      yield* Deferred.await(refreshEntered);
      const duringRefresh = yield* sql<{ status: string; secretGeneration: number }>`
        SELECT status, secret_generation AS secretGeneration
        FROM exodus_external_accounts WHERE account_id = ${accountId}
      `;
      assert.deepStrictEqual(duringRefresh, [{ status: "active", secretGeneration: 3 }]);
      const begun = yield* accounts.beginAuthorization({
        accountId,
        authorizeUrl: providerEndpoints.authorizeUrl,
        tokenUrl: providerEndpoints.tokenUrl,
        clientId: "client",
        redirectUri: "http://127.0.0.1/callback",
        scopes: ["mail.read"],
      });
      const pendingName = externalAccountPendingSecretName(
        accountId,
        authorizationAttemptGeneration(begun.state) ?? 0,
      );
      assert.equal((yield* store.get(pendingName))._tag, "Some");
      assert.deepStrictEqual(
        yield* sql<{ status: string; secretGeneration: number }>`
          SELECT status, secret_generation AS secretGeneration
          FROM exodus_external_accounts WHERE account_id = ${accountId}
        `,
        [{ status: "active", secretGeneration: 4 }],
      );
      yield* Deferred.succeed(releaseRefresh, undefined);
      const dropped = yield* Fiber.join(refresh).pipe(Effect.flip);
      assert.equal(dropped.reason, "token_rejected");
      assert.equal((yield* store.get(pendingName))._tag, "Some");
      assert.deepStrictEqual(
        yield* sql<{ status: string; secretGeneration: number }>`
          SELECT status, secret_generation AS secretGeneration
          FROM exodus_external_accounts WHERE account_id = ${accountId}
        `,
        [{ status: "active", secretGeneration: 4 }],
      );
      const restored = yield* accounts.completeAuthorization({
        accountId,
        code: "grant",
        state: begun.state,
      });
      assert.equal(restored.status, "active");
      assert.equal(yield* tokens.accessToken(accountId), "access-grant");
      const stored = yield* store.get(credentialForAttempt(accountId, begun.state));
      assert.equal(stored._tag, "Some");
      if (stored._tag === "Some") {
        assert.equal(new TextDecoder().decode(stored.value).includes("refresh-grant"), true);
      }
    }).pipe(Effect.provide(overlapRuntime(http, "be14-overlap-rejected-")));
  }),
);

it.effect("backfills provider URLs onto the same account and then authorizes it", () =>
  Effect.gen(function* () {
    const posts = yield* Ref.make<ReadonlyArray<string>>([]);
    const release = yield* Deferred.make<void>();
    yield* Deferred.succeed(release, undefined);
    yield* withRuntime(
      posts,
      release,
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const accounts = yield* ExternalAccountRegistry;
        const tokens = yield* OAuthTokenManager;
        const accountId = "mail-backfill";
        const now = "2026-12-05T00:00:00.000Z";
        yield* sql`
          INSERT INTO exodus_external_accounts (
            account_id, connector_kind, subject, scopes_json, credential_scope_key, status,
            secret_generation, probe_url, created_at, updated_at, revoked_at
          ) VALUES (
            ${accountId}, 'mail', 'ada@example.com', '["mail.read"]', ${"b".repeat(64)},
            'pending', 1, NULL, ${now}, ${now}, NULL
          )
        `;
        const rebound = yield* accounts.create({
          accountId,
          connectorKind: "mail",
          subject: "ada@example.com",
          scopes: ["mail.read"],
          ...providerEndpoints,
        });
        assert.equal(rebound.accountId, accountId);
        assert.equal(rebound.status, "pending");
        const conflict = yield* accounts
          .create({
            accountId,
            connectorKind: "mail",
            subject: "ada@example.com",
            scopes: ["mail.read"],
            ...providerEndpoints,
          })
          .pipe(Effect.flip);
        assert.equal(conflict.reason, "conflict");
        const restored = yield* authorize(accounts, accountId);
        assert.equal(restored.status, "active");
        assert.equal(yield* tokens.accessToken(accountId), "access-2");
        const probed = yield* accounts.testConnection(accountId);
        assert.equal(probed.ok, true);
        assert.equal(probed.status, 204);
      }),
    );
  }),
);

it.effect("a late authorization callback does not replace a newer reconnect", () =>
  Effect.gen(function* () {
    const firstCodeEntered = yield* Deferred.make<void>();
    const releaseFirstCode = yield* Deferred.make<void>();
    let grants = 0;
    const http = Layer.succeed(ExternalAccountHttp, {
      postForm: (request) =>
        Effect.gen(function* () {
          if (!request.body.includes("grant_type=authorization_code")) {
            return { status: 200, bodyText: tokenBody("access-refresh", "refresh-refresh", 7200) };
          }
          grants += 1;
          if (grants === 1) {
            yield* Deferred.succeed(firstCodeEntered, undefined);
            yield* Deferred.await(releaseFirstCode);
            return { status: 200, bodyText: tokenBody("access-old", "refresh-old", 7200) };
          }
          return { status: 200, bodyText: tokenBody("access-new", "refresh-new", 7200) };
        }),
      get: () => Effect.succeed({ status: 204, bodyText: "" }),
    });
    yield* Effect.gen(function* () {
      const accounts = yield* ExternalAccountRegistry;
      const store = yield* ServerSecretStore;
      const tokens = yield* OAuthTokenManager;
      const accountId = "mail-late";
      yield* accounts.create({
        accountId,
        connectorKind: "mail",
        subject: "ada@example.com",
        scopes: ["mail.read"],
        ...providerEndpoints,
      });
      const first = yield* accounts.beginAuthorization({
        accountId,
        ...providerEndpoints,
        clientId: "client",
        redirectUri: "http://127.0.0.1/callback",
        scopes: ["mail.read"],
      });
      const late = yield* Effect.forkChild(
        accounts.completeAuthorization({ accountId, code: "old", state: first.state }),
      );
      yield* Deferred.await(firstCodeEntered);
      const newer = yield* accounts.beginAuthorization({
        accountId,
        ...providerEndpoints,
        clientId: "client",
        redirectUri: "http://127.0.0.1/callback",
        scopes: ["mail.read"],
      });
      const restored = yield* accounts.completeAuthorization({
        accountId,
        code: "new",
        state: newer.state,
      });
      assert.equal(restored.status, "active");
      assert.equal(yield* tokens.accessToken(accountId), "access-new");
      yield* Deferred.succeed(releaseFirstCode, undefined);
      const dropped = yield* Fiber.join(late).pipe(Effect.flip);
      assert.equal(dropped.reason, "token_rejected");
      assert.equal(yield* tokens.accessToken(accountId), "access-new");
      const stored = yield* store.get(credentialForAttempt(accountId, newer.state));
      assert.equal(stored._tag, "Some");
      if (stored._tag === "Some") {
        const body = new TextDecoder().decode(stored.value);
        assert.equal(body.includes("refresh-new"), true);
        assert.equal(body.includes("refresh-old"), false);
      }
    }).pipe(Effect.provide(overlapRuntime(http, "be14-late-callback-")));
  }),
);

it.effect(
  "requires a new authorization after provider URLs are filled onto an active account",
  () =>
    Effect.gen(function* () {
      const release = yield* Deferred.make<void>();
      yield* Deferred.succeed(release, undefined);
      const http = Layer.succeed(ExternalAccountHttp, {
        postForm: () =>
          Effect.succeed({ status: 200, bodyText: tokenBody("access-new", "refresh-new", 7200) }),
        get: () => Effect.succeed({ status: 204, bodyText: "" }),
      });
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const accounts = yield* ExternalAccountRegistry;
        const store = yield* ServerSecretStore;
        const tokens = yield* OAuthTokenManager;
        const accountId = "mail-rebind";
        const now = "2026-12-05T00:00:00.000Z";
        yield* sql`
        INSERT INTO exodus_external_accounts (
          account_id, connector_kind, subject, scopes_json, credential_scope_key, status,
          secret_generation, probe_url, created_at, updated_at, revoked_at
        ) VALUES (
          ${accountId}, 'mail', 'ada@example.com', '["mail.read"]', ${"c".repeat(64)},
          'active', 3, NULL, ${now}, ${now}, NULL
        )
      `;
        const oldToken = JSON.stringify({
          accessToken: "access-old",
          refreshToken: "refresh-old",
          expiresAtEpochMs: (yield* Clock.currentTimeMillis) + 7_200_000,
          tokenType: "Bearer",
          scopes: ["mail.read"],
          tokenUrl: providerEndpoints.tokenUrl,
          clientId: "client",
        });
        yield* store.set(
          externalAccountTokenSecretName(accountId),
          new TextEncoder().encode(oldToken),
        );
        const rebound = yield* accounts.create({
          accountId,
          connectorKind: "mail",
          subject: "ada@example.com",
          scopes: ["mail.read"],
          ...providerEndpoints,
        });
        assert.equal(rebound.status, "pending");
        const blocked = yield* tokens.accessToken(accountId).pipe(Effect.flip);
        assert.equal(blocked.reason, "token_rejected");
        assert.equal((yield* store.get(externalAccountTokenSecretName(accountId)))._tag, "None");
        const restored = yield* authorize(accounts, accountId);
        assert.equal(restored.status, "active");
        assert.equal(yield* tokens.accessToken(accountId), "access-new");
      }).pipe(Effect.provide(overlapRuntime(http, "be14-url-reauth-")));
    }),
);

it.effect(
  "a failed credential save does not publish, and a later reconnect keeps the new grant",
  () =>
    Effect.gen(function* () {
      const files = new Map<string, Uint8Array>();
      const failCredential = { current: true };
      let grants = 0;
      const http = Layer.succeed(ExternalAccountHttp, {
        postForm: () =>
          Effect.sync(() => {
            grants += 1;
            const fresh = grants === 2 ? "access-new" : `discarded-${grants}`;
            return { status: 200, bodyText: tokenBody(fresh, `${fresh}-refresh`, 7200) };
          }),
        get: () => Effect.succeed({ status: 204, bodyText: "" }),
      });
      const secretsLayer = Layer.succeed(ServerSecretStore, {
        get: (name) =>
          Effect.sync(() => {
            const value = files.get(name);
            return value === undefined ? Option.none() : Option.some(value);
          }),
        set: (name, value) =>
          failCredential.current && name.startsWith("external-account-token.")
            ? Effect.sync(() => {
                failCredential.current = false;
              }).pipe(
                Effect.andThen(
                  Effect.fail(new SecretStorePersistError({ resource: name, cause: "disk" })),
                ),
              )
            : Effect.sync(() => void files.set(name, Uint8Array.from(value))),
        create: (name, value) => Effect.sync(() => void files.set(name, Uint8Array.from(value))),
        getOrCreateRandom: () => Effect.die("unused"),
        remove: (name) => Effect.sync(() => void files.delete(name)),
      });
      const dns = Layer.succeed(OutboundDnsLookup, { resolve: () => Effect.succeed(["1.1.1.1"]) });
      const runtime = externalAccountLayer.pipe(
        Layer.provideMerge(tokenLayer.pipe(Layer.provide(http), Layer.provide(dns))),
        Layer.provide(dns),
        Layer.provideMerge(secretsLayer),
        Layer.provideMerge(SqlitePersistence.layerMemory),
        Layer.provide(NodeServices.layer),
        Layer.provide(EffectNodeCrypto.layer),
      );
      yield* Effect.gen(function* () {
        const accounts = yield* ExternalAccountRegistry;
        const sql = yield* SqlClient.SqlClient;
        const store = yield* ServerSecretStore;
        const tokens = yield* OAuthTokenManager;
        const accountId = "mail-publish";
        yield* accounts.create({
          accountId,
          connectorKind: "mail",
          subject: "ada@example.com",
          scopes: ["mail.read"],
          ...providerEndpoints,
        });
        const failedBegin = yield* accounts.beginAuthorization({
          accountId,
          ...providerEndpoints,
          clientId: "client",
          redirectUri: "http://127.0.0.1/callback",
          scopes: ["mail.read"],
        });
        const failedSave = yield* accounts
          .completeAuthorization({ accountId, code: "first", state: failedBegin.state })
          .pipe(Effect.flip);
        assert.equal(failedSave.reason, "token_rejected");
        assert.equal((yield* accounts.get(accountId))?.status, "pending");
        const blocked = yield* tokens.accessToken(accountId).pipe(Effect.flip);
        assert.equal(blocked.reason, "token_rejected");
        const published = yield* accounts.beginAuthorization({
          accountId,
          ...providerEndpoints,
          clientId: "client",
          redirectUri: "http://127.0.0.1/callback",
          scopes: ["mail.read"],
        });
        const active = yield* accounts.completeAuthorization({
          accountId,
          code: "second",
          state: published.state,
        });
        assert.equal(active.status, "active");
        assert.equal(yield* tokens.accessToken(accountId), "access-new");
        const [row] = yield* sql<{ publishedGeneration: number | null }>`
        SELECT published_generation AS publishedGeneration
        FROM exodus_external_accounts WHERE account_id = ${accountId}
      `;
        failCredential.current = true;
        const reconnect = yield* accounts.beginAuthorization({
          accountId,
          ...providerEndpoints,
          clientId: "client",
          redirectUri: "http://127.0.0.1/callback",
          scopes: ["mail.read"],
        });
        const lost = yield* accounts
          .completeAuthorization({ accountId, code: "third", state: reconnect.state })
          .pipe(Effect.flip);
        assert.equal(lost.reason, "token_rejected");
        assert.equal((yield* accounts.get(accountId))?.status, "active");
        const [after] = yield* sql<{ publishedGeneration: number | null }>`
        SELECT published_generation AS publishedGeneration
        FROM exodus_external_accounts WHERE account_id = ${accountId}
      `;
        assert.equal(after?.publishedGeneration, row?.publishedGeneration);
        assert.equal(yield* tokens.accessToken(accountId), "access-new");
        const kept = yield* store.get(credentialForAttempt(accountId, published.state));
        assert.equal(kept._tag, "Some");
        if (kept._tag === "Some") {
          assert.equal(new TextDecoder().decode(kept.value).includes("access-new"), true);
        }
      }).pipe(Effect.provide(runtime));
    }),
);

const legacyAccountToken = (accessToken: string, nowMs: number) =>
  JSON.stringify({
    accessToken,
    refreshToken: `${accessToken}-refresh`,
    expiresAtEpochMs: nowMs + 7_200_000,
    tokenType: "Bearer",
    scopes: ["mail.read"],
    tokenUrl: providerEndpoints.tokenUrl,
    clientId: "client",
  });

const installLegacyActiveAccount = (
  sql: SqlClient.SqlClient,
  store: ServerSecretStore["Service"],
  accountId: string,
) =>
  Effect.gen(function* () {
    const now = "2026-12-05T00:00:00.000Z";
    yield* sql`
      INSERT INTO exodus_external_accounts (
        account_id, connector_kind, subject, scopes_json, credential_scope_key, status,
        secret_generation, authorize_url, token_url, probe_url, created_at, updated_at, revoked_at
      ) VALUES (
        ${accountId}, 'mail', 'ada@example.com', '["mail.read"]', ${"d".repeat(64)},
        'active', 3, ${providerEndpoints.authorizeUrl}, ${providerEndpoints.tokenUrl},
        ${providerEndpoints.probeUrl}, ${now}, ${now}, NULL
      )
    `;
    yield* store.set(
      externalAccountTokenSecretName(accountId),
      new TextEncoder().encode(legacyAccountToken("access-old", yield* Clock.currentTimeMillis)),
    );
  });

it.effect("upgrades an active account that only has the legacy credential slot", () =>
  Effect.gen(function* () {
    const http = Layer.succeed(ExternalAccountHttp, {
      postForm: () => Effect.die("the upgraded credential is still fresh"),
      get: () => Effect.succeed({ status: 204, bodyText: "" }),
    });
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const store = yield* ServerSecretStore;
      const accounts = yield* ExternalAccountRegistry;
      const tokens = yield* OAuthTokenManager;
      const accountId = "mail-legacy";
      yield* installLegacyActiveAccount(sql, store, accountId);
      yield* publishLegacyExternalAccountCredentials;
      assert.equal((yield* accounts.get(accountId))?.status, "active");
      assert.equal(yield* tokens.accessToken(accountId), "access-old");
      const [row] = yield* sql<{ publishedGeneration: number | null }>`
        SELECT published_generation AS publishedGeneration
        FROM exodus_external_accounts WHERE account_id = ${accountId}
      `;
      assert.equal(row?.publishedGeneration, 3);
      const slot = yield* store.get(externalAccountCredentialSecretName(accountId, 3));
      assert.equal(slot._tag, "Some");
      if (slot._tag === "Some") {
        assert.equal(new TextDecoder().decode(slot.value).includes("access-old"), true);
      }
      assert.equal((yield* store.get(externalAccountTokenSecretName(accountId)))._tag, "None");
    }).pipe(Effect.provide(overlapRuntime(http, "be14-legacy-upgrade-")));
  }),
);

it.effect("re-running credential recovery keeps the already-published generation", () =>
  Effect.gen(function* () {
    const http = Layer.succeed(ExternalAccountHttp, {
      postForm: () => Effect.die("the upgraded credential is still fresh"),
      get: () => Effect.succeed({ status: 204, bodyText: "" }),
    });
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const store = yield* ServerSecretStore;
      const accounts = yield* ExternalAccountRegistry;
      const tokens = yield* OAuthTokenManager;
      const accountId = "mail-legacy-again";
      yield* installLegacyActiveAccount(sql, store, accountId);
      yield* publishLegacyExternalAccountCredentials;
      yield* publishLegacyExternalAccountCredentials;
      assert.equal((yield* accounts.get(accountId))?.status, "active");
      assert.equal(yield* tokens.accessToken(accountId), "access-old");
      const slot = yield* store.get(externalAccountCredentialSecretName(accountId, 3));
      assert.equal(slot._tag, "Some");
      assert.equal((yield* store.get(externalAccountTokenSecretName(accountId)))._tag, "None");
    }).pipe(Effect.provide(overlapRuntime(http, "be14-legacy-second-startup-")));
  }),
);

it.effect("a failed legacy credential copy does not leave the account active", () =>
  Effect.gen(function* () {
    const files = new Map<string, Uint8Array>();
    const secretsLayer = Layer.succeed(ServerSecretStore, {
      get: (name) =>
        Effect.sync(() => {
          const value = files.get(name);
          return value === undefined ? Option.none() : Option.some(value);
        }),
      set: (name, value) =>
        /\.\d+$/.test(name)
          ? Effect.fail(new SecretStorePersistError({ resource: name, cause: "disk" }))
          : Effect.sync(() => void files.set(name, Uint8Array.from(value))),
      create: (name, value) => Effect.sync(() => void files.set(name, Uint8Array.from(value))),
      getOrCreateRandom: () => Effect.die("unused"),
      remove: (name) => Effect.sync(() => void files.delete(name)),
    });
    const http = Layer.succeed(ExternalAccountHttp, {
      postForm: () => Effect.die("unused"),
      get: () => Effect.succeed({ status: 204, bodyText: "" }),
    });
    const dns = Layer.succeed(OutboundDnsLookup, { resolve: () => Effect.succeed(["1.1.1.1"]) });
    const runtime = externalAccountLayer.pipe(
      Layer.provideMerge(tokenLayer.pipe(Layer.provide(http), Layer.provide(dns))),
      Layer.provide(dns),
      Layer.provideMerge(secretsLayer),
      Layer.provideMerge(SqlitePersistence.layerMemory),
      Layer.provide(NodeServices.layer),
      Layer.provide(EffectNodeCrypto.layer),
    );
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const store = yield* ServerSecretStore;
      const accounts = yield* ExternalAccountRegistry;
      const tokens = yield* OAuthTokenManager;
      const accountId = "mail-legacy-fail";
      yield* installLegacyActiveAccount(sql, store, accountId);
      yield* publishLegacyExternalAccountCredentials;
      assert.equal((yield* accounts.get(accountId))?.status, "pending");
      const blocked = yield* tokens.accessToken(accountId).pipe(Effect.flip);
      assert.equal(blocked.reason, "token_rejected");
      const [row] = yield* sql<{ publishedGeneration: number | null }>`
        SELECT published_generation AS publishedGeneration
        FROM exodus_external_accounts WHERE account_id = ${accountId}
      `;
      assert.equal(row?.publishedGeneration ?? null, null);
      assert.equal((yield* store.get(externalAccountTokenSecretName(accountId)))._tag, "Some");
    }).pipe(Effect.provide(runtime));
  }),
);

it.effect("a failed generation-slot delete stays retryable on the next unbind", () =>
  Effect.gen(function* () {
    const files = new Map<string, Uint8Array>();
    const failRemove = { current: true };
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
        failRemove.current && /^external-account-token\.[^.]+\.\d+$/.test(name)
          ? Effect.sync(() => {
              failRemove.current = false;
            }).pipe(
              Effect.andThen(
                Effect.fail(new SecretStoreRemoveError({ resource: name, cause: "disk" })),
              ),
            )
          : Effect.sync(() => void files.delete(name)),
    });
    const http = Layer.succeed(ExternalAccountHttp, {
      postForm: () =>
        Effect.succeed({ status: 200, bodyText: tokenBody("access-1", "refresh-1", 7200) }),
      get: () => Effect.succeed({ status: 204, bodyText: "" }),
    });
    const dns = Layer.succeed(OutboundDnsLookup, { resolve: () => Effect.succeed(["1.1.1.1"]) });
    const runtime = externalAccountLayer.pipe(
      Layer.provideMerge(tokenLayer.pipe(Layer.provide(http), Layer.provide(dns))),
      Layer.provide(dns),
      Layer.provideMerge(secretsLayer),
      Layer.provideMerge(SqlitePersistence.layerMemory),
      Layer.provide(NodeServices.layer),
      Layer.provide(EffectNodeCrypto.layer),
    );
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const store = yield* ServerSecretStore;
      const accounts = yield* ExternalAccountRegistry;
      const tokens = yield* OAuthTokenManager;
      const accountId = "mail-unbind";
      yield* accounts.create({
        accountId,
        connectorKind: "mail",
        subject: "ada@example.com",
        scopes: ["mail.read"],
        ...providerEndpoints,
      });
      const active = yield* authorize(accounts, accountId);
      assert.equal(active.status, "active");
      const [published] = yield* sql<{ publishedGeneration: number | null }>`
        SELECT published_generation AS publishedGeneration
        FROM exodus_external_accounts WHERE account_id = ${accountId}
      `;
      const slotName = externalAccountCredentialSecretName(
        accountId,
        published?.publishedGeneration ?? 0,
      );
      assert.equal((yield* store.get(slotName))._tag, "Some");
      const failed = yield* accounts.revoke(accountId).pipe(Effect.flip);
      assert.equal(failed.reason, "token_rejected");
      assert.equal((yield* accounts.get(accountId))?.status, "revoked");
      const blocked = yield* tokens.accessToken(accountId).pipe(Effect.flip);
      assert.equal(blocked.reason, "revoked");
      assert.equal((yield* store.get(slotName))._tag, "Some");
      const [kept] = yield* sql<{ publishedGeneration: number | null; status: string }>`
        SELECT published_generation AS publishedGeneration, status
        FROM exodus_external_accounts WHERE account_id = ${accountId}
      `;
      assert.equal(kept?.status, "revoked");
      assert.equal(kept?.publishedGeneration, published?.publishedGeneration);
      const revoked = yield* accounts.revoke(accountId);
      assert.equal(revoked.status, "revoked");
      assert.equal((yield* store.get(slotName))._tag, "None");
      const [after] = yield* sql<{ publishedGeneration: number | null; status: string }>`
        SELECT published_generation AS publishedGeneration, status
        FROM exodus_external_accounts WHERE account_id = ${accountId}
      `;
      assert.equal(after?.status, "revoked");
      assert.equal(after?.publishedGeneration ?? null, null);
    }).pipe(Effect.provide(runtime));
  }),
);

it.effect("a failed legacy-slot delete leaves the account unusable until the next unbind", () =>
  Effect.gen(function* () {
    const files = new Map<string, Uint8Array>();
    const failLegacy = { current: false };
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
        failLegacy.current && /^external-account-token\.[^.]+$/.test(name)
          ? Effect.sync(() => {
              failLegacy.current = false;
            }).pipe(
              Effect.andThen(
                Effect.fail(new SecretStoreRemoveError({ resource: name, cause: "disk" })),
              ),
            )
          : Effect.sync(() => void files.delete(name)),
    });
    const http = Layer.succeed(ExternalAccountHttp, {
      postForm: () =>
        Effect.succeed({ status: 200, bodyText: tokenBody("access-1", "refresh-1", 7200) }),
      get: () => Effect.succeed({ status: 204, bodyText: "" }),
    });
    const dns = Layer.succeed(OutboundDnsLookup, { resolve: () => Effect.succeed(["1.1.1.1"]) });
    const runtime = externalAccountLayer.pipe(
      Layer.provideMerge(tokenLayer.pipe(Layer.provide(http), Layer.provide(dns))),
      Layer.provide(dns),
      Layer.provideMerge(secretsLayer),
      Layer.provideMerge(SqlitePersistence.layerMemory),
      Layer.provide(NodeServices.layer),
      Layer.provide(EffectNodeCrypto.layer),
    );
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const store = yield* ServerSecretStore;
      const accounts = yield* ExternalAccountRegistry;
      const tokens = yield* OAuthTokenManager;
      const accountId = "mail-unbind-legacy";
      yield* accounts.create({
        accountId,
        connectorKind: "mail",
        subject: "ada@example.com",
        scopes: ["mail.read"],
        ...providerEndpoints,
      });
      const active = yield* authorize(accounts, accountId);
      assert.equal(active.status, "active");
      const [published] = yield* sql<{ publishedGeneration: number | null }>`
        SELECT published_generation AS publishedGeneration
        FROM exodus_external_accounts WHERE account_id = ${accountId}
      `;
      const slotName = externalAccountCredentialSecretName(
        accountId,
        published?.publishedGeneration ?? 0,
      );
      const legacyName = externalAccountTokenSecretName(accountId);
      yield* store.set(legacyName, new TextEncoder().encode("legacy-left"));
      failLegacy.current = true;
      const failed = yield* accounts.revoke(accountId).pipe(Effect.flip);
      assert.equal(failed.reason, "token_rejected");
      assert.equal((yield* accounts.get(accountId))?.status, "revoked");
      const blocked = yield* tokens.accessToken(accountId).pipe(Effect.flip);
      assert.equal(blocked.reason, "revoked");
      assert.equal((yield* store.get(slotName))._tag, "None");
      assert.equal((yield* store.get(legacyName))._tag, "Some");
      const [kept] = yield* sql<{ publishedGeneration: number | null; status: string }>`
        SELECT published_generation AS publishedGeneration, status
        FROM exodus_external_accounts WHERE account_id = ${accountId}
      `;
      assert.equal(kept?.status, "revoked");
      assert.equal(kept?.publishedGeneration, published?.publishedGeneration);
      const revoked = yield* accounts.revoke(accountId);
      assert.equal(revoked.status, "revoked");
      assert.equal((yield* store.get(legacyName))._tag, "None");
      assert.equal((yield* store.get(slotName))._tag, "None");
      const stillBlocked = yield* tokens.accessToken(accountId).pipe(Effect.flip);
      assert.equal(stillBlocked.reason, "revoked");
      const [after] = yield* sql<{ publishedGeneration: number | null; status: string }>`
        SELECT published_generation AS publishedGeneration, status
        FROM exodus_external_accounts WHERE account_id = ${accountId}
      `;
      assert.equal(after?.status, "revoked");
      assert.equal(after?.publishedGeneration ?? null, null);
    }).pipe(Effect.provide(runtime));
  }),
);

it.effect("a reconnect that completes during unbind does not leave the current credential", () =>
  Effect.gen(function* () {
    const base = yield* Clock.Clock;
    const holdUnbind = { armed: false };
    const unbindHeld = yield* Deferred.make<void>();
    const releaseUnbind = yield* Deferred.make<void>();
    const clock = Clock.Clock.of({
      currentTimeMillisUnsafe: () => base.currentTimeMillisUnsafe(),
      currentTimeNanosUnsafe: () => base.currentTimeNanosUnsafe(),
      monotonicTimeNanosUnsafe: () => base.monotonicTimeNanosUnsafe(),
      currentTimeMillis: Effect.gen(function* () {
        if (holdUnbind.armed) {
          holdUnbind.armed = false;
          yield* Deferred.succeed(unbindHeld, undefined);
          yield* Deferred.await(releaseUnbind);
        }
        return base.currentTimeMillisUnsafe();
      }),
      currentTimeNanos: Effect.sync(() => base.currentTimeNanosUnsafe()),
      monotonicTimeNanos: Effect.sync(() => base.monotonicTimeNanosUnsafe()),
      sleep: (duration) => base.sleep(duration),
    });
    const http = Layer.succeed(ExternalAccountHttp, {
      postForm: () =>
        Effect.succeed({
          status: 200,
          bodyText: tokenBody("access-reconnect", "refresh-reconnect", 7200),
        }),
      get: () => Effect.succeed({ status: 204, bodyText: "" }),
    });
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const store = yield* ServerSecretStore;
      const accounts = yield* ExternalAccountRegistry;
      const tokens = yield* OAuthTokenManager;
      const accountId = "mail-unbind-overlap";
      yield* accounts.create({
        accountId,
        connectorKind: "mail",
        subject: "ada@example.com",
        scopes: ["mail.read"],
        ...providerEndpoints,
      });
      yield* authorize(accounts, accountId);
      const begun = yield* accounts.beginAuthorization({
        accountId,
        ...providerEndpoints,
        clientId: "client",
        redirectUri: "http://127.0.0.1/callback",
        scopes: ["mail.read"],
      });
      const attempt = authorizationAttemptGeneration(begun.state);
      const currentSlot = credentialForAttempt(accountId, begun.state);
      holdUnbind.armed = true;
      const unbind = yield* Effect.forkChild(accounts.revoke(accountId));
      yield* Deferred.await(unbindHeld);
      const reconnected = yield* accounts.completeAuthorization({
        accountId,
        code: "grant",
        state: begun.state,
      });
      assert.equal(reconnected.status, "active");
      assert.equal((yield* store.get(currentSlot))._tag, "Some");
      const [published] = yield* sql<{ publishedGeneration: number | null }>`
        SELECT published_generation AS publishedGeneration
        FROM exodus_external_accounts WHERE account_id = ${accountId}
      `;
      assert.equal(published?.publishedGeneration, (attempt ?? 0) + 1);
      yield* Deferred.succeed(releaseUnbind, undefined);
      const revoked = yield* Fiber.join(unbind);
      assert.equal(revoked.status, "revoked");
      const blocked = yield* tokens.accessToken(accountId).pipe(Effect.flip);
      assert.equal(blocked.reason, "revoked");
      assert.equal((yield* store.get(currentSlot))._tag, "None");
      const [after] = yield* sql<{ publishedGeneration: number | null; status: string }>`
        SELECT published_generation AS publishedGeneration, status
        FROM exodus_external_accounts WHERE account_id = ${accountId}
      `;
      assert.equal(after?.status, "revoked");
      assert.equal(after?.publishedGeneration ?? null, null);
    }).pipe(
      Effect.provideService(Clock.Clock, clock),
      Effect.provide(overlapRuntime(http, "be14-unbind-overlap-")),
    );
  }),
);

const gmailIdentityUrl =
  "https://gmail.googleapis.com/gmail/v1/users/me/profile?fields=emailAddress";

it.effect(
  "requests offline Gmail access and verifies the mailbox profile even without a custom probe",
  () =>
    Effect.gen(function* () {
      const requests: string[] = [];
      const http = Layer.succeed(ExternalAccountHttp, {
        postForm: () =>
          Effect.succeed({ status: 200, bodyText: tokenBody("access", "refresh", 7200) }),
        get: (request) =>
          Effect.sync(() => {
            requests.push(request.url);
            if (request.url === gmailIdentityUrl)
              return { status: 200, bodyText: '{"emailAddress":"primary@example.test"}' };
            return requests.length === 2
              ? { status: 403, bodyText: "" }
              : { status: 200, bodyText: '{"historyId":"123"}' };
          }),
      });
      yield* Effect.gen(function* () {
        const accounts = yield* ExternalAccountRegistry;
        const input = {
          accountId: "gmail-test",
          authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth",
          tokenUrl: "https://oauth2.googleapis.com/token",
          scopes: ["https://www.googleapis.com/auth/gmail.readonly"],
        };
        yield* accounts.create({ ...input, connectorKind: "google-gmail", subject: "Gmail" });
        const invalid = yield* accounts
          .beginAuthorization({
            ...input,
            clientId: "desktop",
            redirectUri: "http://127.0.0.1/callback",
            scopes: ["https://www.googleapis.com/auth/gmail.modify"],
          })
          .pipe(Effect.flip);
        assert.equal(invalid.reason, "invalid_request");
        const pending = yield* accounts.beginAuthorization({
          ...input,
          clientId: "desktop",
          redirectUri: "http://127.0.0.1/callback",
        });
        const query = new URL(pending.authorizationUrl).searchParams;
        assert.equal(query.get("access_type"), "offline");
        assert.equal(query.get("prompt"), "consent");
        assert.equal(query.get("scope"), input.scopes[0]);
        yield* accounts.completeAuthorization({
          accountId: input.accountId,
          code: "grant",
          state: pending.state,
        });
        assert.deepEqual(yield* accounts.testConnection(input.accountId), {
          ok: false,
          status: 403,
        });
        assert.deepEqual(yield* accounts.testConnection(input.accountId), {
          ok: true,
          status: 200,
        });
        const profile = "https://gmail.googleapis.com/gmail/v1/users/me/profile?fields=historyId";
        assert.deepEqual(requests, [gmailIdentityUrl, profile, profile]);
        yield* accounts.revoke(input.accountId);
        assert.equal(
          (yield* accounts.testConnection(input.accountId).pipe(Effect.flip)).reason,
          "revoked",
        );
        assert.equal(requests.length, 3);
      }).pipe(Effect.provide(overlapRuntime(http, "gmail-connection-")));
    }),
);

const gmailDesktopAccount = {
  accountId: "gmail-desktop",
  connectorKind: "google-gmail",
  subject: "Gmail",
  authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth",
  tokenUrl: "https://oauth2.googleapis.com/token",
  scopes: ["https://www.googleapis.com/auth/gmail.readonly"],
} as const;
const gmailStart = { accountId: gmailDesktopAccount.accountId, callback: "gmail_desktop" } as const;
const clientId = "123-fixture.apps.googleusercontent.com";
const callbackUrl = (authorizationUrl: string) => {
  const url = new URL(authorizationUrl);
  const redirect = new URL(url.searchParams.get("redirect_uri")!);
  assert.equal(redirect.protocol, "http:");
  assert.equal(redirect.hostname, "127.0.0.1");
  assert.isNotEmpty(redirect.port);
  assert.equal(redirect.pathname, "/callback");
  return redirect;
};
const desktopLayer = (
  posts: Ref.Ref<ReadonlyArray<string>>,
  release: Deferred.Deferred<void>,
  configured: boolean,
) =>
  runtime(posts, release).pipe(
    Layer.provide(
      ConfigProvider.layer(
        ConfigProvider.fromUnknown({
          EXODUS_GOOGLE_OAUTH_CLIENT_ID: "profile-fixture.apps.googleusercontent.com",
          ...(configured ? { EXODUS_GMAIL_OAUTH_CLIENT_ID: clientId } : {}),
        }),
      ),
    ),
    Layer.provideMerge(FetchHttpClient.layer),
  );

it.effect(
  "completes Gmail separately on a one-shot loopback callback with the host desktop client and PKCE",
  () =>
    Effect.gen(function* () {
      const posts = yield* Ref.make<ReadonlyArray<string>>([]);
      const release = yield* Deferred.make<void>();
      yield* Effect.gen(function* () {
        const rpc = yield* makeExternalAccountHandlers();
        const read = rpc[methods.list];
        assert.deepEqual((yield* read()).gmailDesktop, { configured: true, waitingFor: null });
        yield* rpc[methods.create](gmailDesktopAccount);
        const declined = yield* rpc[methods.beginAuthorization](gmailStart);
        const declineUrl = callbackUrl(declined.authorizationUrl);
        declineUrl.searchParams.set("state", declined.state);
        declineUrl.searchParams.set("error", "access_denied");
        assert.equal((yield* HttpClient.get(declineUrl)).status, 400);
        yield* TestClock.adjust("1 second");
        const started = yield* rpc[methods.beginAuthorization](gmailStart);
        assert.isAbove(started.expectedGmailGrantRevision!, declined.expectedGmailGrantRevision!);
        const query = new URL(started.authorizationUrl).searchParams;
        assert.equal(query.get("client_id"), clientId);
        assert.equal(query.get("scope"), gmailDesktopAccount.scopes[0]);
        assert.equal(query.get("access_type"), "offline");
        assert.equal(query.get("code_challenge_method"), "S256");
        const waiting = yield* read();
        assert.equal(waiting.gmailDesktop.waitingFor, gmailStart.accountId);
        assert.notInclude(JSON.stringify(waiting), started.state);
        assert.notInclude(JSON.stringify(waiting), clientId);
        const callback = callbackUrl(started.authorizationUrl);
        callback.searchParams.set("state", "stale");
        callback.searchParams.set("code", "test-code");
        assert.equal((yield* HttpClient.get(callback)).status, 400);
        assert.equal((yield* Ref.get(posts)).length, 0);
        callback.searchParams.set("state", started.state);
        const result = yield* HttpClient.get(callback);
        assert.equal(result.status, 200);
        assert.notInclude(yield* result.text, "test-code");
        const requests = yield* Ref.get(posts);
        assert.equal(requests.length, 1);
        const body = new URLSearchParams(requests[0]);
        assert.equal(body.get("client_id"), clientId);
        assert.equal(body.get("redirect_uri"), query.get("redirect_uri"));
        assert.equal(body.get("code"), "test-code");
        assert.equal(
          NodeCrypto.createHash("sha256").update(body.get("code_verifier")!).digest("base64url"),
          query.get("code_challenge"),
        );
        const after = yield* read();
        assert.equal(after.accounts[0]?.status, "active");
        assert.equal(after.accounts[0]?.gmailGrantRevision, started.expectedGmailGrantRevision);
        assert.isNull(after.gmailDesktop.waitingFor);
      }).pipe(Effect.provide(desktopLayer(posts, release, true)));
    }),
);

it.effect(
  "does not use the profile client or a non-Google endpoint and no grant survives decline, timeout or disconnect",
  () =>
    Effect.gen(function* () {
      const posts = yield* Ref.make<ReadonlyArray<string>>([]);
      const release = yield* Deferred.make<void>();
      yield* Effect.gen(function* () {
        const accounts = yield* ExternalAccountRegistry;
        const secretStore = yield* ServerSecretStore;
        assert.deepEqual(yield* accounts.gmailDesktop, { configured: false, waitingFor: null });
        assert.equal(
          (yield* accounts
            .create({ ...gmailDesktopAccount, tokenUrl: "https://fixture.example/token" })
            .pipe(Effect.flip)).reason,
          "url_rejected",
        );
        yield* accounts.create(gmailDesktopAccount);
        assert.equal(
          (yield* accounts.beginAuthorization(gmailStart).pipe(Effect.flip)).reason,
          "invalid_request",
        );
        const begin = () => accounts.beginAuthorization({ ...gmailStart, clientId });
        const declined = yield* begin();
        assert.equal((yield* begin().pipe(Effect.flip)).reason, "conflict");
        const callback = callbackUrl(declined.authorizationUrl);
        callback.searchParams.set("state", declined.state);
        callback.searchParams.set("error", "access_denied");
        assert.equal((yield* HttpClient.get(callback)).status, 400);
        yield* TestClock.adjust("1 second");
        assert.isNull((yield* accounts.gmailDesktop).waitingFor);
        const timed = yield* begin();
        yield* TestClock.adjust("11 minutes");
        assert.isNull((yield* accounts.gmailDesktop).waitingFor);
        const revoked = yield* begin();
        yield* accounts.revoke(gmailStart.accountId);
        yield* TestClock.adjust("1 second");
        assert.isNull((yield* accounts.gmailDesktop).waitingFor);
        assert.equal((yield* accounts.get(gmailStart.accountId))?.status, "revoked");
        for (const { state } of [declined, timed, revoked]) {
          const pending = externalAccountPendingSecretName(
            gmailStart.accountId,
            authorizationAttemptGeneration(state)!,
          );
          assert.isTrue(Option.isNone(yield* secretStore.get(pending)));
          assert.equal(
            (yield* accounts
              .completeAuthorization({ accountId: gmailStart.accountId, state, code: "late" })
              .pipe(Effect.flip)).reason,
            "invalid_request",
          );
        }
        assert.equal((yield* Ref.get(posts)).length, 0);
      }).pipe(Effect.provide(desktopLayer(posts, release, false)));
    }),
);

it.effect(
  "reads Gmail labels only for the operating owner and discards results after renewal or revocation",
  () =>
    Effect.gen(function* () {
      let reads = 0;
      let duringRead: Effect.Effect<void> = Effect.void;
      const labels = [{ id: "Label_12", name: "Projects/开发" }];
      const exchange = makeGmailLabelsExchange(() =>
        Effect.gen(function* () {
          reads++;
          yield* duringRead;
          return {
            status: 200,
            headers: {},
            body: new TextEncoder().encode(JSON.stringify({ labels })),
          };
        }),
      );
      const http = Layer.succeed(ExternalAccountHttp, {
        postForm: () =>
          Effect.succeed({ status: 200, bodyText: tokenBody("mail", "refresh", 7200) }),
        get: () =>
          Effect.succeed({ status: 200, bodyText: '{"emailAddress":"owner@example.test"}' }),
      });
      yield* Effect.gen(function* () {
        const accounts = yield* ExternalAccountRegistry;
        const { accountId } = yield* accounts.create(gmailDesktopAccount);
        const authorizeMail = Effect.gen(function* () {
          const { state, expectedGmailGrantRevision } = yield* accounts.beginAuthorization({
            ...gmailDesktopAccount,
            clientId,
            redirectUri: "http://127.0.0.1/callback",
          });
          yield* accounts.completeAuthorization({ accountId, state, code: "grant" });
          const [mail] = yield* accounts.list();
          assert.equal(mail?.gmailGrantRevision, expectedGmailGrantRevision);
          return { accountId, gmailGrantRevision: mail!.gmailGrantRevision! };
        });
        const first = yield* authorizeMail;
        const session = {
          sessionId: AuthSessionId.make("gmail-owner"),
          subject: "owner",
          method: "browser-session-cookie",
          scopes: [
            AuthOrchestrationReadScope,
            AuthOrchestrationOperateScope,
            AuthSettingsWriteScope,
          ],
        } as const;
        const rpc = yield* makeExternalAccountHandlers(Effect.succeed(session));
        const read = rpc[methods.listGmailLabels];
        const absent = yield* makeExternalAccountHandlers();
        const limited = yield* makeExternalAccountHandlers(
          Effect.succeed({
            ...session,
            scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
          }),
        );
        for (const handler of [absent, limited]) {
          assert.include(yield* Effect.flip(handler[methods.listGmailLabels](first)), {
            reason: "invalid_request",
          });
        }
        assert.include(yield* Effect.flip(read({ ...first, accountId: "missing" })), {
          reason: "token_rejected",
        });
        assert.equal(reads, 0);
        assert.deepEqual(yield* read(first), { ...first, labels });
        assert.equal(reads, 1);
        duringRead = authorizeMail.pipe(Effect.asVoid, Effect.orDie);
        assert.include(yield* Effect.flip(read(first)), { reason: "token_rejected" });
        assert.include(yield* Effect.flip(read(first)), { reason: "token_rejected" });
        assert.equal(reads, 2);
        const [renewed] = yield* accounts.list();
        const second = { accountId, gmailGrantRevision: renewed!.gmailGrantRevision! };
        assert.isAbove(second.gmailGrantRevision, first.gmailGrantRevision);
        duringRead = accounts.revoke(accountId).pipe(Effect.asVoid, Effect.orDie);
        assert.include(yield* Effect.flip(read(second)), { reason: "token_rejected" });
        assert.include(yield* Effect.flip(read(second)), { reason: "token_rejected" });
        assert.equal(reads, 3);
      }).pipe(
        Effect.provide(overlapRuntime(http, "gmail-labels-", layerWithGmailLabels(exchange))),
      );
    }),
);

it.effect(
  "keeps Gmail subscriptions and their cursor only when the same mailbox is reauthorized",
  () =>
    Effect.gen(function* () {
      let mailbox = "first@example.test";
      let calls = 0;
      const http = Layer.succeed(ExternalAccountHttp, {
        postForm: () =>
          Effect.sync(() => ({
            status: 200,
            bodyText: tokenBody(`access-${++calls}`, "refresh", 7200),
          })),
        get: (request) =>
          Effect.sync(() => {
            assert.equal(request.url, gmailIdentityUrl);
            assert.equal(request.configuredUrl, gmailIdentityUrl);
            return { status: 200, bodyText: JSON.stringify({ emailAddress: mailbox }) };
          }),
      });
      yield* Effect.gen(function* () {
        const accounts = yield* ExternalAccountRegistry;
        const tokens = yield* OAuthTokenManager;
        const sql = yield* SqlClient.SqlClient;
        const { accountId, credentialScopeKey } = yield* accounts.create(gmailDesktopAccount);
        const revision = () =>
          accounts.list().pipe(Effect.map((rows) => rows[0]?.gmailGrantRevision));
        const begin = () =>
          accounts.beginAuthorization({
            ...gmailDesktopAccount,
            clientId,
            redirectUri: "http://127.0.0.1/callback",
          });
        const complete = (state: string) =>
          accounts.completeAuthorization({ accountId, state, code: "fixture" });
        const first = yield* begin();
        const results = yield* Effect.all(
          [Effect.exit(complete(first.state)), Effect.exit(complete(first.state))],
          { concurrency: 2 },
        );
        assert.equal(results.filter(Exit.isSuccess).length, 1);
        assert.equal(calls, 1);
        const firstRevision = yield* revision();
        assert.isNumber(firstRevision);
        const [identity] = yield* sql<{
          fingerprint: string;
        }>`SELECT gmail_identity_hash AS fingerprint
        FROM exodus_external_accounts WHERE account_id = ${accountId}`;
        assert.match(identity!.fingerprint, /^[a-f0-9]{96}$/);
        const projection = JSON.stringify(yield* accounts.list());
        assert.notInclude(projection, mailbox);
        assert.notInclude(projection, identity!.fingerprint);
        const at = "2026-12-13T12:01:02.000Z";
        yield* sql`INSERT INTO exodus_observation_subscriptions (
        subscription_id, source_kind, target_key, credential_scope_key, filter_digest,
        owner_kind, owner_id, status, version, created_at, updated_at
      ) VALUES ('mail-test', 'external.mail', 'inbox', ${credentialScopeKey}, 'fixture-filter',
        'user_private', 'user', 'paused', 7, ${at}, ${at})`;
        yield* sql`INSERT INTO exodus_observation_cursors (
        subscription_id, cursor_value, coverage_mode, last_sync_at, version
      ) VALUES ('mail-test', 'checkpoint', 'latest_snapshot', ${at}, 4)`;
        const read = () => sql`SELECT s.status, s.version, s.credential_scope_key, c.cursor_value,
          c.version AS cursor_version, a.gmail_identity_hash FROM exodus_observation_subscriptions s
          JOIN exodus_external_accounts a USING (credential_scope_key)
          JOIN exodus_observation_cursors c USING (subscription_id)
          WHERE s.subscription_id = 'mail-test'`;
        const snapshot = yield* read();
        assert.lengthOf(snapshot, 1);
        mailbox = "another@example.test";
        assert.equal(
          (yield* complete((yield* begin()).state).pipe(Effect.flip)).reason,
          "token_rejected",
        );
        assert.equal(yield* revision(), firstRevision);
        assert.equal(yield* tokens.accessToken(accountId), "access-1");
        assert.deepEqual(yield* read(), snapshot);

        yield* tokens.invalidateForReauthorization(accountId);
        assert.isNull(yield* revision());
        assert.equal(
          (yield* complete((yield* begin()).state).pipe(Effect.flip)).reason,
          "token_rejected",
        );
        assert.isNull(yield* revision());
        mailbox = "FIRST@example.test";
        yield* complete((yield* begin()).state);
        assert.isAbove((yield* revision())!, firstRevision!);
        assert.equal(yield* tokens.accessToken(accountId), "access-4");
        assert.deepEqual(yield* read(), snapshot);
        assert.equal((yield* accounts.list())[0]?.collections?.[0]?.state, "paused");

        // A pre-migration account cannot silently inherit a different mailbox, even if paused.
        yield* tokens.invalidateForReauthorization(accountId);
        yield* sql`UPDATE exodus_external_accounts SET gmail_identity_hash = NULL WHERE account_id = ${accountId}`;
        assert.isUndefined(yield* revision());
        assert.equal(
          (yield* complete((yield* begin()).state).pipe(Effect.flip)).reason,
          "token_rejected",
        );
        assert.equal((yield* accounts.get(accountId))?.status, "pending");
        assert.equal(
          (yield* tokens.accessToken(accountId).pipe(Effect.flip)).reason,
          "token_rejected",
        );
      }).pipe(Effect.provide(overlapRuntime(http, "gmail-mailbox-")));
    }),
);

it.effect(
  "maps guardedHttpLayer deadline and dns refresh failures to connection_failed (retryable) while keeping URL policy rejections as url_rejected",
  () =>
    Effect.gen(function* () {
      let dnsMode: "ok" | "dns_error" | "private_ip" = "ok";
      let exchangeMode: "ok" | "deadline" | "dns_error" | "redirect" = "ok";

      const dns = Layer.succeed(OutboundDnsLookup, {
        resolve: () => {
          if (dnsMode === "dns_error") {
            return Effect.fail(new OutboundUrlRejected({ reason: "dns" }));
          }
          if (dnsMode === "private_ip") {
            return Effect.succeed(["127.0.0.1"]);
          }
          return Effect.succeed(["1.1.1.1"]);
        },
      });

      const exchange = Layer.succeed(OutboundHttpExchange, {
        perform: (request) => {
          if (request.method === "POST") {
            if (exchangeMode === "deadline") {
              return Effect.fail(new OutboundUrlRejected({ reason: "deadline" }));
            }
            if (exchangeMode === "dns_error") {
              return Effect.fail(new OutboundUrlRejected({ reason: "dns" }));
            }
            if (exchangeMode === "redirect") {
              return Effect.succeed({
                status: 302,
                headers: { location: "https://evil.example/token" },
                body: new Uint8Array(),
              });
            }
            return Effect.succeed({
              status: 200,
              headers: { "content-type": "application/json" },
              body: new TextEncoder().encode(
                JSON.stringify({
                  access_token: "initial-access",
                  refresh_token: "initial-refresh",
                  expires_in: 1,
                  scope: request.body?.includes("calendar")
                    ? CALENDAR_GOOGLE_READONLY_SCOPE
                    : GMAIL_READONLY_SCOPE,
                }),
              ),
            });
          }
          return Effect.succeed({
            status: 200,
            headers: { "content-type": "application/json" },
            body: new TextEncoder().encode('{"emailAddress":"ada@example.test","id":"primary"}'),
          });
        },
      });

      const config = ServerConfig.layerTest(process.cwd(), {
        prefix: "guarded-oauth-refresh-",
      }).pipe(Layer.provide(NodeServices.layer));
      const secrets = ServerSecretStoreLayer.layer.pipe(
        Layer.provide(config),
        Layer.provide(EffectNodeCrypto.layer),
        Layer.provide(NodeServices.layer),
      );
      const tokens = tokenLayer.pipe(
        Layer.provide(guardedHttpLayer),
        Layer.provide(exchange),
        Layer.provide(dns),
      );
      const runtime = externalAccountLayer.pipe(
        Layer.provideMerge(tokens),
        Layer.provide(dns),
        Layer.provideMerge(secrets),
        Layer.provideMerge(SqlitePersistence.layerMemory),
        Layer.provide(NodeServices.layer),
      );

      yield* Effect.gen(function* () {
        const accounts = yield* ExternalAccountRegistry;
        const tokenManager = yield* OAuthTokenManager;

        // 1. Seed active Google Calendar account with short-lived access token.
        const calAccountId = "cal-guarded-refresh";
        yield* accounts.create({
          accountId: calAccountId,
          connectorKind: CALENDAR_GOOGLE_CONNECTOR_KIND,
          subject: "Calendar",
          authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth",
          tokenUrl: "https://oauth2.googleapis.com/token",
          scopes: [CALENDAR_GOOGLE_READONLY_SCOPE],
        });
        const calBegun = yield* accounts.beginAuthorization({
          accountId: calAccountId,
          authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth",
          tokenUrl: "https://oauth2.googleapis.com/token",
          clientId: "calendar-client",
          redirectUri: "http://127.0.0.1/callback",
          scopes: [CALENDAR_GOOGLE_READONLY_SCOPE],
        });
        yield* accounts.completeAuthorization({
          accountId: calAccountId,
          code: "grant-calendar",
          state: calBegun.state,
        });

        // 2. Seed active Gmail account with short-lived access token.
        const gmailAccountId = "gmail-guarded-refresh";
        yield* accounts.create({
          accountId: gmailAccountId,
          connectorKind: GMAIL_CONNECTOR_KIND,
          subject: "Gmail",
          authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth",
          tokenUrl: "https://oauth2.googleapis.com/token",
          scopes: [GMAIL_READONLY_SCOPE],
        });
        const gmailBegun = yield* accounts.beginAuthorization({
          accountId: gmailAccountId,
          authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth",
          tokenUrl: "https://oauth2.googleapis.com/token",
          clientId: "gmail-client",
          redirectUri: "http://127.0.0.1/callback",
          scopes: [GMAIL_READONLY_SCOPE],
        });
        yield* accounts.completeAuthorization({
          accountId: gmailAccountId,
          code: "grant-gmail",
          state: gmailBegun.state,
        });

        // Advance clock past access_token expiry so every subsequent accessToken() refreshes via guardedHttpLayer.
        yield* TestClock.adjust("5 seconds");

        const calConfig = {
          access: "google",
          accountId: calAccountId,
          reminderLeadMinutes: 0,
        } as const;
        const calScope = decodeScopedSubscription({
          subscriptionId: "sub-cal-guarded-refresh",
          sourceKind: calendarSourceDefinition.kind,
          configVersion: 1,
          trustTier: "external_untrusted",
          config: calConfig,
          normalizedTarget: normalizeCalendarTarget(calConfig),
          normalizedFilter: normalizeCalendarFilterDigest(calConfig),
          audience: { kind: "user_private" },
          cursor: null,
          version: 1,
          hostScope: {
            owner: { kind: "user_private" },
            credentialScopeKey: externalAccountCredentialScopeKey(
              CALENDAR_GOOGLE_CONNECTOR_KIND,
              calAccountId,
            ),
            projectId: null,
            exclusiveBotId: null,
          },
        });
        const calBudget = { maxFacts: PositiveInt.make(20), timeoutMs: PositiveInt.make(30_000) };
        const calDriver = makeCalendarObservationDriver();
        const gmailExchange = makeGmailObservationExchange();
        const gmailConfig = { accountId: gmailAccountId, label: "INBOX" } as const;
        const gmailScopeKey = externalAccountCredentialScopeKey(
          GMAIL_CONNECTOR_KIND,
          gmailAccountId,
        );

        // A. Refresh timeout (deadline) -> connection_failed -> Calendar & Gmail treat as transient, NOT auth_failed.
        dnsMode = "ok";
        exchangeMode = "deadline";
        const deadlineErr = yield* tokenManager.accessToken(calAccountId).pipe(Effect.flip);
        assert.equal(deadlineErr.reason, "connection_failed");
        const calDeadline = yield* calDriver.collect(calScope, null, calBudget).pipe(Effect.flip);
        assert.equal(calDeadline._tag, "transient_unavailable");
        const gmailDeadline = yield* gmailExchange(gmailConfig, gmailScopeKey, {
          kind: "list",
          limit: 5,
        }).pipe(Effect.flip);
        assert.equal(gmailDeadline._tag, "transient_unavailable");

        // B. Refresh network/DNS failure from exchange -> connection_failed -> transient, NOT auth_failed.
        dnsMode = "ok";
        exchangeMode = "dns_error";
        const exchangeDnsErr = yield* tokenManager.accessToken(calAccountId).pipe(Effect.flip);
        assert.equal(exchangeDnsErr.reason, "connection_failed");
        const calExchangeDns = yield* calDriver
          .collect(calScope, null, calBudget)
          .pipe(Effect.flip);
        assert.equal(calExchangeDns._tag, "transient_unavailable");

        // C. Refresh DNS lookup failure from OutboundDnsLookup -> connection_failed -> transient, NOT auth_failed.
        dnsMode = "dns_error";
        exchangeMode = "ok";
        const lookupDnsErr = yield* tokenManager.accessToken(calAccountId).pipe(Effect.flip);
        assert.equal(lookupDnsErr.reason, "connection_failed");
        const calLookupDns = yield* calDriver.collect(calScope, null, calBudget).pipe(Effect.flip);
        assert.equal(calLookupDns._tag, "transient_unavailable");
        const gmailLookupDns = yield* gmailExchange(gmailConfig, gmailScopeKey, {
          kind: "list",
          limit: 5,
        }).pipe(Effect.flip);
        assert.equal(gmailLookupDns._tag, "transient_unavailable");

        // D. True URL policy rejections (private IP address / redirect) still map to url_rejected.
        dnsMode = "private_ip";
        exchangeMode = "ok";
        const privateIpErr = yield* tokenManager.accessToken(calAccountId).pipe(Effect.flip);
        assert.equal(privateIpErr.reason, "url_rejected");

        dnsMode = "ok";
        exchangeMode = "redirect";
        const redirectErr = yield* tokenManager.accessToken(calAccountId).pipe(Effect.flip);
        assert.equal(redirectErr.reason, "url_rejected");
      }).pipe(Effect.provide(runtime));
    }),
);
