import { ScheduledTaskError, ScheduledTaskSchedule, type ScheduledTask } from "@exodus/contracts";
import { ObservationRuleId, type ExecutionCallerContext } from "@exodus/contracts/exodus";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { isSameSchedule } from "../../scheduledTasks/Schedule.ts";
import { authorizeObservationRuleTarget } from "./observationExecution.ts";
import {
  createRuleInTx,
  createSubscriptionInTx,
  listObservationRulesInTx,
  readSubscriptionInTx,
} from "./observationStore.ts";
import { scheduledTaskSubscriptionId } from "./webhookObservation.ts";

const encodeSchedule = Schema.encodeEffect(Schema.fromJsonString(ScheduledTaskSchedule));

export const readScheduledTaskObservation = Effect.fn("ScheduledTaskObservation.read")(function* (
  task: Pick<ScheduledTask, "id" | "createdAt">,
) {
  const subscription = yield* readSubscriptionInTx(scheduledTaskSubscriptionId(task));
  if (subscription === undefined) return;
  const rules = yield* listObservationRulesInTx(subscription.subscriptionId);
  return { subscription, rules };
});

export const bindScheduledTaskOwnerInTx = Effect.fn("ScheduledTaskObservation.bindOwner")(
  function* (task: ScheduledTask, caller: ExecutionCallerContext) {
    const sql = yield* SqlClient.SqlClient;
    const deny = new ScheduledTaskError({ message: "The Bot cannot own this scheduled task." });
    if (
      caller.kind !== "bot_main" ||
      task.threadId !== caller.threadId ||
      task.projectId !== caller.projectId
    ) {
      return yield* deny;
    }
    const previous = yield* readScheduledTaskObservation(task);
    const sourceKind = task.schedule.type === "webhook" ? "webhook" : "schedule";
    const subscription =
      previous?.subscription ??
      (yield* createSubscriptionInTx({
        subscriptionId: scheduledTaskSubscriptionId(task),
        sourceKind,
        targetKey: task.id,
        credentialScopeKey: scheduledTaskSubscriptionId(task),
        filterDigest: "scheduled-task",
        ownerKind: "project",
        ownerId: task.projectId,
        projectId: task.projectId,
        exclusiveBotId: caller.botId,
        schedule: task.schedule.type === "webhook" ? null : task.schedule,
        // ScheduledTaskService owns time-based due hints for this subscription.
        nextDueAt: null,
        status: "active",
        createdAt: task.createdAt,
        updatedAt: task.updatedAt,
      }));
    if (
      subscription.ownerKind !== "project" ||
      subscription.projectId !== task.projectId ||
      subscription.status !== "active" ||
      subscription.exclusiveBotId !== caller.botId
    )
      return yield* deny;
    const ruleId = ObservationRuleId.make(subscription.subscriptionId);
    const rule =
      previous?.rules.find((candidate) => candidate.ruleId === ruleId) ??
      (previous === undefined
        ? yield* createRuleInTx({
            ruleId,
            subscriptionId: subscription.subscriptionId,
            executorKind: "bot_conversation",
            responsibleBotId: caller.botId,
            targetConversationId: caller.conversationId,
            targetProjectId: task.projectId,
            workflowName: null,
            coalesceWindowMs: 0,
            offlineCatchupEnabled: false,
            maxWakesPerWindow: 10,
            quotaWindowMs: 3_600_000,
            status: "active",
            createdAt: task.createdAt,
            updatedAt: task.updatedAt,
          })
        : undefined);
    if (
      rule === undefined ||
      rule.status !== "active" ||
      rule.responsibleBotId !== caller.botId ||
      rule.targetConversationId !== caller.conversationId ||
      rule.targetProjectId !== task.projectId ||
      (yield* authorizeObservationRuleTarget(subscription, rule))?.binding.bindingId !==
        caller.bindingId
    )
      return yield* deny;
    const sameSchedule =
      subscription.schedule !== null && isSameSchedule(subscription.schedule, task.schedule);
    if (sourceKind !== subscription.sourceKind || (sourceKind === "schedule" && !sameSchedule)) {
      yield* sql`
      UPDATE exodus_observation_subscriptions
      SET source_kind = ${sourceKind}, schedule_json = ${sourceKind === "schedule" ? yield* encodeSchedule(task.schedule) : null},
          version = version + 1, updated_at = ${task.updatedAt}
      WHERE subscription_id = ${subscription.subscriptionId}
    `;
    }
  },
);

export const retireScheduledTaskObservationInTx = Effect.fn("ScheduledTaskObservation.retire")(
  function* (taskId: ScheduledTask["id"], now: string) {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      UPDATE exodus_observation_subscriptions
      SET status = 'deleted', updated_at = ${now}, version = version + 1
      WHERE target_key = ${taskId} AND credential_scope_key = subscription_id
        AND json_valid(subscription_id) AND json_extract(subscription_id, '$[0]') = 'scheduled-task'
        AND status <> 'deleted'
    `;
  },
);
