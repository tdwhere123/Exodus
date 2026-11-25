import {
  PI_DRIVER_KIND,
  type ProjectId,
  type ServerProvider,
  type ServerProviderSkill,
} from "@exodus/contracts";
import {
  AvailableSkillEntry,
  BotSkillConfig,
  deriveBotSkillId,
  type BotId,
  type BotSkillScope,
  type BotSkillToggle,
  type CommandEnvelope,
  type DomainProjectionChange,
  type SkillId,
} from "@exodus/contracts/exodus";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { requireActiveBot, requireExpectedVersion } from "../admission/CommandPreconditions.ts";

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

const decodeSkillConfig = Schema.decodeUnknownEffect(BotSkillConfig);
const decodeAvailableSkill = Schema.decodeUnknownSync(AvailableSkillEntry);

const skillConfigChange = (value: BotSkillConfig): DomainProjectionChange => ({
  kind: "upsert",
  entity: { entity: "skill_config", value },
});

const toBotSkillConfig = (row: {
  readonly botId: string;
  readonly skillId: string;
  readonly enabled: number;
  readonly version: number;
  readonly updatedAt: string;
}) =>
  decodeSkillConfig({
    botId: row.botId,
    skillId: row.skillId,
    enabled: row.enabled === 1,
    version: row.version,
    updatedAt: row.updatedAt,
  }).pipe(Effect.orDie);

function classifyProviderSkillScope(
  rawScope: string | undefined,
  targetProjectId: ProjectId | null,
): BotSkillScope {
  if (targetProjectId === null) return "pi_global";
  const normalized = rawScope?.trim().toLowerCase();
  if (normalized === "project" || normalized === "workspace" || normalized === "local") {
    return "project";
  }
  return "pi_global";
}

function mapProviderSkill(
  skill: ServerProviderSkill,
  targetProjectId: ProjectId | null,
): DiscoveredBotSkill {
  const scope = classifyProviderSkillScope(skill.scope, targetProjectId);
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
      discovered.push(mapProviderSkill(skill, targetProjectId));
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
    entries.push(
      decodeAvailableSkill({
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
      }),
    );
    if (effective) allowedSkillIds.push(item.skillId);
  }

  return { entries, allowedSkillIds };
}

export const readBotSkillConfigs = Effect.fn("ExodusBotSkills.readConfigs")(function* (
  botId: BotId,
) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{
    readonly botId: string;
    readonly skillId: string;
    readonly enabled: number;
    readonly version: number;
    readonly updatedAt: string;
  }>`
    SELECT bot_id AS botId, skill_id AS skillId, enabled, version, updated_at AS updatedAt
    FROM exodus_bot_skill_configs
    WHERE bot_id = ${botId}
    ORDER BY skill_id
  `;
  return yield* Effect.forEach(rows, toBotSkillConfig);
});

const readSingleBotSkillConfig = Effect.fn("ExodusBotSkills.readSingle")(function* (
  botId: BotId,
  skillId: SkillId,
) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{
    readonly botId: string;
    readonly skillId: string;
    readonly enabled: number;
    readonly version: number;
    readonly updatedAt: string;
  }>`
    SELECT bot_id AS botId, skill_id AS skillId, enabled, version, updated_at AS updatedAt
    FROM exodus_bot_skill_configs
    WHERE bot_id = ${botId} AND skill_id = ${skillId}
  `;
  return row === undefined ? undefined : yield* toBotSkillConfig(row);
});

const upsertSkillConfigRow = Effect.fn("ExodusBotSkills.upsert")(function* (
  botId: BotId,
  skillId: SkillId,
  enabled: boolean,
  now: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const enabledInt = enabled ? 1 : 0;
  const [row] = yield* sql<{
    readonly botId: string;
    readonly skillId: string;
    readonly enabled: number;
    readonly version: number;
    readonly updatedAt: string;
  }>`
    INSERT INTO exodus_bot_skill_configs (bot_id, skill_id, enabled, version, updated_at)
    VALUES (${botId}, ${skillId}, ${enabledInt}, 1, ${now})
    ON CONFLICT (bot_id, skill_id) DO UPDATE
      SET enabled = excluded.enabled,
          version = exodus_bot_skill_configs.version + 1,
          updated_at = excluded.updated_at
    RETURNING bot_id AS botId, skill_id AS skillId, enabled, version, updated_at AS updatedAt
  `;
  return yield* toBotSkillConfig(row!);
});

export const setBotSkillEnabledInTx = Effect.fn("ExodusBotSkills.setSkillEnabled")(
  function* (input: {
    readonly botId: BotId;
    readonly skillId: SkillId;
    readonly enabled: boolean;
    readonly expectedVersion: CommandEnvelope["expectedVersion"];
  }) {
    yield* requireActiveBot(input.botId, null);
    const existing = yield* readSingleBotSkillConfig(input.botId, input.skillId);
    if (input.expectedVersion !== null) {
      if (existing === undefined) {
        return yield* Effect.fail({ _tag: "target_invalidated" as const });
      }
      yield* requireExpectedVersion(input.expectedVersion, existing.version);
    }
    if (existing !== undefined && existing.enabled === input.enabled) {
      return { config: existing, changes: [] as ReadonlyArray<DomainProjectionChange> };
    }
    const now = DateTime.formatIso(yield* DateTime.now);
    const config = yield* upsertSkillConfigRow(input.botId, input.skillId, input.enabled, now);
    return { config, changes: [skillConfigChange(config)] };
  },
);

export const setBotSkillsConfigInTx = Effect.fn("ExodusBotSkills.setSkillsConfig")(
  function* (input: {
    readonly botId: BotId;
    readonly skills: ReadonlyArray<BotSkillToggle>;
    readonly expectedVersion: CommandEnvelope["expectedVersion"];
  }) {
    const seen = new Set<SkillId>();
    for (const item of input.skills) {
      if (seen.has(item.skillId)) {
        return yield* Effect.fail({ _tag: "configuration_unavailable" as const });
      }
      seen.add(item.skillId);
    }
    yield* requireActiveBot(input.botId, input.expectedVersion);
    const existing = yield* readBotSkillConfigs(input.botId);
    const existingMap = new Map(existing.map((item) => [item.skillId, item]));
    const now = DateTime.formatIso(yield* DateTime.now);
    const configs: Array<BotSkillConfig> = [];
    const changes: Array<DomainProjectionChange> = [];

    for (const toggle of input.skills) {
      const prior = existingMap.get(toggle.skillId);
      if (prior !== undefined && prior.enabled === toggle.enabled) {
        configs.push(prior);
        continue;
      }
      const updated = yield* upsertSkillConfigRow(input.botId, toggle.skillId, toggle.enabled, now);
      configs.push(updated);
      changes.push(skillConfigChange(updated));
    }
    return { configs, changes };
  },
);
