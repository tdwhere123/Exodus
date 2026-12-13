import { describe, expect, it } from "@effect/vitest";
import { PI_DRIVER_KIND } from "@exodus/contracts/execution";
import { ProjectId, ProviderInstanceId, Bot, BotId } from "@exodus/contracts/protocol/identity";
import type { ServerProvider } from "@exodus/contracts/host";
import { BotSkillConfig, deriveBotSkillId } from "@exodus/contracts/bot";
import {
  DomainProjectionStreamItem,
  ProjectionCursor,
} from "@exodus/contracts/protocol/projection";
import * as Schema from "effect/Schema";

import {
  applyDomainProjectionStreamItem,
  emptyDomainProjectionState,
} from "../../../src/protocol/projection/projectionReducer.ts";
import {
  selectActiveBots,
  selectAllBots,
  selectAllBotsModelReadiness,
  selectAvailableSkillsForBot,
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

const decodeBot = Schema.decodeUnknownSync(Bot);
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

describe("Bot client-runtime helpers", () => {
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

  it("keeps host package grants separate from Pi discovery and invalidates stale selectors", () => {
    const skillId = "managed:notes";
    const pkg = {
      skillId,
      name: "notes",
      description: "Describe a book",
      release: "1.0",
      digest: "ab".repeat(32),
      source: "local_markdown",
      enabled: true,
      supported: true,
      version: 1,
      updatedAt: timestamp,
    };
    const initial = applyDomainProjectionStreamItem(
      emptyDomainProjectionState,
      decodeStreamItem({
        kind: "snapshot",
        page: 0,
        last: true,
        snapshot: {
          cursor: decodeCursor({ streamId: "stream-1", sequence: 1 }),
          bots: [],
          grants: [],
          conversations: [],
          bindings: [],
          currentBindings: [],
          managedSkills: [pkg],
        },
      }),
    );
    const select = (state: typeof initial, provider = readyProvider()) =>
      selectAvailableSkillsForBot({
        state,
        providers: [provider],
        botId: bot1Id,
        projectId: null,
        modelSelection: { instanceId: piInstance, model: "anthropic/claude-sonnet", effort: null },
      });
    const delta = (sequence: number, change: unknown) =>
      decodeStreamItem({
        kind: "delta",
        delta: {
          cursor: { streamId: "stream-1", sequence },
          event: {
            eventId: `event-${sequence}`,
            requestId: "request-1",
            occurredAt: timestamp,
            change,
          },
        },
      });
    expect(select(initial)).toMatchObject({
      freshness: "fresh",
      entries: [{ enabled: false }],
      allowedSkillIds: [],
    });
    const granted = applyDomainProjectionStreamItem(
      initial,
      delta(2, {
        kind: "upsert",
        entity: {
          entity: "skill_config",
          value: { skillId, botId: bot1Id, enabled: true, version: 1, updatedAt: timestamp },
        },
      }),
    );
    expect(select(granted).allowedSkillIds).toEqual([skillId]);
    expect(select(granted, { ...readyProvider(), enabled: false })).toMatchObject({
      freshness: "load_failed",
      allowedSkillIds: [],
    });
    const shadowed = select(
      granted,
      readyProvider([{ name: "notes", scope: "user", path: "/pi/note.md", enabled: false }]),
    );
    expect(shadowed.allowedSkillIds).toEqual([]);
    expect(shadowed.entries[1]?.shadowedBy?.name).toBe("notes");
    const removed = applyDomainProjectionStreamItem(
      granted,
      delta(3, { kind: "remove", key: { entity: "managed_skill", skillId }, version: 2 }),
    );
    expect(select(removed)).toMatchObject({
      freshness: "valid_empty",
      entries: [],
      allowedSkillIds: [],
    });
    const replay = applyDomainProjectionStreamItem(
      removed,
      delta(4, { kind: "upsert", entity: { entity: "managed_skill", value: pkg } }),
    );
    expect(select(replay).allowedSkillIds).toEqual([]);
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

    expect(selectBotSkillConfigs(state, bot1Id).map((item) => item.skillId)).toEqual([
      projectSkillId,
    ]);
    expect(selectBotSkillEnabledMap(state, bot1Id).get(projectSkillId)).toBe(false);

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
