import { describe, expect, it } from "@effect/vitest";
import type { ModelCapabilities } from "@exodus/contracts/execution";
import { createModelCapabilities } from "@exodus/shared/model";
import { foreignSubprocessEnvironment } from "@exodus/shared/testing/subprocessEnvironment";

import {
  resolveProviderProbeTimeoutMs,
  parseCliVersionResult,
  parseGenericCliVersion,
  providerProbeEnvironment,
  providerModelsFromSettings,
} from "../../../src/server/catalog/snapshotProbe.ts";

it("passes only ordinary environment variables to a background probe", () => {
  expect(
    providerProbeEnvironment({
      ...foreignSubprocessEnvironment,
      PATH: "/fixture/bin",
      OPENAI_API_KEY: "configured-provider-key",
      MISE_OFFLINE: "0",
      OSC7577_TOKEN: "upper-secret",
      osc7577_token: "lower-secret",
      Osc7577_Token: "mixed-secret",
    }),
  ).toEqual({
    PATH: "/fixture/bin",
    OPENAI_API_KEY: "configured-provider-key",
    MISE_OFFLINE: "1",
  });
});

describe("parseCliVersionResult", () => {
  const warning = "Warning: Node.js v24.22.1 is deprecated.";

  it("reads Pi's stdout version alongside runtime warnings", () => {
    expect(parseCliVersionResult({ code: 0, stdout: "1.8.0\n", stderr: warning })).toBe("1.8.0");
  });

  it("does not report version numbers found in diagnostics", () => {
    expect(parseCliVersionResult({ code: 0, stdout: "", stderr: warning })).toBeNull();
    expect(parseCliVersionResult({ code: 1, stdout: "1.8.0\n", stderr: warning })).toBeNull();
  });
});

const OPENCODE_CUSTOM_MODEL_CAPABILITIES: ModelCapabilities = createModelCapabilities({
  optionDescriptors: [
    {
      id: "variant",
      label: "Reasoning",
      type: "select",
      options: [{ id: "medium", label: "Medium", isDefault: true }],
      currentValue: "medium",
    },
    {
      id: "agent",
      label: "Agent",
      type: "select",
      options: [{ id: "build", label: "Build", isDefault: true }],
      currentValue: "build",
    },
  ],
});

describe("providerModelsFromSettings", () => {
  it("keeps an entry's own name and capabilities over the driver default", () => {
    const capabilities = createModelCapabilities({
      optionDescriptors: [{ id: "fastMode", label: "Fast Mode", type: "boolean" }],
    });
    const models = providerModelsFromSettings(
      [],
      ["bare", { slug: "named", name: "Named", capabilities }],
      OPENCODE_CUSTOM_MODEL_CAPABILITIES,
    );

    expect(models).toEqual([
      {
        slug: "bare",
        name: "bare",
        isCustom: true,
        capabilities: OPENCODE_CUSTOM_MODEL_CAPABILITIES,
      },
      { slug: "named", name: "Named", isCustom: true, capabilities },
    ]);
  });

  it("renames a built-in model when a named entry uses its slug", () => {
    const capabilities = createModelCapabilities({ optionDescriptors: [] });
    const models = providerModelsFromSettings(
      [
        {
          slug: "gpt-5.5",
          name: "GPT-5.5",
          shortName: "5.5",
          isCustom: false,
          capabilities,
        },
      ],
      [{ slug: "gpt-5.5", name: "Team GPT" }],
      capabilities,
    );

    expect(models).toEqual([{ slug: "gpt-5.5", name: "Team GPT", isCustom: false, capabilities }]);
  });

  it("preserves a custom slug that collides with a provider alias", () => {
    const capabilities = createModelCapabilities({ optionDescriptors: [] });
    const models = providerModelsFromSettings(
      [
        {
          slug: "claude-opus-4-8",
          name: "Claude Opus 4.8",
          isCustom: false,
          capabilities,
        },
      ],
      [" opus "],
      capabilities,
    );

    expect(models.map((model) => model.slug)).toEqual(["claude-opus-4-8", "opus"]);
    expect(models[1]?.isCustom).toBe(true);
  });
});

describe("parseGenericCliVersion", () => {
  it("parses a v-prefixed version", () => {
    expect(parseGenericCliVersion("cli v2.0.3")).toBe("2.0.3");
    expect(parseGenericCliVersion("v22.19.0")).toBe("22.19.0");
  });

  it("parses a version embedded in other output", () => {
    expect(parseGenericCliVersion("tool-cli 0.53.0 (build abc)")).toBe("0.53.0");
  });

  it("ignores versions glued to other word characters", () => {
    expect(parseGenericCliVersion("build2.0.3artifact")).toBeNull();
  });
});

describe("resolveProviderProbeTimeoutMs", () => {
  it.each(["antigravity", "grok", "kiro", "fx", "pi", "muse", "acp_registry"])(
    "uses only %s's readiness override",
    (provider) => {
      const key = `EXODUS_${provider.toUpperCase()}_PROBE_TIMEOUT_MS`;
      expect(resolveProviderProbeTimeoutMs(provider, 25000, { [key]: "60000" })).toBe(60000);
      expect(resolveProviderProbeTimeoutMs(provider, 25000, { [key]: "1000" })).toBe(25000);
      expect(
        resolveProviderProbeTimeoutMs(provider, 25000, { EXODUS_OTHER_PROBE_TIMEOUT_MS: "60000" }),
      ).toBe(25000);
    },
  );
  it.each([undefined, "", " ", "bad", "0", "-1", "1.5", "Infinity", "2147483648"])(
    "retains the phase default for invalid value %s",
    (value) => {
      expect(
        resolveProviderProbeTimeoutMs("pi", 25000, { EXODUS_PI_PROBE_TIMEOUT_MS: value }),
      ).toBe(25000);
    },
  );
});
