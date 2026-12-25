import { msg } from "gt-i18n";
import { translatableDetail } from "../../diagnostics/translatable.ts";
import {
  CLIENT_CAPABILITIES_QUERY_PARAM,
  ORCHESTRATION_PROTOCOL_QUERY_PARAM,
  ORCHESTRATION_PROTOCOL_VERSION,
  ORCHESTRATION_SCHEMA_FINGERPRINT,
  SCHEMA_FINGERPRINT_QUERY_PARAM,
  SERVER_SELF_UPDATE_CHANNEL_QUERY_PARAM,
  SERVER_SELF_UPDATE_CHANNEL_VERSION,
  SETTINGS_SECRET_REFERENCES_CAPABILITY,
  type ExecutionEnvironmentDescriptor,
} from "@exodus/contracts/host";

import { ConnectionBlockedError } from "./model.ts";

export type OrchestrationProtocolCompatibility =
  | { readonly status: "compatible" }
  | { readonly status: "client-outdated" }
  | {
      readonly status: "host-outdated";
      readonly reason: "protocol-version" | "schema-fingerprint-missing";
      readonly canAutoUpdate: boolean;
    }
  | {
      readonly status: "direction-unknown";
      readonly serverFingerprint: string;
      readonly clientFingerprint: string;
    };

export function hasCompatibleServerSelfUpdateChannel(
  descriptor: ExecutionEnvironmentDescriptor,
): boolean {
  return descriptor.capabilities.serverSelfUpdateChannel === SERVER_SELF_UPDATE_CHANNEL_VERSION;
}

function canSelfUpdate(descriptor: ExecutionEnvironmentDescriptor): boolean {
  const { serverSelfUpdate, desktopAppUpdate } = descriptor.capabilities;
  return (
    serverSelfUpdate !== undefined &&
    (serverSelfUpdate !== "desktop-managed" || desktopAppUpdate === true)
  );
}

function canAutoUpdateHost(descriptor: ExecutionEnvironmentDescriptor): boolean {
  return canSelfUpdate(descriptor) && hasCompatibleServerSelfUpdateChannel(descriptor);
}

export function classifyOrchestrationProtocolCompatibility(
  descriptor: ExecutionEnvironmentDescriptor,
): OrchestrationProtocolCompatibility {
  // Servers shipped before negotiation use the original wire protocol.
  const serverProtocolVersion = descriptor.orchestrationProtocolVersion ?? 1;
  if (serverProtocolVersion === ORCHESTRATION_PROTOCOL_VERSION) {
    const serverFingerprint = descriptor.schemaFingerprint;
    if (serverFingerprint === ORCHESTRATION_SCHEMA_FINGERPRINT) {
      return { status: "compatible" };
    }
    if (serverFingerprint === undefined) {
      return {
        status: "host-outdated",
        reason: "schema-fingerprint-missing",
        canAutoUpdate: canAutoUpdateHost(descriptor),
      };
    }
    return {
      status: "direction-unknown",
      serverFingerprint,
      clientFingerprint: ORCHESTRATION_SCHEMA_FINGERPRINT,
    };
  }
  if (serverProtocolVersion > ORCHESTRATION_PROTOCOL_VERSION) {
    return { status: "client-outdated" };
  }
  return {
    status: "host-outdated",
    reason: "protocol-version",
    canAutoUpdate: canAutoUpdateHost(descriptor),
  };
}

export function orchestrationProtocolCompatibilityError(
  descriptor: ExecutionEnvironmentDescriptor,
): ConnectionBlockedError | null {
  const compatibility = classifyOrchestrationProtocolCompatibility(descriptor);
  switch (compatibility.status) {
    case "compatible":
      return null;
    case "client-outdated":
      return new ConnectionBlockedError({
        reason: "unsupported",
        ...translatableDetail(
          msg(
            "This client is not supported by this server. Update your app or use a compatible release to connect to {host}.",
            { host: descriptor.label },
          ),
        ),
      });
    case "direction-unknown":
      return new ConnectionBlockedError({
        reason: "unsupported",
        ...translatableDetail(
          msg(
            "This client and {host} use incompatible RPC and stream schemas ({serverFingerprint} vs {clientFingerprint}) and the newer side cannot be determined. Update your app or {host} manually so both match.",
            {
              host: descriptor.label,
              serverFingerprint: compatibility.serverFingerprint,
              clientFingerprint: compatibility.clientFingerprint,
            },
          ),
        ),
      });
    case "host-outdated":
      if (compatibility.canAutoUpdate) {
        return new ConnectionBlockedError({
          reason: "unsupported",
          ...translatableDetail(
            compatibility.reason === "schema-fingerprint-missing"
              ? msg(
                  "This server did not report a schema fingerprint. Update T3 Code on {host} to connect.",
                  { host: descriptor.label },
                )
              : msg("This client requires a newer server. Update T3 Code on {host} to connect.", {
                  host: descriptor.label,
                }),
          ),
          serverUpdateRequired: true,
        });
      }
      return new ConnectionBlockedError({
        reason: "unsupported",
        ...translatableDetail(
          compatibility.reason === "schema-fingerprint-missing"
            ? msg(
                "This server did not report a schema fingerprint. Update T3 Code on {host} manually to connect.",
                { host: descriptor.label },
              )
            : msg(
                "This client requires a newer server. Update T3 Code on {host} manually to connect.",
                { host: descriptor.label },
              ),
        ),
      });
  }
}

export function appendOrchestrationProtocol(socketUrl: string): string {
  const url = new URL(socketUrl);
  url.searchParams.set(ORCHESTRATION_PROTOCOL_QUERY_PARAM, String(ORCHESTRATION_PROTOCOL_VERSION));
  url.searchParams.set(SCHEMA_FINGERPRINT_QUERY_PARAM, ORCHESTRATION_SCHEMA_FINGERPRINT);
  url.searchParams.set(CLIENT_CAPABILITIES_QUERY_PARAM, SETTINGS_SECRET_REFERENCES_CAPABILITY);
  return url.toString();
}

export function appendServerSelfUpdateChannel(socketUrl: string): string {
  const url = new URL(socketUrl);
  url.searchParams.delete(ORCHESTRATION_PROTOCOL_QUERY_PARAM);
  url.searchParams.delete(SCHEMA_FINGERPRINT_QUERY_PARAM);
  url.searchParams.delete(CLIENT_CAPABILITIES_QUERY_PARAM);
  url.searchParams.set(
    SERVER_SELF_UPDATE_CHANNEL_QUERY_PARAM,
    String(SERVER_SELF_UPDATE_CHANNEL_VERSION),
  );
  return url.toString();
}
