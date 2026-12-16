import {
  OAuthCallbackServer,
  discoverAuthorizationServerMetadata,
  exchangeAuthorizationCode,
  refreshAuthorization,
  startAuthorization,
  type AuthorizationServerMetadata,
  type OAuthCallback,
  type OAuthTokens,
} from "@earendil-works/pi-mcp/oauth";
import type {
  ExternalMcpOAuthConnection as Connection,
  ExternalMcpOAuthRequest as Request,
  ExternalMcpOAuthResponse as ResponseBody,
} from "@exodus/contracts/protocol/mcp";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import { guardCredentialEndpoint } from "../../platform/http/outboundUrlGuard.ts";
import { ServerSecretStore } from "../../platform/secrets/ServerSecretStoreTag.ts";
import type { DiscoveryIo } from "./discovery.ts";

const stored = Schema.fromJsonString(
  Schema.Struct({
    access: Schema.String,
    refresh: Schema.optionalKey(Schema.String),
    expiresAt: Schema.NullOr(Schema.Number),
  }),
);
const decode = Schema.decodeEffect(stored);
const encode = Schema.encodeEffect(stored);
const key = (config: Connection) => "mcp-oauth-" + config.connectionId;
const denied = "authorization_required" as const;
const oauthExchange = <A>(operation: (signal: AbortSignal) => Promise<A>) =>
  Effect.tryPromise({ try: operation, catch: () => denied });
const rejected = { kind: "rejected" } as const;
type Live = Effect.Effect<boolean>;

// Pi's high-level sign-in uses global fetch. Supply the Host's pinned exchange to its
// lower-level PKCE and token primitives so every request stays on the selected issuer.
function transport(io: DiscoveryIo, config: Connection, live: Live, signal: AbortSignal) {
  const issuer = new URL(config.issuer);
  return async (target: string | URL, init?: RequestInit) => {
    const url = new URL(target);
    const method = init?.method ?? "GET";
    if (url.origin !== issuer.origin || (method !== "POST" && method !== "GET"))
      throw new Error("Unexpected OAuth request");
    const response = await Effect.runPromise(
      Effect.gen(function* () {
        const { addresses } = yield* guardCredentialEndpoint(url.href, io.resolve);
        if (!(yield* live)) return yield* Effect.fail(denied);
        return yield* io.send({
          url: url.href,
          method,
          headers: Object.fromEntries(new Headers(init?.headers)),
          addresses,
          maxBytes: 65536,
          deadlineMs: 5000,
          ...(init?.body ? { body: String(init.body) } : {}),
        });
      }),
      { signal },
    );
    return new Response(response.status === 204 ? null : new Uint8Array(response.body), {
      status: response.status,
      headers: response.headers,
    });
  };
}

type Pending = {
  server: OAuthCallbackServer;
  verifier: string;
  metadata: AuthorizationServerMetadata;
  version: number;
  result?: OAuthCallback;
  expires: number;
};
const metadataFor = async (
  config: Connection,
  fetch: ReturnType<typeof transport>,
  signal: AbortSignal,
) => {
  const metadata = await discoverAuthorizationServerMetadata(config.issuer, { fetch, signal });
  if (
    !metadata ||
    new URL(metadata.authorization_endpoint).origin !== new URL(config.issuer).origin ||
    new URL(metadata.token_endpoint).origin !== new URL(config.issuer).origin
  )
    throw new Error("OAuth issuer mismatch");
  return metadata;
};
const close = (server: OAuthCallbackServer) => server.close().catch(() => undefined);

function loginAttempts() {
  const pending = new Map<string, Pending>();
  const cancel = async (id: string) => {
    const item = pending.get(id);
    pending.delete(id);
    if (item && !item.result) await close(item.server);
  };
  const start = async (
    config: Connection,
    metadata: AuthorizationServerMetadata,
    endpoint: string,
    version: number,
    now: number,
    signal: AbortSignal,
  ) => {
    const id = config.connectionId;
    if (pending.size >= 16) throw new Error("Too many pending logins");
    const server = await OAuthCallbackServer.listen({
      timeoutMs: 120_000,
      path: "/callback",
    });
    try {
      const state = uuidV4Unsafe();
      const redirectUrl = server.redirectUrl;
      const { authorizationUrl, codeVerifier } = await startAuthorization(config.issuer, {
        clientInformation: { client_id: config.clientId },
        metadata,
        state,
        redirectUrl,
        resource: endpoint,
        ...(config.scope ? { scope: config.scope } : {}),
      });
      signal.throwIfAborted();
      const item: Pending = {
        server,
        metadata,
        verifier: codeVerifier,
        version,
        expires: now + 120000,
      };
      pending.set(id, item);
      void server
        .waitForCallback(state, new URL(redirectUrl).pathname)
        .then(
          (result) => {
            item.result = result;
          },
          () => {
            if (pending.get(id) === item) pending.delete(id);
          },
        )
        .finally(() => close(server));
      return { kind: "redirect", authorizationUrl: authorizationUrl.href } as const;
    } catch (error) {
      await close(server);
      throw error;
    }
  };
  return { pending, start, cancel };
}

const save = Effect.fn("McpOAuth.save")(function* (
  store: ServerSecretStore["Service"],
  config: Connection,
  tokens: OAuthTokens,
  live: Live,
) {
  if (
    tokens.token_type.toLowerCase() !== "bearer" ||
    !/^[A-Za-z0-9._~+/=-]{1,8192}$/.test(tokens.access_token) ||
    (tokens.expires_in !== undefined && tokens.expires_in <= 0)
  )
    return yield* Effect.fail(denied);
  const now = DateTime.toEpochMillis(yield* DateTime.now);
  const value = yield* encode({
    access: tokens.access_token,
    ...(tokens.refresh_token ? { refresh: tokens.refresh_token } : {}),
    expiresAt: tokens.expires_in === undefined ? null : now + tokens.expires_in * 1000,
  });
  if (!(yield* live)) return yield* Effect.fail(denied);
  yield* store.set(key(config), new TextEncoder().encode(value));
  return tokens.access_token;
});

const revokeTokens = Effect.fn("McpOAuth.revokeTokens")(
  (io: DiscoveryIo, config: Connection, live: Live, previous: typeof stored.Type) =>
    oauthExchange(async (signal) => {
      const fetch = transport(io, config, live, signal);
      const metadata = await metadataFor(config, fetch, signal);
      if (typeof metadata.revocation_endpoint !== "string") return false;
      for (const token of [previous.refresh, previous.access]) {
        if (!token) continue;
        const response = await fetch(metadata.revocation_endpoint, {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ token, client_id: config.clientId }),
        });
        if (!response.ok) return false;
      }
      return true;
    }).pipe(Effect.orElseSucceed(() => false)),
);

export const makeMcpOAuth = Effect.fn("McpOAuth.make")(function* (io: DiscoveryIo) {
  const store = Option.getOrUndefined(yield* Effect.serviceOption(ServerSecretStore));
  const scope = Option.getOrUndefined(yield* Effect.serviceOption(Scope.Scope));
  const serial = yield* Semaphore.make(1);
  const { pending, start, cancel } = loginAttempts();
  if (scope)
    yield* Scope.addFinalizer(
      scope,
      Effect.promise(() => Promise.all([...pending.keys()].map(cancel))),
    );
  const read = Effect.fn("McpOAuth.read")(function* (config: Connection) {
    if (!store || !scope) return yield* Effect.fail(denied);
    const bytes = yield* store.get(key(config));
    if (Option.isSome(bytes)) return yield* decode(new TextDecoder().decode(bytes.value));
  });
  const clear = Effect.fn("McpOAuth.clear")(function* (config: Connection) {
    yield* Effect.promise(() => cancel(config.connectionId));
    if (store) yield* store.remove(key(config));
  });
  const manage = Effect.fn("McpOAuth.manage")(
    function* (request: Request, endpoint: string, config: Connection, live: Live) {
      if (!store || !scope || !(yield* live)) return rejected;
      const now = DateTime.toEpochMillis(yield* DateTime.now);
      const id = config.connectionId;
      const clientInformation = { client_id: config.clientId };
      if (request.action === "revoke") {
        const previous = yield* read(config);
        yield* clear(config);
        const revoked = previous && (yield* revokeTokens(io, config, live, previous));
        return { kind: revoked ? "revoked" : "revoked_local" } as const;
      }
      if (request.action === "begin") {
        yield* clear(config);
        for (const [other, item] of pending)
          if (item.expires <= now) yield* Effect.promise(() => cancel(other));
        return yield* oauthExchange(async (signal) => {
          const metadata = await metadataFor(config, transport(io, config, live, signal), signal);
          return start(config, metadata, endpoint, request.expectedVersion, now, signal);
        });
      }
      const item = pending.get(id);
      if (!item || item.version !== request.expectedVersion || item.expires <= now) return rejected;
      if (!item.result) return { kind: "pending" } as const;
      pending.delete(id);
      const { code, iss } = item.result;
      const { metadata, verifier, server } = item;
      if (
        (metadata.authorization_response_iss_parameter_supported || iss !== undefined) &&
        iss !== metadata.issuer
      )
        return rejected;
      const tokens = yield* oauthExchange((signal) =>
        exchangeAuthorizationCode(config.issuer, {
          metadata,
          code,
          clientInformation,
          codeVerifier: verifier,
          redirectUrl: server.redirectUrl,
          resource: endpoint,
          fetch: transport(io, config, live, signal),
          signal,
        }),
      );
      yield* save(store, config, tokens, live);
      return { kind: "authorized" } as const;
    },
    Effect.timeout(20000),
    serial.withPermits(1),
    Effect.orElseSucceed(() => rejected),
  );
  const token = Effect.fn("McpOAuth.token")(
    function* (endpoint: string, config: Connection, live: Live) {
      if (!store || !(yield* live)) return yield* Effect.fail(denied);
      const previous = yield* read(config);
      if (!previous) return yield* Effect.fail(denied);
      if (
        previous.expiresAt === null ||
        previous.expiresAt > DateTime.toEpochMillis(yield* DateTime.now) + 5000
      )
        return previous.access;
      const refreshToken = previous.refresh;
      if (!refreshToken) return yield* Effect.fail(denied);
      const tokens = yield* oauthExchange(async (signal) => {
        const fetch = transport(io, config, live, signal);
        const metadata = await metadataFor(config, fetch, signal);
        return refreshAuthorization(config.issuer, {
          clientInformation: { client_id: config.clientId },
          metadata,
          resource: endpoint,
          fetch,
          signal,
          refreshToken,
        });
      });
      return yield* save(store, config, tokens, live);
    },
    Effect.timeout(15000),
    serial.withPermits(1),
    Effect.mapError(() => denied),
  );
  return {
    token,
    forget: (config: Connection) => clear(config).pipe(serial.withPermits(1), Effect.ignore),
    manage: (...args: Parameters<typeof manage>): Effect.Effect<ResponseBody> => manage(...args),
  };
});
export type McpOAuth = Effect.Success<ReturnType<typeof makeMcpOAuth>>;
