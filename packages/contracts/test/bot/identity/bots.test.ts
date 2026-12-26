import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { ProjectId } from "../../../src/protocol/identity/baseSchemas.ts";
import {
  AvailableSkillEntry,
  BatchCreateBotsCommand,
  BatchCreateBotsPayload,
  BotBatchCreateResultCard,
  BotCommand,
  BotModelReadiness,
  BotSkillConfig,
  BotUserCommands,
  CreateBotCommand,
  CreateBotPayload,
  CreateBotResult,
  ManageSkillPackageCommand,
  RenameBotCommand,
  RenameBotPayload,
  RetryFailedBotBatchCommand,
  RetryFailedBotBatchPayload,
  SetBotSkillEnabledCommand,
  SetBotSkillEnabledPayload,
  SetBotSkillsConfigCommand,
  SetBotSkillsConfigPayload,
  SetBotVoiceProfileCommand,
  SetMainBotCommand,
  SetMainBotPayload,
  SetMainBotResult,
  UpdateBotAvatarCommand,
  UpdateBotAvatarPayload,
  UpdateBotDefaultModelCommand,
  UpdateBotDefaultModelPayload,
  deriveBotSkillId,
} from "../../../src/bot/identity/bots.ts";

const timestamp = "2026-11-25T00:00:00.000Z";
const decodeCreateBotPayload = Schema.decodeSync(CreateBotPayload);
const decodeRetryFailedBotBatchPayload = Schema.decodeUnknownSync(RetryFailedBotBatchPayload);
const decodeSetBotSkillEnabledPayload = Schema.decodeUnknownSync(SetBotSkillEnabledPayload);
const decodeSetBotSkillsConfigPayload = Schema.decodeUnknownSync(SetBotSkillsConfigPayload);
const decodeBotCommand = Schema.decodeUnknownSync(BotCommand);

function expectRoundTrip<S extends Schema.Constraint>(
  schema: S & { readonly DecodingServices: never; readonly EncodingServices: never },
  encoded: S["Encoded"],
) {
  expect(Schema.encodeSync(schema)(Schema.decodeUnknownSync(schema)(encoded))).toEqual(encoded);
}

describe("Bot and Skills contracts", () => {
  it("publishes stable Bot user command names", () => {
    expect(BotUserCommands).toEqual([
      CreateBotCommand,
      RenameBotCommand,
      UpdateBotAvatarCommand,
      UpdateBotDefaultModelCommand,
      SetBotVoiceProfileCommand,
      SetMainBotCommand,
      RetryFailedBotBatchCommand,
      SetBotSkillEnabledCommand,
      SetBotSkillsConfigCommand,
      ManageSkillPackageCommand,
    ]);
    expect(BotUserCommands).not.toContain(BatchCreateBotsCommand);
  });

  it("round-trips Bot CRUD payloads and results", () => {
    expectRoundTrip(CreateBotPayload, {
      name: "Orchid",
      avatar: "orchid.png",
      identityColor: "sage",
      defaultModel: { instanceId: "pi", model: "local/fixture", effort: "high" },
    });
    expectRoundTrip(CreateBotPayload, {
      name: "Cedar",
      identityColor: "blue",
    });
    expect(() =>
      decodeCreateBotPayload({
        name: "Preset",
        identityColor: "sage",
        personaSeed: "Should be rejected",
      } as unknown as typeof CreateBotPayload.Encoded),
    ).toThrow();
    expect(() => decodeCreateBotPayload({ name: "  ", identityColor: "blue" })).toThrow();

    const bot = {
      botId: "bot-1",
      name: "Orchid",
      avatar: null,
      identityColor: "sage",
      defaultModel: null,
      lifecycle: "active",
      deletionBarrierAt: null,
      isMain: true,
      version: 1,
      createdAt: timestamp,
      updatedAt: timestamp,
    } as const;
    expectRoundTrip(CreateBotResult, {
      bot,
      mainConversation: {
        conversationId: "conv-1",
        kind: "main",
        botId: "bot-1",
        version: 1,
        createdAt: timestamp,
        updatedAt: timestamp,
      },
      personaSeedRevision: null,
    });
    // Historical persisted bot.create receipts may still record a prior seed revision.
    expectRoundTrip(CreateBotResult, {
      bot,
      mainConversation: {
        conversationId: "conv-1",
        kind: "main",
        botId: "bot-1",
        version: 1,
        createdAt: timestamp,
        updatedAt: timestamp,
      },
      personaSeedRevision: 1,
    });
    expectRoundTrip(RenameBotPayload, { botId: "bot-1", name: "Willow" });
    expectRoundTrip(UpdateBotAvatarPayload, { botId: "bot-1", avatar: null });
    expectRoundTrip(UpdateBotDefaultModelPayload, {
      botId: "bot-1",
      defaultModel: { instanceId: "pi", model: "local/fixture", effort: null },
    });
    expectRoundTrip(SetMainBotPayload, { botId: "bot-2" });
    expectRoundTrip(SetMainBotResult, { mainBot: bot, demotedBot: null });
  });

  it("enforces honest model readiness states", () => {
    const decodeReadiness = Schema.decodeUnknownSync(BotModelReadiness);
    expectRoundTrip(BotModelReadiness, {
      botId: "bot-1",
      status: "ready",
      model: { instanceId: "pi", model: "local/fixture", effort: "high" },
      reason: null,
    });
    expectRoundTrip(BotModelReadiness, {
      botId: "bot-1",
      status: "unready",
      model: null,
      reason: "unconfigured",
    });
    expectRoundTrip(BotModelReadiness, {
      botId: "bot-1",
      status: "unready",
      model: { instanceId: "pi", model: "missing/model", effort: null },
      reason: "model_unavailable",
    });
    expect(() =>
      decodeReadiness({
        botId: "bot-1",
        status: "ready",
        model: null,
        reason: null,
      }),
    ).toThrow();
    expect(() =>
      decodeReadiness({
        botId: "bot-1",
        status: "unready",
        model: null,
        reason: null,
      }),
    ).toThrow();
  });

  it("round-trips batch creation payloads and deterministic result cards", () => {
    expectRoundTrip(BatchCreateBotsPayload, {
      batchRequestId: "batch-1",
      items: [
        { itemKey: "researcher", name: "Researcher", identityColor: "emerald" },
        { itemKey: "coder", name: "", identityColor: "blue" },
      ],
      retryFailedOnly: true,
    });
    expectRoundTrip(RetryFailedBotBatchPayload, {
      batchRequestId: "batch-1",
    });
    expect(() =>
      decodeRetryFailedBotBatchPayload({
        batchRequestId: "batch-1",
        actor: { kind: "user" },
      }),
    ).toThrow();
    expect(() =>
      decodeRetryFailedBotBatchPayload({
        batchRequestId: "batch-1",
        caller: { kind: "user" },
      }),
    ).toThrow();
    expectRoundTrip(BotBatchCreateResultCard, {
      kind: "bot_batch_create_result",
      batchRequestId: "batch-1",
      status: "partial_failure",
      canRetryFailed: true,
      succeededCount: 1,
      failedCount: 1,
      items: [
        {
          itemKey: "researcher",
          name: "Researcher",
          status: "succeeded",
          botId: "bot-2",
          bot: {
            botId: "bot-2",
            name: "Researcher",
            avatar: null,
            identityColor: "emerald",
            defaultModel: null,
            lifecycle: "active",
            deletionBarrierAt: null,
            isMain: false,
            version: 1,
            createdAt: timestamp,
            updatedAt: timestamp,
          },
          reusedExisting: false,
        },
        {
          itemKey: "coder",
          name: "",
          status: "failed",
          error: { code: "invalid_input", message: "Bot name must not be empty." },
        },
      ],
    });
  });

  it("round-trips only the supported managed Skill package commands", () => {
    expect(ManageSkillPackageCommand).toBe("bot.manageSkillPackage");
    const command = { requestId: "req-managed", command: ManageSkillPackageCommand } as const;
    const document = "---\nname: notes\ndescription: Prepare notes\n---\nFixture";
    const skillId = "managed:notes";
    expectRoundTrip(BotCommand, {
      ...command,
      expectedVersion: null,
      payload: { operation: "install", document },
    });
    expectRoundTrip(BotCommand, {
      ...command,
      expectedVersion: 1,
      payload: { operation: "upgrade", skillId, document },
    });
    for (const operation of ["enable", "disable", "remove"] as const) {
      expectRoundTrip(BotCommand, {
        ...command,
        expectedVersion: 1,
        payload: { operation, skillId },
      });
    }
    for (const payload of [
      { operation: "install", document, path: "/some/skill.md" },
      { operation: "install", document, enabled: true },
      { operation: "upgrade", document },
      { operation: "remove", skillId, document },
    ]) {
      expect(() => decodeBotCommand({ ...command, expectedVersion: 1, payload })).toThrow();
    }
  });

  it("round-trips Skill config contracts and distinguishes global vs project Skills", () => {
    const projectId = ProjectId.make("proj-1");
    const globalId = deriveBotSkillId({
      scope: "pi_global",
      projectId: null,
      path: "/home/.agents/skills/review/SKILL.md",
    });
    const projectSkillId = deriveBotSkillId({
      scope: "project",
      projectId,
      path: "/repo/.agents/skills/review/SKILL.md",
    });
    expect(globalId).not.toBe(projectSkillId);

    expectRoundTrip(BotSkillConfig, {
      botId: "bot-1",
      skillId: projectSkillId,
      enabled: false,
      version: 1,
      updatedAt: timestamp,
    });
    expectRoundTrip(SetBotSkillEnabledPayload, {
      botId: "bot-1",
      skillId: projectSkillId,
      enabled: false,
    });
    expectRoundTrip(SetBotSkillsConfigPayload, {
      botId: "bot-1",
      skills: [{ skillId: projectSkillId, enabled: false }],
    });
    expect(() =>
      decodeSetBotSkillEnabledPayload({
        botId: "bot-1",
        skillId: projectSkillId,
        enabled: false,
        actor: { kind: "user" },
      }),
    ).toThrow();
    expect(() =>
      decodeSetBotSkillsConfigPayload({
        botId: "bot-1",
        skills: [{ skillId: projectSkillId, enabled: false }],
        caller: { kind: "user" },
      }),
    ).toThrow();
    expect(() =>
      decodeBotCommand({
        requestId: "req-bot-actor",
        command: SetBotSkillEnabledCommand,
        expectedVersion: 1,
        payload: {
          botId: "bot-1",
          skillId: projectSkillId,
          enabled: false,
          actor: { kind: "user" },
        },
      }),
    ).toThrow();
    expectRoundTrip(AvailableSkillEntry, {
      skillId: globalId,
      name: "review",
      scope: "pi_global",
      projectId: null,
      path: "/home/.agents/skills/review/SKILL.md",
      providerEnabled: true,
      enabled: true,
      effective: false,
      shadowedBy: {
        skillId: projectSkillId,
        name: "review",
        scope: "project",
        projectId,
        path: "/repo/.agents/skills/review/SKILL.md",
      },
    });
  });
});
