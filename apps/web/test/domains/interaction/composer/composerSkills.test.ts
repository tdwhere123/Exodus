import {
  emptyDomainProjectionState,
  type DomainProjectionState,
} from "@exodus/client-runtime/protocol/projection";
import { deriveBotSkillId } from "@exodus/contracts/bot";
import type { ForkProjection } from "@exodus/contracts/conversation";
import type { ServerProvider, ServerProviderSkill } from "@exodus/contracts/host";
import {
  EntityVersion,
  ProviderDriverKind,
  ProviderInstanceId,
} from "@exodus/contracts/protocol/identity";
import { expect, it } from "vite-plus/test";

import { deriveComposerSkills } from "~/domains/interaction/composer/composerProjection";
import {
  buildComposerTriggerCandidates,
  deriveComposerSlashCommandsFromProviders,
} from "~/domains/interaction/composer/composerTriggers";
import {
  BOT_ALPHA,
  BOT_BETA,
  CONV_FORK,
  FORK_TARGET,
  MAIN_TARGET,
  PROJECT_ONE,
  PROVIDER_MAIN,
  ROOM_TARGET,
} from "./composer.test-fixtures";

const version = EntityVersion.make(1);
const checkedAt = "2099-01-01T00:00:00.000Z";
const alt = ProviderInstanceId.make("pi-alt");
const skill = (name: string, path: string, scope = "user"): ServerProviderSkill => ({
  name,
  path,
  scope,
  enabled: true,
});
const globalSkill = skill("review", "/global/review");
const projectSkill = skill("review", "/repo/review", "project");

function provider(
  instanceId: ProviderInstanceId,
  skills: ServerProvider["skills"],
): ServerProvider {
  return {
    instanceId,
    driver: ProviderDriverKind.make("pi"),
    enabled: true,
    installed: true,
    version: "1.7.0",
    status: "ready",
    auth: { status: "authenticated", type: "pi" },
    checkedAt,
    models: [],
    slashCommands: [{ name: "/side", description: "Legacy Side Chat" }],
    skills,
  };
}

function bot(botId: typeof BOT_ALPHA, instanceId: ProviderInstanceId) {
  return {
    botId,
    name: botId,
    avatar: "alpha",
    identityColor: "ember" as const,
    defaultModel: { instanceId, model: "vendor/model", effort: "off" as const },
    lifecycle: "active" as const,
    deletionBarrierAt: null,
    isMain: botId === BOT_ALPHA,
    version,
    createdAt: checkedAt,
    updatedAt: checkedAt,
  };
}

it("offers only fresh effective skills for the current Bot, Fork workspace, and Room recipients", () => {
  const mainBot = bot(BOT_ALPHA, PROVIDER_MAIN);
  const otherBot = bot(BOT_BETA, alt);
  const projectSkillId = deriveBotSkillId({
    scope: "project",
    projectId: PROJECT_ONE,
    path: projectSkill.path,
  });
  const state: DomainProjectionState = {
    ...emptyDomainProjectionState,
    bots: { [BOT_ALPHA]: mainBot, [BOT_BETA]: otherBot },
    forks: { [CONV_FORK]: { modelOverride: otherBot.defaultModel } as ForkProjection },
    skillConfigs: {
      disabled: {
        botId: BOT_ALPHA,
        skillId: projectSkillId,
        enabled: false,
        version,
        updatedAt: checkedAt,
      },
    },
  };
  const primary: ServerProvider = {
    ...provider(PROVIDER_MAIN, [
      globalSkill,
      { ...skill("internal", "/global/internal"), userInvocable: false },
    ]),
    workspaceSnapshots: [
      {
        cwd: "/repo",
        checkedAt,
        models: [],
        slashCommands: [],
        skills: [globalSkill, projectSkill],
      },
      {
        cwd: "/stale",
        checkedAt: "2020-01-01T00:00:00.000Z",
        models: [],
        slashCommands: [],
        skills: [globalSkill],
      },
    ],
  };
  const secondary: ServerProvider = {
    ...provider(alt, [{ ...globalSkill, displayName: "Other review" }]),
    workspaceSnapshots: [
      {
        cwd: "/fork",
        checkedAt,
        models: [],
        slashCommands: [],
        skills: [{ ...skill("review", "/fork/review", "project"), displayName: "Fork review" }],
      },
    ],
  };
  const candidates = (
    target: typeof MAIN_TARGET | typeof FORK_TARGET | typeof ROOM_TARGET,
    cwd: string | null,
    roomRecipientBotIds: readonly (typeof BOT_ALPHA)[] = [],
  ) =>
    buildComposerTriggerCandidates({
      trigger: { kind: "skill", query: "", rangeStart: 0, rangeEnd: 1 },
      bots: [],
      paths: [],
      projectId: target.projectId,
      skills: deriveComposerSkills({
        state,
        target,
        providers: [secondary, primary],
        cwd,
        roomRecipientBotIds,
      }),
    }).map((candidate) => ("label" in candidate ? candidate.label : null));

  expect(candidates(MAIN_TARGET, null)).toEqual(["$review"]);
  expect(candidates({ ...MAIN_TARGET, projectId: PROJECT_ONE }, "/repo")).toEqual([]);
  expect(candidates({ ...MAIN_TARGET, projectId: PROJECT_ONE }, "/other")).toEqual([]);
  expect(candidates({ ...MAIN_TARGET, projectId: PROJECT_ONE }, "/stale")).toEqual([]);
  expect(candidates(FORK_TARGET, "/fork")).toEqual(["Fork review"]);
  expect(candidates({ ...ROOM_TARGET, projectId: null }, null, [BOT_BETA])).toEqual([
    "Other review",
  ]);
  expect(candidates(ROOM_TARGET, "/fork", [BOT_ALPHA, BOT_BETA])).toEqual([]);

  const commands = deriveComposerSlashCommandsFromProviders([primary, secondary]);
  expect(commands.map((command) => command.command)).toContain("fork");
  expect(commands.map((command) => command.command)).not.toContain("side");
});
