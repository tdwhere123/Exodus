import { ProviderDriverKind } from "@exodus/contracts/protocol/identity";
import { describe, expect, it } from "vite-plus/test";

import {
  formatProviderUpdateRequiredNotice,
  providerUpdateChannelLags,
} from "../../../src/execution/provider/providerUpdateRequiredModels.ts";

describe("formatProviderUpdateRequiredNotice", () => {
  it("does not ask for an update the install's own channel cannot deliver", () => {
    const laggingPi = {
      driver: ProviderDriverKind.make("pi"),
      updateRequiredModels: [{ slug: "deliberate", name: "Deliberate", minVersion: "1.6.1" }],
      versionAdvisory: {
        status: "current" as const,
        currentVersion: "1.6.0",
        latestVersion: "1.6.0",
        updateCommand: "pi update --self",
        canUpdate: true,
        checkedAt: null,
        message: null,
      },
    };

    const notice = formatProviderUpdateRequiredNotice(laggingPi);

    expect(notice).toBe(
      "Using Deliberate requires Pi v1.6.1 or newer, but the newest this install can update to is v1.6.0. Install Pi another way or wait for a newer release.",
    );
    expect(providerUpdateChannelLags(laggingPi)).toBe(true);
    expect(
      formatProviderUpdateRequiredNotice({
        ...laggingPi,
        versionAdvisory: { ...laggingPi.versionAdvisory, latestVersion: "1.6.2" },
      }),
    ).toBe("Update Pi to v1.6.1 or newer to use Deliberate.");
    expect(
      providerUpdateChannelLags({
        ...laggingPi,
        versionAdvisory: { ...laggingPi.versionAdvisory, latestVersion: "1.6.2" },
      }),
    ).toBe(false);
  });
});
