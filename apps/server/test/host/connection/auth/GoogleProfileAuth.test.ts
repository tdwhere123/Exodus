// @effect-diagnostics nodeBuiltinImport:off - The mock provider uses a real loopback HTTP listener.
import * as Sqlite from "../../../../src/platform/sqlite/Sqlite.ts";
import * as SqlClient from "effect/sql/SqlClient";
import * as NodeHttp from "node:http";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Digest from "effect/crypto/Digest";
import * as Base64Url from "effect/encoding/Base64Url";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";

import * as ServerSecretStore from "../../../../src/access/secrets/ServerSecretStore.ts";
import * as GoogleProfileAuth from "../../../../src/host/connection/auth/GoogleProfileAuth.ts";
import * as ServerConfig from "../../../../src/platform/config/ServerConfig.ts";

const mockGoogle = Effect.fn("GoogleProfileAuthTest.mockGoogle")(function* () {
  const tokens: URLSearchParams[] = [];
  const authorizations: Array<string | undefined> = [];
  const server = yield* Effect.acquireRelease(
    Effect.sync(() =>
      NodeHttp.createServer((request, response) => {
        response.setHeader("Content-Type", "application/json");
        if (request.url === "/token" && request.method === "POST") {
          let body = "";
          request.setEncoding("utf8");
          request.on("data", (chunk: string) => {
            body += chunk;
          });
          request.on("end", () => {
            tokens.push(new URLSearchParams(body));
            response.end(
              JSON.stringify({
                access_token: "test-access-token",
                refresh_token: "test-refresh-token",
              }),
            );
          });
        } else if (request.url === "/userinfo" && request.method === "GET") {
          authorizations.push(request.headers.authorization);
          response.end(
            JSON.stringify({
              sub: "google-stable-id",
              email: "profile@example.test",
              name: "Example Profile",
              picture: "https://example.test/profile.png",
            }),
          );
        } else {
          response.writeHead(404).end();
        }
      }),
    ),
    (server) =>
      Effect.callback<void>((resume) => {
        server.close(() => resume(Effect.void));
        server.closeAllConnections();
      }),
  );
  const port = yield* Effect.callback<number>((resume) => {
    server.once("error", (error) => resume(Effect.die(error)));
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resume(
        address && typeof address !== "string"
          ? Effect.succeed(address.port)
          : Effect.die("No mock port."),
      );
    });
  });
  return {
    tokens,
    authorizations,
    endpoints: {
      tokenUrl: `http://127.0.0.1:${port}/token`,
      userInfoUrl: `http://127.0.0.1:${port}/userinfo`,
    },
  };
});

const request = (url: URL) =>
  Effect.gen(function* () {
    const response = yield* HttpClient.get(url);
    return { status: response.status, body: yield* response.text };
  });

const testStorage = ServerSecretStore.layer.pipe(
  Layer.provideMerge(Sqlite.layerMemory),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "exodus-google-profile-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, FetchHttpClient.layer)),
);

it.effect(
  "exchanges a state-checked PKCE callback, persists the profile and clears it on sign-out",
  () =>
    Effect.gen(function* () {
      const google = yield* mockGoogle();
      const oauthLayer = () => GoogleProfileAuth.layer({ endpoints: google.endpoints });
      const sql = yield* SqlClient.SqlClient;
      const [owner] = yield* sql<{ id: string }>`SELECT subject_id AS id FROM exodus_local_subject`;
      const localSubjectId = owner!.id;
      const profile = {
        localSubjectId,
        linkState: "linked" as const,
        configured: true,
        clientIdConfigured: true,
        signedIn: true,
        email: "profile@example.test",
        displayName: "Example Profile",
        photoUrl: "https://example.test/profile.png",
      };

      yield* Effect.gen(function* () {
        const account = yield* GoogleProfileAuth.GoogleProfileAuth;
        assert.deepEqual(yield* account.getProfile(), {
          configured: false,
          clientIdConfigured: false,
          localSubjectId,
          linkState: "unlinked",
          signedIn: false,
        });
        const missing = yield* account.startSignIn({}).pipe(Effect.flip);
        assert.equal(missing.reason, "unconfigured");
        assert.include(missing.detail, "EXODUS_GOOGLE_OAUTH_CLIENT_ID");

        const { authUrl, redirectUri, sessionId } = yield* account.startSignIn({
          clientId: "profile-test.apps.googleusercontent.com",
        });
        const authorization = new URL(authUrl);
        assert.equal(authorization.origin, "https://accounts.google.com");
        assert.isNotEmpty(sessionId);
        assert.equal(authorization.searchParams.get("scope"), "openid email profile");
        assert.equal(authorization.searchParams.get("redirect_uri"), redirectUri);
        assert.equal(authorization.searchParams.get("code_challenge_method"), "S256");
        assert.isFalse(authorization.searchParams.has("code_verifier"));

        const callback = new URL(redirectUri);
        assert.equal(callback.hostname, "127.0.0.1");
        callback.searchParams.set("code", "mock-code");
        callback.searchParams.set("state", "incorrect");
        assert.equal((yield* request(callback)).status, 400);
        assert.lengthOf(google.tokens, 0);
        assert.isFalse((yield* account.getProfile()).signedIn);

        callback.searchParams.set("state", authorization.searchParams.get("state") ?? "");
        const accepted = yield* request(callback);
        assert.equal(accepted.status, 200);
        assert.include(accepted.body, "connected");
        assert.lengthOf(google.tokens, 1);
        const token = google.tokens[0]!;
        assert.equal(token.get("grant_type"), "authorization_code");
        assert.equal(token.get("client_id"), "profile-test.apps.googleusercontent.com");
        assert.equal(token.get("code"), "mock-code");
        assert.equal(token.get("redirect_uri"), redirectUri);
        const verifier = token.get("code_verifier") ?? "";
        const digest = yield* Digest.Digest;
        assert.equal(
          authorization.searchParams.get("code_challenge"),
          Base64Url.encode(yield* digest.digest(Digest.sha256, new TextEncoder().encode(verifier))),
        );
        assert.deepEqual(google.authorizations, ["Bearer test-access-token"]);
        assert.deepEqual(yield* account.getProfile(), profile);
      }).pipe(Effect.provide(oauthLayer()));

      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const config = yield* ServerConfig.ServerConfig;
      const entries = yield* fs.readDirectory(config.secretsDir);
      assert.sameMembers(entries, ["google-profile-client-id.bin", "google-profile.bin"]);
      const stored = yield* fs.readFileString(path.join(config.secretsDir, "google-profile.bin"));
      assert.notInclude(stored, "test-access-token");
      assert.notInclude(stored, "test-refresh-token");

      yield* Effect.gen(function* () {
        const account = yield* GoogleProfileAuth.GoogleProfileAuth;
        assert.deepEqual(yield* account.getProfile(), profile);
        assert.deepEqual(yield* account.signOut(), { signedIn: false });
        assert.deepEqual(yield* account.getProfile(), {
          configured: true,
          clientIdConfigured: true,
          localSubjectId,
          linkState: "unlinked",
          signedIn: false,
        });
      }).pipe(Effect.provide(oauthLayer()));
      assert.deepEqual(yield* fs.readDirectory(config.secretsDir), [
        "google-profile-client-id.bin",
      ]);
    }).pipe(Effect.provide(testStorage)),
);

it.effect(
  "reports rejected callbacks and exchange errors only for the current profile attempt",
  () =>
    Effect.gen(function* () {
      const google = yield* mockGoogle();
      yield* Effect.gen(function* () {
        const account = yield* GoogleProfileAuth.GoogleProfileAuth;
        const bad = yield* account.startSignIn({ clientId: "not-a-client" }).pipe(Effect.flip);
        assert.equal(bad.reason, "unconfigured");
        for (const reason of ["declined", "exchange"] as const) {
          const { authUrl, redirectUri, sessionId } = yield* account.startSignIn({});
          assert.isUndefined((yield* account.getProfile()).signInFailure);
          const callback = new URL(redirectUri);
          callback.searchParams.set("state", new URL(authUrl).searchParams.get("state")!);
          if (reason === "declined") callback.searchParams.set("error", "access_denied");
          else callback.searchParams.set("code", "test-authorization");
          assert.equal((yield* request(callback)).status, reason === "declined" ? 400 : 502);
          const profile = yield* account.getProfile();
          assert.isFalse(profile.signedIn);
          assert.deepEqual(profile.signInFailure, { sessionId, reason });
        }
        yield* account.signOut();
        assert.isUndefined((yield* account.getProfile()).signInFailure);
        assert.lengthOf(google.authorizations, 0);
      }).pipe(
        Effect.provide(
          GoogleProfileAuth.layer({
            clientId: "configured.apps.googleusercontent.com",
            endpoints: { ...google.endpoints, tokenUrl: google.endpoints.tokenUrl + "-failure" },
          }),
        ),
      );
    }).pipe(Effect.provide(testStorage)),
);

it.effect("keeps old display-only profiles unlinked without inferring identity from an email", () =>
  Effect.gen(function* () {
    const store = yield* ServerSecretStore.ServerSecretStore;
    yield* store.set(
      "google-profile",
      new TextEncoder().encode('{"email":"profile@example.test"}'),
    );
    const auth = yield* GoogleProfileAuth.GoogleProfileAuth;
    const profile = yield* auth.getProfile();
    assert.equal(profile.signedIn, false);
    assert.equal(profile.linkState, "profile_only");
    assert.equal(profile.email, "profile@example.test");
    assert.match(profile.localSubjectId!, /^[a-f0-9]{32}$/);
  }).pipe(
    Effect.provide(
      GoogleProfileAuth.layer({
        endpoints: { tokenUrl: "http://localhost/token", userInfoUrl: "http://localhost/userinfo" },
      }).pipe(Layer.provideMerge(testStorage)),
    ),
  ),
);
