import { ProviderDriverKind, ProviderInstanceId } from "@exodus/contracts/protocol/identity";
import type { ServerProvider } from "@exodus/contracts/host";
import { DEFAULT_UNIFIED_SETTINGS, type UnifiedSettings } from "@exodus/contracts/host/settings";
import { createModelSelection } from "@exodus/shared/model";
import { describe, expect, it } from "vite-plus/test";

import { providerInstanceEntriesFor } from "../../providerInstances";
import { resolveDefaultModelSettingsPresentation } from "./ProjectDefaultsSettings.logic";

const piId = ProviderInstanceId.make("pi");
const high = [{ id: "effort", value: "high" }];
const savedPi = createModelSelection(piId, "claude-opus-4-8", high);
function provider(input: {
  instanceId: string;
  driver: string;
  enabled?: boolean;
  availability?: ServerProvider["availability"];
  models: ReadonlyArray<string>;
}): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(input.instanceId),
    driver: ProviderDriverKind.make(input.driver),
    enabled: input.enabled ?? true,
    installed: true,
    version: null,
    status: "ready",
    ...(input.availability ? { availability: input.availability } : {}),
    auth: { status: "authenticated" },
    checkedAt: "2026-01-01T00:00:00.000Z",
    models: input.models.map((slug, index) => ({
      slug,
      name: slug,
      isCustom: false,
      ...(index === 0 ? { isDefault: true } : {}),
      capabilities: {},
    })),
    slashCommands: [],
    skills: [],
  };
}

const piAndOther = [
  provider({ instanceId: "pi_work", driver: "pi", models: ["gpt-5.6"] }),
  provider({ instanceId: "pi", driver: "pi", models: ["claude-opus-4-8"] }),
];

function present(
  providers: ReadonlyArray<ServerProvider>,
  overrides: Partial<UnifiedSettings> = {},
) {
  const settings = {
    ...DEFAULT_UNIFIED_SETTINGS,
    defaultModelSelection: savedPi,
    ...overrides,
  };
  return resolveDefaultModelSettingsPresentation({
    entries: providerInstanceEntriesFor(providers, settings, null),
    providers,
    settings,
    projectId: null,
  });
}

const piOff: Partial<UnifiedSettings> = {
  providerInstances: {
    [piId]: { driver: ProviderDriverKind.make("pi"), enabled: false },
  },
};

describe("resolveDefaultModelSettingsPresentation", () => {
  it("keeps the saved model and explains why when its provider cannot run", () => {
    const withoutPi = piAndOther.filter((entry) => entry.instanceId !== piId);
    const piUnavailable = piAndOther.map((entry) =>
      entry.instanceId === piId ? { ...entry, availability: "unavailable" as const } : entry,
    );
    // Settings turn Pi off before the server snapshot reflects it.
    expect(present(piAndOther, piOff)).toEqual({
      selection: savedPi,
      providerNote: "Pi is turned off.",
    });
    expect(present(piUnavailable)).toEqual({
      selection: savedPi,
      providerNote: "Pi is unavailable.",
    });
    expect(present(withoutPi)).toEqual({
      selection: savedPi,
      providerNote: "This provider is not available on this environment.",
    });
  });

  it("leaves effort editable when the saved provider can run", () => {
    expect(present(piAndOther)).toEqual({ selection: savedPi, providerNote: null });
  });

  it("still follows a hidden model on the same provider", () => {
    const row = present(
      [
        provider({
          instanceId: "pi",
          driver: "pi",
          models: ["claude-sonnet-5", "claude-opus-4-8"],
        }),
      ],
      {
        providerModelPreferences: {
          [piId]: { hiddenModels: ["claude-opus-4-8"], modelOrder: [] },
        },
      },
    );
    expect(row.providerNote).toBeNull();
    expect(row.selection).toMatchObject({ instanceId: piId, model: "claude-sonnet-5" });
  });
});
