import { ProviderDriverKind, ProviderInstanceId } from "@exodus/contracts/protocol/identity";
import { describe, expect, it } from "vite-plus/test";

import {
  coercePiRuntimeModelSelection,
  filterPiRuntimeClientDefinitions,
  filterPiRuntimeProviderEntries,
  filterPiRuntimeProviders,
  isPiRuntimeDriver,
  PI_DRIVER_KIND,
} from "./piRuntime";

describe("piRuntime", () => {
  it("recognizes only the Pi driver as the agent runtime", () => {
    expect(isPiRuntimeDriver(PI_DRIVER_KIND)).toBe(true);
    expect(isPiRuntimeDriver("codex")).toBe(false);
    expect(isPiRuntimeDriver("claudeAgent")).toBe(false);
    expect(isPiRuntimeDriver(null)).toBe(false);
  });

  it("keeps Pi snapshots, entries, and client definitions and drops other runtimes", () => {
    expect(
      filterPiRuntimeProviders([
        { driver: "codex", id: "codex" },
        { driver: "pi", id: "pi" },
        { driver: "claudeAgent", id: "claude" },
      ]).map((provider) => provider.id),
    ).toEqual(["pi"]);
    expect(filterPiRuntimeProviders(null)).toEqual([]);
    expect(
      filterPiRuntimeProviderEntries([
        { driverKind: "codex", id: "codex" },
        { driverKind: "pi", id: "pi" },
      ]).map((entry) => entry.id),
    ).toEqual(["pi"]);
    expect(
      filterPiRuntimeClientDefinitions([
        { driverKind: ProviderDriverKind.make("codex") },
        { driverKind: PI_DRIVER_KIND },
      ]).map((definition) => definition.driverKind),
    ).toEqual([PI_DRIVER_KIND]);
  });

  it("keeps a stored selection only when its instance is Pi", () => {
    const providers = [
      { instanceId: "codex", driver: "codex" },
      { instanceId: "pi", driver: "pi" },
    ];
    const piSelection = { instanceId: ProviderInstanceId.make("pi"), model: "gpt-5.4" };
    expect(coercePiRuntimeModelSelection(providers, piSelection)).toBe(piSelection);
    expect(
      coercePiRuntimeModelSelection(providers, {
        instanceId: ProviderInstanceId.make("codex"),
        model: "gpt-5.4",
      }),
    ).toBeNull();
    expect(coercePiRuntimeModelSelection(providers, null)).toBeNull();
  });
});
