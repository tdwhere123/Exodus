import {
  PI_DRIVER_KIND,
  type ProjectId,
  type ServerProvider,
  type ServerProviderSkill,
} from "@exodus/contracts";
import {
  deriveBotSkillId,
  type AvailableSkillEntry,
  type BotSkillConfig,
  type BotSkillScope,
  type SkillId,
} from "@exodus/contracts/exodus";

export interface DiscoveredBotSkill {
  readonly skillId?: SkillId;
  readonly name: string;
  readonly scope: BotSkillScope;
  readonly projectId: ProjectId | null;
  readonly path: string;
  readonly description?: string;
  readonly displayName?: string;
  readonly shortDescription?: string;
  readonly providerEnabled?: boolean;
}

export interface ResolvedBotSkills {
  readonly entries: ReadonlyArray<AvailableSkillEntry>;
  readonly allowedSkillIds: ReadonlyArray<SkillId>;
}

const PROJECT_SCOPED_RAW_VALUES = new Set(["project", "workspace", "local"]);

export function classifyProviderSkillScope(rawScope: string | undefined): BotSkillScope {
  const normalized = rawScope?.trim().toLowerCase();
  return normalized !== undefined && PROJECT_SCOPED_RAW_VALUES.has(normalized)
    ? "project"
    : "pi_global";
}

function mapProviderSkill(
  skill: ServerProviderSkill,
  targetProjectId: ProjectId | null,
): DiscoveredBotSkill | null {
  const scope = classifyProviderSkillScope(skill.scope);
  // Check raw skill scope before checking projectless target so project skills never leak as global.
  if (scope === "project" && targetProjectId === null) {
    return null;
  }
  return {
    name: skill.name,
    scope,
    projectId: scope === "project" ? targetProjectId : null,
    path: skill.path,
    providerEnabled: skill.enabled,
    ...(skill.description === undefined ? {} : { description: skill.description }),
    ...(skill.displayName === undefined ? {} : { displayName: skill.displayName }),
    ...(skill.shortDescription === undefined ? {} : { shortDescription: skill.shortDescription }),
  };
}

export function discoveredSkillsFromProviders(
  providers: ReadonlyArray<ServerProvider>,
  targetProjectId: ProjectId | null,
  cwd?: string | null,
): ReadonlyArray<DiscoveredBotSkill> {
  const discovered: Array<DiscoveredBotSkill> = [];
  for (const provider of providers) {
    if (
      provider.driver !== PI_DRIVER_KIND ||
      !provider.enabled ||
      !provider.installed ||
      provider.availability === "unavailable"
    ) {
      continue;
    }
    const rawSkills =
      targetProjectId !== null && cwd
        ? (provider.workspaceSnapshots?.find((snapshot) => snapshot.cwd === cwd)?.skills ??
          provider.skills)
        : provider.skills;
    for (const skill of rawSkills) {
      const mapped = mapProviderSkill(skill, targetProjectId);
      if (mapped !== null) {
        discovered.push(mapped);
      }
    }
  }
  return discovered;
}

/**
 * Resolves Pi same-name collision precedence FIRST (project-local overrides user-local while
 * preserving Pi discovery order within each tier), THEN intersects winners with Bot user config.
 * Disabling a winning project skill leaves its shadowed global sibling disabled/unexposed.
 */
export function resolveBotSkills(input: {
  readonly discovered: ReadonlyArray<DiscoveredBotSkill>;
  readonly configs: ReadonlyArray<Pick<BotSkillConfig, "skillId" | "enabled">>;
  readonly targetProjectId: ProjectId | null;
}): ResolvedBotSkills {
  const inScope = input.discovered
    .filter((skill) =>
      skill.scope === "pi_global"
        ? skill.projectId === null
        : input.targetProjectId !== null && skill.projectId === input.targetProjectId,
    )
    .map((skill, index) => ({
      ...skill,
      index,
      skillId:
        skill.skillId ??
        deriveBotSkillId({
          scope: skill.scope,
          projectId: skill.projectId,
          path: skill.path,
        }),
    }));

  const winnersByName = new Map<string, (typeof inScope)[number]>();
  for (const candidate of inScope) {
    const current = winnersByName.get(candidate.name);
    if (current === undefined || (current.scope === "pi_global" && candidate.scope === "project")) {
      winnersByName.set(candidate.name, candidate);
    }
  }

  const enabledById = new Map(input.configs.map((config) => [config.skillId, config.enabled]));
  const entries: Array<AvailableSkillEntry> = [];
  const allowedSkillIds: Array<SkillId> = [];

  for (const item of inScope) {
    const winner = winnersByName.get(item.name)!;
    const isWinner = winner.index === item.index;
    const enabled = enabledById.get(item.skillId) ?? true;
    const providerEnabled = item.providerEnabled ?? true;
    const effective = isWinner && providerEnabled && enabled;
    entries.push({
      skillId: item.skillId,
      name: item.name,
      scope: item.scope,
      projectId: item.projectId,
      path: item.path,
      ...(item.description === undefined ? {} : { description: item.description }),
      ...(item.displayName === undefined ? {} : { displayName: item.displayName }),
      ...(item.shortDescription === undefined ? {} : { shortDescription: item.shortDescription }),
      providerEnabled,
      enabled,
      effective,
      shadowedBy: isWinner
        ? null
        : {
            skillId: winner.skillId,
            name: winner.name,
            scope: winner.scope,
            projectId: winner.projectId,
            path: winner.path,
          },
    });
    if (effective) allowedSkillIds.push(item.skillId);
  }

  return { entries, allowedSkillIds };
}
