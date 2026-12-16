// @effect-diagnostics nodeBuiltinImport:off -- verify the protocol challenge using Node's SHA-256.
import * as NodeCrypto from "node:crypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { RequestId } from "@exodus/contracts/protocol/identity";
import { EXODUS_EXTERNAL_MCP_METHODS } from "@exodus/contracts/protocol/rpc";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import type { DiscoveryIo } from "../../../src/access/external-mcp/discovery.ts";
import {
  ExternalMcpRegistry,
  makeExternalMcpRegistry,
} from "../../../src/access/external-mcp/registry.ts";
import * as ServerSecretStore from "../../../src/access/secrets/ServerSecretStore.ts";
import * as ServerConfig from "../../../src/platform/config/ServerConfig.ts";
import * as Sqlite from "../../../src/platform/sqlite/Sqlite.ts";
import { makeExternalMcpHandlers } from "../../../src/transport/ws/handlers/externalMcpHandlers.ts";

const origin = "https://issuer.example";
const endpoint = "https://books.example/mcp";
const serverId = "books";
const settings = { issuer: origin, clientId: "desktop", scope: "read" };
const encode = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decode = Schema.decodeSync(
  Schema.fromJsonString(
    Schema.Struct({ method: Schema.String, id: Schema.optionalKey(Schema.Int) }),
  ),
);
const config = ServerConfig.layerTest(process.cwd(), { prefix: "mcp-oauth-test-" }).pipe(
  Layer.provide(NodeServices.layer),
);
const secrets = ServerSecretStore.layer.pipe(
  Layer.provide(config),
  Layer.provide(NodeServices.layer),
);
const methods = EXODUS_EXTERNAL_MCP_METHODS;
const connect = Effect.fn("OAuthTest.connect")(function* (io: DiscoveryIo) {
  const registry = yield* makeExternalMcpRegistry(io);
  return yield* makeExternalMcpHandlers().pipe(
    Effect.provideService(ExternalMcpRegistry, registry),
  );
});

function provider() {
  const trace = {
    challenge: "",
    redirect: "",
    refreshes: 0,
    revocations: [] as string[],
    deleted: 0,
    escape: false,
  };
  const io: DiscoveryIo = {
    resolve: () => Effect.succeed(["93.184.216.34"]),
    send: (input) =>
      Effect.sync(() => {
        const params = new URLSearchParams(input.body);
        const reply = (value: unknown, extra: Record<string, string> = {}) => ({
          status: 200,
          headers: { "content-type": "application/json", ...extra },
          body: new TextEncoder().encode(encode(value)),
        });
        expect(input.addresses).toEqual(["93.184.216.34"]);
        if (input.url === origin + "/.well-known/oauth-authorization-server") {
          return reply({
            issuer: origin,
            authorization_endpoint: origin + "/authorize",
            token_endpoint: trace.escape ? "https://different.example/token" : origin + "/token",
            revocation_endpoint: origin + "/revoke",
            response_types_supported: ["code"],
            code_challenge_methods_supported: ["S256"],
          });
        }
        if (input.url === origin + "/token") {
          expect(params.get("resource")).toBe(endpoint);
          expect(params.get("client_id")).toBe(settings.clientId);
          if (params.get("grant_type") === "authorization_code") {
            expect(params.get("code")).toBe("synthetic");
            expect(params.get("redirect_uri")).toBe(trace.redirect);
            expect(
              NodeCrypto.createHash("sha256")
                .update(params.get("code_verifier")!)
                .digest("base64url"),
            ).toBe(trace.challenge);
            return reply({
              token_type: "Bearer",
              access_token: "initial",
              refresh_token: "renew",
              expires_in: 1,
            });
          }
          expect(params.get("grant_type")).toBe("refresh_token");
          expect(params.get("refresh_token")).toBe("renew");
          trace.refreshes++;
          return reply({
            token_type: "Bearer",
            access_token: "fresh",
            refresh_token: "rotated",
            expires_in: 3600,
          });
        }
        if (input.url === origin + "/revoke") {
          trace.revocations.push(params.get("token")!);
          return reply({});
        }
        expect(input.url).toBe(endpoint);
        expect(input.headers.authorization).toBe("Bearer fresh");
        if (input.method === "DELETE") {
          trace.deleted++;
          return reply({});
        }
        const message = decode(input.body!);
        const result =
          message.method === "initialize"
            ? { protocolVersion: "2025-11-25", capabilities: { tools: {} } }
            : {
                tools: [
                  { name: "search", description: "Find a book", inputSchema: { type: "object" } },
                ],
              };
        return reply({ jsonrpc: "2.0", id: message.id, result }, { "mcp-session-id": "session" });
      }),
  };
  return { io, trace };
}

it.live(
  "uses Pi PKCE and a real loopback callback, rotates a stored token across registries and revokes both tokens",
  () =>
    Effect.gen(function* () {
      const { io, trace } = provider();
      const host = yield* connect(io);
      yield* host[methods.change]({
        serverId,
        requestId: RequestId.make("configure"),
        expectedVersion: 0,
        change: { kind: "configure", name: "Books", endpoint, oauth: settings, credential: null },
      });
      const target = { serverId, expectedVersion: 1 };
      trace.escape = true;
      expect(yield* host[methods.oauth]({ ...target, action: "begin" })).toEqual({
        kind: "rejected",
      });
      trace.escape = false;
      const begin = yield* host[methods.oauth]({ ...target, action: "begin" });
      if (begin.kind !== "redirect") throw new Error("Expected an authorization redirect");
      const url = new URL(begin.authorizationUrl);
      trace.challenge = url.searchParams.get("code_challenge")!;
      expect(url.searchParams.get("code_challenge_method")).toBe("S256");
      trace.redirect = url.searchParams.get("redirect_uri")!;
      const callback = new URL(trace.redirect);
      expect(callback.hostname).toBe("127.0.0.1");
      const deliver = (state: string) =>
        Effect.promise(async () => {
          callback.search = new URLSearchParams({ code: "synthetic", state }).toString();
          // @effect-diagnostics-next-line globalFetchInEffect:off -- browser redirect to the temporary Pi loopback listener only.
          const response = await fetch(callback, { redirect: "error" });
          await response.text();
          return response.ok;
        });
      const finish = { ...target, action: "finish" } as const;
      expect(yield* deliver("stale")).toBe(false);
      expect(yield* host[methods.oauth](finish)).toEqual({ kind: "pending" });
      expect(yield* deliver(url.searchParams.get("state")!)).toBe(true);
      expect(yield* host[methods.oauth](finish)).toEqual({ kind: "authorized" });
      expect(yield* host[methods.oauth](finish)).toEqual({ kind: "rejected" });
      const reopened = yield* connect(io);
      const check = {
        ...target,
        requestId: RequestId.make("probe"),
        change: { kind: "check" },
      } as const;
      yield* reopened[methods.change](check);
      expect(trace.refreshes).toBe(1);
      expect(trace.deleted).toBe(1);
      const catalog = yield* reopened[methods.list]();
      expect(catalog.servers[0]).toMatchObject({
        state: "available",
        tools: ["search"],
        oauth: settings,
      });
      expect(encode(catalog)).not.toContain("rotated");
      expect(
        yield* reopened[methods.oauth]({ serverId, expectedVersion: 2, action: "revoke" }),
      ).toEqual({ kind: "revoked" });
      expect(trace.revocations).toEqual(["rotated", "fresh"]);
      yield* reopened[methods.change]({
        ...check,
        expectedVersion: 2,
        requestId: RequestId.make("revoked"),
      });
      expect((yield* reopened[methods.list]()).servers[0]?.state).toBe("authorization_required");
      expect(trace.refreshes).toBe(1);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(Sqlite.layerMemory, secrets).pipe(
          Layer.provideMerge(SecureRandom.layerWebCrypto),
        ),
      ),
    ),
);
