import {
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
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import { DesktopGoogleCallbacks } from "../../platform/http/desktopGoogleCallbacks.ts";
import {
  type OAuthCallback as LoopbackOAuthCallback,
  listenOAuthCallback,
  respondToOAuthCallback,
} from "../../platform/http/googleOAuthLoopback.ts";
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
  readonly redirectUrl: string;
  readonly verifier: string;
  readonly metadata: AuthorizationServerMetadata;
  readonly version: number;
  readonly expires: number;
  readonly close: Effect.Effect<void>;
  result?: OAuthCallback;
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

const makeStart = (
  scope: Scope.Scope | undefined,
  hostCallbacks: (typeof DesktopGoogleCallbacks)["Service"],
  pending: Map<string, Pending>,
) =>
  Effect.fn("McpOAuth.start")(function* (
    config: Connection,
    metadata: AuthorizationServerMetadata,
    endpoint: string,
    version: number,
    now: number,
  ) {
    if (!scope || pending.size >= 16) return yield* Effect.fail(denied);
    const id = config.connectionId;
    const attemptScope = yield* Scope.make();
    let registered = false;
    return yield* Effect.gen(function* () {
      const callbackDeferred = yield* Deferred.make<LoopbackOAuthCallback>();
      let expectedState: string | undefined;
      const { redirectUri, bindState } = yield* listenOAuthCallback({
        provider: "External MCP",
        callbackPath: "/callback",
        timeoutMs: 120_000,
        state: () => expectedState,
        callback: callbackDeferred,
      }).pipe(
        Effect.provideService(DesktopGoogleCallbacks, hostCallbacks),
        Scope.provide(attemptScope),
        Effect.mapError(() => denied),
      );
      const state = uuidV4Unsafe();
      expectedState = state;
      yield* bindState(state).pipe(Effect.mapError(() => denied));
      const { authorizationUrl, codeVerifier } = yield* oauthExchange(() =>
        startAuthorization(config.issuer, {
          clientInformation: { client_id: config.clientId },
          metadata,
          state,
          redirectUrl: redirectUri,
          resource: endpoint,
          ...(config.scope ? { scope: config.scope } : {}),
        }),
      );
      let waiter: Fiber.Fiber<void, never> | undefined;
      const close = Effect.suspend(() =>
        (waiter ? Fiber.interrupt(waiter) : Effect.void).pipe(
          Effect.andThen(Scope.close(attemptScope, Exit.void)),
        ),
      );
      const item: Pending = {
        redirectUrl: redirectUri,
        metadata,
        verifier: codeVerifier,
        version,
        expires: now + 120_000,
        close,
      };
      pending.set(id, item);
      registered = true;
      waiter = yield* Deferred.await(callbackDeferred).pipe(
        Effect.timeoutOption("120 seconds"),
        Effect.tap((received) =>
          Effect.sync(() => {
            if (Option.isNone(received)) {
              if (pending.get(id) === item) pending.delete(id);
              return;
            }
            const { code, iss, response } = received.value;
            if (code) {
              item.result = { code, state, ...(iss !== undefined ? { iss } : {}) };
              respondToOAuthCallback(
                response,
                200,
                "External MCP authorization completed. You can return to Exodus.",
              );
            } else {
              respondToOAuthCallback(
                response,
                400,
                "External MCP authorization was not completed. Return to Exodus to try again.",
              );
              if (pending.get(id) === item) pending.delete(id);
            }
          }),
        ),
        Effect.asVoid,
        Effect.ensuring(Scope.close(attemptScope, Exit.void)),
        Effect.forkIn(scope),
      );
      return { kind: "redirect", authorizationUrl: authorizationUrl.href } as const;
    }).pipe(Effect.onExit(() => (registered ? Effect.void : Scope.close(attemptScope, Exit.void))));
  });

export const makeMcpOAuth = Effect.fn("McpOAuth.make")(function* (io: DiscoveryIo) {
  const store = Option.getOrUndefined(yield* Effect.serviceOption(ServerSecretStore));
  const scope = Option.getOrUndefined(yield* Effect.serviceOption(Scope.Scope));
  const hostCallbacks = yield* DesktopGoogleCallbacks;
  const serial = yield* Semaphore.make(1);
  const pending = new Map<string, Pending>();
  const cancel = (id: string) => {
    const item = pending.get(id);
    pending.delete(id);
    return item ? item.close : Effect.void;
  };
  if (scope)
    yield* Scope.addFinalizer(
      scope,
      Effect.forEach([...pending.keys()], cancel, { discard: true }),
    );
  const read = Effect.fn("McpOAuth.read")(function* (config: Connection) {
    if (!store || !scope) return yield* Effect.fail(denied);
    const bytes = yield* store.get(key(config));
    if (Option.isSome(bytes)) return yield* decode(new TextDecoder().decode(bytes.value));
  });
  const clear = Effect.fn("McpOAuth.clear")(function* (config: Connection) {
    yield* cancel(config.connectionId);
    if (store) yield* store.remove(key(config));
  });
  const start = makeStart(scope, hostCallbacks, pending);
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
        for (const [other, item] of pending) if (item.expires <= now) yield* cancel(other);
        const metadata = yield* oauthExchange((signal) =>
          metadataFor(config, transport(io, config, live, signal), signal),
        );
        return yield* start(config, metadata, endpoint, request.expectedVersion, now);
      }
      const item = pending.get(id);
      if (!item || item.version !== request.expectedVersion || item.expires <= now) return rejected;
      if (!item.result) return { kind: "pending" } as const;
      pending.delete(id);
      const { code, iss } = item.result;
      const { metadata, verifier, redirectUrl } = item;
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
          redirectUrl,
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
