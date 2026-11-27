import { ScheduledTaskSchedule } from "@exodus/contracts/observation";
import {
  ScheduledTaskError,
  type ScheduledTask,
} from "@exodus/contracts/legacy-ade";
import {
  EntityVersion,
  ObservationRuleId,
  ObservationSubscriptionId,
  RequestId,
} from "@exodus/contracts/protocol/identity";
import { AutomationRuleAction, AutomationRuleProposal } from "@exodus/contracts/automation";
import type { ExecutionCallerContext } from "@exodus/contracts/access";
import type { ObservationRule, ObservationSubscription } from "@exodus/contracts/observation";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { isSameSchedule } from "../../host/perception/scheduleClockPrimitives.ts";
import { canonicalJsonDigest } from "../../protocol/command/CommandReceipts.ts";
import {
  automationScopeInTx,
  evaluateAutomationGrant,
  listAutomationGrantsInTx,
} from "../grant/automationGrants.ts";
import {
  appendObservationChangeInTx,
  createRuleInTx,
  createSubscriptionInTx,
  listObservationRulesInTx,
  readSubscriptionInTx,
  updateSubscriptionStatusInTx,
} from "../../observation/truth/observationStore.ts";
import { scheduledTaskSubscriptionId } from "./webhookObservation.ts";

const encodeAction = Schema.encodeEffect(Schema.fromJsonString(AutomationRuleAction));
const encodeProposal = Schema.encodeEffect(Schema.fromJsonString(AutomationRuleProposal));
const encodeSchedule = Schema.encodeEffect(Schema.fromJsonString(ScheduledTaskSchedule));

export const readScheduledTaskObservation = Effect.fn("ScheduledTaskObservation.read")(function* (
  task: Pick<ScheduledTask, "id" | "createdAt">,
) {
  const subscription = yield* readSubscriptionInTx(scheduledTaskSubscriptionId(task));
  if (subscription === undefined) return;
  const rules = yield* listObservationRulesInTx(subscription.subscriptionId);
  return { subscription, rules };
});

const persistScheduledTaskRuleInTx = Effect.fn("ScheduledTaskObservation.persistRule")(function* (
  subscription: ObservationSubscription,
  now: string,
  current: ObservationRule | undefined,
  next: ObservationRule,
  sameSchedule: boolean,
) {
  const sql = yield* SqlClient.SqlClient;
  if (current === undefined) {
    const { version: _, ...input } = next;
    yield* createRuleInTx(input);
  } else {
    yield* sql`
      UPDATE exodus_observation_rules SET action_json = ${yield* encodeAction(next.action)},
        pending_proposal_json = ${next.pendingProposal === null ? null : yield* encodeProposal(next.pendingProposal)},
        grant_id = ${next.grantId}, grant_revision = ${next.grantRevision},
        max_wakes_per_window = ${next.maxWakesPerWindow}, quota_window_ms = ${next.quotaWindowMs},
        status = ${next.status}, version = ${next.version}, updated_at = ${now}
      WHERE rule_id = ${next.ruleId} AND version = ${current.version}
    `;
    yield* appendObservationChangeInTx({ kind: "upsert", entity: { entity: "rule", value: next } }, now);
  }
  if (!sameSchedule) {
    const schedule = subscription.schedule === null ? null : yield* encodeSchedule(subscription.schedule);
    yield* sql`
      UPDATE exodus_observation_subscriptions
      SET source_kind = ${subscription.sourceKind}, schedule_json = ${schedule},
          version = version + 1, updated_at = ${now}
      WHERE subscription_id = ${subscription.subscriptionId}
    `;
    const updated = yield* readSubscriptionInTx(subscription.subscriptionId);
    if (updated !== undefined) yield* appendObservationChangeInTx(
      { kind: "upsert", entity: { entity: "subscription", value: updated } },
      now,
    );
  }
});

const requireLiveScheduledTaskCaller = Effect.fn("ScheduledTaskObservation.requireLiveCaller")(
  function* (caller: ExecutionCallerContext, deny: ScheduledTaskError) {
    const sql = yield* SqlClient.SqlClient;
    const [liveCaller] = yield* sql`
      SELECT 1 FROM exodus_execution_bindings AS binding
      JOIN exodus_bots AS bot ON bot.bot_id = binding.bot_id
      WHERE binding.binding_id = ${caller.bindingId} AND binding.thread_id = ${caller.threadId}
        AND binding.generation = ${caller.generation} AND binding.bot_id = ${caller.botId}
        AND binding.status = 'valid' AND binding.kind <> 'ephemeral_worker'
        AND bot.lifecycle = 'active' AND bot.deletion_barrier_at IS NULL
    `;
    if (liveCaller === undefined) return yield* deny;
  },
);

const createScheduledTaskSubscriptionInTx = (
  task: ScheduledTask,
  caller: ExecutionCallerContext,
  sourceKind: ObservationSubscription["sourceKind"],
) => createSubscriptionInTx({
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
});

export const bindScheduledTaskOwnerInTx = Effect.fn("ScheduledTaskObservation.bindOwner")(
  function* (task: ScheduledTask, caller: ExecutionCallerContext) {
    const sql = yield* SqlClient.SqlClient;
    const deny = new ScheduledTaskError({ message: "The Bot cannot own this scheduled task." });
    if (
      caller.kind === "ephemeral_worker" ||
      task.threadId !== null ||
      task.projectId !== caller.projectId
    ) {
      return yield* deny;
    }
    const previous = yield* readScheduledTaskObservation(task);
    yield* requireLiveScheduledTaskCaller(caller, deny);
    const sourceKind = task.schedule.type === "webhook" ? "webhook" : "schedule";
    const subscription =
      previous?.subscription ??
      (yield* createScheduledTaskSubscriptionInTx(task, caller, sourceKind));
    if (
      subscription.ownerKind !== "project" ||
      subscription.projectId !== task.projectId ||
      subscription.status !== "active" ||
      subscription.exclusiveBotId !== caller.botId
    )
      return yield* deny;
    const ruleId = ObservationRuleId.make(subscription.subscriptionId);
    const current = previous?.rules.find((candidate) => candidate.ruleId === ruleId);
    if (current !== undefined && (current.creatorKind !== "bot" ||
        current.responsibleBotId !== caller.botId || current.executorKind !== "bot_worker" ||
        current.targetProjectId !== task.projectId || current.status === "revoked" ||
        current.status === "unbound")) return yield* deny;
    const action: AutomationRuleAction = {
      schemaVersion: 1,
      executorKind: "bot_worker",
      subject: task.title,
      params: { prompt: task.prompt },
      toolIds: [],
      audience: { kind: "bot_private", botId: caller.botId },
    };
    const requestedSubscription = {
      ...subscription,
      sourceKind,
      schedule: task.schedule.type === "webhook" ? null : task.schedule,
    } satisfies typeof subscription;
    const scope = yield* automationScopeInTx(requestedSubscription, caller.botId, task.projectId);
    const grants = yield* listAutomationGrantsInTx(caller.botId, task.projectId);
    const grant = current?.grantId != null
      ? grants.find((item) => item.grantId === current.grantId && item.revokedAt === null)
      : grants.find((item) => item.revokedAt === null);
    const settings = {
      ruleId,
      subscriptionId: subscription.subscriptionId,
      executorKind: "bot_worker",
      responsibleBotId: caller.botId,
      targetProjectId: task.projectId,
      workflowName: null,
      creatorKind: "bot",
      action,
      coalesceWindowMs: 0,
      offlineCatchupEnabled: false,
      maxWakesPerWindow: grant?.ceiling.maxRunsPerWindow ?? 1,
      quotaWindowMs: grant?.ceiling.quotaWindowMs ?? 3_600_000,
      createdAt: current?.createdAt ?? task.createdAt,
      updatedAt: task.updatedAt,
    } as const;
    const [pausedPeer] = yield* sql`
      SELECT 1 FROM exodus_observation_rules
      WHERE responsible_bot_id = ${caller.botId} AND target_project_id = ${task.projectId}
        AND status = 'paused' AND rule_id <> ${ruleId}
        AND grant_id = ${grant?.grantId ?? null}
    `;
    const approved = grant !== undefined && pausedPeer === undefined &&
      (current?.grantRevision == null || grant.revision === current.grantRevision) &&
      Object.values(evaluateAutomationGrant({
        ...scope, subscription: requestedSubscription, rule: settings, grant,
      })).every(Boolean);
    const sameSchedule =
      (subscription.schedule === null && task.schedule.type === "webhook") ||
      (subscription.schedule !== null && isSameSchedule(subscription.schedule, task.schedule));
    // The task timing row and approved subscription are updated in the same transaction.
    if (current !== undefined && !approved && !sameSchedule) return yield* deny;
    const version = current !== undefined && !approved
      ? current.version
      : EntityVersion.make((current?.version ?? 0) + 1);
    const proposal: AutomationRuleProposal | null = approved ? null : {
      schemaVersion: 1,
      proposalDigest: canonicalJsonDigest(action),
      expectedRuleVersion: version,
      expectedGrantRevision: grant?.revision ?? null,
      requestId: RequestId.make(`schedule:${task.id}:${version}`),
      proposedAction: action,
    };
    const next: ObservationRule = {
      ...settings,
      ...(current !== undefined && !approved ? current : {}),
      action: current !== undefined && !approved ? current.action : action,
      pendingProposal: proposal,
      grantId: approved ? grant!.grantId : current?.grantId ?? null,
      grantRevision: approved ? grant!.revision : current?.grantRevision ?? null,
      resumeAfterSequence: current?.resumeAfterSequence ?? null,
      status: current?.status === "paused" ? "paused"
        : approved ? "active" : current?.status ?? "awaiting_approval",
      version,
      updatedAt: task.updatedAt,
    };
    yield* persistScheduledTaskRuleInTx(requestedSubscription, task.updatedAt, current, next, sameSchedule);
  },
);

export const retireScheduledTaskObservationInTx = Effect.fn("ScheduledTaskObservation.retire")(
  function* (taskId: ScheduledTask["id"], now: string) {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{ subscriptionId: string; version: number }>`
      SELECT subscription_id AS subscriptionId, version FROM exodus_observation_subscriptions
      WHERE target_key = ${taskId} AND credential_scope_key = subscription_id
        AND json_valid(subscription_id) AND json_extract(subscription_id, '$[0]') = 'scheduled-task'
        AND status <> 'deleted'
    `;
    for (const row of rows) {
      yield* updateSubscriptionStatusInTx({
        subscriptionId: ObservationSubscriptionId.make(row.subscriptionId),
        expectedVersion: EntityVersion.make(row.version),
        status: "deleted",
        updatedAt: now,
      });
    }
  },
);
