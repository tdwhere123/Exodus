import type { ScheduledTaskId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import { retireScheduledTaskObservationInTx } from "../../automation/delivery/scheduledTaskObservation.ts";
import {
  cleanupBotObservationsOnDeleteInTx,
  listBotObservationDependenciesInTx,
  pauseBotObservationRulesInTx,
} from "../../automation/rule/ruleLifecycle.ts";
import { readBotSkillConfigs, resolveBotSkills } from "../../bot/identity/botSkills.ts";
import { readBotById } from "../../bot/identity/botStore.ts";
import { BotLifecycleParticipants } from "../../bot/lifecycle/botLifecycleParticipants.ts";
import { evaluateBotModelReadiness } from "../../bot/readiness/botModelReadiness.ts";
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
    cleanupScheduledTasks: Effect.fn("BotLifecycleParticipants.cleanupScheduledTasks")(function* (
      threadIds,
      now,
    ) {
      if (threadIds.length === 0) return;
      const sql = yield* SqlClient.SqlClient;
      yield* sql`
        DELETE FROM scheduled_task_webhook_deliveries
        WHERE task_id IN (SELECT task_id FROM scheduled_tasks WHERE thread_id IN ${sql.in(threadIds)})
      `;
      const removedTasks = yield* sql<{ readonly task_id: ScheduledTaskId }>`
        DELETE FROM scheduled_tasks WHERE thread_id IN ${sql.in(threadIds)} RETURNING task_id
      `;
      for (const { task_id } of removedTasks) {
        yield* retireScheduledTaskObservationInTx(task_id, now).pipe(
          Effect.catchTags({ SchemaError: Effect.die }),
        );
      }
    }),
    cancelDeletionWork: cancelBotDeletionWorkInTx,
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
  }) {
    const configs = yield* readBotSkillConfigs(botId).pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
    );
    return resolveBotSkills({ discovered, configs, targetProjectId }).allowedSkillIds;
  }),
});
