import { describe, expect, it } from "@effect/vitest";
import { AuthOrchestrationOperateScope } from "@exodus/contracts/access";
import { PI_DRIVER_KIND } from "@exodus/contracts/execution";
import {
  ProjectId,
  ProviderInstanceId,
  Bot,
  BotId,
  RequestId,
} from "@exodus/contracts/protocol/identity";
import type { ServerProvider } from "@exodus/contracts/host";
import {
  BotBatchCreateResultCard,
  BotSkillConfig,
  CreateBotCommand,
  RenameBotCommand,
  RetryFailedBotBatchCommand,
  SetBotSkillEnabledCommand,
  SetBotSkillsConfigCommand,
  SetMainBotCommand,
  UpdateBotAvatarCommand,
  UpdateBotDefaultModelCommand,
  deriveBotSkillId,
} from "@exodus/contracts/bot";
import { CommandEnvelope } from "@exodus/contracts/protocol/command";
import {
  DomainProjectionStreamItem,
  ProjectionCursor,
} from "@exodus/contracts/protocol/projection";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { Atom } from "effect/reactivity";

import * as EnvironmentRegistry from "../../../src/host/connection/supervisor/registry.ts";
import { createExodusDispatchCommand } from "../../../src/protocol/command/command.ts";
import {
  applyDomainProjectionStreamItem,
  emptyDomainProjectionState,
} from "../../../src/protocol/projection/projectionReducer.ts";
import {
  makeCreateBotEnvelope,
  makeRenameBotEnvelope,
  makeRetryFailedBatchFromCardEnvelope,
  makeRetryFailedBotBatchEnvelope,
  makeSetBotSkillEnabledEnvelope,
  makeSetBotSkillsConfigEnvelope,
  makeSetMainBotEnvelope,
  makeUpdateBotAvatarEnvelope,
  makeUpdateBotDefaultModelEnvelope,
} from "../../../src/bot/identity/envelopes.ts";
import {
  makeGrantBotProjectEnvelope,
  makeRevokeBotProjectEnvelope,
} from "../../../src/access/project-grants/envelopes.ts";
import {
  selectActiveBots,
  selectAllBots,
  selectAllBotsModelReadiness,
  selectAvailableSkillsForBot,
  selectBotBatchCreateCardView,
  selectBotById,
  selectBotModelReadiness,
  selectBotSkillConfigs,
  selectBotSkillEnabledMap,
  selectMainBot,
} from "../../../src/bot/identity/selectors.ts";

const timestamp = "2026-11-25T00:00:00.000Z";
const piInstance = ProviderInstanceId.make("pi");
const bot1Id = BotId.make("bot-1");
const bot2Id = BotId.make("bot-2");
const projectA = ProjectId.make("proj-a");

const decodeEnvelope = Schema.decodeSync(CommandEnvelope);
const decodeBot = Schema.decodeUnknownSync(Bot);
const decodeCard = Schema.decodeUnknownSync(BotBatchCreateResultCard);
const decodeStreamItem = Schema.decodeUnknownSync(DomainProjectionStreamItem);
const decodeCursor = Schema.decodeUnknownSync(ProjectionCursor);
const decodeSkillConfig = Schema.decodeUnknownSync(BotSkillConfig);

const readyProvider = (
  skills: ServerProvider["skills"] = [],
  workspaceSnapshots?: ServerProvider["workspaceSnapshots"],
): ServerProvider => ({
  instanceId: piInstance,
  driver: PI_DRIVER_KIND,
  enabled: true,
  installed: true,
  version: "1.6.0",
  status: "ready",
  auth: { status: "authenticated", type: "pi" },
  checkedAt: timestamp,
  models: [
    { slug: "anthropic/claude-sonnet", name: "Claude Sonnet", isCustom: false, capabilities: null },
  ],
  slashCommands: [],
  skills,
  ...(workspaceSnapshots === undefined ? {} : { workspaceSnapshots }),
});

it("builds grant and revoke envelopes with their distinct revision preconditions", () => {
  const requestId = "project-grant";
  const payload = {
    botId: BotId.make("bot-1"),
    projectId: ProjectId.make("project-1"),
    reason: "Work",
  };
  expect(makeGrantBotProjectEnvelope({ requestId, ...payload, expectedVersion: null })).toEqual({
    requestId,
    command: "bot.project.grant",
    expectedVersion: null,
    payload,
  });
  expect(makeRevokeBotProjectEnvelope({ requestId, ...payload, expectedVersion: 3 })).toEqual({
    requestId,
    command: "bot.project.revoke",
    expectedVersion: 3,
    payload,
  });
  expect(() =>
    makeRevokeBotProjectEnvelope({ requestId, ...payload, expectedVersion: 0 }),
  ).toThrow();
});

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

  it("selects bots, main bot, and honest model readiness without fabricating ready state", () => {
    const bot1 = decodeBot({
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
    const bot2 = decodeBot({
      botId: bot2Id,
      name: "NoModel",
      avatar: null,
      identityColor: "blue",
      defaultModel: null,
      lifecycle: "active",
      deletionBarrierAt: null,
      isMain: false,
      version: 1,
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    const state = applyDomainProjectionStreamItem(
      emptyDomainProjectionState,
      decodeStreamItem({
        kind: "snapshot",
        page: 0,
        last: true,
        snapshot: {
          cursor: decodeCursor({ streamId: "stream-1", sequence: 1 }),
          bots: [bot1, bot2],
          grants: [],
          conversations: [],
          bindings: [],
          currentBindings: [],
        },
      }),
    );

    expect(selectAllBots(state).map((bot) => bot.botId)).toEqual([bot1Id, bot2Id]);
    expect(selectActiveBots(state).map((bot) => bot.botId)).toEqual([bot1Id, bot2Id]);
    expect(selectBotById(state, bot1Id)?.botId).toBe(bot1Id);
    expect(selectMainBot(state)?.botId).toBe(bot1Id);

    // Without live providers or cached readiness, configured bot MUST NOT fabricate ready.
    expect(selectBotModelReadiness(bot1, null)).toEqual({
      botId: bot1Id,
      status: "unready",
      model: bot1.defaultModel,
      reason: "provider_unavailable",
    });

    const readiness = selectAllBotsModelReadiness(state, [readyProvider()]);
    expect(readiness[bot1Id]).toEqual({
      botId: bot1Id,
      status: "ready",
      model: { ...bot1.defaultModel!, effort: "medium" },
      reason: null,
    });
    expect(readiness[bot2Id]).toEqual({
      botId: bot2Id,
      status: "unready",
      model: null,
      reason: "unconfigured",
    });
  });

  it("resolves Pi skill precedence before Bot config and builds retry envelope from batch card", () => {
    const globalPath = "/home/.pi/skills/deploy/SKILL.md";
    const projectPath = "/repo-a/.agents/skills/deploy/SKILL.md";
    const globalSkillId = deriveBotSkillId({
      scope: "pi_global",
      projectId: null,
      path: globalPath,
    });
    const projectSkillId = deriveBotSkillId({
      scope: "project",
      projectId: projectA,
      path: projectPath,
    });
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
    const state = applyDomainProjectionStreamItem(
      emptyDomainProjectionState,
      decodeStreamItem({
        kind: "snapshot",
        page: 0,
        last: true,
        snapshot: {
          cursor: decodeCursor({ streamId: "stream-1", sequence: 1 }),
          bots: [bot],
          grants: [],
          conversations: [],
          bindings: [],
          currentBindings: [],
          skillConfigs: [
            decodeSkillConfig({
              botId: bot1Id,
              skillId: projectSkillId,
              enabled: false,
              version: 1,
              updatedAt: timestamp,
            }),
          ],
        },
      }),
    );

    const discoveredSkills = [
      { name: "deploy", path: globalPath, scope: "user", enabled: true },
      { name: "deploy", path: projectPath, scope: "project", enabled: true },
      { name: "notes", path: "/home/.pi/skills/notes/SKILL.md", scope: "user", enabled: true },
    ];
    const provider = readyProvider(discoveredSkills, [
      {
        cwd: "/repo-a",
        checkedAt: "2099-01-01T00:00:00.000Z",
        models: [
          {
            slug: "anthropic/claude-sonnet",
            name: "Claude Sonnet",
            isCustom: false,
            capabilities: null,
          },
        ],
        slashCommands: [],
        skills: discoveredSkills,
      },
    ]);
    const available = selectAvailableSkillsForBot({
      state,
      botId: bot1Id,
      providers: [provider],
      projectId: projectA,
      cwd: "/repo-a",
    });
    expect(available.freshness).toBe("fresh");
    expect(available.allowedSkillIds).toEqual([
      deriveBotSkillId({
        scope: "pi_global",
        projectId: null,
        path: "/home/.pi/skills/notes/SKILL.md",
      }),
    ]);
    expect(available.entries[0]?.shadowedBy?.skillId).toBe(projectSkillId);
    expect(available.entries[0]?.effective).toBe(false);
    expect(available.entries[1]?.effective).toBe(false);
    expect(globalSkillId).not.toBe(projectSkillId);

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

    expect(selectBotSkillConfigs(state, bot1Id).map((item) => item.skillId)).toEqual([
      projectSkillId,
    ]);
    expect(selectBotSkillEnabledMap(state, bot1Id).get(projectSkillId)).toBe(false);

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

    const projectlessAvailable = selectAvailableSkillsForBot({
      state,
      botId: bot1Id,
      providers: [provider],
      projectId: null,
    });
    expect(projectlessAvailable.entries.map((entry) => entry.name)).toEqual(["deploy", "notes"]);
    expect(projectlessAvailable.entries.every((entry) => entry.scope === "pi_global")).toBe(true);
  });
});
