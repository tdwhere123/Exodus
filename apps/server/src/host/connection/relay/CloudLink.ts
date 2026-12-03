import type {
  EnvironmentCloudLinkStateResult,
  EnvironmentCloudPreferencesRequest,
  EnvironmentCloudRelayConfigResult,
} from "@exodus/contracts/host";
import {
  RelayOkResponse,
  type RelayCloudEnvironmentHealthRequest,
  type RelayCloudMintCredentialRequest,
  type RelayEnvironmentConfigRequest,
  type RelayEnvironmentHealthResponse,
  type RelayEnvironmentLinkProof,
  type RelayEnvironmentLinkProofPayload,
  type RelayEnvironmentMintResponse,
  type RelayLinkProofRequest,
  type RelayManagedEndpointRuntimeConfig,
} from "@exodus/contracts/host/relay";
import {
  decodeRelayJwt,
  normalizeRelayIssuer,
  RELAY_LINK_PROOF_TYP,
} from "@exodus/shared/relayJwt";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { HttpClient } from "effect/http";
import type * as HttpClientError from "effect/http/HttpClientError";
import * as HttpServer from "effect/http/HttpServer";

import * as EnvironmentAuth from "../../../protocol/auth/EnvironmentAuthTag.ts";
import * as ServerSecretStore from "../../../platform/secrets/ServerSecretStoreTag.ts";
import * as ServerConfig from "../../../platform/config/ServerConfig.ts";
import * as ServerEnvironment from "../endpoints/ServerEnvironment.ts";
import * as AgentAwarenessRelay from "./AgentAwarenessRelay.ts";
import { makeRelayEnvironmentClient } from "./relayEnvironmentClient.ts";
import { loopbackUrlHostForAddress } from "../endpoints/startupAccess.ts";
import { type CliDesiredLinkMode, setCliDesiredCloudLink } from "../auth/CliState.ts";
import * as CliTokenManager from "../auth/CliTokenManager.ts";
import {
  CLOUD_ENDPOINT_CONFIRMED_ORIGIN,
  CLOUD_ENDPOINT_RUNTIME_CONFIG,
  CLOUD_LINK_REVOKED,
  CLOUD_LINKED_USER_ID,
  CLOUD_MINT_PUBLIC_KEY,
  HOLD_WEBHOOKS_WHILE_OFFLINE_SECRET,
  PUBLISH_AGENT_ACTIVITY_SECRET,
  readRelayConnection,
  RELAY_ENVIRONMENT_CREDENTIAL_SECRET,
  RELAY_ISSUER_SECRET,
  RELAY_URL_SECRET,
} from "./config/config.ts";
import { EnvironmentSigningKey } from "../auth/environmentKeys.ts";
import * as ConnectReachability from "../service/preflight/ConnectReachability.ts";
import * as ManagedEndpointRuntime from "./ManagedEndpointRuntime.ts";
import * as ServerSettings from "../../settings/serverSettings.ts";
import {
  CloudLinkProofRejectedError,
  CloudLinkProofReplayedError,
  makeCloudLinkInbound,
} from "./config/cloudLinkInbound.ts";
import { type RelayRequestError } from "./relayResponse.ts";
import {
  isLoopbackEndpointOrigin,
  isSupportedLinkProviderKind,
  linkProofScopes,
  parseManagedEndpointLocalOrigin,
} from "../service/preflight/linkChecks.ts";

import {
  CloudLinkAccountMismatchError,
  CloudLinkAuthorizationMissingError,
  CloudLinkEndpointUnavailableError,
  CloudLinkInternalError,
  CloudLinkNotLinkedError,
  CloudLinkOriginInvalidError,
  CloudLinkRelayConfigInvalidError,
  CloudLinkTunnelSupersededError,
  bytesToString,
  stringToBytes,
  internalError,
  normalizePemForSignedPayload,
  requireRelayUrl,
  rollbackFailed,
} from "./config/cloudLinkErrors.ts";
import { makeCloudLinkTunnel } from "./config/cloudLinkTunnel.ts";

export { shouldRetryCloudLink } from "./config/cloudLinkErrors.ts";
export { consumeCloudReplayGuards } from "./config/cloudLinkInbound.ts";
export {
  CloudLinkAccountMismatchError,
  CloudLinkAuthorizationMissingError,
  CloudLinkEndpointUnavailableError,
  CloudLinkInternalError,
  CloudLinkNotLinkedError,
  CloudLinkOriginInvalidError,
  CloudLinkRelayConfigInvalidError,
  CloudLinkTunnelSupersededError,
} from "./config/cloudLinkErrors.ts";

export type CloudLinkError =
  | CloudLinkAccountMismatchError
  | CloudLinkAuthorizationMissingError
  | CloudLinkEndpointUnavailableError
  | CloudLinkInternalError
  | CloudLinkNotLinkedError
  | CloudLinkOriginInvalidError
  | CloudLinkProofRejectedError
  | CloudLinkProofReplayedError
  | CloudLinkRelayConfigInvalidError
  | CloudLinkTunnelSupersededError;

type CloudLinkBackgroundError =
  | CloudLinkEndpointUnavailableError
  | CloudLinkInternalError
  | CloudLinkOriginInvalidError
  | RelayRequestError
  | ServerSecretStore.SecretStoreError
  | Schema.SchemaError
  | PlatformError.PlatformError;

type ManagedTunnelRegistration =
  | { readonly status: "not_linked" | "superseded" | "revoked" }
  | { readonly status: "recovery_required"; readonly config: RelayManagedEndpointRuntimeConfig }
  | {
      readonly status: "ready";
      readonly endpointRuntimeStatus: ManagedEndpointRuntime.CloudManagedEndpointRuntimeStatus;
    };

export class CloudLink extends Context.Service<
  CloudLink,
  {
    /** Signs the proof the relay asks for to link this environment, for this server's own origin. */
    readonly linkProof: (
      request: RelayLinkProofRequest,
    ) => Effect.Effect<
      RelayEnvironmentLinkProof,
      CloudLinkOriginInvalidError | CloudLinkInternalError | EnvironmentAuth.ServerAuthInternalError
    >;
    readonly applyRelayConfig: (
      payload: RelayEnvironmentConfigRequest,
    ) => Effect.Effect<
      EnvironmentCloudRelayConfigResult,
      | CloudLinkAccountMismatchError
      | CloudLinkEndpointUnavailableError
      | CloudLinkInternalError
      | CloudLinkOriginInvalidError
      | CloudLinkRelayConfigInvalidError
      | CloudLinkTunnelSupersededError
      | EnvironmentAuth.ServerAuthInternalError
      | RelayRequestError
    >;
    readonly linkState: () => Effect.Effect<
      EnvironmentCloudLinkStateResult,
      CloudLinkInternalError
    >;
    readonly unlink: () => Effect.Effect<EnvironmentCloudRelayConfigResult, CloudLinkInternalError>;
    readonly updatePreferences: (
      input: EnvironmentCloudPreferencesRequest,
    ) => Effect.Effect<
      EnvironmentCloudLinkStateResult,
      CloudLinkNotLinkedError | CloudLinkInternalError
    >;
    readonly updateLiveActivityPreference: (
      enabled: boolean,
    ) => Effect.Effect<RelayOkResponse, CloudLinkInternalError>;
    readonly answerHealthRequest: (
      request: RelayCloudEnvironmentHealthRequest,
    ) => Effect.Effect<
      RelayEnvironmentHealthResponse,
      | CloudLinkProofRejectedError
      | CloudLinkProofReplayedError
      | CloudLinkInternalError
      | EnvironmentAuth.ServerAuthInternalError
    >;
    readonly mintCredential: (
      request: RelayCloudMintCredentialRequest,
    ) => Effect.Effect<
      RelayEnvironmentMintResponse,
      | CloudLinkProofRejectedError
      | CloudLinkProofReplayedError
      | CloudLinkInternalError
      | EnvironmentAuth.ServerAuthInternalError
    >;
    readonly reconcileDesiredLinkIfStillDesired: (
      localOrigin: string,
    ) => Effect.Effect<
      CliDesiredLinkMode | null,
      | CloudLinkBackgroundError
      | CloudLinkAccountMismatchError
      | CloudLinkAuthorizationMissingError
      | CloudLinkRelayConfigInvalidError
      | EnvironmentAuth.ServerAuthInternalError
      | CliTokenManager.CloudCliTokenManagerError
    >;
    readonly registerManagedTunnelRecovery: (
      localOrigin: string,
      options?: { readonly retryRuntimeFailures?: boolean },
    ) => Effect.Effect<ManagedTunnelRegistration, CloudLinkBackgroundError>;
    readonly recoverManagedTunnel: (
      localOrigin: string,
      expectedConfig?: RelayManagedEndpointRuntimeConfig,
      options?: { readonly retryRuntimeFailures?: boolean },
    ) => Effect.Effect<boolean, CloudLinkBackgroundError>;
    readonly startManagedTunnelIfOriginConfirmed: (
      localOrigin: string,
      options?: { readonly requireConfirmedOrigin?: boolean },
    ) => Effect.Effect<
      boolean,
      | CloudLinkEndpointUnavailableError
      | CloudLinkOriginInvalidError
      | ServerSecretStore.SecretStoreError
    >;
    readonly releaseManagedTunnelOnShutdown: () => Effect.Effect<
      boolean,
      | CloudLinkBackgroundError
      | CliTokenManager.CloudCliTokenManagerError
      | HttpClientError.HttpClientError
    >;
  }
>()("@exodus/server/host/connection/relay/CloudLink") {}

const make = Effect.gen(function* () {
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const endpointRuntime = yield* ManagedEndpointRuntime.CloudManagedEndpointRuntime;
  const reachability = yield* ConnectReachability.ConnectReachability;
  const environmentAuth = yield* EnvironmentAuth.EnvironmentAuth;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const cliTokenManager = yield* CliTokenManager.CloudCliTokenManager;
  const httpClient = yield* HttpClient.HttpClient;
  const httpServer = yield* HttpServer.HttpServer;
  const awarenessRelay = yield* AgentAwarenessRelay.AgentAwarenessRelay;
  const random = yield* SecureRandom.SecureRandom;
  const signingKey = yield* EnvironmentSigningKey;
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const withSecrets = Effect.provideService(ServerSecretStore.ServerSecretStore, secrets);
  const withRuntimeFiles = <A, E>(
    effect: Effect.Effect<A, E, ServerConfig.ServerConfig | FileSystem.FileSystem | Path.Path>,
  ) =>
    effect.pipe(
      Effect.provideService(ServerConfig.ServerConfig, config),
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
    );

  const validateLinkedCloudUser = (
    cloudUserId: string,
  ): Effect.Effect<void, EnvironmentAuth.ServerAuthInternalError | CloudLinkAccountMismatchError> =>
    secrets.get(CLOUD_LINKED_USER_ID).pipe(
      Effect.mapError(
        (cause) =>
          new EnvironmentAuth.ServerAuthLinkedCloudAccountVerificationError({
            cause,
          }),
      ),
      Effect.flatMap((existing) => {
        if (Option.isNone(existing)) {
          return Effect.void;
        }
        const existingCloudUserId = bytesToString(existing.value);
        return existingCloudUserId === cloudUserId
          ? Effect.void
          : Effect.fail(new CloudLinkAccountMismatchError({}));
      }),
    );

  // The tunnel must reach this server, so the signed origin is its own loopback address, never the caller's.
  const serverLoopbackOrigin = Effect.gen(function* () {
    const address = httpServer.address;
    if (typeof address === "string" || !("port" in address)) {
      return yield* new CloudLinkInternalError({ operation: "resolve-server-origin" });
    }
    const { origin } = parseManagedEndpointLocalOrigin(
      `http://${loopbackUrlHostForAddress(address)}:${address.port}`,
    );
    if (!isLoopbackEndpointOrigin(origin)) {
      return yield* new CloudLinkOriginInvalidError({ origin: "local" });
    }
    return origin;
  });

  const makeCloudLinkProof = Effect.fn("environment.cloud.makeLinkProof")(function* (
    request: RelayLinkProofRequest,
  ) {
    if (!isSupportedLinkProviderKind(request)) {
      return yield* new CloudLinkOriginInvalidError({ origin: "endpoint" });
    }
    const origin = yield* serverLoopbackOrigin;
    const now = yield* DateTime.now;
    const nowSeconds = Math.floor(now.epochMilliseconds / 1_000);
    // Borrow only the relay clock; the relay still verifies and consumes the challenge.
    const issuedAt = yield* decodeRelayJwt(request.challenge).pipe(
      Effect.map(({ iat }) =>
        typeof iat === "number" && Number.isSafeInteger(iat) && iat > 0 ? iat : nowSeconds,
      ),
      Effect.orElseSucceed(() => nowSeconds),
    );
    const descriptor = yield* environment.getDescriptor;
    const payload = {
      iss: `t3-env:${descriptor.environmentId}`,
      aud: normalizeRelayIssuer(request.relayIssuer),
      sub: descriptor.environmentId,
      jti: yield* random.uuidV4(),
      iat: issuedAt,
      exp: issuedAt + 5 * 60,
      challenge: request.challenge,
      descriptor,
      environmentId: descriptor.environmentId,
      environmentPublicKey: normalizePemForSignedPayload(signingKey.publicKey),
      endpoint: request.endpoint,
      origin,
      scopes: linkProofScopes(request),
    } satisfies RelayEnvironmentLinkProofPayload;
    return yield* signingKey
      .sign({
        typ: RELAY_LINK_PROOF_TYP,
        payload,
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new EnvironmentAuth.ServerAuthCloudLinkJwtSigningError({
              cause,
            }),
        ),
      );
  });

  const linkProof = Effect.fn("environment.cloud.linkProof")(
    function* (request: RelayLinkProofRequest) {
      return yield* makeCloudLinkProof(request);
    },
    Effect.catchIf(ServerSecretStore.isSecretStoreError, internalError("generate-link-proof")),
  );

  const tunnel = makeCloudLinkTunnel({
    secrets,
    endpointRuntime,
    environment,
    signingKey,
    random,
    cliTokenManager,
    httpClient,
    httpServer,
    awarenessRelay,
    withSecrets,
    withRuntimeFiles,
    requireRelayUrl,
    validateLinkedCloudUser,
    makeCloudLinkProof,
    internalError,
  });
  const {
    startManagedTunnelIfOriginConfirmed,
    reconcileDesiredLinkIfStillDesired,
    registerManagedTunnelRecovery,
    recoverManagedTunnel,
    applyRelayConfig,
    releaseManagedTunnelOnShutdown,
  } = tunnel;

  const readCloudLinkState = Effect.fn("environment.cloud.readLinkState")(function* () {
    const [
      cloudUserId,
      relayUrl,
      relayIssuer,
      endpointRuntimeConfig,
      publishAgentActivity,
      holdWebhooks,
      revoked,
      latestReachability,
    ] = yield* Effect.all(
      [
        secrets.get(CLOUD_LINKED_USER_ID),
        secrets.get(RELAY_URL_SECRET),
        secrets.get(RELAY_ISSUER_SECRET),
        secrets.get(CLOUD_ENDPOINT_RUNTIME_CONFIG),
        secrets.get(PUBLISH_AGENT_ACTIVITY_SECRET),
        secrets.get(HOLD_WEBHOOKS_WHILE_OFFLINE_SECRET),
        secrets.get(CLOUD_LINK_REVOKED),
        reachability.latest,
      ],
      { concurrency: 8 },
    );
    // The hostname arrives once cloudflared connects, before any check passes.
    const connector = Option.isSome(endpointRuntimeConfig)
      ? yield* endpointRuntime.inspectConnector
      : null;
    // A not-linked check predates the stored tunnel config; the next check replaces it.
    const currentReachability = Option.filter(
      latestReachability,
      (result) =>
        Option.isNone(endpointRuntimeConfig) ||
        !(result.status === "unreachable" && result.cause === "not_linked"),
    );
    return {
      linked: Option.isSome(cloudUserId),
      linkRevoked: Option.isSome(cloudUserId) && Option.isSome(revoked),
      cloudUserId: Option.isSome(cloudUserId) ? bytesToString(cloudUserId.value) : null,
      relayUrl: Option.isSome(relayUrl) ? bytesToString(relayUrl.value) : null,
      relayIssuer: Option.isSome(relayIssuer) ? bytesToString(relayIssuer.value) : null,
      managedTunnelActive: Option.isSome(endpointRuntimeConfig),
      publishAgentActivity: Option.isSome(publishAgentActivity)
        ? bytesToString(publishAgentActivity.value) === "true"
        : false,
      holdWebhooksWhileOffline:
        Option.isSome(holdWebhooks) && bytesToString(holdWebhooks.value) === "true",
      ...(Option.isSome(currentReachability) ? { reachability: currentReachability.value } : {}),
      ...(connector?.hostname ? { tunnelHostname: connector.hostname } : {}),
    } satisfies EnvironmentCloudLinkStateResult;
  });

  const linkState = Effect.fn("environment.cloud.linkState")(
    function* () {
      return yield* readCloudLinkState();
    },
    Effect.catchIf(ServerSecretStore.isSecretStoreError, internalError("read-relay-config")),
  );

  const unlink = Effect.fn("environment.cloud.unlink")(
    function* () {
      return yield* endpointRuntime.withLinkStateLock(
        Effect.gen(function* () {
          const endpointRuntimeStatus = yield* endpointRuntime.applyConfig(null);
          yield* Effect.all(
            [
              secrets.remove(CLOUD_LINKED_USER_ID),
              secrets.remove(RELAY_URL_SECRET),
              secrets.remove(RELAY_ISSUER_SECRET),
              secrets.remove(RELAY_ENVIRONMENT_CREDENTIAL_SECRET),
              secrets.remove(CLOUD_MINT_PUBLIC_KEY),
              secrets.remove(CLOUD_ENDPOINT_RUNTIME_CONFIG),
              secrets.remove(CLOUD_ENDPOINT_CONFIRMED_ORIGIN),
              secrets.remove(PUBLISH_AGENT_ACTIVITY_SECRET),
              secrets.remove(HOLD_WEBHOOKS_WHILE_OFFLINE_SECRET),
              secrets.remove(CLOUD_LINK_REVOKED),
            ],
            { concurrency: 10 },
          );
          yield* setCliDesiredCloudLink(false).pipe(withSecrets);
          return { ok: true, endpointRuntimeStatus } satisfies EnvironmentCloudRelayConfigResult;
        }),
      );
    },
    Effect.catchIf(ServerSecretStore.isSecretStoreError, internalError("remove-relay-config")),
  );

  const pushHoldWebhooksWhileOffline = Effect.fn("CloudPreferences.pushHoldWebhooksWhileOffline")(
    function* (holdWebhooksWhileOffline: boolean) {
      const connection = yield* readRelayConnection.pipe(withSecrets);
      if (connection === null) {
        return yield* new CloudLinkNotLinkedError({});
      }
      const environmentId = yield* environment.getEnvironmentId;
      const client = yield* makeRelayEnvironmentClient(connection);
      yield* client.server
        .updateLinkPreferences({
          params: { environmentId },
          payload: { holdWebhooksWhileOffline },
        })
        .pipe(Effect.timeout("10 seconds"), Effect.catch(internalError("update-webhook-settings")));
    },
  );

  const savePreference = (name: string, value: boolean) =>
    secrets
      .set(name, stringToBytes(String(value)))
      .pipe(Effect.catch(internalError("persist-preferences")));

  const preferencesLock = yield* Semaphore.make(1);

  const savePreferences = Effect.fn("CloudPreferences.update")(
    function* (input: EnvironmentCloudPreferencesRequest) {
      // Read rollback targets before changing anything; failed reads must abort.
      const readCurrent = (name: string) =>
        secrets.get(name).pipe(Effect.catch(internalError("read-preferences")));
      const previousActivity = yield* readCurrent(PUBLISH_AGENT_ACTIVITY_SECRET);
      const previousHold = yield* readCurrent(HOLD_WEBHOOKS_WHILE_OFFLINE_SECRET);
      yield* savePreference(PUBLISH_AGENT_ACTIVITY_SECRET, input.publishAgentActivity);
      if (input.holdWebhooksWhileOffline !== undefined) {
        const next = input.holdWebhooksWhileOffline;
        const previous = Option.match(previousHold, {
          onNone: () => false,
          onSome: (bytes) => bytesToString(bytes) === "true",
        });
        yield* pushHoldWebhooksWhileOffline(next).pipe(
          Effect.andThen(
            savePreference(HOLD_WEBHOOKS_WHILE_OFFLINE_SECRET, next).pipe(
              Effect.tapError(() =>
                previous === next
                  ? Effect.void
                  : pushHoldWebhooksWhileOffline(previous).pipe(Effect.catch(rollbackFailed)),
              ),
            ),
          ),
          Effect.tapError(() =>
            Option.match(previousActivity, {
              onNone: () => secrets.remove(PUBLISH_AGENT_ACTIVITY_SECRET),
              onSome: (bytes) => secrets.set(PUBLISH_AGENT_ACTIVITY_SECRET, bytes),
            }).pipe(Effect.catch(rollbackFailed)),
          ),
        );
      }
      yield* awarenessRelay.requestCatchUp();
    },
    // Finish or roll back even if the client disconnects mid-update.
    Effect.uninterruptible,
    preferencesLock.withPermits(1),
  );

  const updatePreferences = Effect.fn("environment.cloud.preferences")(
    function* (input: EnvironmentCloudPreferencesRequest) {
      yield* savePreferences(input);
      return yield* readCloudLinkState();
    },
    Effect.catchIf(ServerSecretStore.isSecretStoreError, internalError("read-preferences")),
  );

  const updateLiveActivityPreference = Effect.fn("environment.cloud.updateLiveActivityPreference")(
    function* (liveActivitiesEnabled: boolean) {
      return yield* endpointRuntime.withLinkStateLock(
        Effect.gen(function* () {
          const connection = yield* readRelayConnection.pipe(withSecrets);
          const cloudUserId = yield* secrets.get(CLOUD_LINKED_USER_ID);
          const revoked = yield* secrets.get(CLOUD_LINK_REVOKED);
          if (connection === null || Option.isNone(cloudUserId) || Option.isSome(revoked)) {
            return { ok: false };
          }
          const environmentId = yield* environment.getEnvironmentId;
          const client = yield* makeRelayEnvironmentClient(connection);
          return yield* client.server
            .updateLiveActivityPreference({
              params: { environmentId },
              payload: { cloudUserId: bytesToString(cloudUserId.value), liveActivitiesEnabled },
            })
            .pipe(
              Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
              Effect.timeout("10 seconds"),
              Effect.catch(internalError("update-live-activity-preference")),
            );
        }),
      );
    },
    Effect.catchIf(
      ServerSecretStore.isSecretStoreError,
      internalError("update-live-activity-preference"),
    ),
  );

  const { answerHealthRequest, mintCredential } = yield* makeCloudLinkInbound({
    secrets,
    environment,
    environmentAuth,
    serverSettings,
    random,
    signingKey,
    internalError,
  });

  return CloudLink.of({
    linkProof,
    applyRelayConfig,
    linkState,
    unlink,
    updatePreferences,
    updateLiveActivityPreference,
    answerHealthRequest,
    mintCredential,
    reconcileDesiredLinkIfStillDesired,
    registerManagedTunnelRecovery,
    recoverManagedTunnel,
    startManagedTunnelIfOriginConfirmed,
    releaseManagedTunnelOnShutdown,
  });
});

export const layer = Layer.effect(CloudLink, make);
