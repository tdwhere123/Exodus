import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  configuredHostedAppUrl,
  hasHostedPairingRequest,
  readHostedPairingRequest,
} from "~/host/hostedPairing";

describe("hostedPairing", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("reads hosted pairing host and query token parameters", () => {
    const url = new URL("https://app.t3.codes/pair?host=100.64.1.2:3773&token=ABCD1234");

    expect(readHostedPairingRequest(url)).toEqual({
      host: "100.64.1.2:3773",
      token: "ABCD1234",
      label: "",
    });
    expect(hasHostedPairingRequest(url)).toBe(true);
  });

  it("does not fall back to the T3 hosted app when VITE_HOSTED_APP_URL is unset", () => {
    vi.stubEnv("VITE_HOSTED_APP_URL", "");
    expect(configuredHostedAppUrl()).toBe("");
  });

  it("uses the shared credential parser, preferring fragment tokens and preserving the host label", () => {
    const url = new URL(
      "https://example.invalid/pair?host=backend.example.invalid&label=Workstation&token=old#token=pairing-token",
    );
    expect(readHostedPairingRequest(url)).toEqual({
      host: "backend.example.invalid",
      token: "pairing-token",
      label: "Workstation",
    });
    expect(
      readHostedPairingRequest(
        new URL("https://example.invalid/pair?host=backend.example.invalid"),
      ),
    ).toBeNull();
  });
});
