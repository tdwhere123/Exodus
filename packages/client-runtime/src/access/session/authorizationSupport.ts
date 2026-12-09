import { msg } from "gt-i18n";
import { translatableDetail } from "../../host/diagnostics/translatable.ts";
import { connectDeviceVerificationCode } from "@exodus/contracts/access";
import type { ClientConnectionMethod } from "@exodus/contracts/protocol/identity";
import type { ExecutionEnvironmentDescriptor } from "@exodus/contracts/host";
import { type RemoteEnvironmentAuthError } from "./remote.ts";
import {
  mapRemoteDpopEnvironmentError,
  mapRemoteEnvironmentError,
} from "../../host/connection/model/errors.ts";
import {
  ConnectionTransientError,
  type ConnectionAttemptError,
} from "../../host/connection/model/model.ts";
import { fetchRemoteEnvironmentDescriptor } from "../../host/connection/descriptor.ts";
import * as TokenStore from "./tokenStore.ts";
import * as Effect from "effect/Effect";

export const CACHED_ENDPOINT_SOCKET_TIMEOUT_MS = 3_000;
export const DPOP_AUTHORIZATION_TIMEOUT_MS = 30_000;
export const CHECKED_DESCRIPTOR_TTL_NANOS = 5_000_000_000n;
// A loopback or LAN host answers well inside this, so a dead one frees its attempt sooner.
export const NEARBY_DESCRIPTOR_TIMEOUT_MS = 3_000;

/** A token with the descriptor its mint read. A cached token has none. */
export interface IssuedDpopToken {
  readonly token: TokenStore.RemoteDpopAccessToken;
  readonly descriptor?: ExecutionEnvironmentDescriptor;
}

export function mapDpopSocketError(error: RemoteEnvironmentAuthError | ConnectionAttemptError) {
  return error._tag === "ConnectionTransientError" || error._tag === "ConnectionBlockedError"
    ? error
    : mapRemoteDpopEnvironmentError(error);
}

export function approvalPendingError(hostLabel: string, thumbprint: string, traceId: string) {
  const verificationCode = connectDeviceVerificationCode(thumbprint);
  return new ConnectionTransientError({
    reason: "approval-pending",
    ...translatableDetail(
      msg("Approve this device on {host}. It shows code {verificationCode}.", {
        host: hostLabel,
        verificationCode,
      }),
    ),
    verificationCode,
    traceId,
    hop: "server",
    via: "relay",
    failureCause: "approval_pending",
  });
}

export const fetchDescriptor = Effect.fn("clientRuntime.connection.remote.fetchDescriptor")(
  function* (httpBaseUrl: string, connectionMethod: ClientConnectionMethod, timeoutMs?: number) {
    return yield* fetchRemoteEnvironmentDescriptor({
      httpBaseUrl,
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
    }).pipe(Effect.mapError((error) => mapRemoteEnvironmentError(error, connectionMethod)));
  },
);
