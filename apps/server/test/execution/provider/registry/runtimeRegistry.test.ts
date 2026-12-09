import { describe, expect, it } from "@effect/vitest";
import { PI_DRIVER_KIND } from "@exodus/contracts/execution";
import {
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
} from "@exodus/contracts/protocol/identity";
import { WS_METHODS } from "@exodus/contracts/protocol/rpc";
import {
  isUnconfiguredDefaultInstanceEnabled,
  resolveProjectProviderInstanceEnabled,
  resolveProviderInstanceEnabled,
} from "@exodus/contracts/host";
import { PiSettings } from "@exodus/provider-pi/settings";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { layerTest, ServerSettingsService } from "../../../../src/host/settings/serverSettings.ts";

import serverPackage from "../../../../package.json" with { type: "json" };
import {
  BUILT_IN_DRIVERS,
  BUILT_IN_USAGE_DRIVERS,
} from "../../../../src/composition/drivers/providerBuiltInDrivers.ts";

const RETIRED_RUNTIME_PACKAGES = [
  "@anthropic-ai/claude-agent-sdk",
  "@cursor/sdk",
  "@muse-code/sdk",
  "@exodus/provider-acp",
  "@exodus/provider-acp-registry",
  "@exodus/provider-cursor",
  "@exodus/provider-fx",
  "@exodus/provider-grok",
  "@exodus/provider-kiro",
  "@exodus/provider-muse",
  "@exodus/provider-opencode",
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

  it("does not let a project override enable a retired runtime", () => {
    const projectId = ProjectId.make("project-a");
    const retiredId = ProviderInstanceId.make("codex");
    expect(
      resolveProjectProviderInstanceEnabled(
        {
          providerInstances: {
            [retiredId]: { driver: ProviderDriverKind.make("codex"), enabled: true },
          },
          projectSettingsOverrides: {
            [projectId]: { providerInstances: { [retiredId]: { enabled: true } } },
          },
        },
        projectId,
        retiredId,
      ),
    ).toBe(false);
  });

  it.effect("rejects settings RPC writes that create or enable a non-Pi driver", () =>
    Effect.gen(function* () {
      const settings = yield* ServerSettingsService;
      const retiredId = ProviderInstanceId.make("codex");
      const created = yield* settings
        .updateProviderInstance({
          operation: "create",
          instanceId: retiredId,
          instance: { driver: ProviderDriverKind.make("codex"), enabled: true },
        })
        .pipe(Effect.flip);
      expect(created.operation).toBe("write-provider-instance");
      expect(created.message).toBe("Only the Pi runtime can be enabled.");

      const patched = yield* settings
        .updateSettings({
          providerInstances: {
            [retiredId]: { driver: ProviderDriverKind.make("codex"), enabled: true },
          },
        })
        .pipe(Effect.flip);
      expect(patched.operation).toBe("write-provider-instance");

      const project = yield* settings
        .updateSettings({
          projectSettingsOverrides: {
            [ProjectId.make("project-a")]: {
              providerInstances: { [retiredId]: { enabled: true } },
            },
          },
        })
        .pipe(Effect.flip);
      expect(project.operation).toBe("write-provider-instance");
    }).pipe(Effect.provide(layerTest())),
  );

  it.effect("allows removing a stale persisted non-Pi instance", () => {
    const retiredId = ProviderInstanceId.make("codex");
    return Effect.gen(function* () {
      const settings = yield* ServerSettingsService;
      const next = yield* settings.updateProviderInstance({
        operation: "remove",
        instanceId: retiredId,
      });
      expect(next.providerInstances[retiredId]).toBeUndefined();
    }).pipe(
      Effect.provide(
        layerTest({
          providerInstances: {
            [retiredId]: { driver: ProviderDriverKind.make("codex"), enabled: true },
          },
        }),
      ),
    );
  });
});
