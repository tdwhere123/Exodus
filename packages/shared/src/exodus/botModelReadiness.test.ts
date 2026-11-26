import { describe, expect, it } from "vite-plus/test";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  type ServerProviderModel,
} from "@exodus/contracts";
import { BotId } from "@exodus/contracts/exodus";

import { evaluateBotModelReadiness } from "./botModelReadiness.ts";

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
        model("Claude-Sonnet-4-6", { aliases: ["sonnet"], effortIds: ["medium", "high"] }),
      ]),
    ];

    expect(
      evaluateBotModelReadiness(
        {
          botId,
          defaultModel: { instanceId, model: "claude-sonnet-4-6", effort: "high" },
        },
        providers,
      ),
    ).toMatchObject({ status: "ready", reason: null });

    expect(
      evaluateBotModelReadiness(
        {
          botId,
          defaultModel: { instanceId, model: "SONNET", effort: "medium" },
        },
        providers,
      ),
    ).toMatchObject({ status: "ready", reason: null });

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
