import { PI_DRIVER_KIND } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { getProviderClient, providerClients } from "./providerClients.ts";

describe("providerClients", () => {
  it("packages only the Pi client", () => {
    expect(providerClients.definitions.map((client) => client.driverKind)).toEqual([
      PI_DRIVER_KIND,
    ]);
    expect(getProviderClient("pi")?.driverKind).toBe(PI_DRIVER_KIND);
    expect(getProviderClient("codex")).toBeUndefined();
    expect(getProviderClient("claudeAgent")).toBeUndefined();
    expect(getProviderClient("acpRegistry")).toBeUndefined();
  });
});
