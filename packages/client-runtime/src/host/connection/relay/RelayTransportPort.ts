import { msg } from "gt-i18n";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { translatableDetail } from "../../diagnostics/translatable.ts";
import { ConnectionBlockedError, type ConnectionAttemptError } from "../model/model.ts";
import * as ClientCapabilities from "../platform/capabilities.ts";
import type * as Discovery from "./discovery.ts";
import * as ManagedRelay from "./managedRelay.ts";

export const RelayTransportMode = Schema.Literals(["disabled", "idle", "connected", "degraded"]);
export type RelayTransportMode = typeof RelayTransportMode.Type;

export interface RelayTransportState {
  readonly mode: RelayTransportMode;
  readonly accountId: string | null;
  readonly relayUrl: string | null;
  readonly deviceId: string | null;
  readonly reason: string | null;
}

export interface RelayAuthorizationRequest {
  readonly expectedEnvironmentId: EnvironmentId;
  readonly rejectedAccessToken?: string;
}

export interface RelayAuthorizedConnection {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly httpBaseUrl: string;
  readonly wsBaseUrl: string;
  readonly httpAuthorization: string;
  readonly accessToken: string;
}

const DISABLED_CLIENT_RELAY_MESSAGE =
  "Relay transport is disabled until Exodus Connect is configured.";

const disabledRelayTransportState: RelayTransportState = {
  mode: "disabled",
  accountId: null,
  relayUrl: null,
  deviceId: null,
  reason: DISABLED_CLIENT_RELAY_MESSAGE,
};

/**
 * Narrow client-side port for optional Exodus Connect + Mobile relay transport.
 * Direct local/LAN/Tailscale/SSH pairing and connections do not depend on this port
 * being enabled.
 */
export class RelayTransportPort extends Context.Service<
  RelayTransportPort,
  {
    readonly getState: Effect.Effect<RelayTransportState>;
    readonly isAvailable: Effect.Effect<boolean>;
    readonly sessionIdentity: Effect.Effect<Option.Option<ClientCapabilities.CloudSessionIdentity>>;
    readonly deviceId: Effect.Effect<Option.Option<string>, ConnectionAttemptError>;
    readonly credentialChanges: Stream.Stream<"credentials-changed">;
    readonly authorizeEnvironment: (
      input: RelayAuthorizationRequest,
    ) => Effect.Effect<RelayAuthorizedConnection, ConnectionAttemptError>;
    readonly clearEnvironmentSession: (environmentId: EnvironmentId) => Effect.Effect<void>;
    readonly disconnect: Effect.Effect<void>;
    readonly listDiscoveredEnvironments: Effect.Effect<
      ReadonlyArray<Discovery.RelayDiscoveredEnvironment>
    >;
  }
>()("@exodus/client-runtime/host/connection/relay/RelayTransportPort") {}

const disabledBlockedError = () =>
  new ConnectionBlockedError({
    reason: "authentication",
    ...translatableDetail(msg("Relay transport is disabled until Exodus Connect is configured.")),
  });

function makeDisabledRelayTransport(): RelayTransportPort["Service"] {
  const authorizeEnvironment = (_input: RelayAuthorizationRequest) =>
    Effect.fail(disabledBlockedError()).pipe(
      Effect.withSpan("RelayTransportPort.authorizeEnvironment"),
    );
  const clearEnvironmentSession = (_environmentId: EnvironmentId) =>
    Effect.void.pipe(Effect.withSpan("RelayTransportPort.clearEnvironmentSession"));

  return RelayTransportPort.of({
    getState: Effect.succeed(disabledRelayTransportState),
    isAvailable: Effect.succeed(false),
    sessionIdentity: Effect.succeedNone,
    deviceId: Effect.succeedNone,
    credentialChanges: Stream.empty,
    authorizeEnvironment,
    clearEnvironmentSession,
    disconnect: Effect.void,
    listDiscoveredEnvironments: Effect.succeed([]),
  });
}

const layerDisabled: Layer.Layer<RelayTransportPort> = Layer.succeed(
  RelayTransportPort,
  makeDisabledRelayTransport(),
);

const layerDisabledCloudSession = Layer.succeed(
  ClientCapabilities.CloudSession,
  ClientCapabilities.CloudSession.of({
    identity: Effect.succeedNone,
    clerkToken: Effect.fail(disabledBlockedError()),
  }),
);

const layerDisabledRelayDeviceIdentity = Layer.succeed(
  ClientCapabilities.RelayDeviceIdentity,
  ClientCapabilities.RelayDeviceIdentity.of({
    deviceId: Effect.succeedNone,
  }),
);

/**
 * Provides disabled client-runtime relay capabilities so local, LAN, Tailscale,
 * and SSH connections run without Clerk or T3 Connect cloud dependencies.
 */
export const layerDisabledCapabilities: Layer.Layer<
  | RelayTransportPort
  | ClientCapabilities.CloudSession
  | ClientCapabilities.RelayDeviceIdentity
  | ManagedRelay.ManagedRelayClient
> = Layer.mergeAll(
  layerDisabled,
  layerDisabledCloudSession,
  layerDisabledRelayDeviceIdentity,
  Layer.succeed(
    ManagedRelay.ManagedRelayClient,
    ManagedRelay.disabledManagedRelayClient("http://relay.invalid"),
  ),
);
