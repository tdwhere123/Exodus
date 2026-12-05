import { describe, expect, it } from "@effect/vitest";
import { AuthOrchestrationOperateScope } from "@exodus/contracts/access";
import { ProviderInstanceId, Bot, BotId, RequestId } from "@exodus/contracts/protocol/identity";
import {
  BotBatchCreateResultCard,
  CreateBotCommand,
  RenameBotCommand,
  RetryFailedBotBatchCommand,
  SetBotSkillEnabledCommand,
  SetBotSkillsConfigCommand,
  SetMainBotCommand,
  UpdateBotAvatarCommand,
  SetBotVoiceProfileCommand,
  UpdateBotDefaultModelCommand,
  deriveBotSkillId,
} from "@exodus/contracts/bot";
import { CommandEnvelope } from "@exodus/contracts/protocol/command";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { Atom } from "effect/reactivity";

import * as EnvironmentRegistry from "../../../src/host/connection/supervisor/registry.ts";
import { createExodusDispatchCommand } from "../../../src/protocol/command/command.ts";
import {
  makeCreateBotEnvelope,
  makeRenameBotEnvelope,
  makeRetryFailedBatchFromCardEnvelope,
  makeRetryFailedBotBatchEnvelope,
  makeSetBotSkillEnabledEnvelope,
  makeSetBotSkillsConfigEnvelope,
  makeSetMainBotEnvelope,
  makeUpdateBotAvatarEnvelope,
  makeSetBotVoiceProfileEnvelope,
  makeUpdateBotDefaultModelEnvelope,
} from "../../../src/bot/identity/envelopes.ts";
import { selectBotBatchCreateCardView } from "../../../src/bot/identity/selectors.ts";

const timestamp = "2026-11-25T00:00:00.000Z";
const piInstance = ProviderInstanceId.make("pi");
const bot1Id = BotId.make("bot-1");
const bot2Id = BotId.make("bot-2");

const decodeEnvelope = Schema.decodeSync(CommandEnvelope);
const decodeBot = Schema.decodeUnknownSync(Bot);
const decodeCard = Schema.decodeUnknownSync(BotBatchCreateResultCard);

describe("Bot client-runtime helpers", () => {
  it("builds valid command envelopes and binds dispatch to operate permission", () => {
    const dispatch = createExodusDispatchCommand(
      Atom.runtime(
        Layer.effect(
          EnvironmentRegistry.EnvironmentRegistry,
          Effect.die("Only reads command metadata"),
        ),
      ),
    );
    const envelopes = [
      makeCreateBotEnvelope({
        requestId: "req-1",
        name: "Orchid",
        identityColor: "sage",
      }),
      makeRenameBotEnvelope({
        requestId: "req-2",
        expectedVersion: 1,
        botId: bot1Id,
        name: "Cedar",
      }),
      makeUpdateBotAvatarEnvelope({
        requestId: "req-3",
        expectedVersion: 2,
        botId: bot1Id,
        avatar: "avatar.png",
      }),
      makeUpdateBotDefaultModelEnvelope({
        requestId: "req-4",
        expectedVersion: 3,
        botId: bot1Id,
        defaultModel: { instanceId: piInstance, model: "anthropic/claude-sonnet", effort: "high" },
      }),
      makeSetBotVoiceProfileEnvelope({
        requestId: "req-voice",
        expectedVersion: 4,
        botId: bot1Id,
        voiceProfile: { provider: "system", voiceId: "local", rate: 1, autoSpeak: false },
      }),
      makeSetMainBotEnvelope({ requestId: "req-5", expectedVersion: 1, botId: bot2Id }),
      makeSetBotSkillEnabledEnvelope({
        requestId: "req-6",
        botId: bot1Id,
        skillId: deriveBotSkillId({ scope: "pi_global", projectId: null, path: "/s/SKILL.md" }),
        enabled: false,
      }),
      makeSetBotSkillsConfigEnvelope({
        requestId: "req-7",
        botId: bot1Id,
        skills: [
          {
            skillId: deriveBotSkillId({ scope: "pi_global", projectId: null, path: "/s/SKILL.md" }),
            enabled: true,
          },
        ],
      }),
    ];
    expect(envelopes.map((item) => item.command)).toEqual([
      CreateBotCommand,
      RenameBotCommand,
      UpdateBotAvatarCommand,
      UpdateBotDefaultModelCommand,
      SetBotVoiceProfileCommand,
      SetMainBotCommand,
      SetBotSkillEnabledCommand,
      SetBotSkillsConfigCommand,
    ]);
    for (const item of envelopes) {
      expect(decodeEnvelope(item)).toEqual(item);
      expect(dispatch.requiredScopes(item)).toEqual([AuthOrchestrationOperateScope]);
      expect("actor" in item.payload).toBe(false);
    }
  });

  it("builds retry envelope from batch card", () => {
    const bot = decodeBot({
      botId: bot1Id,
      name: "Main",
      avatar: null,
      identityColor: "sage",
      defaultModel: { instanceId: piInstance, model: "anthropic/claude-sonnet", effort: null },
      lifecycle: "active",
      deletionBarrierAt: null,
      isMain: true,
      version: 1,
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    const card = decodeCard({
      kind: "bot_batch_create_result",
      batchRequestId: RequestId.make("batch-1"),
      status: "partial_failure",
      canRetryFailed: true,
      succeededCount: 1,
      failedCount: 1,
      items: [
        {
          itemKey: "a",
          name: "Alpha",
          status: "succeeded",
          botId: bot1Id,
          bot,
          reusedExisting: false,
        },
        {
          itemKey: "b",
          name: "Beta",
          status: "failed",
          error: { code: "invalid_input", message: "Missing color." },
        },
      ],
    });
    const view = selectBotBatchCreateCardView(card);
    expect(view.canRetryFailed).toBe(true);
    expect(view.succeededItems.map((item) => item.itemKey)).toEqual(["a"]);
    expect(view.failedItems.map((item) => item.itemKey)).toEqual(["b"]);

    const directRetryEnvelope = makeRetryFailedBotBatchEnvelope({
      requestId: "req-retry-direct",
      batchRequestId: RequestId.make("batch-1"),
    });
    expect(directRetryEnvelope.command).toBe(RetryFailedBotBatchCommand);

    const retryEnvelope = makeRetryFailedBatchFromCardEnvelope({
      requestId: "req-retry",
      card,
      updatedFailedItems: [{ itemKey: "b", name: "Beta", identityColor: "blue" }],
    });
    expect(retryEnvelope.command).toBe(RetryFailedBotBatchCommand);
    expect(retryEnvelope.payload).toMatchObject({ batchRequestId: "batch-1" });
  });
});
