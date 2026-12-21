import { type RelayEnvironmentConnectRequest } from "@exodus/contracts/host/relay";
import { withRelayClientTracing } from "@exodus/shared/relayTracing";
import { normalizeSecureRelayUrl } from "@exodus/shared/relayUrl";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SynchronizedRef from "effect/SynchronizedRef";
import { openRelaySession, createRelayRequests } from "./relayAuthorization.ts";
import {
  bearerHeaders,
  relayRequestError,
  timeoutRelayRequest,
  ManagedRelayClient,
  dpopHeaders,
  type ManagedRelayClientLayerOptions,
  disabledManagedRelayClient,
} from "./managedRelayProtocol.ts";

export {
  type ManagedRelayDpopProofInput,
  ManagedRelayDpopKeyLoadError,
  ManagedRelayDpopProofCreationError,
  ManagedRelayDpopSignerError,
  ManagedRelayRequestAction,
  ManagedRelayRequestActivity,
  ManagedRelayRequestTimeoutError,
  ManagedRelayUrlInvalidError,
  ManagedRelayRequestFailedError,
  ManagedRelayAccessTokenScopesUnexpectedError,
  ManagedRelayTokenProofCreationError,
  ManagedRelayRequestProofCreationError,
  ManagedRelayClientError,
  ManagedRelayDpopSigner,
  MANAGED_RELAY_REQUEST_TIMEOUT_MS,
  type ManagedRelayAccessTokenCacheEntry,
  type ManagedRelayAccessTokenStore,
  type ManagedRelayAuthorization,
  type ManagedRelayClientLayerOptions,
  ManagedRelayClient,
  disabledManagedRelayClient,
} from "./managedRelayProtocol.ts";

// Relay operations use their explicit request spans, so the entry functions stay untraced.
function environmentLinks(ctx: ReturnType<typeof createRelayRequests>) {
  const { relayUrl, client } = ctx;
  return {
    relayUrl,
    listEnvironments: Effect.fnUntraced(
      function* (input) {
        return yield* client.client
          .listEnvironments({ headers: bearerHeaders(input.clerkToken) })
          .pipe(
            Effect.map((response) => response.environments),
            Effect.mapError(relayRequestError("list relay-managed environments")),
            timeoutRelayRequest("Relay environment listing"),
          );
      },
      Effect.withSpan("clientRuntime.managedRelay.listEnvironments"),
      withRelayClientTracing,
    ),
    listDevices: Effect.fnUntraced(
      function* (input) {
        return yield* client.client
          .listDevicesV2({
            headers: bearerHeaders(input.clerkToken),
          })
          .pipe(
            Effect.map((response) => response.devices),
            Effect.mapError(relayRequestError("list relay client devices")),
            timeoutRelayRequest("Relay client device listing"),
          );
      },
      Effect.withSpan("clientRuntime.managedRelay.listDevices"),
      withRelayClientTracing,
    ),
    createEnvironmentLinkChallenge: Effect.fnUntraced(
      function* (input) {
        return yield* client.client
          .createEnvironmentLinkChallenge({
            headers: bearerHeaders(input.clerkToken),
            payload: input.payload,
          })
          .pipe(
            Effect.mapError(relayRequestError("create relay environment link challenge")),
            timeoutRelayRequest("Relay environment link challenge"),
          );
      },
      Effect.withSpan("clientRuntime.managedRelay.createEnvironmentLinkChallenge"),
      withRelayClientTracing,
    ),
    linkEnvironment: Effect.fnUntraced(
      function* (input) {
        return yield* client.client
          .linkEnvironment({
            headers: bearerHeaders(input.clerkToken),
            payload: input.payload,
          })
          .pipe(
            Effect.mapError(relayRequestError("link relay environment")),
            timeoutRelayRequest("Relay environment linking"),
          );
      },
      Effect.withSpan("clientRuntime.managedRelay.linkEnvironment"),
      withRelayClientTracing,
    ),
    unlinkEnvironment: Effect.fnUntraced(
      function* (input) {
        return yield* client.client
          .unlinkEnvironment({
            headers: bearerHeaders(input.clerkToken),
            params: { environmentId: input.environmentId },
          })
          .pipe(
            Effect.mapError(relayRequestError("unlink relay environment")),
            timeoutRelayRequest("Relay environment unlinking"),
          );
      },
      Effect.withSpan("clientRuntime.managedRelay.unlinkEnvironment"),
      withRelayClientTracing,
    ),
  } satisfies Pick<
    typeof ManagedRelayClient.Service,
    | "relayUrl"
    | "listEnvironments"
    | "listDevices"
    | "createEnvironmentLinkChallenge"
    | "linkEnvironment"
    | "unlinkEnvironment"
  >;
}

function environmentConnections(ctx: ReturnType<typeof createRelayRequests>) {
  const { client, dpopProofTargets, runDpopRequest } = ctx;
  return {
    getT3ChatLink: Effect.fnUntraced(
      function* (input) {
        return yield* client.client
          .getT3ChatLink({ headers: bearerHeaders(input.clerkToken) })
          .pipe(
            Effect.mapError(relayRequestError("read linked T3 Chat account")),
            timeoutRelayRequest("Relay T3 Chat link lookup"),
          );
      },
      Effect.withSpan("clientRuntime.managedRelay.getT3ChatLink"),
      withRelayClientTracing,
    ),
    createT3ChatLinkRequest: Effect.fnUntraced(
      function* (input) {
        return yield* client.client
          .createT3ChatLinkRequest({ headers: bearerHeaders(input.clerkToken) })
          .pipe(
            Effect.mapError(relayRequestError("start T3 Chat linking")),
            timeoutRelayRequest("Relay T3 Chat link request"),
          );
      },
      Effect.withSpan("clientRuntime.managedRelay.createT3ChatLinkRequest"),
      withRelayClientTracing,
    ),
    unlinkT3Chat: Effect.fnUntraced(
      function* (input) {
        return yield* client.client
          .unlinkT3Chat({ headers: bearerHeaders(input.clerkToken) })
          .pipe(
            Effect.mapError(relayRequestError("unlink T3 Chat account")),
            timeoutRelayRequest("Relay T3 Chat unlinking"),
          );
      },
      Effect.withSpan("clientRuntime.managedRelay.unlinkT3Chat"),
      withRelayClientTracing,
    ),
    getEnvironmentStatus: Effect.fnUntraced(
      function* (input) {
        yield* Effect.annotateCurrentSpan({
          "environment.id": input.environmentId,
        });
        return yield* runDpopRequest(
          {
            clerkToken: input.clerkToken,
            scopes: input.scopes,
            target: dpopProofTargets.getEnvironmentStatus(input.environmentId),
          },
          (authorization) =>
            client.dpopClient
              .getEnvironmentStatus({
                headers: dpopHeaders(authorization),
                params: { environmentId: input.environmentId },
              })
              .pipe(
                Effect.mapError(relayRequestError("get relay environment status")),
                timeoutRelayRequest("Relay environment status request"),
              ),
        );
      },
      Effect.withSpan("clientRuntime.managedRelay.getEnvironmentStatus"),
      withRelayClientTracing,
    ),
    connectEnvironment: Effect.fnUntraced(
      function* (input) {
        yield* Effect.annotateCurrentSpan({
          "environment.id": input.environmentId,
        });
        return yield* runDpopRequest(
          {
            clerkToken: input.clerkToken,
            scopes: input.scopes,
            target: dpopProofTargets.connectEnvironment(input.environmentId),
          },
          (authorization) => {
            const payload: RelayEnvironmentConnectRequest = {
              ...(input.deviceId ? { deviceId: input.deviceId } : {}),
              clientKeyThumbprint: authorization.thumbprint,
            };
            return client.dpopClient
              .connectEnvironment({
                headers: dpopHeaders(authorization),
                params: { environmentId: input.environmentId },
                payload,
              })
              .pipe(
                Effect.mapError(relayRequestError("connect relay environment")),
                timeoutRelayRequest("Relay environment connection"),
              );
          },
        );
      },
      Effect.withSpan("clientRuntime.managedRelay.connectEnvironment"),
      withRelayClientTracing,
    ),
  } satisfies Pick<
    typeof ManagedRelayClient.Service,
    | "getT3ChatLink"
    | "createT3ChatLinkRequest"
    | "unlinkT3Chat"
    | "getEnvironmentStatus"
    | "connectEnvironment"
  >;
}

function mobileDevices(ctx: ReturnType<typeof createRelayRequests>) {
  const { options, client, cachedTokens, dpopProofTargets, mobileRegistrationRequest } = ctx;
  return {
    registerDevice: Effect.fnUntraced(
      function* (input) {
        return yield* mobileRegistrationRequest(
          {
            clerkToken: input.clerkToken,
            target: dpopProofTargets.registerDevice(),
          },
          (authorization) =>
            client.mobile
              .registerDevice({
                headers: dpopHeaders(authorization),
                payload: input.payload,
              })
              .pipe(
                Effect.mapError(relayRequestError("register relay mobile device")),
                timeoutRelayRequest("Relay mobile device registration"),
              ),
        );
      },
      Effect.withSpan("clientRuntime.managedRelay.registerDevice"),
      withRelayClientTracing,
    ),
    unregisterDevice: Effect.fnUntraced(
      function* (input) {
        return yield* mobileRegistrationRequest(
          {
            clerkToken: input.clerkToken,
            target: dpopProofTargets.unregisterDevice(input.deviceId),
          },
          (authorization) =>
            client.mobile
              .unregisterDevice({
                headers: dpopHeaders(authorization),
                params: { deviceId: input.deviceId },
              })
              .pipe(
                Effect.mapError(relayRequestError("unregister relay mobile device")),
                timeoutRelayRequest("Relay mobile device unregistration"),
              ),
        );
      },
      Effect.withSpan("clientRuntime.managedRelay.unregisterDevice"),
      withRelayClientTracing,
    ),
    getAgentActivitySnapshot: Effect.fnUntraced(
      function* (input) {
        return yield* mobileRegistrationRequest(
          {
            clerkToken: input.clerkToken,
            target: dpopProofTargets.getAgentActivitySnapshot(),
          },
          (authorization) =>
            client.mobile
              .getAgentActivitySnapshot({
                headers: dpopHeaders(authorization),
              })
              .pipe(
                Effect.mapError(relayRequestError("read relay agent activity snapshot")),
                timeoutRelayRequest("Relay agent activity snapshot"),
              ),
        );
      },
      Effect.withSpan("clientRuntime.managedRelay.getAgentActivitySnapshot"),
      withRelayClientTracing,
    ),
    registerLiveActivity: Effect.fnUntraced(
      function* (input) {
        return yield* mobileRegistrationRequest(
          {
            clerkToken: input.clerkToken,
            target: dpopProofTargets.registerLiveActivity(),
          },
          (authorization) =>
            client.mobile
              .registerLiveActivity({
                headers: dpopHeaders(authorization),
                payload: input.payload,
              })
              .pipe(
                Effect.mapError(relayRequestError("register relay live activity")),
                timeoutRelayRequest("Relay Live Activity registration"),
              ),
        );
      },
      Effect.withSpan("clientRuntime.managedRelay.registerLiveActivity"),
      withRelayClientTracing,
    ),
    resetTokenCache: SynchronizedRef.set(cachedTokens, []).pipe(
      Effect.andThen(options.accessTokenStore ? options.accessTokenStore.clear : Effect.void),
      Effect.withSpan("clientRuntime.managedRelay.resetTokenCache"),
      withRelayClientTracing,
    ),
  } satisfies Pick<
    typeof ManagedRelayClient.Service,
    | "registerDevice"
    | "unregisterDevice"
    | "getAgentActivitySnapshot"
    | "registerLiveActivity"
    | "resetTokenCache"
  >;
}

const make = Effect.fn("ManagedRelayClient.make")(function* (
  options: ManagedRelayClientLayerOptions,
) {
  const relayUrl = normalizeSecureRelayUrl(options.relayUrl);
  if (relayUrl === null) {
    return disabledManagedRelayClient(options.relayUrl);
  }

  const relaySessionContext = yield* openRelaySession(options, relayUrl);
  const authorizedRequestsContext = createRelayRequests(relaySessionContext);
  return ManagedRelayClient.of({
    ...environmentLinks(authorizedRequestsContext),
    ...environmentConnections(authorizedRequestsContext),
    ...mobileDevices(authorizedRequestsContext),
  });
});

export const layer = (options: ManagedRelayClientLayerOptions) =>
  Layer.effect(ManagedRelayClient, make(options));
