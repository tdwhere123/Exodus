import type {
  EnvironmentCloudLinkStateResult,
  EnvironmentCloudPreferencesRequest,
  EnvironmentCloudRelayConfigResult,
  EnvironmentConnectReachability,
} from "@exodus/contracts/host";
import type {
  RelayCloudEnvironmentHealthRequest,
  RelayCloudMintCredentialRequest,
  RelayEnvironmentConfigRequest,
  RelayEnvironmentHealthResponse,
  RelayEnvironmentMintResponse,
  RelayLinkProofRequest,
} from "@exodus/contracts/host/relay";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

export const RelayTransportMode = Schema.Literals(["disabled", "idle", "connected", "degraded"]);
export type RelayTransportMode = typeof RelayTransportMode.Type;

export const RelayTransportErrorReason = Schema.Literals([
  "disabled",
  "bad_request",
  "unauthorized",
  "forbidden",
  "conflict",
  "unavailable",
]);
export type RelayTransportErrorReason = typeof RelayTransportErrorReason.Type;

/** Explicit failure boundary for relay transport control and signaling operations. */
export class RelayTransportError extends Schema.TaggedError<RelayTransportError>()(
  "RelayTransportError",
  {
    reason: RelayTransportErrorReason,
    message: Schema.String,
    endpointRuntimeStatus: Schema.optional(Schema.Unknown),
    cause: Schema.optional(Schema.Defect()),
  },
) {}

export interface RelayTransportStatus {
  readonly mode: RelayTransportMode;
  readonly linked: boolean;
  readonly linkRevoked: boolean;
  readonly cloudUserId: string | null;
  readonly relayUrl: string | null;
  readonly relayIssuer: string | null;
  readonly tunnelHostname: string | null;
  readonly managedTunnelActive: boolean;
  readonly publishAgentActivity: boolean;
  readonly holdWebhooksWhileOffline: boolean;
  readonly hostedApprovalAppUrl: string | null;
  readonly reason: string | null;
}

export interface HostedApprovalUrlInput {
  readonly issuer: string;
  readonly search: string;
  readonly environmentId: string;
}

const DISABLED_RELAY_TRANSPORT_MESSAGE =
  "Relay transport is disabled until Exodus Connect is configured.";

const disabledRelayTransportStatus: RelayTransportStatus = {
  mode: "disabled",
  linked: false,
  linkRevoked: false,
  cloudUserId: null,
  relayUrl: null,
  relayIssuer: null,
  tunnelHostname: null,
  managedTunnelActive: false,
  publishAgentActivity: false,
  holdWebhooksWhileOffline: false,
  hostedApprovalAppUrl: null,
  reason: DISABLED_RELAY_TRANSPORT_MESSAGE,
};

const toEnvironmentLinkState = (status: RelayTransportStatus): EnvironmentCloudLinkStateResult => ({
  linked: status.linked,
  cloudUserId: status.cloudUserId,
  relayUrl: status.relayUrl,
  relayIssuer: status.relayIssuer,
  managedTunnelActive: status.managedTunnelActive,
  publishAgentActivity: status.publishAgentActivity,
  holdWebhooksWhileOffline: status.holdWebhooksWhileOffline,
  linkRevoked: status.linkRevoked,
  ...(status.tunnelHostname === null ? {} : { tunnelHostname: status.tunnelHostname }),
});

function disabledRelayReachability(checkedAt: string): EnvironmentConnectReachability {
  return {
    status: "unreachable",
    checkedAt,
    cause: "not_linked",
    reason: DISABLED_RELAY_TRANSPORT_MESSAGE,
    hint: "Pair directly over local network, Tailscale, or SSH instead.",
    fix: "Direct local and peer connections remain available without a relay transport.",
  };
}

/**
 * Narrow server-side port abstracting optional relay transport, tunnel orchestration,
 * and remote signaling away from core environment, auth, and HTTP route layers.
 */
export class RelayTransportPort extends Context.Service<
  RelayTransportPort,
  {
    readonly getStatus: Effect.Effect<RelayTransportStatus>;
    readonly isAgentActivityPublishingActive: Effect.Effect<boolean>;
    readonly getHostedApprovalAppUrl: Effect.Effect<Option.Option<string>>;
    readonly resolveHostedApprovalUrl: (
      input: HostedApprovalUrlInput,
    ) => Effect.Effect<Option.Option<string>>;
    readonly startRelayAgent: Effect.Effect<void, RelayTransportError>;
    readonly stopRelayAgent: Effect.Effect<void>;
    readonly reconcileDesiredLink: Effect.Effect<void>;
    readonly linkProof: (
      payload: RelayLinkProofRequest,
    ) => Effect.Effect<string, RelayTransportError>;
    readonly applyRelayConfig: (
      payload: RelayEnvironmentConfigRequest,
    ) => Effect.Effect<EnvironmentCloudRelayConfigResult, RelayTransportError>;
    readonly linkState: () => Effect.Effect<EnvironmentCloudLinkStateResult, RelayTransportError>;
    readonly checkReachability: Effect.Effect<EnvironmentConnectReachability>;
    readonly unlink: () => Effect.Effect<EnvironmentCloudRelayConfigResult, RelayTransportError>;
    readonly updatePreferences: (
      payload: EnvironmentCloudPreferencesRequest,
    ) => Effect.Effect<EnvironmentCloudLinkStateResult, RelayTransportError>;
    readonly updateLiveActivityPreference: (
      liveActivitiesEnabled: boolean,
    ) => Effect.Effect<{ readonly ok: boolean }, RelayTransportError>;
    readonly answerHealthRequest: (
      payload: RelayCloudEnvironmentHealthRequest,
    ) => Effect.Effect<RelayEnvironmentHealthResponse, RelayTransportError>;
    readonly mintCredential: (
      payload: RelayCloudMintCredentialRequest,
    ) => Effect.Effect<RelayEnvironmentMintResponse, RelayTransportError>;
  }
>()("@exodus/server/host/connection/relay/RelayTransportPort") {}

const failDisabled = () =>
  new RelayTransportError({
    reason: "disabled",
    message: DISABLED_RELAY_TRANSPORT_MESSAGE,
  });

const disabledMethod = <A, E>(spanName: string, effect: Effect.Effect<A, E>) =>
  effect.pipe(Effect.withSpan(spanName));

export function makeDisabledRelayTransport(): RelayTransportPort["Service"] {
  const resolveHostedApprovalUrl = (_input: HostedApprovalUrlInput) =>
    disabledMethod<Option.Option<string>, never>(
      "RelayTransportPort.resolveHostedApprovalUrl",
      Effect.succeedNone,
    );
  const linkProof = (_payload: RelayLinkProofRequest) =>
    disabledMethod("RelayTransportPort.linkProof", Effect.fail(failDisabled()));
  const applyRelayConfig = (_payload: RelayEnvironmentConfigRequest) =>
    disabledMethod("RelayTransportPort.applyRelayConfig", Effect.fail(failDisabled()));
  const linkState = () =>
    disabledMethod(
      "RelayTransportPort.linkState",
      Effect.succeed(toEnvironmentLinkState(disabledRelayTransportStatus)),
    );
  const unlink = () =>
    disabledMethod(
      "RelayTransportPort.unlink",
      Effect.succeed({ ok: true, endpointRuntimeStatus: null }),
    );
  const updatePreferences = (_payload: EnvironmentCloudPreferencesRequest) =>
    disabledMethod("RelayTransportPort.updatePreferences", Effect.fail(failDisabled()));
  const updateLiveActivityPreference = (_liveActivitiesEnabled: boolean) =>
    disabledMethod(
      "RelayTransportPort.updateLiveActivityPreference",
      Effect.succeed({ ok: false }),
    );
  const answerHealthRequest = (_payload: RelayCloudEnvironmentHealthRequest) =>
    disabledMethod("RelayTransportPort.answerHealthRequest", Effect.fail(failDisabled()));
  const mintCredential = (_payload: RelayCloudMintCredentialRequest) =>
    disabledMethod("RelayTransportPort.mintCredential", Effect.fail(failDisabled()));

  return RelayTransportPort.of({
    getStatus: Effect.succeed(disabledRelayTransportStatus),
    isAgentActivityPublishingActive: Effect.succeed(false),
    getHostedApprovalAppUrl: Effect.succeedNone,
    resolveHostedApprovalUrl,
    startRelayAgent: Effect.void,
    stopRelayAgent: Effect.void,
    reconcileDesiredLink: Effect.void,
    linkProof,
    applyRelayConfig,
    linkState,
    checkReachability: Effect.map(DateTime.now, (now) =>
      disabledRelayReachability(DateTime.formatIso(now)),
    ),
    unlink,
    updatePreferences,
    updateLiveActivityPreference,
    answerHealthRequest,
    mintCredential,
  });
}

export const layerDisabled: Layer.Layer<RelayTransportPort> = Layer.succeed(
  RelayTransportPort,
  makeDisabledRelayTransport(),
);
