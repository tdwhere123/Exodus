import {
  RelayAuthInvalidError,
  RelayEnvironmentConnectNotAuthorizedError,
  RelayEnvironmentLinkLimitExceededError,
} from "@exodus/contracts/host/relay";
import { describe, expect, it } from "@effect/vitest";

import {
  DPOP_CLOCK_HINT,
  DPOP_RETRY_HINT,
  DPOP_UNKNOWN_HINT,
  relayProtectedErrorMessage,
  relayOfflineReasonMessage,
} from "../../../../src/host/connection/relay/errorPresentation.ts";

describe("relayProtectedErrorMessage", () => {
  it("presents clock skew as one possible cause when the relay omits the reason", () => {
    const error = new RelayAuthInvalidError({
      code: "auth_invalid",
      reason: "invalid_dpop",
      traceId: "trace-1",
    });

    expect(relayProtectedErrorMessage(error)).toBe(
      `Relay rejected the DPoP proof. ${DPOP_UNKNOWN_HINT}`,
    );
  });

  it("keeps the clock hint for a relay that confirms a time-window failure", () => {
    const error = new RelayAuthInvalidError({
      code: "auth_invalid",
      reason: "invalid_dpop",
      dpopFailureReason: "time_window",
      traceId: "trace-1",
    });

    expect(relayProtectedErrorMessage(error)).toContain(DPOP_CLOCK_HINT);
  });

  it("does not blame the clock when the relay identifies another proof failure", () => {
    const error = new RelayAuthInvalidError({
      code: "auth_invalid",
      reason: "invalid_dpop",
      dpopFailureReason: "key_mismatch",
      traceId: "trace-1",
    });

    expect(relayProtectedErrorMessage(error)).toBe(
      `Relay rejected the DPoP proof. ${DPOP_RETRY_HINT}`,
    );
  });
});

describe("relay connection diagnosis copy", () => {
  it("reports the real tunnel limit without promising an unsupported subscription", () => {
    const error = new RelayEnvironmentLinkLimitExceededError({
      code: "environment_link_limit_exceeded",
      maxTunnels: 3,
      traceId: "trace-limit",
    });
    expect(relayProtectedErrorMessage(error)).toBe(
      "Relay refused the link: this account already has its maximum of 3 managed tunnels. Unlink an environment to free one up.",
    );
  });

  it("keeps missing link, tunnel pending, and activity-only connection reasons distinguishable", () => {
    const message = (
      reason:
        | "environment_link_not_found"
        | "managed_endpoint_allocation_not_ready"
        | "endpoint_provider_not_managed",
    ) =>
      relayProtectedErrorMessage(
        new RelayEnvironmentConnectNotAuthorizedError({
          code: "environment_connect_not_authorized",
          reason,
          traceId: "trace-link",
        }),
      );
    expect(message("environment_link_not_found")).toContain("no active link");
    expect(message("managed_endpoint_allocation_not_ready")).toContain(
      "relay tunnel is still being set up",
    );
    expect(message("endpoint_provider_not_managed")).toContain("cannot accept connections");
  });

  it("explains a released tunnel with the current product and no invented upgrade requirement", () => {
    expect(relayOfflineReasonMessage({ offlineReason: "tunnel_released" })).toBe(
      "Offline for a while, so its relay tunnel was removed. Start Exodus on that computer and reconnect.",
    );
    expect(relayOfflineReasonMessage({})).toBeNull();
  });
});
