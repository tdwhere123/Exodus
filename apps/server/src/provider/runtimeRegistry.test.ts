import { describe, expect, it } from "@effect/vitest";
import {
  PI_DRIVER_KIND,
  ProviderDriverKind,
  ProviderInstanceId,
  WS_METHODS,
  isUnconfiguredDefaultInstanceEnabled,
  resolveProviderInstanceEnabled,
} from "@t3tools/contracts";
import { PiSettings } from "@t3tools/provider-pi/settings";
import * as Schema from "effect/Schema";

import serverPackage from "../../package.json" with { type: "json" };
import { BUILT_IN_DRIVERS, BUILT_IN_USAGE_DRIVERS } from "./builtInDrivers.ts";

const RETIRED_RUNTIME_PACKAGES = [
  "@anthropic-ai/claude-agent-sdk",
  "@cursor/sdk",
  "@muse-code/sdk",
  "@t3tools/provider-acp",
  "@t3tools/provider-acp-registry",
  "@t3tools/provider-cursor",
  "@t3tools/provider-fx",
  "@t3tools/provider-grok",
  "@t3tools/provider-kiro",
  "@t3tools/provider-muse",
  "@t3tools/provider-opencode",
] as const;

const RETIRED_RUNTIME_DRIVERS = [
  "codex",
  "claudeAgent",
  "cursor",
  "grok",
  "fx",
  "opencode",
  "antigravity",
  "kiro",
  "muse",
  "acpRegistry",
] as const;

const decodePiSettings = Schema.decodeUnknownSync(PiSettings);

describe("Pi-only runtime registry", () => {
  it("registers only the Pi driver for snapshots, usage, and client packaging", () => {
    expect(BUILT_IN_DRIVERS.map((driver) => driver.driverKind)).toEqual([PI_DRIVER_KIND]);
    expect(BUILT_IN_USAGE_DRIVERS.map((driver) => driver.driverKind)).toEqual([PI_DRIVER_KIND]);
    expect(BUILT_IN_DRIVERS[0]?.metadata.supportsMultipleInstances).not.toBe(false);
  });

  it("cannot enable a retired runtime", () => {
    for (const driver of RETIRED_RUNTIME_DRIVERS) {
      expect(
        resolveProviderInstanceEnabled({
          driver: ProviderDriverKind.make(driver),
          enabled: true,
          config: { enabled: true },
        }),
      ).toBe(false);
    }
  });

  it("enables Pi by default, including unconfigured default instances", () => {
    expect(decodePiSettings({}).enabled).toBe(true);
    expect(resolveProviderInstanceEnabled({ driver: PI_DRIVER_KIND, config: {} })).toBe(true);
    expect(isUnconfiguredDefaultInstanceEnabled(ProviderInstanceId.make("pi"))).toBe(true);
    expect(
      resolveProviderInstanceEnabled({
        driver: PI_DRIVER_KIND,
        enabled: false,
        config: {},
      }),
    ).toBe(false);
  });

  it("keeps Pi-internal model providers as settings, not as extra runtimes", () => {
    const settings = decodePiSettings({
      customModels: ["openai/gpt-5.4", { slug: "anthropic/claude-opus", name: "Opus" }],
    });
    expect(settings.customModels).toEqual([
      "openai/gpt-5.4",
      { slug: "anthropic/claude-opus", name: "Opus" },
    ]);
    expect(BUILT_IN_DRIVERS).toHaveLength(1);
  });

  it("omits retired runtime packages, installer scripts, and RPC methods", () => {
    const installed = {
      ...serverPackage.dependencies,
      ...serverPackage.devDependencies,
    } as Record<string, string | undefined>;
    for (const name of RETIRED_RUNTIME_PACKAGES) {
      expect(installed[name]).toBeUndefined();
    }
    expect(serverPackage.scripts["record:pi-replay"]).toBe(
      "node scripts/record-pi-rpc-replay-fixture.ts",
    );
    for (const script of Object.keys(serverPackage.scripts)) {
      expect(script === "record:pi-replay" || !script.startsWith("record:")).toBe(true);
    }
    const methods = Object.values(WS_METHODS);
    expect(methods.some((method) => method.includes("acp.registry"))).toBe(false);
    expect(methods.some((method) => method.includes("chatgpt"))).toBe(false);
  });
});
