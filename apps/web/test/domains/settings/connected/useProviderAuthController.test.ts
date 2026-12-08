import {
  PI_DRIVER_KIND,
  ProviderSetupError,
  type ProviderAuthState,
} from "@exodus/contracts/execution";
import type { ServerProvider } from "@exodus/contracts/host";
import { ProviderDriverKind, ProviderInstanceId } from "@exodus/contracts/protocol/identity";
import { describe, expect, it } from "vite-plus/test";

import {
  projectProviderAuthFlow,
  resolvePrimaryPiProvider,
  safeProviderAuthError,
} from "~/domains/settings/connected/controllers/useProviderAuthController";

const piInstanceId = ProviderInstanceId.make("pi");
const safeFallback = "Could not save provider credentials.";

function providerSetupFailure(detail: string): ProviderSetupError {
  return new ProviderSetupError({ instanceId: piInstanceId, operation: "respond", detail });
}

function provider(instanceId: string, driver: ServerProvider["driver"]): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(instanceId),
    driver,
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-12-03T00:00:00Z",
    models: [],
    slashCommands: [],
    skills: [],
  };
}

describe("provider auth controller projections", () => {
  it("selects the first Pi runtime by driver or instance ID and handles an empty catalog", () => {
    const legacy = provider("legacy", ProviderDriverKind.make("legacy"));
    const namedPi = provider("work-pi", PI_DRIVER_KIND);
    const defaultPi = provider("pi", legacy.driver);

    expect(resolvePrimaryPiProvider([legacy, namedPi, defaultPi])).toBe(namedPi);
    expect(resolvePrimaryPiProvider([legacy, defaultPi])).toBe(defaultPi);
    expect(resolvePrimaryPiProvider([legacy])).toBe(legacy);
    expect(resolvePrimaryPiProvider([])).toBeNull();
  });

  it("only associates an upstream row with its exact live flow in the same environment", () => {
    const owner = {
      scope: "host-pi",
      providerId: "openai",
      methodId: "oauth:openai-codex",
      flowId: "current",
    };
    const state: ProviderAuthState = {
      instanceId: piInstanceId,
      phase: "waiting",
      flowId: "current",
      authorizationUrl: null,
      expiresAt: null,
      message: null,
      interaction: {
        type: "browser",
        id: "prompt",
        url: "https://example.test/login",
        requiresConsent: false,
      },
    };

    expect(projectProviderAuthFlow("host-pi", owner, state)).toMatchObject({
      providerId: "openai",
      methodId: "oauth:openai-codex",
      flowId: "current",
      authorizationUrl: "https://example.test/login",
    });
    expect(projectProviderAuthFlow("another-host-pi", owner, state)).toBeNull();
    expect(projectProviderAuthFlow("host-pi", owner, { ...state, flowId: "previous" })).toBeNull();
    expect(projectProviderAuthFlow("host-pi", { ...owner, flowId: null }, state)).toBeNull();
    expect(
      projectProviderAuthFlow("host-pi", owner, { ...state, phase: "succeeded", flowId: null }),
    ).toBeNull();
  });

  it("keeps safe typed validation detail and suppresses credential-bearing errors", () => {
    expect(safeProviderAuthError(providerSetupFailure("Model ID is required."), safeFallback)).toBe(
      "Model ID is required.",
    );
    expect(safeProviderAuthError(new Error("arbitrary upstream detail"), safeFallback)).toBe(
      safeFallback,
    );
    const submittedValue = "unit-fixture-secret";
    expect(
      safeProviderAuthError(
        providerSetupFailure(`Rejected credential ${submittedValue}`),
        safeFallback,
        [submittedValue],
      ),
    ).toBe(safeFallback);
    expect(
      safeProviderAuthError(
        providerSetupFailure("Response from https://example.test/callback?code=fixture"),
        safeFallback,
      ),
    ).toBe(safeFallback);
  });
});
