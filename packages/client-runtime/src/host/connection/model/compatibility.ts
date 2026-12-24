import { msg } from "gt-i18n";
import { translatableDetail } from "../../diagnostics/translatable.ts";
import {
  CLIENT_CAPABILITIES_QUERY_PARAM,
  ORCHESTRATION_PROTOCOL_QUERY_PARAM,
  ORCHESTRATION_PROTOCOL_VERSION,
  ORCHESTRATION_SCHEMA_FINGERPRINT,
  SCHEMA_FINGERPRINT_QUERY_PARAM,
  SETTINGS_SECRET_REFERENCES_CAPABILITY,
  type ExecutionEnvironmentDescriptor,
} from "@exodus/contracts/host";

import { ConnectionBlockedError } from "./model.ts";

export function orchestrationProtocolCompatibilityError(
  descriptor: ExecutionEnvironmentDescriptor,
): ConnectionBlockedError | null {
  // Servers shipped before negotiation use the original wire protocol.
  const serverProtocolVersion = descriptor.orchestrationProtocolVersion ?? 1;
  if (serverProtocolVersion === ORCHESTRATION_PROTOCOL_VERSION) {
    const serverFingerprint = descriptor.schemaFingerprint;
    if (serverFingerprint === ORCHESTRATION_SCHEMA_FINGERPRINT) {
      return null;
    }
    return new ConnectionBlockedError({
      reason: "unsupported",
      ...translatableDetail(
        serverFingerprint === undefined
          ? msg(
              "This server did not report a schema fingerprint. Update T3 Code on {host} to connect.",
              { host: descriptor.label },
            )
          : msg(
              "This client and {host} use incompatible contract schemas ({serverFingerprint} vs {clientFingerprint}). Update your app or server so both match.",
              {
                host: descriptor.label,
                serverFingerprint,
                clientFingerprint: ORCHESTRATION_SCHEMA_FINGERPRINT,
              },
            ),
      ),
      ...(canSelfUpdate(descriptor) ? { serverUpdateRequired: true } : {}),
    });
  }
  return serverProtocolVersion > ORCHESTRATION_PROTOCOL_VERSION
    ? new ConnectionBlockedError({
        reason: "unsupported",
        ...translatableDetail(
          msg(
            "This client is not supported by this server. Update your app or use a compatible release to connect to {host}.",
            { host: descriptor.label },
          ),
        ),
      })
    : new ConnectionBlockedError({
        reason: "unsupported",
        ...translatableDetail(
          msg("This client requires a newer server. Update T3 Code on {host} to connect.", {
            host: descriptor.label,
          }),
        ),
        ...(canSelfUpdate(descriptor) ? { serverUpdateRequired: true } : {}),
      });
}

function canSelfUpdate(descriptor: ExecutionEnvironmentDescriptor): boolean {
  const { serverSelfUpdate, desktopAppUpdate } = descriptor.capabilities;
  return (
    serverSelfUpdate !== undefined &&
    (serverSelfUpdate !== "desktop-managed" || desktopAppUpdate === true)
  );
}

export function appendOrchestrationProtocol(socketUrl: string): string {
  const url = new URL(socketUrl);
  url.searchParams.set(ORCHESTRATION_PROTOCOL_QUERY_PARAM, String(ORCHESTRATION_PROTOCOL_VERSION));
  url.searchParams.set(SCHEMA_FINGERPRINT_QUERY_PARAM, ORCHESTRATION_SCHEMA_FINGERPRINT);
  url.searchParams.set(CLIENT_CAPABILITIES_QUERY_PARAM, SETTINGS_SECRET_REFERENCES_CAPABILITY);
  return url.toString();
}
