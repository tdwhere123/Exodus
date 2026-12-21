import { msg } from "gt-react";
import {
  PlatformConnectionSource,
  Persistence,
  BearerConnectionCredential,
  BearerConnectionProfile,
  BearerConnectionRegistration,
  BearerConnectionTarget,
  type ConnectionAttemptError,
  ConnectionTransientError,
  mapRemoteEnvironmentError,
  type PlatformConnectionRegistration,
  PrimaryConnectionRegistration,
  PrimaryConnectionTarget,
  fetchRemoteEnvironmentDescriptor,
} from "@exodus/client-runtime/host/connection";
import { bootstrapRemoteBearerSession } from "@exodus/client-runtime/access";
import { EnvironmentRpcRequestObserver } from "@exodus/client-runtime/transport/rpc";
import { AuthStandardClientScopes } from "@exodus/contracts/access";
import {
  PRIMARY_LOCAL_ENVIRONMENT_ID,
  type DesktopEnvironmentBootstrap,
} from "@exodus/contracts/host";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import { FetchHttpClient } from "effect/http";

import * as PrimaryEnvironmentHttpLayer from "../environments/primary/httpLayer";
import {
  readPrimaryEnvironmentTarget,
  type PrimaryEnvironmentTarget,
} from "../environments/primary/target";
import { isHostedStaticApp } from "../host/hostedPairing";
import { isLocalEnvironmentDisabled } from "../host/localEnvironment";
import { acknowledgeRpcRequest, trackRpcRequestSent } from "../rpc/requestLatencyState";
import {
  desktopLocalConnectionId,
  readDesktopSecondaryBootstrapsResult,
  type DesktopSecondaryBootstrapsRead,
} from "./desktopLocal";
import * as ConnectionStorage from "./storage";
import { m } from "../i18n/messages";
import {
  currentClientMetadata,
  layerConnectivity,
  layerWakeups,
  layerCapabilities,
} from "./desktopCapabilities";

export {
  provisionDesktopSshEnvironment,
  prepareDesktopSshEnvironment,
} from "./desktopCapabilities";
let nextObservedRpcRequestId = 0;

const loadPrimaryConnectionRegistration = Effect.fn(
  "web.connectionPlatform.loadPrimaryConnectionRegistration",
)(function* (resolved: PrimaryEnvironmentTarget) {
  const descriptor = yield* fetchRemoteEnvironmentDescriptor({
    httpBaseUrl: resolved.target.httpBaseUrl,
  }).pipe(
    Effect.provide(PrimaryEnvironmentHttpLayer.layer),
    Effect.mapError(mapRemoteEnvironmentError),
  );
  return new PrimaryConnectionRegistration({
    target: new PrimaryConnectionTarget({
      environmentId: descriptor.environmentId,
      label: descriptor.label,
      httpBaseUrl: resolved.target.httpBaseUrl,
      wsBaseUrl: resolved.target.wsBaseUrl,
    }),
  });
});

const loadSecondaryConnectionRegistration = Effect.fn(
  "web.connectionPlatform.loadSecondaryConnectionRegistration",
)(function* (entry: DesktopEnvironmentBootstrap) {
  if (
    entry.httpBaseUrl === null ||
    entry.wsBaseUrl === null ||
    entry.bootstrapToken === undefined
  ) {
    return yield* new ConnectionTransientError({
      reason: "endpoint-unavailable",
      detail: m(msg("Desktop-local backend {id} is not ready yet.", { id: entry.id })),
    });
  }
  const httpBaseUrl = entry.httpBaseUrl;
  const wsBaseUrl = entry.wsBaseUrl;
  const descriptor = yield* fetchRemoteEnvironmentDescriptor({ httpBaseUrl }).pipe(
    Effect.mapError(mapRemoteEnvironmentError),
  );
  const issuedAtEpochMs = yield* Clock.currentTimeMillis;
  const access = yield* bootstrapRemoteBearerSession({
    httpBaseUrl,
    credential: entry.bootstrapToken,
    scopes: AuthStandardClientScopes,
    clientMetadata: currentClientMetadata(),
  }).pipe(Effect.mapError(mapRemoteEnvironmentError));
  // Desktop operations need the pool backend id to reach the owning instance; RPC uses the environment id.
  const connectionId = desktopLocalConnectionId(entry.id);
  const label = entry.label || descriptor.label;
  return {
    registration: new BearerConnectionRegistration({
      target: new BearerConnectionTarget({
        environmentId: descriptor.environmentId,
        label,
        connectionId,
      }),
      profile: new BearerConnectionProfile({
        connectionId,
        environmentId: descriptor.environmentId,
        label,
        httpBaseUrl,
        wsBaseUrl,
      }),
      credential: new BearerConnectionCredential({ token: access.access_token }),
    }),
    expiresAtEpochMs: secondaryBearerExpiresAtEpochMs(issuedAtEpochMs, access.expires_in),
    refreshAtEpochMs: secondaryBearerRefreshAtEpochMs(issuedAtEpochMs, access.expires_in),
  };
});

// The bridge has no topology event. Cache registrations until bearer credentials near expiry.
const PLATFORM_POLL_INTERVAL = "3 seconds";
const SECONDARY_BEARER_REFRESH_SKEW_MS = 5_000;

function secondaryBearerExpiresAtEpochMs(
  issuedAtEpochMs: number,
  expiresInSeconds: number,
): number {
  return issuedAtEpochMs + Math.max(0, expiresInSeconds * 1_000);
}

function secondaryBearerRefreshAtEpochMs(
  issuedAtEpochMs: number,
  expiresInSeconds: number,
): number {
  return Math.max(
    issuedAtEpochMs,
    secondaryBearerExpiresAtEpochMs(issuedAtEpochMs, expiresInSeconds) -
      SECONDARY_BEARER_REFRESH_SKEW_MS,
  );
}

interface CachedPlatformRegistration {
  readonly signature: string;
  readonly registration: PlatformConnectionRegistration;
  readonly expiresAtEpochMs?: number;
  readonly refreshAtEpochMs?: number;
  readonly bootstrapToken?: string;
}

export type PrimaryEnvironmentTargetRead =
  | {
      readonly _tag: "Success";
      readonly target: PrimaryEnvironmentTarget | null;
    }
  | {
      readonly _tag: "Failure";
      readonly cause: unknown;
    };

function readPrimaryEnvironmentTargetResult(
  readTarget: () => PrimaryEnvironmentTarget | null = readPrimaryEnvironmentTarget,
): PrimaryEnvironmentTargetRead {
  try {
    return { _tag: "Success", target: readTarget() };
  } catch (cause) {
    return { _tag: "Failure", cause };
  }
}

export function primaryRegistrationToRetainAfterTopologyRead(
  previous: ReadonlyMap<string, CachedPlatformRegistration>,
  topologyRead: PrimaryEnvironmentTargetRead,
): CachedPlatformRegistration | undefined {
  return topologyRead._tag === "Failure" ? previous.get(PRIMARY_LOCAL_ENVIRONMENT_ID) : undefined;
}

export function canReuseCachedPlatformRegistration(
  cached: CachedPlatformRegistration,
  signature: string,
  nowEpochMs: number,
): boolean {
  return (
    cached.signature === signature &&
    (cached.refreshAtEpochMs === undefined || nowEpochMs < cached.refreshAtEpochMs)
  );
}

export function canRetainCachedPlatformRegistrationAfterRefreshFailure(
  cached: CachedPlatformRegistration,
  signature: string,
  nowEpochMs: number,
): boolean {
  return (
    cached.signature === signature &&
    cached.expiresAtEpochMs !== undefined &&
    nowEpochMs < cached.expiresAtEpochMs
  );
}

const REJECTED_BOOTSTRAP_RETRY_INITIAL_MS = 60_000;
const REJECTED_BOOTSTRAP_RETRY_MAX_MS = 30 * 60_000;

export interface RejectedSecondaryBootstrap {
  readonly signature: string;
  readonly retryAtEpochMs: number;
  readonly delayMs: number;
}

/** Retry with backoff: a backend can restart on the same port with a fresh grant and no topology change. */
export function isRejectedSecondaryBootstrap(
  rejected: RejectedSecondaryBootstrap | undefined,
  signature: string,
  nowEpochMs: number,
): rejected is RejectedSecondaryBootstrap {
  return (
    rejected !== undefined &&
    rejected.signature === signature &&
    nowEpochMs < rejected.retryAtEpochMs
  );
}

export function nextRejectedSecondaryBootstrap(
  previous: RejectedSecondaryBootstrap | undefined,
  signature: string,
  nowEpochMs: number,
): RejectedSecondaryBootstrap {
  const delayMs =
    previous?.signature === signature
      ? Math.min(previous.delayMs * 2, REJECTED_BOOTSTRAP_RETRY_MAX_MS)
      : REJECTED_BOOTSTRAP_RETRY_INITIAL_MS;
  return { signature, retryAtEpochMs: nowEpochMs + delayMs, delayMs };
}

export function isRejectedBootstrapCredentialError(error: ConnectionAttemptError): boolean {
  return error._tag === "ConnectionBlockedError" && error.reason === "authentication";
}

export function secondaryRegistrationsToRetainAfterTopologyRead(
  previous: ReadonlyMap<string, CachedPlatformRegistration>,
  topologyRead: DesktopSecondaryBootstrapsRead,
  nowEpochMs: number,
): ReadonlyMap<string, CachedPlatformRegistration> {
  if (topologyRead._tag === "Success") {
    return new Map();
  }
  return new Map(
    [...previous].filter(
      ([, cached]) => cached.expiresAtEpochMs !== undefined && nowEpochMs < cached.expiresAtEpochMs,
    ),
  );
}

// Discovery already runs within the polling stream.
const collectPrimaryRegistration = Effect.fnUntraced(function* (
  previous: Map<string, CachedPlatformRegistration>,
  nowEpochMs: number,
  next: Map<string, CachedPlatformRegistration>,
  registrations: PlatformConnectionRegistration[],
) {
  const primaryTopologyRead = readPrimaryEnvironmentTargetResult();
  const retainedPrimary = primaryRegistrationToRetainAfterTopologyRead(
    previous,
    primaryTopologyRead,
  );
  if (retainedPrimary !== undefined) {
    next.set(PRIMARY_LOCAL_ENVIRONMENT_ID, retainedPrimary);
    registrations.push(retainedPrimary.registration);
  }

  if (primaryTopologyRead._tag === "Failure") {
    yield* Effect.logWarning("Could not read the primary environment topology.", {
      cause: primaryTopologyRead.cause,
    });
  } else if (primaryTopologyRead.target !== null) {
    const primaryTarget = primaryTopologyRead.target;
    const signature = `primary|${primaryTarget.target.httpBaseUrl}|${primaryTarget.target.wsBaseUrl}`;
    const cached = previous.get(PRIMARY_LOCAL_ENVIRONMENT_ID);
    if (cached !== undefined && canReuseCachedPlatformRegistration(cached, signature, nowEpochMs)) {
      next.set(PRIMARY_LOCAL_ENVIRONMENT_ID, cached);
      registrations.push(cached.registration);
    } else {
      const built = yield* loadPrimaryConnectionRegistration(primaryTarget).pipe(
        Effect.tapError((error) =>
          Effect.logWarning("Could not discover the primary environment.", { error }),
        ),
        Effect.option,
      );
      if (Option.isSome(built)) {
        const cacheEntry = { signature, registration: built.value };
        next.set(PRIMARY_LOCAL_ENVIRONMENT_ID, cacheEntry);
        registrations.push(built.value);
      }
    }
  }
});

// Preserve the polling stream's trace context.
const buildPlatformRegistrations = Effect.fnUntraced(function* (
  cacheRef: Ref.Ref<Map<string, CachedPlatformRegistration>>,
  rejectedRef: Ref.Ref<Map<string, RejectedSecondaryBootstrap>>,
) {
  const previous = yield* Ref.get(cacheRef);
  const nowEpochMs = yield* Clock.currentTimeMillis;
  const next = new Map<string, CachedPlatformRegistration>();
  const registrations: Array<PlatformConnectionRegistration> = [];

  yield* collectPrimaryRegistration(previous, nowEpochMs, next, registrations);
  const topologyRead = readDesktopSecondaryBootstrapsResult();
  for (const [id, cached] of secondaryRegistrationsToRetainAfterTopologyRead(
    previous,
    topologyRead,
    nowEpochMs,
  )) {
    next.set(id, cached);
    registrations.push(cached.registration);
  }

  if (topologyRead._tag === "Failure") {
    yield* Effect.logWarning("Could not read the desktop-local backend topology.", {
      cause: topologyRead.cause,
    });
  } else {
    const rejected = yield* Ref.get(rejectedRef);
    const nextRejected = new Map<string, RejectedSecondaryBootstrap>();
    for (const bootstrap of topologyRead.bootstraps) {
      // Token rotation only controls exchange retries; dropping endpoint bearers also clears drafts.
      const endpointSignature = `${bootstrap.httpBaseUrl}|${bootstrap.wsBaseUrl}`;
      const signature = `${endpointSignature}|${bootstrap.bootstrapToken ?? ""}`;
      const cached = previous.get(bootstrap.id);
      // Rotation may mean a restart; retain the old bearer if the new exchange fails.
      if (
        cached !== undefined &&
        cached.bootstrapToken === bootstrap.bootstrapToken &&
        canReuseCachedPlatformRegistration(cached, endpointSignature, nowEpochMs)
      ) {
        next.set(bootstrap.id, cached);
        registrations.push(cached.registration);
        continue;
      }
      const previouslyRejected = rejected.get(bootstrap.id);
      if (isRejectedSecondaryBootstrap(previouslyRejected, signature, nowEpochMs)) {
        nextRejected.set(bootstrap.id, previouslyRejected);
        if (
          cached !== undefined &&
          canRetainCachedPlatformRegistrationAfterRefreshFailure(
            cached,
            endpointSignature,
            nowEpochMs,
          )
        ) {
          next.set(bootstrap.id, cached);
          registrations.push(cached.registration);
        }
        continue;
      }
      const built = yield* loadSecondaryConnectionRegistration(bootstrap).pipe(
        Effect.tapError((error) =>
          Effect.logWarning("Could not connect a desktop-local backend.", {
            id: bootstrap.id,
            error,
          }),
        ),
        Effect.tapError((error) =>
          isRejectedBootstrapCredentialError(error)
            ? // Start backoff at rejection; this poll can outlast the first delay.
              Clock.currentTimeMillis.pipe(
                Effect.map((rejectedAtEpochMs) =>
                  nextRejected.set(
                    bootstrap.id,
                    nextRejectedSecondaryBootstrap(
                      previouslyRejected,
                      signature,
                      rejectedAtEpochMs,
                    ),
                  ),
                ),
              )
            : Effect.void,
        ),
        Effect.option,
      );
      if (Option.isSome(built)) {
        const cacheEntry = {
          signature: endpointSignature,
          ...(bootstrap.bootstrapToken === undefined
            ? {}
            : { bootstrapToken: bootstrap.bootstrapToken }),
          ...built.value,
        };
        next.set(bootstrap.id, cacheEntry);
        registrations.push(built.value.registration);
      } else if (
        cached !== undefined &&
        canRetainCachedPlatformRegistrationAfterRefreshFailure(
          cached,
          endpointSignature,
          nowEpochMs,
        )
      ) {
        next.set(bootstrap.id, cached);
        registrations.push(cached.registration);
      }
    }
    yield* Ref.set(rejectedRef, nextRejected);
  }

  yield* Ref.set(cacheRef, next);
  return registrations as ReadonlyArray<PlatformConnectionRegistration>;
});
const layerPlatformConnectionSource = Layer.effect(
  PlatformConnectionSource.PlatformConnectionSource,
  Effect.gen(function* () {
    if (isHostedStaticApp() || isLocalEnvironmentDisabled()) {
      return PlatformConnectionSource.PlatformConnectionSource.of({
        registrations: Stream.empty,
      });
    }
    const cacheRef = yield* Ref.make(new Map<string, CachedPlatformRegistration>());
    const rejectedRef = yield* Ref.make(new Map<string, RejectedSecondaryBootstrap>());

    const registrations = buildPlatformRegistrations(cacheRef, rejectedRef).pipe(
      Effect.provide(FetchHttpClient.layer),
    );
    return PlatformConnectionSource.PlatformConnectionSource.of({
      registrations: Stream.tick(PLATFORM_POLL_INTERVAL).pipe(
        Stream.mapEffect(() => registrations),
      ),
    });
  }),
);

const layerEnvironmentOwnedDataCleanup = Layer.succeed(
  Persistence.EnvironmentOwnedDataCleanup,
  Persistence.EnvironmentOwnedDataCleanup.of({
    clear: Effect.fn("Persistence.EnvironmentOwnedDataCleanup.clear")(function () {
      return Effect.void;
    }),
  }),
);

const layerRpcRequestObserver = Layer.succeed(
  EnvironmentRpcRequestObserver,
  EnvironmentRpcRequestObserver.of({
    // Every RPC passes through this observer; the request owns its span.
    observe: Effect.fnUntraced(function* ({ environmentId, environmentLabel, method }) {
      return yield* Effect.sync(() => {
        nextObservedRpcRequestId += 1;
        const requestId = `${environmentId}:${nextObservedRpcRequestId}`;
        trackRpcRequestSent(requestId, method, `${method} · ${environmentLabel}`);
        return Effect.sync(() => {
          acknowledgeRpcRequest(requestId);
        });
      });
    }),
  }),
);

type ConnectionPlatformLayerSource =
  | typeof ConnectionStorage.layer
  | typeof layerConnectivity
  | typeof layerWakeups
  | typeof layerCapabilities
  | typeof layerPlatformConnectionSource
  | typeof layerEnvironmentOwnedDataCleanup
  | typeof layerRpcRequestObserver;

export const layer: Layer.Layer<
  Layer.Success<ConnectionPlatformLayerSource>,
  Layer.Error<ConnectionPlatformLayerSource>,
  Layer.Services<ConnectionPlatformLayerSource>
> = Layer.mergeAll(
  ConnectionStorage.layer,
  layerConnectivity,
  layerWakeups,
  layerCapabilities,
  layerPlatformConnectionSource,
  layerEnvironmentOwnedDataCleanup,
  layerRpcRequestObserver,
);
