import type * as Duration from "effect/Duration";

import type { ConnectionRouteKind } from "../model/routes.ts";
import type { SupervisorSignal } from "./stateHelpers.ts";

const CONNECTION_PROBE_TIMEOUT = "15 seconds";
export const QUICK_CONNECTION_PROBE_TIMEOUT = "3 seconds";
// After a long suspension pooled connections are often dead too, so the host
// check can hang with the socket. A replacement is cheaper than the wait.
const LONG_RESUME_PROBE_TIMEOUT = "1500 millis";

export const isLongResume = (signal: SupervisorSignal) =>
  signal._tag === "Wakeup" && signal.reason === "application-active-long";

export const answersQuickly = (routeKind: ConnectionRouteKind | undefined) =>
  routeKind === "loopback" || routeKind === "lan";

export const probeTimeoutFor = (
  next: SupervisorSignal,
  routeKind: ConnectionRouteKind | undefined,
): Duration.Input | undefined => {
  switch (next._tag) {
    case "RetryRequested":
      return QUICK_CONNECTION_PROBE_TIMEOUT;
    case "NetworkChanged":
      return next.network === "offline" ? QUICK_CONNECTION_PROBE_TIMEOUT : undefined;
    case "Wakeup":
      if (next.reason === "application-active") {
        return CONNECTION_PROBE_TIMEOUT;
      }
      // After a long suspension the data on screen is stale, so a slow
      // answer reconnects as quickly as a missing one, even on a remote
      // route where a reconnect takes longer than the wait it replaces.
      if (next.reason === "application-active-long") {
        return LONG_RESUME_PROBE_TIMEOUT;
      }
      if (next.reason !== "application-active-probe" && next.reason !== "network-changed") {
        return undefined;
      }
      // Only loopback and LAN answer within 3 seconds reliably. A tailnet
      // over DERP, a VPN, or the relay can spike past it on a live socket;
      // a dead one is still caught early by the silent socket check.
      return answersQuickly(routeKind)
        ? QUICK_CONNECTION_PROBE_TIMEOUT
        : CONNECTION_PROBE_TIMEOUT;
    case "ConnectRequested":
    case "DisconnectRequested":
    case "BetterRouteAvailable":
      return undefined;
  }
};

export const isForegroundProbe = (next: SupervisorSignal) =>
  next._tag === "Wakeup" && next.reason === "application-active";
