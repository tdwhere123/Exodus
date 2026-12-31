import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "../../protocol/identity/baseSchemas.ts";

export const AdvertisedEndpointProviderKind = Schema.Literals([
  "core",
  "private-network",
  "tunnel",
  "manual",
]);
export type AdvertisedEndpointProviderKind = typeof AdvertisedEndpointProviderKind.Type;

export const AdvertisedEndpointReachability = Schema.Literals([
  "loopback",
  "lan",
  "private-network",
  "public",
]);
export type AdvertisedEndpointReachability = typeof AdvertisedEndpointReachability.Type;

export const AdvertisedEndpointHostedHttpsCompatibility = Schema.Literals([
  "compatible",
  "mixed-content-blocked",
  "requires-configuration",
  "unknown",
]);
export type AdvertisedEndpointHostedHttpsCompatibility =
  typeof AdvertisedEndpointHostedHttpsCompatibility.Type;

export const AdvertisedEndpointStatus = Schema.Literals(["available", "unavailable", "unknown"]);
export type AdvertisedEndpointStatus = typeof AdvertisedEndpointStatus.Type;

export const AdvertisedEndpointSource = Schema.Literals([
  "desktop-core",
  "desktop-addon",
  "server",
  "user",
]);
export type AdvertisedEndpointSource = typeof AdvertisedEndpointSource.Type;

export const AdvertisedEndpointProvider = Schema.Struct({
  id: TrimmedNonEmptyString,
  label: TrimmedNonEmptyString,
  kind: AdvertisedEndpointProviderKind,
  isAddon: Schema.Boolean,
});
export type AdvertisedEndpointProvider = typeof AdvertisedEndpointProvider.Type;

export const AdvertisedEndpointCompatibility = Schema.Struct({
  hostedHttpsApp: AdvertisedEndpointHostedHttpsCompatibility,
  desktopApp: Schema.Literals(["compatible", "unknown"]),
});
export type AdvertisedEndpointCompatibility = typeof AdvertisedEndpointCompatibility.Type;

export const AdvertisedEndpoint = Schema.Struct({
  id: TrimmedNonEmptyString,
  label: TrimmedNonEmptyString,
  provider: AdvertisedEndpointProvider,
  httpBaseUrl: TrimmedNonEmptyString,
  wsBaseUrl: TrimmedNonEmptyString,
  reachability: AdvertisedEndpointReachability,
  compatibility: AdvertisedEndpointCompatibility,
  source: AdvertisedEndpointSource,
  status: AdvertisedEndpointStatus,
  isDefault: Schema.optional(Schema.Boolean),
  description: Schema.optional(TrimmedNonEmptyString),
});
export type AdvertisedEndpoint = typeof AdvertisedEndpoint.Type;

export const RemoteAccessMode = Schema.Literals(["disabled", "quick", "named"]);
export type RemoteAccessMode = typeof RemoteAccessMode.Type;

export const RemoteAccessStatusState = Schema.Literals([
  "disabled",
  "starting",
  "connected",
  "error",
]);
export type RemoteAccessStatusState = typeof RemoteAccessStatusState.Type;

export const RemoteAccessProtocol = Schema.Literals(["quic", "http2"]);
export type RemoteAccessProtocol = typeof RemoteAccessProtocol.Type;

export const RemoteAccessStatus = Schema.Struct({
  mode: RemoteAccessMode,
  state: RemoteAccessStatusState,
  cloudflaredInstalled: Schema.Boolean,
  /** Verified public HTTPS URL; non-null only after real HTTPS health probe passes. */
  publicUrl: Schema.NullOr(TrimmedNonEmptyString),
  /** Configured custom HTTPS hostname for Named Tunnel mode (never includes token). */
  namedHostname: Schema.NullOr(TrimmedNonEmptyString),
  /** True when an encrypted Named Tunnel token is stored in ServerSecretStore. */
  hasNamedToken: Schema.Boolean,
  protocol: Schema.NullOr(RemoteAccessProtocol),
  lastCheckedAt: Schema.NullOr(TrimmedNonEmptyString),
  error: Schema.NullOr(TrimmedNonEmptyString),
  installHint: Schema.NullOr(TrimmedNonEmptyString),
});
export type RemoteAccessStatus = typeof RemoteAccessStatus.Type;

export const UpdateRemoteAccessInput = Schema.Struct({
  mode: RemoteAccessMode,
  namedHostname: Schema.optionalKey(Schema.String),
  /** Write-only Cloudflare Tunnel Token; encrypted in ServerSecretStore and never returned. */
  namedToken: Schema.optionalKey(Schema.String),
});
export type UpdateRemoteAccessInput = typeof UpdateRemoteAccessInput.Type;

export class RemoteAccessError extends Schema.TaggedError<RemoteAccessError>()(
  "RemoteAccessError",
  {
    message: Schema.String,
  },
) {}
