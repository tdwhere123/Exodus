import type { BotId, EntityVersion } from "@exodus/contracts/protocol/identity";
import { AvailableSkillEntry, BotSkillConfig, type BotSkillToggle } from "@exodus/contracts/bot";
import type { DomainProjectionChange } from "@exodus/contracts/protocol/projection";
import type { SkillId } from "@exodus/contracts/execution";
import {
  resolveBotSkills as sharedResolveBotSkills,
  isManagedSkill,
  type DiscoveredBotSkill,
  type ResolvedBotSkills,
} from "@exodus/shared/exodusSkills";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { readManagedSkillPackages } from "../../host/settings/managedSkillPackages.ts";
import {
  requireActiveBot,
  requireExpectedVersion,
} from "../../protocol/command/CommandPreconditions.ts";

export type { DiscoveredBotSkill, ResolvedBotSkills };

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

export { discoveredSkillsFromProviders } from "@exodus/shared/exodusSkills";

export function resolveBotSkills(
  input: Parameters<typeof sharedResolveBotSkills>[0],
): ResolvedBotSkills {
  const resolved = sharedResolveBotSkills(input);
  return {
    entries: resolved.entries.map((entry) => decodeAvailableSkill(entry)),
    allowedSkillIds: resolved.allowedSkillIds,
  };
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

export const readBotSkillInputs = Effect.fn("ExodusBotSkills.readInputs")(function* (
  botId: BotId,
  includeUnassigned = false,
) {
  const configs = yield* readBotSkillConfigs(botId);
  // An ordinary turn without explicit package grants need not consult the managed directory.
  const managed =
    includeUnassigned || configs.some((config) => config.enabled && isManagedSkill(config.skillId))
      ? yield* readManagedSkillPackages(yield* SqlClient.SqlClient)
      : [];
  return { configs, managed };
});

const requireInstalledSkill = Effect.fn("ExodusBotSkills.requireInstalled")(function* (
  skillId: SkillId,
) {
  if (!isManagedSkill(skillId)) return;
  const [item] = yield* readManagedSkillPackages(yield* SqlClient.SqlClient, { skillId });
  if (!item?.enabled || !item.supported)
    return yield* Effect.fail({ _tag: "target_invalidated" } as const);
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
    readonly expectedVersion: EntityVersion | null;
  }) {
    yield* requireActiveBot(input.botId, null);
    yield* requireInstalledSkill(input.skillId);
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
    readonly expectedVersion: EntityVersion | null;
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
      yield* requireInstalledSkill(toggle.skillId);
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
