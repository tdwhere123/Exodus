import { describe, expect, it } from "vite-plus/test";
import { ProviderDriverKind, ProviderInstanceId, BotId } from "@exodus/contracts/protocol/identity";
import type { ServerProvider, ServerProviderModel } from "@exodus/contracts/host";

import {
  evaluateBotModelReadiness,
  resolveEffectiveEffort,
  selectionWithPersistableEffort,
} from "../../src/exodus/botModelReadiness.ts";

const botId = BotId.make("bot:readiness");
const instanceId = ProviderInstanceId.make("pi-1");

const model = (
  slug: string,
  extra?: { readonly aliases?: ReadonlyArray<string>; readonly effortIds?: ReadonlyArray<string> },
): ServerProviderModel => ({
  slug,
  name: slug,
  isCustom: false,
  ...(extra?.aliases === undefined ? {} : { aliases: [...extra.aliases] }),
  capabilities:
    extra?.effortIds === undefined
      ? null
      : {
          optionDescriptors: [
            {
              id: "thinking",
              label: "Thinking",
              type: "select" as const,
              options: extra.effortIds.map((id) => ({ id, label: id })),
            },
          ],
        },
});

const provider = (models: ReadonlyArray<ServerProviderModel>): ServerProvider => ({
  instanceId,
  driver: ProviderDriverKind.make("pi"),
  enabled: true,
  installed: true,
  version: "1.6.0",
  status: "ready",
  availability: "available",
  auth: { status: "authenticated", type: "pi" },
  checkedAt: "2026-11-26T00:00:00.000Z",
  models: [...models],
  slashCommands: [],
  skills: [],
});

describe("shared Bot model readiness evaluation", () => {
  it("resolves model slugs and aliases case-insensitively through canonical model resolution", () => {
    const providers = [
      provider([
        model("anthropic/Claude-Sonnet-4-6", {
          aliases: ["sonnet"],
          effortIds: ["medium", "high"],
        }),
      ]),
    ];

    expect(
      evaluateBotModelReadiness(
        {
          botId,
          defaultModel: { instanceId, model: "ANTHROPIC/claude-sonnet-4-6", effort: "high" },
        },
        providers,
      ),
    ).toMatchObject({
      status: "ready",
      model: { model: "anthropic/Claude-Sonnet-4-6" },
      reason: null,
    });

    expect(
      evaluateBotModelReadiness(
        {
          botId,
          defaultModel: { instanceId, model: "SONNET", effort: "medium" },
        },
        providers,
      ),
    ).toMatchObject({
      status: "ready",
      model: { model: "anthropic/Claude-Sonnet-4-6" },
      reason: null,
    });

    expect(
      evaluateBotModelReadiness(
        {
          botId,
          defaultModel: { instanceId, model: "DEFAULT", effort: null },
        },
        providers,
      ),
    ).toMatchObject({ status: "unready", reason: "model_unavailable" });
  });
});

it("validates the caller's default and distinguishes absent metadata from a known non-reasoning model", () => {
  const offOnly = model("local/small", { effortIds: ["off"] });
  expect(resolveEffectiveEffort(offOnly, null, "off")).toBe("off");
  expect(resolveEffectiveEffort(offOnly, null, "medium")).toBe("off");
  expect(resolveEffectiveEffort(offOnly, "default", "medium")).toBe("off");
  const nonReasoning = { ...offOnly, capabilities: { optionDescriptors: [] } };
  expect(resolveEffectiveEffort(nonReasoning, null, "medium")).toBe("off");
  expect(resolveEffectiveEffort(nonReasoning, "high", "medium")).toBeNull();
  expect(resolveEffectiveEffort(model("custom/model"), "high", "medium")).toBe("high");
  const flash = model("deepseek/deepseek-flash", { effortIds: ["off", "low", "high", "max"] });
  expect(resolveEffectiveEffort(flash, null, "medium")).toBe("off");
  expect(resolveEffectiveEffort(flash, "default", "medium")).toBe("off");
  expect(resolveEffectiveEffort(flash, "low", "medium")).toBe("low");
  const bot = { botId, defaultModel: { instanceId, model: "Pi default", effort: null } };
  expect(evaluateBotModelReadiness(bot, [provider([model("Pi default")])]).status).toBe("unready");
  const providers = [provider([flash])];
  expect(
    evaluateBotModelReadiness(
      { botId, defaultModel: { instanceId, model: "deepseek/deepseek-flash", effort: null } },
      providers,
    ),
  ).toMatchObject({ status: "ready", model: { effort: "off" }, reason: null });
  expect(
    selectionWithPersistableEffort(providers, {
      instanceId,
      model: "deepseek/deepseek-flash",
      effort: null,
    }).effort,
  ).toBeNull();
  expect(
    selectionWithPersistableEffort(providers, {
      instanceId,
      model: "deepseek/deepseek-flash",
      effort: "default",
    }).effort,
  ).toBeNull();
  expect(
    selectionWithPersistableEffort(providers, {
      instanceId,
      model: "deepseek/deepseek-flash",
      effort: "low",
    }).effort,
  ).toBe("low");
  expect(
    selectionWithPersistableEffort(providers, {
      instanceId,
      model: "default",
      effort: null,
    }),
  ).toEqual({ instanceId, model: "default", effort: null });
});

it("resolves an automatic effort against the bound directory and rejects an incompatible explicit effort", () => {
  const globalModel = model("deepseek/deepseek-flash", {
    effortIds: ["off", "medium", "high"],
  });
  const boundModel = model("deepseek/deepseek-flash", { effortIds: ["off", "high"] });
  const providers = [
    {
      ...provider([globalModel]),
      workspaceSnapshots: [
        {
          cwd: "/proj",
          checkedAt: "2026-12-05T00:00:00.000Z",
          slashCommands: [],
          skills: [],
          models: [boundModel],
        },
      ],
    },
  ];
  const automatic = { instanceId, model: "deepseek/deepseek-flash", effort: null };
  expect(selectionWithPersistableEffort(providers, automatic).effort).toBeNull();
  expect(evaluateBotModelReadiness({ botId, defaultModel: automatic }, providers)).toMatchObject({
    status: "ready",
    model: { effort: "medium" },
    reason: null,
  });
  expect(
    evaluateBotModelReadiness({ botId, defaultModel: automatic }, providers, { cwd: "/proj" }),
  ).toMatchObject({ status: "ready", model: { effort: "off" }, reason: null });
  expect(
    evaluateBotModelReadiness(
      { botId, defaultModel: { ...automatic, effort: "medium" } },
      providers,
      { cwd: "/proj" },
    ),
  ).toMatchObject({ status: "unready", reason: "effort_unavailable" });
});
