import type { BotId, IsoDateTime } from "@exodus/contracts/protocol/identity";
import { isManagedSkill } from "@exodus/shared/exodusSkills";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import {
  cleanupBotObservationsOnDeleteInTx,
  listBotObservationDependenciesInTx,
  pauseBotObservationRulesInTx,
} from "../../automation/rule/ruleLifecycle.ts";
import { readBotSkillInputs, resolveBotSkills } from "../../bot/identity/botSkills.ts";
import { readBotById } from "../../bot/identity/botStore.ts";
import { BotLifecycleParticipants } from "../../bot/lifecycle/botLifecycleParticipants.ts";
import { evaluateBotModelReadiness } from "../../bot/readiness/botModelReadiness.ts";
import { cancelUnstartedBotEffectsInTx } from "../../execution/recovery/startupBarriers.ts";
import { WorkBotParticipant } from "../../work/attempt/workAdmission.ts";
import { cancelBotDeletionWorkInTx } from "../../work/item/workStore.ts";
import { resolveManagedProviderSessionDirectories } from "../drivers/providerBuiltInDrivers.ts";

export const layerBotLifecycleParticipants = Layer.succeed(BotLifecycleParticipants, {
  onArchiveInTx: {
    inspectObservationDependencies: listBotObservationDependenciesInTx,
    pauseObservationRules: pauseBotObservationRulesInTx,
  },
  onDeleteInTx: {
    cleanupObservations: cleanupBotObservationsOnDeleteInTx,
    cleanupScheduledTasks: () => Effect.void,
    cancelDeletionWork: Effect.fnUntraced(function* (botId: BotId, now: IsoDateTime) {
      return yield* cancelBotDeletionWorkInTx(botId, now, cancelUnstartedBotEffectsInTx);
    }),
  },
  onDeleteResources: {
    resolveSessionDirectories: resolveManagedProviderSessionDirectories,
  },
});

export const layerWorkBotParticipant = Layer.succeed(WorkBotParticipant, {
  readBotById: Effect.fn("WorkBotParticipant.readBotById")(function* (sql, botId) {
    return yield* readBotById(botId).pipe(Effect.provideService(SqlClient.SqlClient, sql));
  }),
  evaluateBotModelReadiness,
  resolveAllowedSkillIds: Effect.fn("WorkBotParticipant.resolveAllowedSkillIds")(function* ({
    sql,
    discovered,
    botId,
    targetProjectId,
    mode,
    senderSkillVersions,
  }) {
    const skillInputs = yield* readBotSkillInputs(botId).pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
    );
    const { allowedSkillIds } = resolveBotSkills({ discovered, ...skillInputs, targetProjectId });
    const configured = new Map(skillInputs.configs.map((config) => [config.skillId, config]));
    return allowedSkillIds.filter((id) => {
      const config = configured.get(id);
      if (senderSkillVersions && isManagedSkill(id) && config?.version !== senderSkillVersions[id])
        return false;
      return mode === "automation"
        ? config?.automation === true
        : config?.delegatedWorkers !== false;
    });
  }),
});
